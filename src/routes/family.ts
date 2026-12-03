import { Hono } from 'hono';
import type { Env } from '../env';
import { jwtMiddleware } from '../middleware/jwt';
import { expireTimedOutTransactions } from '../services/transactions';

async function getUserFamilyNumber(db: Env['DB'], userId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT family_number FROM users WHERE id = ?1')
    .bind(userId)
    .first<{ family_number: string | null }>();
  return row?.family_number || null;
}

export function registerFamilyRoutes(app: Hono<{ Bindings: Env }>) {
  // FAMILY MANAGEMENT - Update family settings
  app.put('/api/family/settings', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { family_number, surname } = await c.req.json();

    if (!family_number || !surname) {
      return c.json({ error: 'Family number and surname are required' }, 400);
    }

    const currentUser = await c.env.DB.prepare(
      'SELECT family_number FROM users WHERE id = ?1'
    ).bind(user.sub).first<{ family_number: string | null }>();

    if (currentUser?.family_number !== family_number) {
      const existingUser = await c.env.DB.prepare(
        'SELECT id FROM users WHERE family_number = ?1 AND id != ?2'
      ).bind(family_number, user.sub).first();

      if (existingUser) {
        return c.json({ error: 'Family number already taken by another family. Use an invite link to join.' }, 409);
      }
    }

    await c.env.DB.prepare(
      'UPDATE users SET family_number = ?1, surname = ?2, updated_at = CURRENT_TIMESTAMP WHERE id = ?3'
    ).bind(family_number, surname, user.sub).run();

    return c.json({ message: 'Family settings updated successfully', family_number, surname });
  });

  // FAMILY MANAGEMENT - Get family settings
  app.get('/api/family/settings', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');

    const userData = await c.env.DB.prepare(
      'SELECT family_number, surname, default_limit FROM users WHERE id = ?1'
    ).bind(user.sub).first();

    return c.json({
      family_number: userData?.family_number || null,
      surname: userData?.surname || null,
      default_limit: userData?.default_limit ?? 50.0,
    });
  });

  // FAMILY MANAGEMENT - Update default spending limit
  app.put('/api/family/limits', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { default_limit } = await c.req.json();

    if (typeof default_limit !== 'number' || default_limit < 0) {
      return c.json({ error: 'Default limit must be a non-negative number' }, 400);
    }

    await c.env.DB.prepare(
      'UPDATE users SET default_limit = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2'
    ).bind(default_limit, user.sub).run();

    return c.json({ message: 'Spending limit updated successfully', default_limit });
  });

  // FAMILY DASHBOARD - Pending approval requests
  app.get('/api/family/pending', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const familyNumber = await getUserFamilyNumber(c.env.DB, user.sub);

    if (!familyNumber) {
      return c.json({ family_number: null, pending: [] });
    }

    await expireTimedOutTransactions(c.env);

    const { results } = await c.env.DB.prepare(
      `SELECT t.id, t.amount, t.description, t.created_at, t.approval_timeout_at,
              t.vendor_id, COALESCE(u.username, 'Unknown Vendor') as vendor_name
       FROM transactions t
       LEFT JOIN users u ON t.vendor_id = u.id
       WHERE t.family_number = ?1 AND t.status = 'pending'
       ORDER BY t.created_at DESC`
    )
      .bind(familyNumber)
      .all();

    return c.json({
      family_number: familyNumber,
      pending: results || [],
    });
  });

  // FAMILY DASHBOARD - Transaction history and monthly summary
  app.get('/api/family/transactions', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const familyNumber = await getUserFamilyNumber(c.env.DB, user.sub);

    if (!familyNumber) {
      return c.json({
        family_number: null,
        transactions: [],
        summary: { monthlyTotal: 0, monthlyCount: 0, pendingCount: 0 },
      });
    }

    await expireTimedOutTransactions(c.env);

    const { results: transactions } = await c.env.DB.prepare(
      `SELECT t.id, t.amount, t.description, t.status, t.created_at,
              t.approved_at, t.declined_at, t.timeout_occurred, t.decline_reason,
              t.vendor_id, COALESCE(u.username, 'Unknown Vendor') as vendor_name
       FROM transactions t
       LEFT JOIN users u ON t.vendor_id = u.id
       WHERE t.family_number = ?1
       ORDER BY t.created_at DESC
       LIMIT 100`
    )
      .bind(familyNumber)
      .all();

    const summaryRow = await c.env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'approved' AND created_at >= date('now', 'start of month') THEN amount ELSE 0 END), 0) as monthly_total,
         COALESCE(SUM(CASE WHEN status = 'approved' AND created_at >= date('now', 'start of month') THEN 1 ELSE 0 END), 0) as monthly_count,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) as pending_count
       FROM transactions
       WHERE family_number = ?1`
    )
      .bind(familyNumber)
      .first<{ monthly_total: number; monthly_count: number; pending_count: number }>();

    return c.json({
      family_number: familyNumber,
      transactions: transactions || [],
      summary: {
        monthlyTotal: Number(summaryRow?.monthly_total || 0),
        monthlyCount: Number(summaryRow?.monthly_count || 0),
        pendingCount: Number(summaryRow?.pending_count || 0),
      },
    });
  });

  // FAMILY DASHBOARD - Get vendor-specific limits & available vendors
  app.get('/api/family/vendor-limits', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const familyNumber = await getUserFamilyNumber(c.env.DB, user.sub);

    if (!familyNumber) {
      return c.json({ family_number: null, limits: [], vendors: [] });
    }

    const { results: limits } = await c.env.DB.prepare(
      `SELECT vl.id, vl.vendor_id, vl.limit_amount, vl.created_at,
              COALESCE(u.username, vl.vendor_id) as vendor_name
       FROM vendor_limits vl
       LEFT JOIN users u ON vl.vendor_id = u.id
       WHERE vl.family_number = ?1
       ORDER BY vendor_name ASC`
    )
      .bind(familyNumber)
      .all();

    const { results: vendors } = await c.env.DB.prepare(
      `SELECT id, username FROM users ORDER BY username ASC`
    ).all();

    return c.json({
      family_number: familyNumber,
      limits: limits || [],
      vendors: vendors || [],
    });
  });

  // FAMILY DASHBOARD - Upsert a vendor-specific limit
  app.put('/api/family/vendor-limits', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const familyNumber = await getUserFamilyNumber(c.env.DB, user.sub);

    if (!familyNumber) {
      return c.json({ error: 'Configure your family number first' }, 400);
    }

    const { vendor_id, limit_amount } = await c.req.json();
    if (!vendor_id || typeof limit_amount !== 'number' || limit_amount < 0) {
      return c.json({ error: 'Valid vendor_id and non-negative limit_amount are required' }, 400);
    }

    const existing = await c.env.DB.prepare(
      'SELECT id FROM vendor_limits WHERE family_number = ?1 AND vendor_id = ?2'
    )
      .bind(familyNumber, vendor_id)
      .first<{ id: number }>();

    if (existing) {
      await c.env.DB.prepare(
        'UPDATE vendor_limits SET limit_amount = ?1 WHERE id = ?2'
      )
        .bind(limit_amount, existing.id)
        .run();
    } else {
      await c.env.DB.prepare(
        'INSERT INTO vendor_limits (family_number, vendor_id, limit_amount) VALUES (?1, ?2, ?3)'
      )
        .bind(familyNumber, vendor_id, limit_amount)
        .run();
    }

    return c.json({ success: true, vendor_id, limit_amount });
  });

  // FAMILY DASHBOARD - Delete a vendor-specific limit
  app.delete('/api/family/vendor-limits/:vendorId', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const familyNumber = await getUserFamilyNumber(c.env.DB, user.sub);

    if (!familyNumber) {
      return c.json({ error: 'Configure your family number first' }, 400);
    }

    const vendorId = c.req.param('vendorId');
    await c.env.DB.prepare(
      'DELETE FROM vendor_limits WHERE family_number = ?1 AND vendor_id = ?2'
    )
      .bind(familyNumber, vendorId)
      .run();

    return c.json({ success: true });
  });
}
