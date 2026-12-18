// XLM-Kurs ueber den SKM-Server (services/xlmPrice.js): gemeinsame Faelle test/assets/xlm-price.json (Pendant
// test/xlmPrice.test.php) und Verhalten des Dienstes mit nachgebildetem fetch: lazy Abruf, Cache-Zeiten, Backoff je
// Quelle, Monatsbudget, Stand bei Fehlern, kein Durchreichen fremder Felder, Key nur an CoinGecko.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const cases = require('./assets/xlm-price.json');
const xp = require('../services/xlmPrice.js');

test('Konstanten wie in der Fixture', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(xp.FIXTURE_CONSTANTS)), cases.constants);
});

for (const c of cases.coinbaseRates) {
  test(`Coinbase: ${c.name}`, () => assert.deepEqual(xp.parseCoinbaseRates(c.input, c.coin), c.expect));
}
for (const c of cases.coingeckoChange) {
  test(`CoinGecko Veraenderung: ${c.name}`, () => assert.deepEqual(xp.parseCoingeckoChange(c.input), c.expect));
}
for (const c of cases.marketChart) {
  test(`Verlauf: ${c.name}`, () => {
    if (c.error) assert.throws(() => xp.parseMarketChart(c.input, c.now, c.spanMs), { message: c.error });
    else assert.deepEqual(xp.parseMarketChart(c.input, c.now, c.spanMs), c.expect);
  });
}
for (const c of cases.budget) {
  test(`Budget: ${c.name}`, () => assert.equal(xp.budgetAllows(c.state, c.kind, c.now), c.expect));
}
for (const c of cases.budgetSpend) {
  test(`Budget zaehlen: ${c.name}`, () => assert.deepEqual(xp.budgetSpend(c.state, c.kind, c.now), c.expect));
}
for (const c of cases.backoff) {
  test(`Backoff nach ${c.failCount} Fehlern`, () => assert.equal(xp.backoffMs(c.failCount), c.expectMs));
}
for (const c of cases.requests) {
  test(`Abfrage: ${c.name}`, () => assert.deepEqual(xp.parseHistoryQuery(c.query), c.expect));
}
for (const c of cases.budgetNormalize) {
  test(`Budget festhalten: ${c.name}`, () => assert.deepEqual(xp.budgetNormalize(c.state, c.now), c.expect));
}
for (const c of cases.rawQueries) {
  test(`Rohe Query: ${c.name}`, () => assert.equal(xp.rawQueryValid(c.raw, c.kind), c.expect));
}
for (const c of cases.priceRequests) {
  test(`Abfrage: ${c.name}`, () => assert.equal(xp.priceQueryValid(c.query), c.expect));
}

// --- Dienst mit nachgebildetem fetch ---

const COINBASE = {
  XLM: { data: { currency: 'XLM', rates: { USD: '0.114245', EUR: '0.106891', CHF: '0.0993', GBP: '0.0893', RUB: '9.5' } } },
  XRP: { data: { currency: 'XRP', rates: { USD: '2.1', EUR: '1.95', CHF: '1.8', GBP: '1.6', RUB: '170' } } },
};
const GECKO_CHANGE = { stellar: { eur_24h_change: -3.5, usd_24h_change: -3.1, secret: 'x' }, ripple: { eur_24h_change: 1 } };

function ok(json) {
  return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify(json) };
}

function setup({ apiKey = 'CG-test', handler } = {}) {
  let now = Date.UTC(2026, 11, 18, 14, 0, 0);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, redirect: init.redirect });
    if (handler) return handler(url, init);
    if (url.startsWith('https://api.coinbase.com/')) return ok(COINBASE[new URL(url).searchParams.get('currency')]);
    if (url.includes('/simple/price')) return ok(GECKO_CHANGE);
    if (url.includes('/market_chart')) return ok({ prices: [[now - 3600000, 0.1], [now - 60000, 0.11]] });
    throw new Error(`unerwartet ${url}`);
  };
  const logs = [];
  const service = xp.createXlmPriceService({ apiKey, fetchImpl, now: () => now, log: (...args) => logs.push(args) });
  return { service, calls, logs, advance: (ms) => { now += ms; }, now: () => now };
}

