import { Hono } from 'hono';
import { verify } from 'hono/jwt';
import { getCookie } from 'hono/cookie';
import type { Env } from '../env';
import { jwtMiddleware } from '../middleware/jwt';
import {
  getNtfyBaseUrl,
  getOrCreateFamilyTopic,
  regenerateFamilyTopic,
  sendTestNotification,
  sendTransactionResultNotification,
} from '../services/ntfy';

function buildTopicInfo(baseUrl: string, topic: string) {
  const subscribeUrl = `${baseUrl}/${topic}`;
  const hostAndPath = baseUrl.replace(/^https?:\/\//, '');
  const deepLink = `ntfy://${hostAndPath}/${topic}`;
  return {
    ntfyBaseUrl: baseUrl,
    topic,
    subscribeUrl,
    deepLink,
  };
}

export function registerNotificationRoutes(app: Hono<{ Bindings: Env }>) {
  // Get (or lazily create) the family's ntfy topic & subscription links
  app.get('/api/notifications/ntfy', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userRow = await c.env.DB.prepare(
      'SELECT family_number FROM users WHERE id = ?1'
    )
      .bind(user.sub)
      .first<{ family_number: string | null }>();

    if (!userRow?.family_number) {
      return c.json({
        configured: false,
        message: 'Set your family number and surname first to enable notifications.',
      });
    }

    const topic = await getOrCreateFamilyTopic(c.env.DB, userRow.family_number);
    const baseUrl = getNtfyBaseUrl(c.env);

    return c.json({
      configured: true,
      family_number: userRow.family_number,
      ...buildTopicInfo(baseUrl, topic),
    });
  });

  // Regenerate the family's ntfy topic (rotates secret topic)
  app.post('/api/notifications/ntfy/regenerate', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userRow = await c.env.DB.prepare(
      'SELECT family_number FROM users WHERE id = ?1'
    )
      .bind(user.sub)
      .first<{ family_number: string | null }>();

    if (!userRow?.family_number) {
      return c.json({ error: 'Family number must be configured first' }, 400);
    }

    const topic = await regenerateFamilyTopic(c.env.DB, userRow.family_number);
    const baseUrl = getNtfyBaseUrl(c.env);

    return c.json({
      configured: true,
      family_number: userRow.family_number,
      ...buildTopicInfo(baseUrl, topic),
    });
  });

  // Send a test notification via ntfy
  app.post('/api/notifications/test', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userRow = await c.env.DB.prepare(
      'SELECT family_number FROM users WHERE id = ?1'
    )
      .bind(user.sub)
      .first<{ family_number: string | null }>();

    if (!userRow?.family_number) {
      return c.json({ error: 'Family number must be configured first' }, 400);
    }

    const result = await sendTestNotification(c.env, userRow.family_number);
    if (!result.ok) {
      return c.json(
        { error: `Failed to send test notification: ${result.error || 'Unknown error'}` },
        502
      );
    }

    return c.json({
      success: true,
      message: 'Test notification sent via ntfy!',
    });
  });

  // Approve or decline a pending transaction.
  // Supports BOTH:
  // 1. Scoped short-lived Bearer JWT from ntfy HTTP action button (no cookies needed)
  // 2. Logged-in parent session JWT (verifying user belongs to the transaction's family_number)
  app.post('/api/approvals/:transactionId/respond', async (c) => {
    const transactionId = Number(c.req.param('transactionId'));
    if (!Number.isInteger(transactionId) || transactionId <= 0) {
      return c.json({ error: 'Invalid transaction ID' }, 400);
    }

    const body = await c.req.json().catch(() => ({}));
    const action = body?.action;
    const reason = typeof body?.reason === 'string' ? body.reason : null;

    if (!action || !['approve', 'decline'].includes(action)) {
      return c.json({ error: 'Invalid action. Must be "approve" or "decline".' }, 400);
    }

    const token =
      c.req.header('Authorization')?.replace(/^Bearer\s+/i, '') || getCookie(c, 'jwt');
    if (!token) {
      return c.json({ error: 'Authentication required' }, 401);
    }

    let payload: any;
    try {
      payload = await verify(token, c.env.JWT_SECRET as string);
    } catch {
      return c.json({ error: 'Invalid or expired token' }, 401);
    }

    const transaction = await c.env.DB.prepare(
      `SELECT t.id, t.family_number, t.amount, t.status, t.vendor_id, u.username as vendor_name
       FROM transactions t
       LEFT JOIN users u ON t.vendor_id = u.id
       WHERE t.id = ?1`
    )
      .bind(transactionId)
      .first<{
        id: number;
        family_number: string;
        amount: number;
        status: string;
        vendor_id: string;
        vendor_name: string | null;
      }>();

    if (!transaction) {
      return c.json({ error: 'Transaction not found' }, 404);
    }

    let responderUserId: string | null = null;

    if (payload.purpose === 'tx_approval') {
      if (
        Number(payload.txId) !== transaction.id ||
        payload.family_number !== transaction.family_number
      ) {
        return c.json({ error: 'Token does not match this transaction' }, 403);
      }
      responderUserId = 'ntfy-action';
    } else if (payload.sub) {
      const userRow = await c.env.DB.prepare(
        'SELECT family_number FROM users WHERE id = ?1'
      )
        .bind(payload.sub)
        .first<{ family_number: string | null }>();

      if (!userRow?.family_number || userRow.family_number !== transaction.family_number) {
        return c.json({ error: 'Forbidden: you do not belong to this family' }, 403);
      }
      responderUserId = String(payload.sub);
    } else {
      return c.json({ error: 'Invalid token payload' }, 401);
    }

    if (transaction.status !== 'pending') {
      return c.json({
        success: true,
        already_resolved: true,
        status: transaction.status,
        message: `Transaction was already ${transaction.status}`,
      });
    }

    const now = new Date().toISOString();
    let updateResult;

    if (action === 'approve') {
      updateResult = await c.env.DB.prepare(
        `UPDATE transactions
         SET status = 'approved', approved_at = ?1, approved_by_user_id = ?2
         WHERE id = ?3 AND status = 'pending'`
      )
        .bind(now, responderUserId, transaction.id)
        .run();
    } else {
      updateResult = await c.env.DB.prepare(
        `UPDATE transactions
         SET status = 'declined', declined_at = ?1, declined_by_user_id = ?2, decline_reason = ?3
         WHERE id = ?4 AND status = 'pending'`
      )
        .bind(now, responderUserId, reason, transaction.id)
        .run();
    }

    if (!updateResult.meta.changes) {
      return c.json({
        success: true,
        already_resolved: true,
        message: 'Transaction was already handled by another device',
      });
    }

    await c.env.DB.prepare(
      `UPDATE notification_log
       SET responded_at = ?1, response_action = ?2
       WHERE transaction_id = ?3`
    )
      .bind(now, action, transaction.id)
      .run();

    // Notify all family devices subscribed to the ntfy topic
    await sendTransactionResultNotification(c.env, {
      familyNumber: transaction.family_number,
      amount: transaction.amount,
      action: action === 'approve' ? 'approved' : 'declined',
      vendorName: transaction.vendor_name || undefined,
    });

    return c.json({
      success: true,
      status: action === 'approve' ? 'approved' : 'declined',
      message: `Transaction ${action}d successfully`,
    });
  });
}
