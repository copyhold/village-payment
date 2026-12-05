import { Hono } from 'hono';
import type { Env } from '../env';
import { jwtMiddleware } from '../middleware/jwt';
import { expireTimedOutTransactions } from '../services/transactions';

interface UserFamilyRow {
  family_number: string | null;
  surname: string | null;
  default_limit: number | null;
  is_admin: number;
}

async function getUserFamilyContext(
  db: Env['DB'],
  userId: string
): Promise<UserFamilyRow | null> {
  return db
    .prepare('SELECT family_number, surname, default_limit, is_admin FROM users WHERE id = ?1')
    .bind(userId)
    .first<UserFamilyRow>();
}

export function registerFamilyRoutes(app: Hono<{ Bindings: Env }>) {
  // FAMILY MANAGEMENT - Update family settings
  app.put('/api/family/settings', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { family_number, surname } = await c.req.json();

    if (!family_number || !surname) {
      return c.json({ error: 'Family number and surname are required' }, 400);
    }

    const currentUser = await getUserFamilyContext(c.env.DB, user.sub);
    let makeAdmin = Boolean(currentUser?.is_admin);

    if (currentUser?.family_number !== family_number) {
      const existingUser = await c.env.DB.prepare(
        'SELECT id FROM users WHERE family_number = ?1 AND id != ?2'
      )
        .bind(family_number, user.sub)
        .first();

      if (existingUser) {
        return c.json(
          { error: 'Family number already taken by another family. Use an invite link to join.' },
          409
        );
      }

      // Founder of a brand-new family becomes admin automatically
      makeAdmin = true;
    }

    await c.env.DB.prepare(
      'UPDATE users SET family_number = ?1, surname = ?2, is_admin = ?3, updated_at = CURRENT_TIMESTAMP WHERE id = ?4'
    )
      .bind(family_number, surname, makeAdmin ? 1 : 0, user.sub)
      .run();

    return c.json({
      message: 'Family settings updated successfully',
      family_number,
      surname,
      is_admin: makeAdmin,
    });
  });

  // FAMILY MANAGEMENT - Get family settings
  app.get('/api/family/settings', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userData = await getUserFamilyContext(c.env.DB, user.sub);

    return c.json({
      family_number: userData?.family_number || null,
      surname: userData?.surname || null,
      default_limit: userData?.default_limit ?? 50.0,
      is_admin: Boolean(userData?.is_admin),
    });
  });

  // FAMILY MANAGEMENT - Update default spending limit (admin only)
  app.put('/api/family/limits', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const { default_limit } = await c.req.json();

    if (typeof default_limit !== 'number' || default_limit < 0) {
      return c.json({ error: 'Default limit must be a non-negative number' }, 400);
    }

    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    if (userData?.family_number && !userData.is_admin) {
      return c.json({ error: 'Only family admins can manage spending limits' }, 403);
    }

    if (userData?.family_number) {
      await c.env.DB.prepare(
        'UPDATE users SET default_limit = ?1, updated_at = CURRENT_TIMESTAMP WHERE family_number = ?2'
      )
        .bind(default_limit, userData.family_number)
        .run();
    } else {
      await c.env.DB.prepare(
        'UPDATE users SET default_limit = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2'
      )
        .bind(default_limit, user.sub)
        .run();
    }

    return c.json({ message: 'Spending limit updated successfully', default_limit });
  });

  // FAMILY MEMBERS - List all members in the user's family
  app.get('/api/family/members', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userData = await getUserFamilyContext(c.env.DB, user.sub);

    if (!userData?.family_number) {
      return c.json({
        family_number: null,
        currentUserId: user.sub,
        currentUserIsAdmin: Boolean(userData?.is_admin),
        members: [],
      });
    }

    const { results } = await c.env.DB.prepare(
      `SELECT id, username, is_admin, created_at
       FROM users
       WHERE family_number = ?1
       ORDER BY is_admin DESC, username ASC`
    )
      .bind(userData.family_number)
      .all();

    const members = (results || []).map((row: any) => ({
      id: row.id,
      username: row.username,
      is_admin: Boolean(row.is_admin),
      created_at: row.created_at || null,
    }));

    return c.json({
      family_number: userData.family_number,
      currentUserId: user.sub,
      currentUserIsAdmin: Boolean(userData.is_admin),
      members,
    });
  });

  // FAMILY MEMBERS - Grant or revoke admin permission (admin only)
  app.put('/api/family/members/:memberId/admin', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const memberId = c.req.param('memberId');
    const { is_admin } = await c.req.json();

    if (typeof is_admin !== 'boolean') {
      return c.json({ error: 'is_admin boolean is required' }, 400);
    }

    const caller = await getUserFamilyContext(c.env.DB, user.sub);
    if (!caller?.family_number || !caller.is_admin) {
      return c.json({ error: 'Only family admins can update member permissions' }, 403);
    }

    const target = await c.env.DB.prepare(
      'SELECT id, family_number, is_admin FROM users WHERE id = ?1'
    )
      .bind(memberId)
      .first<{ id: string; family_number: string | null; is_admin: number }>();

    if (!target || target.family_number !== caller.family_number) {
      return c.json({ error: 'Family member not found' }, 404);
    }

    // Prevent removing the last admin in the family
    if (!is_admin && target.is_admin) {
      const adminCount = await c.env.DB.prepare(
        'SELECT COUNT(*) as count FROM users WHERE family_number = ?1 AND is_admin = 1'
      )
        .bind(caller.family_number)
        .first<{ count: number }>();

      if (!adminCount || adminCount.count <= 1) {
        return c.json({ error: 'A family must have at least one admin' }, 400);
      }
    }

    await c.env.DB.prepare(
      'UPDATE users SET is_admin = ?1, updated_at = CURRENT_TIMESTAMP WHERE id = ?2'
    )
      .bind(is_admin ? 1 : 0, memberId)
      .run();

    return c.json({ success: true, member_id: memberId, is_admin });
  });

  // FAMILY DASHBOARD - Pending approval requests
  app.get('/api/family/pending', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    const familyNumber = userData?.family_number || null;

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
    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    const familyNumber = userData?.family_number || null;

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
    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    const familyNumber = userData?.family_number || null;

    if (!familyNumber) {
      return c.json({
        family_number: null,
        is_admin: Boolean(userData?.is_admin),
        limits: [],
        vendors: [],
      });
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
      `SELECT DISTINCT u.id, u.username
       FROM users u
       WHERE u.id IN (
         SELECT DISTINCT vendor_id FROM transactions WHERE family_number = ?1
         UNION
         SELECT DISTINCT vendor_id FROM vendor_limits WHERE family_number = ?1
       )
       ORDER BY u.username ASC`
    )
      .bind(familyNumber)
      .all();

    return c.json({
      family_number: familyNumber,
      is_admin: Boolean(userData?.is_admin),
      limits: limits || [],
      vendors: vendors || [],
    });
  });

  // FAMILY DASHBOARD - Upsert a vendor-specific limit (admin only)
  app.put('/api/family/vendor-limits', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    const familyNumber = userData?.family_number || null;

    if (!familyNumber) {
      return c.json({ error: 'Configure your family number first' }, 400);
    }

    if (!userData?.is_admin) {
      return c.json({ error: 'Only family admins can manage spending limits' }, 403);
    }

    const { vendor_id, limit_amount } = await c.req.json();
    if (!vendor_id || typeof limit_amount !== 'number' || limit_amount < 0) {
      return c.json({ error: 'Valid vendor_id and non-negative limit_amount are required' }, 400);
    }

    const knownVendor = await c.env.DB.prepare(
      `SELECT 1 FROM transactions WHERE family_number = ?1 AND vendor_id = ?2
       UNION
       SELECT 1 FROM vendor_limits WHERE family_number = ?1 AND vendor_id = ?2
       LIMIT 1`
    )
      .bind(familyNumber, vendor_id)
      .first();

    if (!knownVendor) {
      return c.json({ error: 'You can only set limits for vendors your family has purchased from' }, 403);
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

  // FAMILY DASHBOARD - Delete a vendor-specific limit (admin only)
  app.delete('/api/family/vendor-limits/:vendorId', jwtMiddleware, async (c) => {
    const user = c.get('jwtPayload');
    const userData = await getUserFamilyContext(c.env.DB, user.sub);
    const familyNumber = userData?.family_number || null;

    if (!familyNumber) {
      return c.json({ error: 'Configure your family number first' }, 400);
    }

    if (!userData?.is_admin) {
      return c.json({ error: 'Only family admins can manage spending limits' }, 403);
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