test('Kurs: erster Aufruf holt Coinbase (XLM, XRP) und CoinGecko, Antwort nur mit gelesenen Feldern', async () => {
  const { service, calls, now } = setup();
  const r = await service.getPrice();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rates.xlm, { at: now(), values: { usd: 0.114245, eur: 0.106891, chf: 0.0993, gbp: 0.0893, rub: 9.5 } });
  assert.equal(r.body.rates.xrp.values.rub, 170);
  assert.deepEqual(r.body.change.values, { xlm: { eur: -3.5, usd: -3.1 }, xrp: { eur: 1 } });
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.redirect === 'error'));
});

test('Kurs: Demo-Key geht nur an CoinGecko, nie an Coinbase; ohne Key kein Header', async () => {
  const a = setup();
  await a.service.getPrice();
  for (const c of a.calls) {
    const isGecko = c.url.startsWith('https://api.coingecko.com/');
    assert.equal(c.headers['x-cg-demo-api-key'], isGecko ? 'CG-test' : undefined, c.url);
  }
  // Gegenprobe ohne Key
  const b = setup({ apiKey: '' });
  await b.service.getPrice();
  assert.ok(b.calls.every((c) => !('x-cg-demo-api-key' in c.headers)));
});

test('Kurs: innerhalb von 60 s aus dem Cache, danach neu; Veraenderung erst nach 10 min', async () => {
  const { service, calls, advance } = setup();
  await service.getPrice();
  advance(59 * 1000);
  await service.getPrice();
  assert.equal(calls.length, 3);
  advance(1000); // 60 s
  await service.getPrice();
  assert.equal(calls.filter((c) => c.url.includes('coinbase')).length, 4);
  assert.equal(calls.filter((c) => c.url.includes('simple/price')).length, 1);
  advance(10 * 60 * 1000);
  await service.getPrice();
  assert.equal(calls.filter((c) => c.url.includes('simple/price')).length, 2);
});

test('Kurs: Fehler bei Coinbase liefert den letzten Stand mit seiner Zeit und sperrt 2 min', async () => {
  let fail = false;
  const t = setup({
    handler: async (url) => {
      if (url.includes('coinbase')) return fail ? { ok: false, status: 429, headers: new Map(), text: async () => '' } : ok(COINBASE[new URL(url).searchParams.get('currency')]);
      return ok(GECKO_CHANGE);
    },
  });
  const first = await t.service.getPrice();
  const at = first.body.rates.xlm.at;
  fail = true;
  t.advance(61 * 1000);
  const second = await t.service.getPrice();
  assert.equal(second.status, 200);
  assert.equal(second.body.rates.xlm.at, at);
  const before = t.calls.length;
  t.advance(60 * 1000); // noch im Backoff (2 min)
  await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('coinbase')).length, t.calls.slice(0, before).filter((c) => c.url.includes('coinbase')).length);
  fail = false;
  t.advance(61 * 1000); // Backoff vorbei
  const third = await t.service.getPrice();
  assert.ok(third.body.rates.xlm.at > at);
});

test('Kurs: ohne jeden Stand 503 mit Retry-After; unlesbare Antwort zaehlt als Fehler', async () => {
  const t = setup({ handler: async (url) => (url.includes('coinbase') ? ok({ data: { currency: 'XLM', rates: { USD: '1e5' } } }) : ok(GECKO_CHANGE)) });
  const r = await t.service.getPrice();
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'price_unavailable');
  assert.equal(r.retryAfter, 120);
});

test('Kurs: ein Stand aelter als 24 h wird nicht mehr ausgeliefert', async () => {
  let fail = false;
  const t = setup({ handler: async (url) => (fail ? Promise.reject(new Error('net')) : (url.includes('coinbase') ? ok(COINBASE[new URL(url).searchParams.get('currency')]) : ok(GECKO_CHANGE))) });
  await t.service.getPrice();
  fail = true;
  t.advance(24 * 60 * 60 * 1000 - 1000);
  assert.equal((await t.service.getPrice()).status, 200);
  t.advance(2000);
  assert.equal((await t.service.getPrice()).status, 503);
});

