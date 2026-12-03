export type Env = {
  DB: import('@cloudflare/workers-types').D1Database;
  RP_ID?: string;
  RP_NAME: string;
  RP_ORIGIN?: string;
  JWT_SECRET: string;
  NTFY_BASE_URL?: string;
  NTFY_AUTH_TOKEN?: string;
  FAMILIES_KV?: import('@cloudflare/workers-types').KVNamespace;
  PENDING_KV?: import('@cloudflare/workers-types').KVNamespace;
  VENDORS_KV?: import('@cloudflare/workers-types').KVNamespace;
  AUTO_APPROVAL_QUEUE?: import('@cloudflare/workers-types').Queue;
};
