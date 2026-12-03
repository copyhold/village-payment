import { Hono } from 'hono';
import type { Env } from '../env';
import { jwtMiddleware } from '../middleware/jwt';
import { getOrigin } from '../worker';
import { sendApprovalNotification } from '../services/ntfy';
import {
  AUTO_APPROVAL_TIMEOUT_SECONDS,
  expireTimedOutTransactions,
} from '../services/transactions';

export function registerVendorRoutes(app: Hono<{ Bindings: Env }>) {

  // VENDOR OPERATIONS - Submit payment request
  app.post('/api/vendor/payment-request', jwtMiddleware, async (c) => {
    const vendor = c.get('jwtPayload');
    const { family_number, surname, amount, description } = await c.req.json();

    if (!family_number || !surname || !amount) {
      return c.json({ error: 'Family number, surname, and amount are required' }, 400);
    }

    if (typeof amount !== 'number' || amount <= 0) {
      return c.json({ error: 'Amount must be a positive number' }, 400);
    }

    const vendorInfo = await c.env.DB.prepare(
      'SELECT username FROM users WHERE id = ?1'
    ).bind(vendor.sub).first<{ username: string }>();

    const family = await c.env.DB.prepare(
      'SELECT id, default_limit FROM users WHERE family_number = ?1 AND surname = ?2'
    ).bind(family_number, surname).first<{ id: number; default_limit: number | null }>();

    if (!family) {
      return c.json({ error: 'Invalid family number or surname' }, 404);
    }

    const vendorLimit = await c.env.DB.prepare(
      'SELECT limit_amount FROM vendor_limits WHERE family_number = ?1 AND vendor_id = ?2'
    ).bind(family_number, vendor.sub).first<{ limit_amount: number | null }>();

    const applicableLimit = Number(vendorLimit?.limit_amount ?? family.default_limit ?? 50.0);

    const transaction = await c.env.DB.prepare(
      'INSERT INTO transactions (family_number, vendor_id, amount, description) VALUES (?1, ?2, ?3, ?4) RETURNING id'
    ).bind(family_number, vendor.sub, amount, description || null).first();

    const transactionId = (transaction as any)?.id;

    if (!transactionId) {
      return c.json({ error: 'Failed to create transaction' }, 500);
    }

    await c.env.DB.prepare(
      'INSERT OR REPLACE INTO vendor_surname_cache (vendor_id, family_number, surname, updated_at) VALUES (?1, ?2, ?3, CURRENT_TIMESTAMP)'
    ).bind(vendor.sub, family_number, surname).run();

    if (amount <= applicableLimit) {
      await c.env.DB.prepare(
        'UPDATE transactions SET status = "approved", approved_at = CURRENT_TIMESTAMP WHERE id = ?1'
      ).bind(transactionId).run();

      return c.json({
        success: true,
        transaction_id: transactionId,
        message: 'Payment approved automatically',
        requires_approval: false,
      });
    } else {
      await c.env.DB.prepare(
        `UPDATE transactions
         SET approval_requested_at = CURRENT_TIMESTAMP,
             approval_timeout_at = datetime('now', '+5 minutes')
         WHERE id = ?1`
      ).bind(transactionId).run();

      if (c.env.AUTO_APPROVAL_QUEUE) {
        try {
          await c.env.AUTO_APPROVAL_QUEUE.send(
            { transactionId },
            { delaySeconds: AUTO_APPROVAL_TIMEOUT_SECONDS }
          );
        } catch (queueErr) {
          console.error('Failed to enqueue auto-approval timer:', queueErr);
        }
      }

      let notificationSent = false;
      try {
        notificationSent = await sendApprovalNotification(c.env, getOrigin(c), {
          transactionId,
          familyNumber: family_number,
          vendorName: vendorInfo?.username || 'Unknown Vendor',
          amount,
          description,
        });
      } catch (error) {
        console.error('Failed to send ntfy notification:', error);
      }

      return c.json({
        success: true,
        transaction_id: transactionId,
        message: notificationSent
          ? 'Payment request submitted, awaiting parent approval'
          : 'Payment request submitted, awaiting parent approval (ntfy delivery failed)',
        requires_approval: true,
        approval_timeout: AUTO_APPROVAL_TIMEOUT_SECONDS,
        notification_sent: notificationSent,
      });
    }
  });

  // VENDOR OPERATIONS - Get cached surname for family number (never leak uncached surname or limit)
  app.post('/api/vendor/family-info', jwtMiddleware, async (c) => {
    const vendor = c.get('jwtPayload');
    const { family_number } = await c.req.json();

    if (!family_number) {
      return c.json({ error: 'Family number is required' }, 400);
    }

    const cached = await c.env.DB.prepare(
      'SELECT surname FROM vendor_surname_cache WHERE vendor_id = ?1 AND family_number = ?2'
    ).bind(vendor.sub, family_number).first<{ surname: string }>();

    return c.json({ surname: cached?.surname || null });
  });

  // VENDOR OPERATIONS - Get cached surname for family number
  app.get('/api/vendor/surname/:family_number', jwtMiddleware, async (c) => {
    const vendor = c.get('jwtPayload');
    const family_number = c.req.param('family_number');

    const cached = await c.env.DB.prepare(
      'SELECT surname FROM vendor_surname_cache WHERE vendor_id = ?1 AND family_number = ?2'
    ).bind(vendor.sub, family_number).first();

    return c.json({ surname: (cached as any)?.surname || null });
  });

  // VENDOR OPERATIONS - Check transaction status (resolves timeout lazily if elapsed)
  app.get('/api/vendor/transaction-status/:id', jwtMiddleware, async (c) => {
    const vendor = c.get('jwtPayload');
    const txId = Number(c.req.param('id'));

    if (!Number.isInteger(txId) || txId <= 0) {
      return c.json({ error: 'Invalid transaction ID' }, 400);
    }

    await expireTimedOutTransactions(c.env, txId);

    const tx = await c.env.DB.prepare(
      `SELECT id, family_number, amount, description, status,
              created_at, approved_at, declined_at, timeout_occurred,
              approval_timeout_at, decline_reason
       FROM transactions
       WHERE id = ?1 AND vendor_id = ?2`
    )
      .bind(txId, vendor.sub)
      .first();

    if (!tx) {
      return c.json({ error: 'Transaction not found' }, 404);
    }

    return c.json({ transaction: tx });
  });

  // VENDOR OPERATIONS - Get transaction history
  app.get('/api/vendor/history', jwtMiddleware, async (c) => {
    const vendor = c.get('jwtPayload');
    const vendorId = c.req.query('vendorId');

    if (vendorId && vendorId !== vendor.sub) {
      return c.json({ error: 'Unauthorized' }, 403);
    }

    await expireTimedOutTransactions(c.env);

    // First, get a single surname for each family_number to avoid duplicates
    const transactions = await c.env.DB.prepare(`
      WITH family_surnames AS (
        SELECT family_number, MIN(surname) as surname
        FROM users
        WHERE family_number IN (
          SELECT DISTINCT family_number 
          FROM transactions 
          WHERE vendor_id = ?1 
          AND created_at >= datetime('now', '-1 hour')
        )
        GROUP BY family_number
      )
      SELECT 
        t.id,
        t.created_at as time,
        t.family_number,
        fs.surname,
        t.amount,
        t.status,
        t.description
      FROM transactions t
      LEFT JOIN family_surnames fs ON t.family_number = fs.family_number
      WHERE t.vendor_id = ?1 
      AND t.created_at >= datetime('now', '-1 hour')
      GROUP BY t.id  -- Ensure we get unique transactions
      ORDER BY t.created_at DESC
    `).bind(vendor.sub).all();

    return c.json({ transactions: (transactions as any).results || [] });
  });
}