test('Gescheiterte Abrufe stehen im Log mit Quelle und Grund, erfolgreiche nicht', async () => {
  const t = setup({ handler: async (url) => (url.includes('currency=XRP') ? { ok: false, status: 429, headers: new Map(), text: async () => '' } : (url.includes('coinbase') ? ok(COINBASE.XLM) : ok(GECKO_CHANGE))) });
  await t.service.getPrice();
  assert.deepEqual(t.logs, [['xlmPrice.fetch.failed', 'coinbase', 'xrp', 'http 429']]);
});

test('Kurs: Fehler nur bei XRP sperrt XLM nicht', async () => {
  const t = setup({ handler: async (url) => (url.includes('currency=XRP') ? Promise.reject(new Error('net')) : (url.includes('coinbase') ? ok(COINBASE.XLM) : ok(GECKO_CHANGE))) });
  const r = await t.service.getPrice();
  assert.equal(r.status, 200);
  assert.equal(r.body.rates.xrp, undefined);
  t.advance(61 * 1000);
  await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('currency=XLM')).length, 2);
});

test('Kurs: gleichzeitige Anfragen loesen nur einen Abruf aus', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const t = setup({ handler: async (url) => { await gate; return url.includes('coinbase') ? ok(COINBASE[new URL(url).searchParams.get('currency')]) : ok(GECKO_CHANGE); } });
  const first = t.service.getPrice();
  const second = await t.service.getPrice(); // laeuft schon, kein Stand: 503 sofort
  assert.equal(second.status, 503);
  release();
  assert.equal((await first).status, 200);
  assert.equal(t.calls.length, 3);
});

test('Budget je Art (Review XP-1): erschoepfter Verlauf sperrt die Veraenderung nicht, erschoepfte Veraenderung den Verlauf nicht', async () => {
  const t = setup();
  t.service._state.budget = { month: '2026-12', change: 0, history: 4400 };
  const h = await t.service.getHistory({ currency: 'eur', source: '24h' });
  assert.equal(h.status, 503);
  assert.equal(t.calls.filter((c) => c.url.includes('market_chart')).length, 0);
  await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('simple/price')).length, 1);
  assert.deepEqual(t.service._state.budget, { month: '2026-12', change: 1, history: 4400 });
  // Gegenprobe: Veraenderung erschoepft, letzter Stand bleibt, Verlauf geht
  t.service._state.budget = { month: '2026-12', change: 4600, history: 0 };
  t.advance(11 * 60 * 1000);
  const r = await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('simple/price')).length, 1);
  assert.equal(r.body.change.at, Date.UTC(2026, 11, 18, 14, 0, 0));
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 200);
  assert.deepEqual(t.service._state.budget, { month: '2026-12', change: 4600, history: 1 });
  // neuer Monat
  t.advance(14 * 24 * 60 * 60 * 1000);
  await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('simple/price')).length, 2);
  assert.deepEqual(t.service._state.budget, { month: '2027-01', change: 1, history: 0 });
});

test('Budget je Art: Monat mit Last auf alle 15 Verlaufsquellen alle 30 min, Veraenderung bleibt bis Monatsende frisch', async () => {
  const t = setup();
  t.advance(Date.UTC(2027, 0, 1) - t.now());
  const end = Date.UTC(2027, 1, 1);
  let lastChange = 0;
  const combos = [];
  for (const currency of ['usd', 'eur', 'chf', 'gbp', 'rub']) for (const source of ['24h', '7d', 'daily']) combos.push({ currency, source });
  let minute = 0;
  while (t.now() < end - 60 * 1000) {
    const r = await t.service.getPrice();
    if (r.body.change) lastChange = Math.max(lastChange, r.body.change.at);
    if (minute % 30 === 0) for (const q of combos) await t.service.getHistory(q);
    t.advance(60 * 1000);
    minute += 1;
  }
  assert.ok(end - lastChange <= 11 * 60 * 1000, `Veraenderung zuletzt ${new Date(lastChange).toISOString()}`);
  assert.ok(t.service._state.budget.change <= 4600 && t.service._state.budget.history <= 4400);
});

