import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { init, db } from './src/db.js';
import { match } from './src/api.js';
import { sessionUser, cookie } from './src/auth.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const PROD = process.env.NODE_ENV === 'production';
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...(PROD && { 'Strict-Transport-Security': 'max-age=31536000' }),
};

const files = new Map();
function staticFile(url) {
  if (PROD && files.has(url)) return files.get(url);
  const file = path.join(PUBLIC, url === '/' ? 'index.html' : url.startsWith('/i/') ? 'share.html' : url);
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(PUBLIC + path.sep) || !type || !fs.existsSync(file)) return null;
  const body = fs.readFileSync(file), text = !file.endsWith('.woff2');
  const f = { type, body, gz: text ? zlib.gzipSync(body) : null, etag: `"${crypto.createHash('sha1').update(body).digest('base64url')}"`, font: !text };
  if (PROD && !url.startsWith('/i/')) files.set(url, f);
  return f;
}

const readBody = (req, max) => new Promise((ok, no) => {
  const parts = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n > max) { no(Object.assign(new Error('That is too large to upload'), { status: 413 })); req.destroy(); } else parts.push(d); });
  req.on('end', () => ok(Buffer.concat(parts))); req.on('error', no);
});

async function api(req, res, url) {
  const send = (status, data) => {
    let body = Buffer.from(JSON.stringify(data));
    const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (body.length > 1400 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { body = zlib.gzipSync(body); h['Content-Encoding'] = 'gzip'; }
    res.writeHead(status, h).end(body);
  };
  try {
    const route = match(req.method, url.pathname.slice(4));
    if (!route) return send(404, { error: 'Not found' });
    // Other sites cannot send this header without our permission, so it blocks cross-site requests.
    if (req.method !== 'GET' && req.headers['x-app'] !== '1') return send(403, { error: 'Request blocked' });
    const token = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
    const user = sessionUser(token) || null;
    if (route.access !== 'public' && !user) return send(401, { error: 'Please sign in' });
    if (route.access === 'admin' && user.role !== 'admin') return send(403, { error: 'Only an admin can do this' });
    const upload = url.pathname === '/api/restore';
    const raw = req.method === 'GET' ? null : await readBody(req, upload ? 200e6 : 5e6);
    let body = {}, sent = false;
    if (raw?.length && !upload) { try { body = JSON.parse(raw); } catch { return send(400, { error: 'Bad request' }); } if (!body || typeof body !== 'object') body = {}; }
    // Azure adds the real client address as the last entry.
    const ip = (PROD && req.headers['x-forwarded-for']?.split(',').pop().trim().replace(/:\d+$/, '')) || req.socket.remoteAddress;
    const out = await route.fn({ user, token, ip, body, raw, params: route.params, query: Object.fromEntries(url.searchParams),
      setSession: (t) => res.setHeader('Set-Cookie', cookie(t, PROD)),
      file: (name, bytes) => { sent = true; res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }).end(bytes); } });
    if (!sent) send(200, out ?? { ok: true });
  } catch (e) {
    if (!e.status) console.error(req.method, url.pathname, e);
    if (!res.headersSent) send(e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server. Nothing was saved.' });
  }
}

export const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  let url; try { url = new URL(req.url, 'http://x'); } catch { return res.writeHead(400).end(); }
  if (url.pathname === '/healthz') return res.writeHead(200).end('ok');
  if (url.pathname.startsWith('/api/')) return api(req, res, url);
  const f = req.method === 'GET' || req.method === 'HEAD' ? staticFile(url.pathname) : null;
  if (!f) return res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  const h = { 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': f.font ? 'public, max-age=31536000, immutable' : 'no-cache', Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === f.etag) return res.writeHead(304, h).end();
  const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) h['Content-Encoding'] = 'gzip';
  res.writeHead(200, h).end(req.method === 'HEAD' ? undefined : gz ? f.gz : f.body);
});

await init();
const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`BillBook by murali is running at http://localhost:${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(); try { db.close(); } catch { /* closing */ } process.exit(0); });
