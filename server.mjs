// Runs Toolchest.
//   /hooks/<key>    where monday.com sends webhook events (each Autofill rule gets its own address)
//   /app/           the dashboard: connect your account, and set up Autofill, Rollup and Repeat
// Settings:
//   PORT, HOST               where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   TOOLCHEST_PASSWORD       your dashboard password (needed when not on your own computer)
//   TOOLCHEST_PUBLIC_URL     the https address monday.com can reach this server at. Without it,
//                            Autofill checks boards every 5 minutes instead of using webhooks.
//   MONDAY_TOKEN             your monday.com API token (or paste it in the dashboard)
//   MONDAY_API_VERSION       a monday.com API version to ask for, such as 2025-04 (default: theirs)
//   TOOLCHEST_TZ             the time zone for schedules when you first start (default UTC)
//   TOOLCHEST_DATA_DIR       where your rules and history are kept (default ./data)
//   TOOLCHEST_TRUST_PROXY    set to 1 behind a proxy such as Render's
//   TOOLCHEST_SECRET         signs dashboard sign-ins (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Toolchest, dashboard } from './src/api.js';
import { Monday, httpTransport } from './src/monday.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), transport } = {}) {
  const dir = dataDir ?? env.TOOLCHEST_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  if (!store.settings.tzSet && env.TOOLCHEST_TZ) store.setSettings({ tz: env.TOOLCHEST_TZ, tzSet: true });
  const password = env.TOOLCHEST_PASSWORD || '';
  const trustProxy = env.TOOLCHEST_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const hookLimit = limiter({ max: 600, windowMs: 60e3, now });
  const makeMonday = (token) => new Monday({ transport: transport ? transport(token) : httpTransport({ token, url: env.MONDAY_API_URL || undefined, apiVersion: env.MONDAY_API_VERSION || undefined }) });
  const tc = new Toolchest({ store, makeMonday, envToken: env.MONDAY_TOKEN || '', publicUrl: env.TOOLCHEST_PUBLIC_URL || '', now, log });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readJson(req, max = 200000) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    const t = Buffer.concat(chunks).toString('utf8');
    try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  async function hooks(req, res, url) {
    const m = url.pathname.match(/^\/hooks\/([A-Za-z0-9_-]{20,64})\/?$/);
    if (!m) return send(res, 404, { error: 'There\'s nothing at that address.' });
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
    if (!hookLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many requests.' });
    const body = await readJson(req);
    const r = tc.hook(m[1], body);
    r.finished?.catch((e) => log(e));
    return send(res, 200, r.reply);
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-toolchest'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set TOOLCHEST_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-toolchest'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req);
    const r = await dashboard(tc, method, route, body);
    if (r) return send(res, r.status, { passwordSet: Boolean(password), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/hooks/')) return await hooks(req, res, url);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  let timer = null;
  server.startClock = (ms = 30e3) => {
    const tick = () => tc.tick().catch((e) => log(e));
    timer = setInterval(tick, ms);
    timer.unref?.();
    setTimeout(tick, 2000).unref?.();
  };
  server.on('close', () => { clearInterval(timer); store.flush(); });
  Object.assign(server, { store, tc, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Toolchest is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No TOOLCHEST_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.TOOLCHEST_PUBLIC_URL) console.log('  No TOOLCHEST_PUBLIC_URL set, so Autofill checks boards every 5 minutes instead of using webhooks.');
  });
  server.startClock();
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
