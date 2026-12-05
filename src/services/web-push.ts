import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push';
import { sign } from 'hono/jwt';
import type { Env } from '../env';

export interface StoredPushSubscription {
  id: number;
  user_id: string;
  endpoint: string;
  p256dh_key: string;
  auth_key: string;
  device_name: string | null;
  last_used: string | null;
  created_at: string | null;
}

export interface WebPushPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  requireInteraction?: boolean;
  data?: Record<string, string | number | boolean | null>;
  actions?: Array<{ action: string; title: string }>;
}

function getVapidKeys(env: Env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) {
    return null;
  }
  return {
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
    subject: env.VAPID_SUBJECT,
  };
}

export async function sendWebPushToSubscription(
  env: Env,
  sub: StoredPushSubscription,
  payload: WebPushPayload,
  urgency: 'high' | 'normal' | 'low' = 'high'
): Promise<{ ok: boolean; status: number; error?: string }> {
  const vapid = getVapidKeys(env);
  if (!vapid) {
    return { ok: false, status: 0, error: 'VAPID keys not configured' };
  }

  const pushSub: PushSubscription = {
    endpoint: sub.endpoint,
    expirationTime: null,
    keys: {
      p256dh: sub.p256dh_key,
      auth: sub.auth_key,
    },
  };

  try {
    const requestInit = await buildPushPayload(
      {
        data: JSON.stringify(payload),
        options: {
          ttl: 300,
          urgency,
        },
      },
      pushSub,
      vapid
    );

    const response = await fetch(sub.endpoint, requestInit);

    if (response.ok) {
      await env.DB.prepare(
        'UPDATE push_subscriptions SET last_used = CURRENT_TIMESTAMP WHERE id = ?1'
      )
        .bind(sub.id)
        .run();
      return { ok: true, status: response.status };
    }

    // 401/403/404/410 indicate expired or revoked browser subscription
    if ([401, 403, 404, 410].includes(response.status)) {
      await env.DB.prepare(
        'UPDATE push_subscriptions SET is_active = FALSE WHERE id = ?1'
      )
        .bind(sub.id)
        .run();
    }

    const errText = await response.text().catch(() => '');
    return { ok: false, status: response.status, error: errText || `HTTP ${response.status}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    console.error('Web Push send error:', msg);
    return { ok: false, status: 0, error: msg };
  }
}

async function getFamilyActiveSubscriptions(
  db: Env['DB'],
  familyNumber: string
): Promise<StoredPushSubscription[]> {
  const { results } = await db
    .prepare(
      `SELECT ps.id, ps.user_id, ps.endpoint, ps.p256dh_key, ps.auth_key,
              ps.device_name, ps.last_used, ps.created_at
       FROM push_subscriptions ps
       JOIN users u ON ps.user_id = u.id
       WHERE u.family_number = ?1 AND ps.is_active = TRUE`
    )
    .bind(familyNumber)
    .all<StoredPushSubscription>();

  return results || [];
}

async function createApprovalActionToken(
  env: Env,
  transactionId: number,
  familyNumber: string
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    {
      purpose: 'tx_approval',
      txId: transactionId,
      family_number: familyNumber,
      iat: now,
      exp: now + 60 * 6,
    },
    env.JWT_SECRET
  );
}

export async function sendApprovalPushNotifications(
  env: Env,
  params: {
    transactionId: number;
    familyNumber: string;
    vendorName: string;
    amount: number;
    description?: string | null;
  }
): Promise<boolean> {
  const subscriptions = await getFamilyActiveSubscriptions(env.DB, params.familyNumber);
  if (subscriptions.length === 0) {
    return false;
  }

  const actionToken = await createApprovalActionToken(
    env,
    params.transactionId,
    params.familyNumber
  );

  const descSuffix = params.description ? ` — ${params.description}` : '';
  const payload: WebPushPayload = {
    title: `Approval needed: ₪${params.amount.toFixed(2)}`,
    body: `${params.vendorName}${descSuffix}. Auto-approves in 5 min.`,
    icon: '/icon-192x192.png',
    badge: '/badge-72x72.png',
    tag: `tx-approval-${params.transactionId}`,
    requireInteraction: true,
    data: {
      transactionId: params.transactionId,
      actionToken,
      url: '/dashboard',
    },
    actions: [
      { action: 'approve', title: 'Approve' },
      { action: 'decline', title: 'Decline' },
    ],
  };

  let sentCount = 0;
  const now = new Date().toISOString();

  await Promise.all(
    subscriptions.map(async (sub) => {
      const res = await sendWebPushToSubscription(env, sub, payload, 'high');
      if (res.ok) {
        sentCount++;
        await env.DB.prepare(
          `INSERT INTO notification_log (transaction_id, subscription_id, subscription_endpoint, sent_at, delivered_at)
           VALUES (?1, ?2, ?3, ?4, ?5)`
        )
          .bind(params.transactionId, sub.id, sub.endpoint, now, now)
          .run();
      } else {
        await env.DB.prepare(
          `INSERT INTO notification_log (transaction_id, subscription_id, subscription_endpoint, sent_at, failed_at, error_message)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
        )
          .bind(params.transactionId, sub.id, sub.endpoint, now, now, res.error || 'Failed')
          .run();
      }
    })
  );

  return sentCount > 0;
}

