import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createApiRouter } from './src/app.js';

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
const phase2Js = fs.readFileSync(path.join(__dirname, 'public', 'phase2.js'), 'utf8');
const proposalHtml = fs.readFileSync(path.join(__dirname, 'public', 'records_layout_proposal.html'), 'utf8');

const app = new Hono();

app.use('/api/*', async (c, next) => {
  c.set('db', db);
  c.set('env', process.env);
  await next();
});

app.route('/api', createApiRouter());

app.get('/phase2.js', (c) => {
  c.header('Content-Type', 'application/javascript; charset=utf-8');
  c.header('Cache-Control', 'no-store');
  return c.body(phase2Js);
});

app.get('/preview', (c) => {
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'no-store');
  return c.html(proposalHtml);
});

app.get('/records_layout_proposal.html', (c) => {
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'no-store');
  return c.html(proposalHtml);
});

// Any path serves the private login gate SPA
app.get('*', (c) => {
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'no-store');
  return c.html(indexHtml);
});

serve({
  fetch: app.fetch,
  port: PORT,
  hostname: '0.0.0.0',
});

console.log(`Circus Master Private Portal running on http://0.0.0.0:${PORT}`);
