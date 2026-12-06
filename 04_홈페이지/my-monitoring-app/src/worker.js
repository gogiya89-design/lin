import { Hono } from 'hono';
import { cleanupExpiredData, createApiRouter } from './app.js';

const worker = new Hono();

worker.use('/api/*', async (c, next) => {
  c.set('db', c.env.DB);
  c.set('env', c.env);
  await next();
});

worker.route('/api', createApiRouter());

// Any route (root or subpath) serves the SPA gate via Cloudflare Static Assets
worker.all('*', async (c) => {
  const url = new URL(c.req.url);
  if (c.env.ASSETS) {
    const assetRes = await c.env.ASSETS.fetch(c.req.raw);
    if (assetRes.status !== 404) {
      return assetRes;
    }
    const indexUrl = new URL('/index.html', url.origin);
    return c.env.ASSETS.fetch(new Request(indexUrl, c.req.raw));
  }
  return c.text('ASSETS binding is missing in wrangler.toml', 500);
});

export default {
  fetch: worker.fetch,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanupExpiredData(env.DB, true, env));
  },
};
