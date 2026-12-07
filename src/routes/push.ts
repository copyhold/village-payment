import { Hono } from 'hono';
import type { Env } from '../env';
import { jwtMiddleware } from '../middleware/jwt';
import { sendTestPush } from '../services/web-push';

export function registerPushRoutes(app: Hono<{ Bindings: Env }>) {
  // Public VAPID key needed by browser pushManager.subscribe()
  app.get('/api/push/vapid-public-key', (c) => {
    return c.json({
      publicKey: c.env.VAPID_PUBLIC_KEY || null,
    });
  });

  // List active push subscriptions for the current user
  app.get('/api/push/subscriptions', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { results } = await c.env.DB.prepare(
      `SELECT id, endpoint, device_name, user_agent, last_used, created_at
       FROM push_subscriptions
       WHERE user_id = ?1 AND is_active = TRUE
       ORDER BY id DESC`
    )
      .bind(user.sub)
      .all();

    return c.json({
      subscriptions: (results || []).map((row: any) => ({
        id: row.id,
        endpoint: row.endpoint,
        deviceName: row.device_name || 'Browser Device',
        lastUsed: row.last_used,
        createdAt: row.created_at,
      })),
    });
  });

  // Subscribe (or re-activate) a browser push subscription for the current user
  app.post('/api/push/subscribe', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { subscription, deviceName, userAgent } = await c.req.json();

    if (
      !subscription?.endpoint ||
      !subscription?.keys?.p256dh ||
      !subscription?.keys?.auth
    ) {
      return c.json({ error: 'Invalid push subscription payload' }, 400);
    }

    const existing = await c.env.DB.prepare(
      'SELECT id FROM push_subscriptions WHERE user_id = ?1 AND endpoint = ?2'
    )
      .bind(user.sub, subscription.endpoint)
      .first<{ id: number }>();

    if (existing) {
      await c.env.DB.prepare(
        `UPDATE push_subscriptions
         SET p256dh_key = ?1, auth_key = ?2, is_active = TRUE,
             device_name = COALESCE(?3, device_name),
             user_agent = COALESCE(?4, user_agent),
             last_used = CURRENT_TIMESTAMP
         WHERE id = ?5`
      )
        .bind(
          subscription.keys.p256dh,
          subscription.keys.auth,
          deviceName || null,
          userAgent || null,
          existing.id
        )
        .run();

      return c.json({ success: true, subscriptionId: existing.id });
    }

    const result = await c.env.DB.prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key, device_name, user_agent, is_active)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, TRUE)`
    )
      .bind(
        user.sub,
        subscription.endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        deviceName || 'Browser Device',
        userAgent || null
      )
      .run();

    return c.json({
      success: true,
      subscriptionId: result.meta.last_row_id,
    });
  });

  // Deactivate a push subscription belonging to the current user
  app.delete('/api/push/subscriptions/:id', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'Invalid subscription ID' }, 400);
    }

    const res = await c.env.DB.prepare(
      'UPDATE push_subscriptions SET is_active = FALSE WHERE id = ?1 AND user_id = ?2'
    )
      .bind(id, user.sub)
      .run();

    if (!res.meta.changes) {
      return c.json({ error: 'Subscription not found' }, 404);
    }

    return c.json({ success: true });
  });

  // Send a test Web Push notification to all active devices of the current user
  app.post('/api/push/test', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const result = await sendTestPush(c.env, user.sub);

    if (result.error) {
      return c.json({ error: result.error }, result.total === 0 ? 404 : 500);
    }

    if (result.sent === 0) {
      return c.json(
        { error: 'Push delivery failed for all devices. Try re-enabling notifications.' },
        502
      );
    }

    return c.json({
      success: true,
      sent: result.sent,
      total: result.total,
      message: `Test notification sent to ${result.sent}/${result.total} device(s).`,
    });
  });
}
