// Buendel 2, Punkt 3 (Node): Rate-Limit fuer POST /api/multisig/jobs, gleiches Budget und gleiche Antwort wie PHP
// (api/multisigJobsGuard.php, test/assets/rate-limits.json, jobCreate): 20 je 300 s und IP bzw. /64, 429
// { ok: false, error: 'too_many_requests', retryAfter } plus Header Retry-After, gezaehlt vor allen Pruefungen.
// Pendant: test/rateLimitRoutes.test.php (PHP-Route) und test/rateLimitAreas.test.php (Werte).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { createJobCreateLimiter, JOB_CREATE_RATE_LIMIT_MAX, JOB_CREATE_RATE_LIMIT_WINDOW_MS } = require('../services/rateLimit.js');
const limits = require('./assets/rate-limits.json');

const area = limits.areas.jobCreate;
const PORT = 3983;
const URL_CREATE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;

let app;
let base;
let server;
let dataDir;

test.before(async () => {
  const mini = express();
  mini.set('trust proxy', 'loopback');
  mini.post('/jobs', createJobCreateLimiter(), (req, res) => res.json({ ok: true }));
  await new Promise((resolve) => { app = mini.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${app.address().port}/jobs`;

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-job-create-limit-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [] }));
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`http://127.0.0.1:${PORT}/api/admin/check`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  app?.close();
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = async (url, { ip, body = '{}', type = 'application/json' } = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': type, ...(ip ? { 'x-forwarded-for': ip } : {}) }, body });
  return { status: r.status, retryAfterHeader: r.headers.get('retry-after'), body: await r.json().catch(() => ({})) };
};
const assertLimited = (res) => {
  assert.equal(res.status, area.status);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error, area.error);
  assert.ok(Number.isInteger(res.body.retryAfter) && res.body.retryAfter >= 1 && res.body.retryAfter <= area.windowSeconds);
  assert.equal(res.retryAfterHeader, String(res.body.retryAfter));
};

test('Budget wie in PHP: Fixture und die Konstanten in api/multisigJobsGuard.php', () => {
  assert.equal(JOB_CREATE_RATE_LIMIT_MAX, area.max);
  assert.equal(JOB_CREATE_RATE_LIMIT_WINDOW_MS, area.windowSeconds * 1000);
  const php = fs.readFileSync(path.join(__dirname, '..', 'api', 'multisigJobsGuard.php'), 'utf8');
  const max = Number(php.match(/const MULTISIG_JOB_RATE_LIMIT_MAX = (\d+);/)?.[1]);
  const window = Number(php.match(/const MULTISIG_JOB_RATE_LIMIT_WINDOW_SECONDS = (\d+);/)?.[1]);
  assert.equal(JOB_CREATE_RATE_LIMIT_MAX, max, 'Anzahl wie in PHP');
  assert.equal(JOB_CREATE_RATE_LIMIT_WINDOW_MS, window * 1000, 'Fenster wie in PHP');
});

test('nach dem Budget 429 too_many_requests mit retryAfter, andere IP eigenes Budget', async () => {
  for (let i = 0; i < area.max; i += 1) assert.equal((await post(base, { ip: '198.51.100.7' })).status, 200);
  assertLimited(await post(base, { ip: '198.51.100.7' }));
  assert.equal((await post(base, { ip: '198.51.100.8' })).status, 200);
});

test('IPv6-Adressen aus derselben /64 teilen ein Budget', async () => {
  for (let i = 0; i < area.max; i += 1) {
    assert.equal((await post(base, { ip: `2001:db8:1:2::${(i + 1).toString(16)}` })).status, 200);
  }
  assertLimited(await post(base, { ip: '2001:db8:1:2:ffff:ffff:ffff:ffff' }));
  assert.equal((await post(base, { ip: '2001:db8:1:3::1' })).status, 200, 'naechstes /64 hat eigenes Budget');
});

test('server.js: Anlegen ist begrenzt und gezaehlt wird vor der Pruefung, auch bei kaputtem Body', async () => {
  // Die ersten 20 Anfragen kommen durch den Limiter (ungueltiger Inhalt: 400 oder kaputtes JSON: 400), die 21. nicht.
  for (let i = 0; i < area.max; i += 1) {
    const res = i % 2 === 0 ? await post(URL_CREATE, { body: '{}' }) : await post(URL_CREATE, { body: '{kaputt' });
    assert.equal(res.status, 400, `Anfrage ${i + 1}`);
  }
  assertLimited(await post(URL_CREATE, { body: '{}' }));
  assertLimited(await post(URL_CREATE, { body: '{kaputt' }));
});

test('server.js: X-Forwarded-For vom Vite-Proxy (Loopback) zaehlt je Client, trust proxy loopback', async () => {
  // Das Budget der Loopback-Adresse ist erschoepft (Test davor). Ueber den Dev-Proxy kommt ein anderer Client mit
  // eigener Adresse: eigenes Budget (400 statt 429). Ohne trust proxy zaehlte alles als 127.0.0.1.
  assert.equal((await post(URL_CREATE, { ip: '198.51.100.20' })).status, 400);
  assertLimited(await post(URL_CREATE));
});

test('server.js: nur das Anlegen ist begrenzt, nicht die Routen unter /api/multisig/jobs/:id', async () => {
  // Das Anlegen ist erschoepft (Test davor). Eine Aktion auf einem Job laeuft weiter (hier 404 not_found, kein 429).
  const res = await post(`${URL_CREATE}/gibt-es-nicht/challenge`, { body: JSON.stringify({ signer: 'x' }) });
  assert.notEqual(res.status, 429);
});

test('server.js: der Limiter steht vor express.json() (zaehlt vor allen Pruefungen wie PHP)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const limiterAt = src.indexOf("app.post('/api/multisig/jobs', createJobCreateLimiter());");
  const jsonAt = src.indexOf('app.use(express.json());');
  assert.ok(limiterAt > -1 && jsonAt > -1 && limiterAt < jsonAt);
});
