import { Hono } from 'hono';
import { verify } from 'hono/jwt';
import { getCookie } from 'hono/cookie';
import type { Env } from '../env';
import { sendTransactionResultPush } from '../services/web-push';

export function registerApprovalRoutes(app: Hono<{ Bindings: Env }>) {
  // Approve or decline a pending transaction.
  // Supports both a logged-in parent session JWT and future external action tokens.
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
      `SELECT t.id, t.family_number, t.amount, t.status, u.username as vendor_name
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
      responderUserId = 'action-token';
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

    try {
      await sendTransactionResultPush(c.env, {
        transactionId: transaction.id,
        familyNumber: transaction.family_number,
        amount: Number(transaction.amount),
        action: action === 'approve' ? 'approved' : 'declined',
        vendorName: transaction.vendor_name || undefined,
      });
    } catch (err) {
      console.error('Failed to send Web Push result notification:', err);
    }

    return c.json({
      success: true,
      status: action === 'approve' ? 'approved' : 'declined',
      message: `Transaction ${action}d successfully`,
    });
  });
}
