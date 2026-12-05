import { Hono } from 'hono';
import { sign } from 'hono/jwt';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/types';

import type { Env } from '../env';
import type { Authenticator } from '../auth-types';
import { jwtMiddleware } from '../middleware/jwt';
import { getOrigin, getRPID } from '../worker';

const DEVICE_LINK_TTL_SECONDS = 10 * 60; // 10 minutes

export function registerDeviceLinkRoutes(app: Hono<{ Bindings: Env }>) {
  // List registered passkey devices for the current user
  app.get('/api/devices', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { results } = await c.env.DB.prepare(
      `SELECT id, device_name, transports, created_at
       FROM authenticators
       WHERE user_id = ?1
       ORDER BY id DESC`
    )
      .bind(user.sub)
      .all();

    const devices = (results || []).map((row: any) => ({
      id: row.id,
      device_name: row.device_name || 'Passkey Device',
      transports: row.transports ? JSON.parse(row.transports) : [],
      created_at: row.created_at || null,
    }));

    return c.json({ devices });
  });

  // Remove a passkey device (blocks deleting the last remaining passkey)
  app.delete('/api/devices/:id', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const deviceId = Number(c.req.param('id'));

    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      return c.json({ error: 'Invalid device ID' }, 400);
    }

    const countRow = await c.env.DB.prepare(
      'SELECT COUNT(*) as count FROM authenticators WHERE user_id = ?1'
    )
      .bind(user.sub)
      .first<{ count: number }>();

    if (!countRow || countRow.count <= 1) {
      return c.json(
        { error: 'Cannot remove your last passkey. Link another device first.' },
        400
      );
    }

    const result = await c.env.DB.prepare(
      'DELETE FROM authenticators WHERE id = ?1 AND user_id = ?2'
    )
      .bind(deviceId, user.sub)
      .run();

    if (!result.meta.changes) {
      return c.json({ error: 'Device not found' }, 404);
    }

    return c.json({ success: true });
  });

  // Create a 10-minute one-time link to attach a new passkey to the current user
  app.post('/api/device-link/create', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const token = crypto.randomUUID();
    const expiresAt = Math.floor(Date.now() / 1000) + DEVICE_LINK_TTL_SECONDS;

    await c.env.DB.prepare(
      `INSERT INTO one_time_links (user_id, token, expires_at, used, purpose)
       VALUES (?1, ?2, ?3, 0, 'device_link')`
    )
      .bind(user.sub, token, expiresAt)
      .run();

    const linkUrl = `${getOrigin(c)}/link-device?token=${token}`;
    return c.json({
      success: true,
      linkUrl,
      token,
      expiresAt,
    });
  });

  // Validate a device-link token
  app.get('/api/device-link/validate/:token', async (c) => {
    const token = c.req.param('token');
    if (!token) {
      return c.json({ error: 'Token is required' }, 400);
    }

    const link = await c.env.DB.prepare(
      `SELECT otl.expires_at, u.username
       FROM one_time_links otl
       JOIN users u ON otl.user_id = u.id
       WHERE otl.token = ?1 AND otl.used = 0 AND otl.purpose = 'device_link' AND otl.expires_at > ?2`
    )
      .bind(token, Math.floor(Date.now() / 1000))
      .first<{ expires_at: number; username: string }>();

    if (!link) {
      return c.json({ error: 'Invalid or expired device link' }, 400);
    }

    return c.json({
      valid: true,
      username: link.username,
      expiresAt: link.expires_at,
    });
  });

  // Start WebAuthn registration for a new passkey on the existing user account
  app.post('/api/device-link/start', async (c) => {
    const { token } = await c.req.json();
    if (!token) {
      return c.json({ error: 'Token is required' }, 400);
    }

    const link = await c.env.DB.prepare(
      `SELECT otl.user_id, u.username
       FROM one_time_links otl
       JOIN users u ON otl.user_id = u.id
       WHERE otl.token = ?1 AND otl.used = 0 AND otl.purpose = 'device_link' AND otl.expires_at > ?2`
    )
      .bind(token, Math.floor(Date.now() / 1000))
      .first<{ user_id: string; username: string }>();

    if (!link) {
      return c.json({ error: 'Invalid or expired device link' }, 400);
    }

    const { results: existingAuths } = await c.env.DB.prepare(
      'SELECT credential_id, transports FROM authenticators WHERE user_id = ?1'
    )
      .bind(link.user_id)
      .all<Authenticator>();

    const options = await generateRegistrationOptions({
      rpName: c.env.RP_NAME,
      rpID: getRPID(c),
      userName: link.username,
      userID: new TextEncoder().encode(link.user_id),
      attestationType: 'none',
      excludeCredentials: (existingAuths || []).map((auth: any) => ({
        id: auth.credential_id,
        type: 'public-key' as const,
        transports: auth.transports ? JSON.parse(auth.transports as string) : undefined,
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    });

    await c.env.DB.prepare(
      'UPDATE users SET current_challenge = ?1 WHERE id = ?2'
    )
      .bind(options.challenge, link.user_id)
      .run();

    return c.json({ ...options, username: link.username });
  });

  // Finish WebAuthn registration, attach authenticator to existing user, and log in
  app.post('/api/device-link/finish', async (c) => {
    const { token, response, deviceName } = await c.req.json();
    if (!token || !response) {
      return c.json({ error: 'Token and response are required' }, 400);
    }

    const link = await c.env.DB.prepare(
      `SELECT otl.user_id, u.username, u.current_challenge
       FROM one_time_links otl
       JOIN users u ON otl.user_id = u.id
       WHERE otl.token = ?1 AND otl.used = 0 AND otl.purpose = 'device_link' AND otl.expires_at > ?2`
    )
      .bind(token, Math.floor(Date.now() / 1000))
      .first<{ user_id: string; username: string; current_challenge: string | null }>();

    if (!link) {
      return c.json({ error: 'Invalid or expired device link' }, 400);
    }

    if (!link.current_challenge) {
      return c.json({ error: 'No active challenge found. Please restart device linking.' }, 400);
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge: link.current_challenge,
        expectedOrigin: getOrigin(c),
        expectedRPID: getRPID(c),
        requireUserVerification: true,
      });
    } catch (error) {
      console.error('Device link verification error:', error);
      return c.json({ error: (error as Error).message }, 400);
    }

    if (!verification.verified || !verification.registrationInfo) {
      return c.json({ error: 'Passkey verification failed' }, 400);
    }

    // Atomically consume the one-time link
    const consumeRes = await c.env.DB.prepare(
      `UPDATE one_time_links SET used = 1
       WHERE token = ?1 AND used = 0 AND purpose = 'device_link'`
    )
      .bind(token)
      .run();

    if (!consumeRes.meta.changes) {
      return c.json({ error: 'Device link has already been used' }, 400);
    }

    const { credentialID, credentialPublicKey, counter } = verification.registrationInfo;
    const transports = (response as RegistrationResponseJSON).response?.transports || [];
    const cleanDeviceName =
      typeof deviceName === 'string' && deviceName.trim()
        ? deviceName.trim().slice(0, 60)
        : 'Linked Device';

    await c.env.DB.prepare(
      `INSERT INTO authenticators (user_id, credential_id, credential_public_key, counter, transports, device_name, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, CURRENT_TIMESTAMP)`
    )
      .bind(
        link.user_id,
        credentialID,
        credentialPublicKey,
        counter,
        JSON.stringify(transports),
        cleanDeviceName
      )
      .run();

    await c.env.DB.prepare('UPDATE users SET current_challenge = NULL WHERE id = ?1')
      .bind(link.user_id)
      .run();

    const jwt = await sign(
      {
        sub: link.user_id,
        username: link.username,
        exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
        iat: Math.floor(Date.now() / 1000),
      },
      c.env.JWT_SECRET
    );

    const res = c.json({
      success: true,
      user: { id: link.user_id, username: link.username },
    });
    res.headers.set(
      'Set-Cookie',
      `jwt=${jwt}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 7}`
    );
    return res;
  });
}