test('Verlauf: feste URL je Quelle, Cache je Quelle, 400 bei fremder Abfrage ohne Abruf', async () => {
  const t = setup();
  const r = await t.service.getHistory({ currency: 'chf', source: 'daily' });
  assert.equal(r.status, 200);
  assert.equal(r.body.prices.length, 2);
  assert.equal(t.calls[0].url, 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=chf&days=365&interval=daily');
  t.advance(5 * 60 * 60 * 1000);
  await t.service.getHistory({ currency: 'chf', source: 'daily' });
  assert.equal(t.calls.length, 1);
  await t.service.getHistory({ currency: 'chf', source: '24h' });
  assert.equal(t.calls[1].url, 'https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=chf&days=1');
  const bad = await t.service.getHistory({ currency: 'jpy', source: '24h' });
  assert.equal(bad.status, 400);
  assert.equal(t.calls.length, 2);
});

test('Verlauf: Fehler sperrt CoinGecko fuer Veraenderung und Verlauf gemeinsam', async () => {
  const t = setup({ handler: async (url) => (url.includes('market_chart') ? { ok: false, status: 429, headers: new Map(), text: async () => '' } : (url.includes('coinbase') ? ok(COINBASE[new URL(url).searchParams.get('currency')]) : ok(GECKO_CHANGE))) });
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '7d' })).status, 503);
  await t.service.getPrice();
  assert.equal(t.calls.filter((c) => c.url.includes('simple/price')).length, 0);
});

test('fetchJsonLimited: zu grosse Antwort wird abgebrochen', async () => {
  const big = 'x'.repeat(xp.FIXTURE_CONSTANTS.maxResponseBytes + 1);
  await assert.rejects(
    xp.fetchJsonLimited('https://api.coinbase.com/v2/exchange-rates?currency=XLM', { fetchImpl: async () => ({ ok: true, status: 200, headers: new Map(), text: async () => big }) }),
    { message: 'too_large' },
  );
});

