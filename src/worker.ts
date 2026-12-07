import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { MessageBatch, ScheduledController } from '@cloudflare/workers-types';
import type { Env } from './env';
import { registerAuthRoutes } from './routes/auth';
import { registerFamilyRoutes } from './routes/family';
import { registerVendorRoutes } from './routes/vendor';
import { registerInviteRoutes } from './routes/invite';
import { registerApprovalRoutes } from './routes/approvals';
import { registerDeviceLinkRoutes } from './routes/device-link';
import { registerPushRoutes } from './routes/push';
import { expireTimedOutTransactions } from './services/transactions';

// Define the environment bindings via imported type

const app = new Hono<{ Bindings: Env }>();

// Helper function to get the origin from request headers
export function getOrigin(c: any): string {
  const origin = c.req.header('Origin');
  const host = c.req.header('Host');
  
  if (origin) {
    return origin;
  }
  
  if (host) {
    return `https://${host}`;
  }
  
  return 'https://localhost:5173';
}

// Helper function to get the RP ID from request headers
export function getRPID(c: any): string {
  const origin = c.req.header('Origin');
  const host = c.req.header('Host');
  
  if (origin) {
    const url = new URL(origin);
    return url.hostname;
  }
  
  if (host) {
    return host.split(':')[0];
  }
  
  return 'localhost';
}

// Route for favicon.ico — serves a 16x16 red PNG
app.get('/favicon.ico', (c) => {
  // 16x16 solid red PNG
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAQAAAC1+jfqAAAAJ0lEQVR42mNgGAWjYBSMglEwCkb9j4j8D8R8j8R8j8R8j8R8j8R8j8R8AAD8xA5f3p0qAAAAAElFTkSuQmCC';
  const buffer = Uint8Array.from(atob(pngBase64), (ch) => ch.charCodeAt(0));
  return c.newResponse(buffer, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000',
    },
  });
});

// Add CORS middleware to allow the frontend to communicate with the API
app.use('/api/*', cors());
// Register modular routes
registerAuthRoutes(app);
registerFamilyRoutes(app);
registerVendorRoutes(app);
registerInviteRoutes(app);
registerApprovalRoutes(app);
registerDeviceLinkRoutes(app);
registerPushRoutes(app);

export default {
  fetch: app.fetch,

  async queue(batch: MessageBatch<{ transactionId?: number }>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const txId = message.body?.transactionId;
      try {
        await expireTimedOutTransactions(env, txId);
        message.ack();
      } catch (err) {
        console.error('Error processing auto-approval queue message:', err);
        message.retry();
      }
    }
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await expireTimedOutTransactions(env);
  },
};
