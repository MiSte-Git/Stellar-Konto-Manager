// GET /api/trade/domain (services/domainListing.js) gegen die gemeinsame Fixture test/assets/domain-listing.json:
// Eingabe der Domain, Lesen der stellar.toml, Ablauf mit Stub, Fehlerklassen; Rate-Limit laut
// test/assets/rate-limits.json (domainListing) und die Route in server.js (400 ohne Abruf, 429 danach).
// Pendant: test/domainListing.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');
const { normalizeDomainInput, parseDomainListingToml, fetchDomainListing, MAX_DOMAIN_ITEMS } = require('../services/domainListing.js');
const { DOMAIN_LISTING_RATE_LIMIT_MAX, DOMAIN_LISTING_RATE_LIMIT_WINDOW_MS } = require('../services/rateLimit.js');
const fx = require('./assets/domain-listing.json');
const limits = require('./assets/rate-limits.json');

const passphrase = (net) => (net === 'testnet' ? StellarSdk.Networks.TESTNET : StellarSdk.Networks.PUBLIC);

test('Grenzen wie in der Fixture', () => {
  assert.equal(MAX_DOMAIN_ITEMS, fx.maxItems);
  assert.equal(DOMAIN_LISTING_RATE_LIMIT_MAX, fx.rateLimit.max);
  assert.equal(DOMAIN_LISTING_RATE_LIMIT_WINDOW_MS, fx.rateLimit.windowSeconds * 1000);
  assert.equal(limits.areas.domainListing.max, fx.rateLimit.max);
});

for (const [raw, expected] of fx.inputs) {
  test(`Eingabe ${JSON.stringify(raw).slice(0, 60)} -> ${expected}`, () => {
    assert.equal(normalizeDomainInput(raw), expected);
  });
}

test('Eingabe: kein Text ist ungueltig', () => {
  assert.equal(normalizeDomainInput(['circle.com']), null);
  assert.equal(normalizeDomainInput(undefined), null);
});

for (const c of fx.toml) {
  test(`TOML: ${c.name}`, () => {
    if (c.expectError) {
      assert.throws(() => parseDomainListingToml(c.text, passphrase(c.network)));
      return;
    }
    const got = parseDomainListingToml(c.text, passphrase(c.network));
    if (c.expectCount) {
      assert.equal(got.currencies.length, c.expectCount.currencies);
      assert.equal(got.truncated.currencies, c.expectCount.truncatedCurrencies);
      return;
    }
    assert.deepEqual(got, c.expect);
  });
}

// Strukturgrenzen mit Gegenprobe knapp unter der Grenze (Review HD-13)
const limitText = (c) => {
  if (c.kind === 'depth') return `[${Array(c.n).fill('a').join('.')}]\nx=1\n`;
  if (c.kind === 'nodes') return `ACCOUNTS=[${Array(c.n).fill('1').join(',')}]\n`;
  return `[t]\n${Array.from({ length: c.n }, (_, i) => `k${i}=1`).join('\n')}\n`;
};
for (const c of fx.limits) {
  test(`Grenze: ${c.name} ${c.valid ? 'gueltig' : 'ungueltig'}`, () => {
    if (c.valid) assert.doesNotThrow(() => parseDomainListingToml(limitText(c), passphrase('public')));
    else assert.throws(() => parseDomainListingToml(limitText(c), passphrase('public')), /invalidFormat/);
  });
}

test('Antwort enthaelt nie den Text der Passphrase (Review HD-1)', async () => {
  const c = fx.toml.find((x) => x.name.startsWith('HD-1'));
  const res = await fetchDomainListing({ domain: 'example.org', network: 'public', fetchText: async () => c.text });
  assert.equal(res.fileNetwork, 'unknown');
  assert.ok(!JSON.stringify(res).includes('geprueft'));
  assert.ok(!('networkPassphrase' in res));
});