export async function sendTransactionResultPush(
  env: Env,
  params: {
    transactionId: number;
    familyNumber: string;
    amount: number;
    action: 'approved' | 'declined' | 'timeout';
    vendorName?: string;
  }
): Promise<boolean> {
  const subscriptions = await getFamilyActiveSubscriptions(env.DB, params.familyNumber);
  if (subscriptions.length === 0) {
    return false;
  }

  const vendorSuffix = params.vendorName ? ` at ${params.vendorName}` : '';
  const titleMap = {
    approved: `Approved: ₪${params.amount.toFixed(2)}`,
    declined: `Declined: ₪${params.amount.toFixed(2)}`,
    timeout: `Auto-approved (timeout): ₪${params.amount.toFixed(2)}`,
  };

  const payload: WebPushPayload = {
    title: titleMap[params.action],
    body: `Purchase of ₪${params.amount.toFixed(2)}${vendorSuffix} was ${
      params.action === 'timeout' ? 'auto-approved after 5 minutes' : params.action
    }.`,
    icon: '/icon-192x192.png',
    badge: '/badge-72x72.png',
    tag: `tx-result-${params.transactionId}`,
    data: { url: '/dashboard' },
  };

  const results = await Promise.all(
    subscriptions.map((sub) => sendWebPushToSubscription(env, sub, payload, 'normal'))
  );

  return results.some((r) => r.ok);
}

export async function sendTestPush(
  env: Env,
  userId: string
): Promise<{ sent: number; total: number; error?: string }> {
  if (!getVapidKeys(env)) {
    return { sent: 0, total: 0, error: 'Server VAPID keys are not configured' };
  }

  const { results } = await env.DB.prepare(
    `SELECT id, user_id, endpoint, p256dh_key, auth_key, device_name, last_used, created_at
     FROM push_subscriptions
     WHERE user_id = ?1 AND is_active = TRUE`
  )
    .bind(userId)
    .all<StoredPushSubscription>();

  const subs = results || [];
  if (subs.length === 0) {
    return { sent: 0, total: 0, error: 'No active push subscriptions found for your account' };
  }

  const payload: WebPushPayload = {
    title: 'VPCS Test Notification',
    body: 'Push notifications are working on this device!',
    icon: '/icon-192x192.png',
    badge: '/badge-72x72.png',
    tag: 'vpcs-test',
    data: { url: '/dashboard' },
  };

  const deliveries = await Promise.all(
    subs.map((sub) => sendWebPushToSubscription(env, sub, payload, 'high'))
  );
  const sent = deliveries.filter((d) => d.ok).length;

  return { sent, total: subs.length };
}