test('Router: Cache-Control 30 s bei Erfolg, no-store und Retry-After bei 503, kein Limit je IP', async () => {
  const t = setup();
  const app = express();
  app.use('/api/price', xp.createPriceRouter(express, t.service));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/price`;
  try {
    const r = await fetch(`${base}/xlm`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=30');
    const etag = r.headers.get('etag');
    assert.ok(etag);
    // Revalidierung wie durch den HTTP-Cache des Browsers (fetch() mit eigenem If-None-Match schickt no-cache mit)
    const again = await new Promise((resolve, reject) => {
      http.get(`${base}/xlm`, { headers: { 'If-None-Match': etag } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(again, 304);
    const bad = await fetch(`${base}/xlm/history?currency=eur&source=30d`);
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('cache-control'), 'no-store');
    for (let i = 0; i < 150; i += 1) assert.equal((await fetch(`${base}/xlm`)).status, 200);
  } finally {
    server.close();
  }
});

// --- ChatGPT-Review XC (18.12.2026) ---

test('XC-9: Stand je Coin beim Lesen, nicht am Ende des langsameren Abrufs', async () => {
  let t;
  t = setup({ handler: async (url) => {
    const cur = new URL(url).searchParams.get('currency');
    if (cur === 'XRP') {
      await new Promise((r) => setTimeout(r, 5));
      t.advance(10000);
      return { ok: false, status: 500, headers: new Map(), text: async () => '' };
    }
    if (cur === 'XLM') return ok(COINBASE.XLM);
    return ok(GECKO_CHANGE);
  } });
  const start = t.now();
  const r = await t.service.getPrice();
  assert.equal(r.status, 200);
  assert.equal(r.body.rates.xlm.at, start);
  assert.equal(t.now(), start + 10000);
});

test('XC-10: ein aelterer laufender Erfolg hebt den neueren CoinGecko-Backoff nicht auf', async () => {
  let releaseUsd;
  const t = setup({ handler: (url) => {
    if (url.includes('vs_currency=usd')) return new Promise((resolve) => { releaseUsd = () => resolve(ok({ prices: [[1797600000000, 0.1]] })); });
    if (url.includes('vs_currency=eur')) return Promise.resolve({ ok: false, status: 429, headers: new Map(), text: async () => '' });
    return Promise.resolve(ok(GECKO_CHANGE));
  } });
  const slow = t.service.getHistory({ currency: 'usd', source: '7d' });
  await new Promise((r) => setImmediate(r));
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 503);
  const retryAt = t.service._state.backoff.coingecko.retryAt;
  assert.ok(retryAt > t.now());
  releaseUsd();
  assert.equal((await slow).status, 200);
  assert.equal(t.service._state.backoff.coingecko.failCount, 1);
  assert.equal(t.service._state.backoff.coingecko.retryAt, retryAt);
});

test('XC-10 Gegenprobe: ein spaeter begonnener Erfolg hebt den Backoff auf', async () => {
  let fail = true;
  const t = setup({ handler: async (url) => {
    if (url.includes('market_chart')) return fail ? { ok: false, status: 429, headers: new Map(), text: async () => '' } : ok({ prices: [[1797600000000, 0.1]] });
    return ok(GECKO_CHANGE);
  } });
  await t.service.getHistory({ currency: 'eur', source: '24h' });
  assert.equal(t.service._state.backoff.coingecko.failCount, 1);
  fail = false;
  t.advance(3 * 60 * 1000);
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 200);
  assert.equal(t.service._state.backoff.coingecko.failCount, 0);
  assert.equal(t.service._state.backoff.coingecko.retryAt, 0);
});

test('XC-13: unklarer Budgetzustand pausiert CoinGecko, Erststart nicht', async () => {
  const t = setup();
  assert.equal(t.service._state.budget, null);
  t.service._state.budget = { month: '2026-12', count: 9000 };
  await t.service.getPrice();
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 503);
  assert.equal(t.calls.filter((c) => c.url.includes('coingecko')).length, 0);
  // Gegenprobe: ohne Zustand wird gefragt
  const fresh = setup();
  await fresh.service.getPrice();
  assert.equal(fresh.calls.filter((c) => c.url.includes('simple/price')).length, 1);
  assert.deepEqual(fresh.service._state.budget, { month: '2026-12', change: 1, history: 0 });
});

const KB512 = xp.FIXTURE_CONSTANTS.maxResponseBytes;
const jsonOfLength = (n) => Buffer.from(`"${'a'.repeat(n - 2)}"`);
function streamResponse(buf, chunk = 65536) {
  let i = 0;
  return new Response(new ReadableStream({
    pull(controller) {
      if (i >= buf.length) { controller.close(); return; }
      controller.enqueue(new Uint8Array(buf.subarray(i, i + chunk)));
      i += chunk;
    },
  }), { status: 200 });
}

test('XC-19: echte Antwort als Stream ohne Groessenangabe, genau 512 KB ja, ein Byte mehr nein', async () => {
  const url = 'https://api.coinbase.com/v2/exchange-rates?currency=XLM';
  const okBuf = jsonOfLength(KB512);
  assert.equal(okBuf.length, KB512);
  const r = await xp.fetchJsonLimited(url, { fetchImpl: async () => streamResponse(okBuf) });
  assert.equal(r.length, KB512 - 2);
  await assert.rejects(xp.fetchJsonLimited(url, { fetchImpl: async () => streamResponse(jsonOfLength(KB512 + 1)) }), { message: 'too_large' });
});

test('XC-15: ungueltiges UTF-8 ist ein Fehler, keine Ersetzung (Stream und arrayBuffer)', async () => {
  const url = 'https://api.coinbase.com/v2/exchange-rates?currency=XLM';
  const good = Buffer.from(JSON.stringify(COINBASE.XLM));
  const bad = Buffer.concat([Buffer.from('{"note":"'), Buffer.from([0xff]), Buffer.from(`","data":${JSON.stringify(COINBASE.XLM.data)}}`)]);
  await assert.rejects(xp.fetchJsonLimited(url, { fetchImpl: async () => streamResponse(bad) }), { message: 'invalid_utf8' });
  await assert.rejects(xp.fetchJsonLimited(url, { fetchImpl: async () => ({ ok: true, status: 200, headers: new Map(), arrayBuffer: async () => bad }) }), { message: 'invalid_utf8' });
  // Gegenprobe: gueltige Bytes
  assert.deepEqual(await xp.fetchJsonLimited(url, { fetchImpl: async () => streamResponse(good) }), COINBASE.XLM);
  // Dienst: unlesbare Lieferung ueberschreibt den Stand nicht
  const t = setup({ handler: async (u) => (u.includes('coinbase') ? new Response(bad, { status: 200 }) : ok(GECKO_CHANGE)) });
  assert.equal((await t.service.getPrice()).status, 503);
});