test('Ablauf: HTML mit Leerraum davor ist ungueltig', async () => {
  const res = await fetchDomainListing({ domain: 'example.org', network: 'public', fetchText: async () => '  \n <html><body>x' });
  assert.equal(res.error, 'invalidFormat');
});

test('Ablauf: URL nur https unter .well-known, Netz der Anfrage, ungueltige Eingabe ohne Abruf', async () => {
  const calls = [];
  const ok = await fetchDomainListing({
    domain: 'https://Example.org/x', network: 'testnet',
    fetchText: async (url) => { calls.push(url); return fx.toml[4].text; },
  });
  assert.deepEqual(calls, ['https://example.org/.well-known/stellar.toml']);
  assert.equal(ok.status, 'loaded');
  assert.equal(ok.domain, 'example.org');
  assert.equal(ok.networkMatches, true);
  await assert.rejects(fetchDomainListing({ domain: 'localhost', network: 'public', fetchText: async () => { calls.push('x'); return ''; } }), /domainSearch.invalidInput:domainInvalid/);
  assert.equal(calls.length, 1);
});

test('Ablauf: Fehler als Klasse, keine Liste', async () => {
  const run = (fetchText) => fetchDomainListing({ domain: 'example.org', network: 'public', fetchText });
  const notFound = await run(async () => { throw new Error('HTTP 404'); });
  assert.equal(notFound.status, 'failed');
  assert.equal(notFound.error, 'notFound');
  assert.deepEqual(notFound.currencies, []);
  assert.equal((await run(async () => '<!doctype html><p>x')).error, 'invalidFormat');
  assert.equal((await run(async () => '[[CURRENCIES]\n')).error, 'invalidFormat');
  assert.equal((await run(async () => { throw new Error('ssrf.blocked:privateAddress'); })).error, 'blocked');
  const abort = new Error('x'); abort.name = 'AbortError';
  assert.equal((await run(async () => { throw abort; })).error, 'timeout');
});

test('Ablauf: Strukturgrenzen der TOML wie /facts', async () => {
  const deep = `${'[a' + '.a'.repeat(1100) + ']'}\nx=1\n`;
  const res = await fetchDomainListing({ domain: 'example.org', network: 'public', fetchText: async () => deep });
  assert.equal(res.status, 'failed');
  assert.equal(res.error, 'invalidFormat');
});

// Route und Rate-Limit in server.js
const PORT = 3977;
let server;
let dataDir;

test('Route: 400 ohne Abruf, gezaehlt wird vorher, danach 429 too_many_requests', async (t) => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-domain-listing-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [] }));
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath },
    stdio: 'ignore',
  });
  t.after(() => { server?.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  let up = false;
  for (let i = 0; i < 100 && !up; i += 1) {
    try { await fetch(`http://127.0.0.1:${PORT}/api/admin/check`); up = true; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  assert.ok(up, 'server did not start');
  const url = `http://127.0.0.1:${PORT}/api/trade/domain?domain=localhost&network=testnet`;
  const area = limits.areas.domainListing;
  // Review HD-14: mehrfaches domain= ist ungueltig (wie PHP)
  const dup = await fetch(`http://127.0.0.1:${PORT}/api/trade/domain?domain=a.com&domain=b.com`);
  assert.equal(dup.status, 400);
  assert.equal((await dup.json()).error, 'domainSearch.invalidInput:domainInvalid');
  for (let i = 0; i < area.max - 1; i += 1) {
    const r = await fetch(url);
    const body = await r.json();
    assert.equal(r.status, 400);
    assert.equal(body.error, 'domainSearch.invalidInput:domainInvalid');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  const r = await fetch(url);
  const body = await r.json();
  assert.equal(r.headers.get('cache-control'), 'no-store'); // Review HD-5
  assert.equal(r.status, area.status);
  assert.equal(body.error, area.error);
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
  assert.ok(body.retryAfter >= 1);
});
