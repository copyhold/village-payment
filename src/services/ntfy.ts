import { sign } from 'hono/jwt';
import type { Env } from '../env';

const DEFAULT_NTFY_BASE_URL = 'https://ntfy.sh';

export function getNtfyBaseUrl(env: Env): string {
  return (env.NTFY_BASE_URL || DEFAULT_NTFY_BASE_URL).replace(/\/+$/, '');
}

function generateTopicName(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `vpcs-${hex}`;
}

export async function getOrCreateFamilyTopic(
  db: Env['DB'],
  familyNumber: string
): Promise<string> {
  const existing = await db
    .prepare('SELECT topic FROM family_ntfy_topics WHERE family_number = ?1')
    .bind(familyNumber)
    .first<{ topic: string }>();

  if (existing?.topic) {
    return existing.topic;
  }

  const topic = generateTopicName();
  await db
    .prepare(
      'INSERT INTO family_ntfy_topics (family_number, topic) VALUES (?1, ?2) ON CONFLICT(family_number) DO NOTHING'
    )
    .bind(familyNumber, topic)
    .run();

  const saved = await db
    .prepare('SELECT topic FROM family_ntfy_topics WHERE family_number = ?1')
    .bind(familyNumber)
    .first<{ topic: string }>();

  return saved?.topic || topic;
}

export async function regenerateFamilyTopic(
  db: Env['DB'],
  familyNumber: string
): Promise<string> {
  const topic = generateTopicName();
  await db
    .prepare(
      `INSERT INTO family_ntfy_topics (family_number, topic, updated_at)
       VALUES (?1, ?2, CURRENT_TIMESTAMP)
       ON CONFLICT(family_number) DO UPDATE SET topic = excluded.topic, updated_at = CURRENT_TIMESTAMP`
    )
    .bind(familyNumber, topic)
    .run();
  return topic;
}

export interface NtfyHttpAction {
  action: 'http';
  label: string;
  url: string;
  method?: 'POST' | 'PUT' | 'GET';
  headers?: Record<string, string>;
  body?: string;
  clear?: boolean;
}

export interface NtfyMessagePayload {
  topic: string;
  title: string;
  message: string;
  priority?: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  click?: string;
  actions?: NtfyHttpAction[];
}

export async function publishToNtfy(
  env: Env,
  payload: NtfyMessagePayload
): Promise<{ ok: boolean; status: number; error?: string }> {
  const baseUrl = getNtfyBaseUrl(env);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (env.NTFY_AUTH_TOKEN) {
    headers['Authorization'] = `Bearer ${env.NTFY_AUTH_TOKEN}`;
  }

  try {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      console.error('ntfy publish failed:', response.status, text);
      return { ok: false, status: response.status, error: text || `HTTP ${response.status}` };
    }

    return { ok: true, status: response.status };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    console.error('ntfy publish error:', msg);
    return { ok: false, status: 0, error: msg };
  }
}

export async function createApprovalActionToken(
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
      exp: now + 60 * 6, // 6 minutes (slightly longer than 5 min timeout)
    },
    env.JWT_SECRET
  );
}

export async function sendApprovalNotification(
  env: Env,
  origin: string,
  params: {
    transactionId: number;
    familyNumber: string;
    vendorName: string;
    amount: number;
    description?: string | null;
  }
): Promise<boolean> {
  const topic = await getOrCreateFamilyTopic(env.DB, params.familyNumber);
  const actionToken = await createApprovalActionToken(
    env,
    params.transactionId,
    params.familyNumber
  );

  const respondUrl = `${origin.replace(/\/+$/, '')}/api/approvals/${params.transactionId}/respond`;
  const descLine = params.description ? `\nNote: ${params.description}` : '';
  const message = `Vendor: ${params.vendorName}\nAmount: ₪${params.amount.toFixed(2)}${descLine}\nAuto-approves in 5 minutes if no response.`;

  const result = await publishToNtfy(env, {
    topic,
    title: `Approval needed: ₪${params.amount.toFixed(2)}`,
    message,
    priority: 5,
    tags: ['money_with_wings', 'warning'],
    click: `${origin.replace(/\/+$/, '')}/dashboard`,
    actions: [
      {
        action: 'http',
        label: 'Approve',
        url: respondUrl,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${actionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve' }),
        clear: true,
      },
      {
        action: 'http',
        label: 'Decline',
        url: respondUrl,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${actionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'decline', reason: 'Declined via notification' }),
        clear: true,
      },
    ],
  });

  const now = new Date().toISOString();
  if (result.ok) {
    await env.DB.prepare(
      `INSERT INTO notification_log (transaction_id, subscription_endpoint, sent_at, delivered_at)
       VALUES (?1, ?2, ?3, ?4)`
    )
      .bind(params.transactionId, `${getNtfyBaseUrl(env)}/${topic}`, now, now)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO notification_log (transaction_id, subscription_endpoint, sent_at, failed_at, error_message)
       VALUES (?1, ?2, ?3, ?4, ?5)`
    )
      .bind(params.transactionId, `${getNtfyBaseUrl(env)}/${topic}`, now, now, result.error || 'Failed')
      .run();
  }

  return result.ok;
}

export async function sendTransactionResultNotification(
  env: Env,
  params: {
    familyNumber: string;
    amount: number;
    action: 'approved' | 'declined' | 'timeout';
    vendorName?: string;
  }
): Promise<boolean> {
  const existing = await env.DB.prepare(
    'SELECT topic FROM family_ntfy_topics WHERE family_number = ?1'
  )
    .bind(params.familyNumber)
    .first<{ topic: string }>();

  if (!existing?.topic) {
    return false;
  }

  const vendorSuffix = params.vendorName ? ` at ${params.vendorName}` : '';
  const titleMap = {
    approved: `Approved: ₪${params.amount.toFixed(2)}`,
    declined: `Declined: ₪${params.amount.toFixed(2)}`,
    timeout: `Auto-approved (timeout): ₪${params.amount.toFixed(2)}`,
  };
  const tagMap = {
    approved: ['white_check_mark'],
    declined: ['x'],
    timeout: ['hourglass'],
  };

  const result = await publishToNtfy(env, {
    topic: existing.topic,
    title: titleMap[params.action],
    message: `Purchase of ₪${params.amount.toFixed(2)}${vendorSuffix} was ${params.action === 'timeout' ? 'auto-approved after 5 minutes' : params.action}.`,
    priority: 3,
    tags: tagMap[params.action],
  });

  return result.ok;
}

export async function sendTestNotification(
  env: Env,
  familyNumber: string
): Promise<{ ok: boolean; error?: string }> {
  const topic = await getOrCreateFamilyTopic(env.DB, familyNumber);
  return publishToNtfy(env, {
    topic,
    title: 'VPCS Test Notification',
    message: `Notifications are connected for Family #${familyNumber}!`,
    priority: 3,
    tags: ['bell'],
  });
}
