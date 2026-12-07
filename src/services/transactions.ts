import type { Env } from '../env';
import { sendTransactionResultPush } from './web-push';

export const AUTO_APPROVAL_TIMEOUT_SECONDS = 300;

interface ExpiredTransactionRow {
  id: number;
  family_number: string;
  amount: number;
  vendor_name: string | null;
}

/**
 * Atomically auto-approves any pending transactions whose 5-minute approval window has elapsed.
 * Safe to call from queue consumers, cron triggers, and read endpoints alike.
 */
export async function expireTimedOutTransactions(
  env: Env,
  transactionId?: number
): Promise<number> {
  const query = transactionId
    ? env.DB.prepare(
        `SELECT t.id, t.family_number, t.amount, u.username as vendor_name
         FROM transactions t
         LEFT JOIN users u ON t.vendor_id = u.id
         WHERE t.id = ?1
           AND t.status = 'pending'
           AND t.approval_timeout_at IS NOT NULL
           AND t.approval_timeout_at <= datetime('now')`
      ).bind(transactionId)
    : env.DB.prepare(
        `SELECT t.id, t.family_number, t.amount, u.username as vendor_name
         FROM transactions t
         LEFT JOIN users u ON t.vendor_id = u.id
         WHERE t.status = 'pending'
           AND t.approval_timeout_at IS NOT NULL
           AND t.approval_timeout_at <= datetime('now')
         LIMIT 50`
      );

  const { results } = await query.all<ExpiredTransactionRow>();
  if (!results || results.length === 0) {
    return 0;
  }

  let autoApprovedCount = 0;
  const now = new Date().toISOString();

  for (const tx of results) {
    const updateRes = await env.DB.prepare(
      `UPDATE transactions
       SET status = 'approved', approved_at = ?1, timeout_occurred = 1
       WHERE id = ?2 AND status = 'pending'`
    )
      .bind(now, tx.id)
      .run();

    if (updateRes.meta.changes && updateRes.meta.changes > 0) {
      autoApprovedCount++;

      await env.DB.prepare(
        `UPDATE notification_log
         SET responded_at = ?1, response_action = 'timeout'
         WHERE transaction_id = ?2 AND responded_at IS NULL`
      )
        .bind(now, tx.id)
        .run();

      try {
        await sendTransactionResultPush(env, {
          transactionId: tx.id,
          familyNumber: tx.family_number,
          amount: Number(tx.amount),
          action: 'timeout',
          vendorName: tx.vendor_name || undefined,
        });
      } catch (err) {
        console.error('Failed to send Web Push timeout notification:', err);
      }
    }
  }

  return autoApprovedCount;
}
