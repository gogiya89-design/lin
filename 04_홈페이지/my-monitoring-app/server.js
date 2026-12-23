import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createApiRouter } from './src/app.js';
import { dispatchDueBossAlarms } from './src/boss_alarms.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, 'data');

// D1-compatible wrapper backed by Node 22 built-in SQLite
function createNodeD1Adapter(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      let bound = [];
      const runner = {
        bind(...params) {
          bound = params.map((p) =>
            p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p
          );
          return runner;
        },
        async first() {
          return stmt.get(...bound) ?? null;
        },
        async all() {
          return { results: stmt.all(...bound) };
        },
        async run() {
          const info = stmt.run(...bound);
          return {
            success: true,
            meta: {
              changes: Number(info.changes ?? 0),
              last_row_id: Number(info.lastInsertRowid ?? 0),
            },
          };
        },
      };
      return runner;
    },
    async exec(sql) {
      sqliteDb.exec(sql);
    },
    async batch(runners) {
      const results = [];
      sqliteDb.exec('BEGIN');
      try {
        for (const r of runners || []) {
          results.push(await r.run());
        }
        sqliteDb.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    },
  };
}

function applySchemaIdempotently(sqliteDb, schemaSql) {
  const cleaned = schemaSql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const statements = cleaned
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    try {
      sqliteDb.exec(stmt);
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('duplicate column name')) continue;
      if (/^CREATE\s+(UNIQUE\s+)?INDEX\b/i.test(stmt) && msg.includes('no such column:')) continue;
      throw err;
    }
  }
}

let sqliteDb;
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  sqliteDb = new DatabaseSync(path.join(DATA_DIR, 'local.sqlite3'));
} catch {
  sqliteDb = new DatabaseSync(':memory:');
}

const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
applySchemaIdempotently(sqliteDb, schemaSql);

const db = createNodeD1Adapter(sqliteDb);
const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');

const app = new Hono();

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('X-Frame-Options', 'SAMEORIGIN');
});

app.use('/api/*', async (c, next) => {
  c.set('db', db);
  c.set('env', process.env);
  await next();
  c.header('X-Robots-Tag', 'noindex, nofollow, noarchive, noai, noimageai');
});

app.route('/api', createApiRouter());

app.get('/phase2.js', (c) => {
  const freshPhase2Js = fs.readFileSync(path.join(__dirname, 'public', 'phase2.js'), 'utf8');
  c.header('Content-Type', 'application/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(freshPhase2Js);
});

app.get('/boss.js', (c) => {
  const bossJs = fs.readFileSync(path.join(__dirname, 'public', 'boss.js'), 'utf8');
  c.header('Content-Type', 'application/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(bossJs);
});

app.get('/charcard.js', (c) => {
  const ccJs = fs.readFileSync(path.join(__dirname, 'public', 'charcard.js'), 'utf8');
  c.header('Content-Type', 'application/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(ccJs);
});

app.get('/sw.js', (c) => {
  const swJs = fs.readFileSync(path.join(__dirname, 'public', 'sw.js'), 'utf8');
  c.header('Content-Type', 'application/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-cache');
  return c.body(swJs);
});

app.get('/manifest.webmanifest', (c) => {
  const raw = fs.readFileSync(path.join(__dirname, 'public', 'manifest.webmanifest'), 'utf8');
  c.header('Content-Type', 'application/manifest+json; charset=utf-8');
  c.header('Cache-Control', 'no-cache');
  return c.body(raw);
});

app.get('/icon.svg', (c) => {
  const raw = fs.readFileSync(path.join(__dirname, 'public', 'icon.svg'), 'utf8');
  c.header('Content-Type', 'image/svg+xml; charset=utf-8');
  c.header('Cache-Control', 'public, max-age=86400');
  return c.body(raw);
});

for (const pngName of ['pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'apple-touch-icon.png']) {
  app.get(`/${pngName}`, (c) => {
    const raw = fs.readFileSync(path.join(__dirname, 'public', pngName));
    c.header('Content-Type', 'image/png');
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(raw);
  });
}

for (const jpgName of ['og-image.jpg', 'guide-analytics.jpg', 'guide-equip.jpg', 'guide-rankings.jpg']) {
  app.get(`/${jpgName}`, (c) => {
    const filePath = path.join(__dirname, 'public', jpgName);
    if (!fs.existsSync(filePath)) return c.text('Not Found', 404);
    const raw = fs.readFileSync(filePath);
    c.header('Content-Type', 'image/jpeg');
    c.header('X-Robots-Tag', 'noai, noimageai');
    c.header('Cache-Control', 'public, max-age=86400');
    return c.body(raw);
  });
}

for (const htmlPage of ['guide.html', 'compare.html']) {
  app.get(`/${htmlPage}`, (c) => {
    const raw = fs.readFileSync(path.join(__dirname, 'public', htmlPage), 'utf8');
    c.header('X-Robots-Tag', 'index, follow, noai, noimageai');
    c.header('TDM-Reservation', '1');
    c.header('Cache-Control', 'no-store');
    return c.html(raw);
  });
}

app.get('/robots.txt', (c) => {
  const raw = fs.readFileSync(path.join(__dirname, 'public', 'robots.txt'), 'utf8');
  c.header('Content-Type', 'text/plain; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(raw);
});

app.get('/sitemap.xml', (c) => {
  const origin = new URL(c.req.url).origin;
  const raw = [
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
  c.header('Content-Type', 'application/xml; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(raw);
});

// Any other path serves the portal SPA
app.get('*', (c) => {
  const freshIndexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  c.header('X-Robots-Tag', 'index, follow, noai, noimageai');
  c.header('TDM-Reservation', '1');
  c.header('Cache-Control', 'no-store');
  return c.html(freshIndexHtml || indexHtml);
});

serve({
  fetch: app.fetch,
  port: PORT,
  hostname: '0.0.0.0',
});

console.log(`Circus Master Private Portal running on http://0.0.0.0:${PORT}`);

// Local Node.js scheduler tick (checks every 60s; sends only if user enabled Discord/Telegram)
const _bossTick = setInterval(() => {
  dispatchDueBossAlarms(db, new Date()).catch(() => {});
}, 60_000);
if (typeof _bossTick.unref === 'function') _bossTick.unref();
