import { Hono } from 'hono';
import { cleanupExpiredData, createApiRouter } from './app.js';
import { dispatchDueBossAlarms } from './boss_alarms.js';

const worker = new Hono();

// Lightweight per-isolate rate limiter for auth endpoints (supplements Cloudflare WAF rule).
// Never applied to /api/ingest so desktop collectors are never throttled.
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_LIMITS = {
  '/api/auth/login': 12,
  '/api/auth/register': 6,
  '/api/auth/setup': 6,
};
const MAX_RATE_BUCKETS = 1000;
const authRateBuckets = new Map();

function checkAuthRateLimit(ip, path) {
  const maxReq = AUTH_RATE_LIMITS[path];
  if (!maxReq) return { limited: false };
  const now = Date.now();
  const key = `${path}:${ip}`;
  const entry = authRateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    if (authRateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = authRateBuckets.keys().next().value;
      if (oldestKey !== undefined) authRateBuckets.delete(oldestKey);
    }
    authRateBuckets.set(key, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    return { limited: false };
  }
  entry.count += 1;
  if (entry.count > maxReq) {
    return { limited: true, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { limited: false };
}

const AI_CRAWLER_AGENTS = [
  'Google-Extended',
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'Bytespider',
  'CCBot',
  'PerplexityBot',
  'Meta-ExternalAgent',
  'Meta-ExternalFetcher',
  'FacebookBot',
  'Applebot-Extended',
  'Amazonbot',
  'Diffbot',
  'cohere-ai',
  'omgili',
  'omgilibot',
  'Timpibot',
  'YouBot',
  'ImagesiftBot',
  'Scrapy',
];

function buildRobotsTxt(origin) {
  const lines = [
    '# Search engines allowed on public landing page only (/api/ blocked)',
    'User-agent: Googlebot',
    'Allow: /',
    'Disallow: /api/',
    '',
    'User-agent: Googlebot-Image',
    'Allow: /',
    'Disallow: /api/',
    '',
    'User-agent: Yeti',
    'Allow: /',
    'Disallow: /api/',
    '',
    'User-agent: Daumoa',
    'Allow: /',
    'Disallow: /api/',
    '',
    'User-agent: Bingbot',
    'Allow: /',
    'Disallow: /api/',
    '',
    '# AI training & scraping crawlers blocked',
  ];
  for (const agent of AI_CRAWLER_AGENTS) {
    lines.push(`User-agent: ${agent}`, 'Disallow: /', '');
  }
  lines.push(
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    ''
  );
  return lines.join('\n');
}

function buildSitemapXml(origin) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    '  <url>',
    `    <loc>${origin}/</loc>`,
    '    <lastmod>2026-12-23</lastmod>',
    '    <changefreq>weekly</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
    '  <url>',
    `    <loc>${origin}/guide.html</loc>`,
    '    <lastmod>2026-12-23</lastmod>',
    '    <changefreq>monthly</changefreq>',
    '    <priority>0.9</priority>',
    '  </url>',
    '  <url>',
    `    <loc>${origin}/compare.html</loc>`,
    '    <lastmod>2026-12-23</lastmod>',
    '    <changefreq>monthly</changefreq>',
    '    <priority>0.8</priority>',
    '  </url>',
    '</urlset>',
    '',
  ].join('\n');
}

function withResponseHeaders(res, extraHeaders) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

worker.get('/robots.txt', (c) => {
  const origin = new URL(c.req.url).origin;
  return new Response(buildRobotsTxt(origin), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

worker.get('/sitemap.xml', (c) => {
  const origin = new URL(c.req.url).origin;
  return new Response(buildSitemapXml(origin), {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

worker.use('/api/*', async (c, next) => {
  if (c.req.method === 'POST') {
    const pathname = new URL(c.req.url).pathname;
    if (AUTH_RATE_LIMITS[pathname]) {
      const ip =
        c.req.header('CF-Connecting-IP') ||
        c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'unknown';
      const rl = checkAuthRateLimit(ip, pathname);
      if (rl.limited) {
        return c.json(
          { error: `요청이 너무 많습니다. ${rl.retryAfterSec}초 후에 다시 시도해 주세요.` },
          429,
          {
            'Retry-After': String(rl.retryAfterSec),
            'X-Robots-Tag': 'noindex, nofollow, noarchive, noai, noimageai',
          }
        );
      }
    }
  }
  c.set('db', c.env.DB);
  c.set('env', c.env);
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive, noai, noimageai');
  c.header('X-Content-Type-Options', 'nosniff');
});

worker.route('/api', createApiRouter());

// Any route (root or subpath) serves the SPA gate via Cloudflare Static Assets
worker.all('*', async (c) => {
  const url = new URL(c.req.url);
  if (c.env.ASSETS) {
    let assetRes = await c.env.ASSETS.fetch(c.req.raw);
    if (assetRes.status === 404) {
      const indexUrl = new URL('/index.html', url.origin);
      assetRes = await c.env.ASSETS.fetch(new Request(indexUrl, c.req.raw));
    }
    const contentType = assetRes.headers.get('content-type') || '';
    const securityHeaders = {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'SAMEORIGIN',
    };
    if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') {
      securityHeaders['Cache-Control'] = 'no-cache';
    }
    if (contentType.includes('text/html')) {
      securityHeaders['X-Robots-Tag'] = 'index, follow, noai, noimageai';
      securityHeaders['TDM-Reservation'] = '1';
    } else if (contentType.startsWith('image/')) {
      securityHeaders['X-Robots-Tag'] = 'noai, noimageai';
    }
    return withResponseHeaders(assetRes, securityHeaders);
  }
  return c.text('ASSETS binding is missing in wrangler.toml', 500);
});

export default {
  fetch: worker.fetch,
  async scheduled(event, env, ctx) {
    const tasks = [dispatchDueBossAlarms(env.DB, new Date(event?.scheduledTime || Date.now()))];
    if (!event?.cron || event.cron === '0 19 * * *') {
      tasks.push(cleanupExpiredData(env.DB, true, env));
    }
    ctx.waitUntil(Promise.allSettled(tasks));
  },
};