test('XC-16: Parameter am Kurs und zusaetzliche am Verlauf ergeben 400 ohne Abruf', async () => {
  const t = setup();
  assert.equal((await t.service.getPrice({ currency: 'eur' })).status, 400);
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h', other: '1' })).status, 400);
  assert.equal(t.calls.length, 0);
  assert.equal((await t.service.getPrice({})).status, 200);
});

test('XC-19: Router setzt bei 503 Retry-After und no-store, bei 400 no-store; Kurs mit Parameter 400', async () => {
  const t = setup({ handler: async () => ({ ok: false, status: 500, headers: new Map(), text: async () => '' }) });
  const app = express();
  app.use('/api/price', xp.createPriceRouter(express, t.service));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/price`;
  try {
    const r = await fetch(`${base}/xlm`);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('retry-after'), '120');
    const h = await fetch(`${base}/xlm/history?currency=eur&source=24h`);
    assert.equal(h.status, 503);
    assert.equal(h.headers.get('cache-control'), 'no-store');
    assert.match(h.headers.get('retry-after') || '', /^[0-9]+$/);
    const q = await fetch(`${base}/xlm?x=1`);
    assert.equal(q.status, 400);
    assert.equal(q.headers.get('cache-control'), 'no-store');
    const extra = await fetch(`${base}/xlm/history?currency=eur&source=24h&other=1`);
    assert.equal(extra.status, 400);
  } finally {
    server.close();
  }
});

// --- ChatGPT-Review Runde 2 (XC2) ---

test('XC2-7: unklarer Budgetzustand pausiert bis Monatsende und endet im Folgemonat', async () => {
  const t = setup();
  t.service._state.budget = 'corrupt';
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 503);
  assert.deepEqual(t.service._state.budget, { month: '2026-12', change: 4600, history: 4400 });
  assert.equal(t.logs.filter((l) => l[0] === 'xlmPrice.budget.unclear').length, 1);
  t.advance(Date.UTC(2027, 0, 1, 0, 1) - t.now());
  assert.equal((await t.service.getHistory({ currency: 'eur', source: '24h' })).status, 200);
  assert.deepEqual(t.service._state.budget, { month: '2027-01', change: 0, history: 1 });
});

test('XC2-11: Router verwirft Paare ohne Namen und doppelte Namen', async () => {
  const t = setup();
  const app = express();
  app.use('/api/price', xp.createPriceRouter(express, t.service));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/price`;
  try {
    for (const q of ['/xlm?=1', '/xlm?[]=1', '/xlm/history?currency=eur&source=7d&=1', '/xlm/history?currency=eur&currency=usd&source=7d']) {
      assert.equal((await fetch(base + q)).status, 400, q);
    }
    assert.equal(t.calls.length, 0);
    assert.equal((await fetch(`${base}/xlm/history?currency=eur&source=7d`)).status, 200);
  } finally {
    server.close();
  }
});

// --- ChatGPT-Review Runde 3 (XC3) ---

test('XC3-10: 999 leere Segmente vor gueltigen Parametern: Werte aus der rohen Query, wie PHP', async () => {
  const t = setup();
  const app = express();
  app.use('/api/price', xp.createPriceRouter(express, t.service));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/price`;
  try {
    const r = await fetch(`${base}/xlm/history?${'&'.repeat(999)}currency=eur&source=24h`);
    assert.equal(r.status, 200);
    assert.ok(t.calls.some((c) => c.url.includes('vs_currency=eur&days=1')));
    assert.equal((await fetch(`${base}/xlm/history?${'&'.repeat(999)}currency=eur&source=bad`)).status, 400);
  } finally {
    server.close();
  }
});
