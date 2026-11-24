import { beforeEach, describe, expect, it } from 'vitest';
import { Asset } from '@stellar/stellar-sdk';
import fixture from './fixtures/horizon-pool-trades-xlm-usdc.json';
import { normalizeNativePool } from '../liquidityPools.js';
import {
  clearPoolStatsCache, fetchPoolTrades, isPoolStatsRateLimited, loadPoolTrades, POOL_STATS_REFRESH_MS, POOL_TRADES_PAGE_LIMIT,
  readPoolTrade, summarizePoolTrades, tradeFee,
} from '../poolStats.js';

const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const POOL_ID = 'a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088';
const ACCOUNT = 'GDPKM5P4633CMSVDTPQAS327D5UBSMHLE3STM7J6S5F3SPADB5DLXSQX';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-24T10:00:00Z');

// Reserven: 1'000'000 XLM und 128'000 USDC (A = XLM, B = USDC kanonisch)
const pool = normalizeNativePool({
  id: POOL_ID,
  fee_bp: 30,
  total_shares: '300000.0000000',
  total_trustlines: '10',
  reserves: [
    { asset: `USDC:${USDC_ISSUER}`, amount: '128000.0000000' },
    { asset: 'native', amount: '1000000.0000000' },
  ],
});

/** Pool-Trade: inSide 'A' (XLM hinein) oder 'B' (USDC hinein), Pool je nach poolSide als base oder counter. */
function trade(atMs, inSide, amountIn, { poolSide = 'counter', token, fee = 30, amountOut = '1.0000000' } = {}) {
  const xlm = { type: 'native' };
  const usdc = { type: 'credit_alphanum4', code: 'USDC', issuer: USDC_ISSUER };
  const inAsset = inSide === 'A' ? xlm : usdc;
  const outAsset = inSide === 'A' ? usdc : xlm;
  const otherSide = poolSide === 'base' ? 'counter' : 'base';
  const rec = {
    paging_token: token || `${atMs}-0`,
    ledger_close_time: new Date(atMs).toISOString(),
    trade_type: 'liquidity_pool',
    liquidity_pool_fee_bp: fee,
    [`${poolSide}_liquidity_pool_id`]: POOL_ID,
    [`${otherSide}_account`]: ACCOUNT,
    [`${otherSide}_amount`]: amountIn,
    [`${poolSide}_amount`]: amountOut,
  };
  for (const [side, asset] of [[otherSide, inAsset], [poolSide, outAsset]]) {
    rec[`${side}_asset_type`] = asset.type;
    if (asset.code) { rec[`${side}_asset_code`] = asset.code; rec[`${side}_asset_issuer`] = asset.issuer; }
  }
  return rec;
}

/** Fake-Server: pages ist eine Liste von Antworten (Array von Records oder Error), calls merkt die Abfragen. */
function fakeServer(pages, { root = { history_latest_ledger_closed_at: new Date(NOW).toISOString() } } = {}) {
  const calls = [];
  let i = 0;
  const server = {
    serverURL: { toString: () => 'https://horizon.test' },
    root: async () => { if (root instanceof Error) throw root; return root; },
    trades: () => {
      const q = {};
      const builder = {
        forLiquidityPool: (id) => { q.pool = id; return builder; },
        order: (o) => { q.order = o; return builder; },
        limit: (l) => { q.limit = l; return builder; },
        cursor: (c) => { q.cursor = c; return builder; },
        call: async () => {
          calls.push({ ...q });
          const next = pages[i++];
          if (next instanceof Error) throw next;
          return { records: next || [] };
        },
      };
      return builder;
    },
  };
  return { server, calls };
}

const fullPage = (fromMs, stepMs) => Array.from({ length: POOL_TRADES_PAGE_LIMIT }, (_, k) => trade(fromMs - k * stepMs, 'A', '10.0000000'));
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

describe('readPoolTrade', () => {
  it('liest die echten Mainnet-Trades: Pool ist Counter, das Konto gibt USDC hinein', () => {
    const [first] = fixture.records;
    const tr = readPoolTrade(first, pool);
    expect(tr).toEqual({
      at: Date.parse('2026-11-24T09:31:27Z'),
      inSide: 'B',
      amountIn: 5015752362n,
      amountOut: 39049669885n,
      feeBps: 30,
    });
    // 501,5752362 USDC * 30 / 10000 = 1,5047257 USDC (abgerundet)
    expect(tradeFee(tr)).toBe(15047257n);
    expect(fixture.records.map((r) => readPoolTrade(r, pool)?.inSide)).toEqual(['B', 'B', 'B']);
  });

  it('liest den echten Mainnet-Trade mit dem Pool als Base-Seite: das Konto gibt XLM hinein', () => {
    const tr = readPoolTrade(fixture.poolAsBase[0], pool);
    expect(tr).toEqual({
      at: Date.parse('2026-11-24T10:53:17Z'),
      inSide: 'A',
      amountIn: 11124477730n,
      amountOut: 1408123729n,
      feeBps: 30,
    });
    // 1112,4477730 XLM * 30 / 10000 = 3,3373433 XLM (abgerundet)
    expect(tradeFee(tr)).toBe(33373433n);
  });

  it('erkennt den Pool auch als Base-Seite und XLM als Eingang', () => {
    const tr = readPoolTrade(trade(NOW, 'A', '100.0000000', { poolSide: 'base' }), pool);
    expect(tr.inSide).toBe('A');
    expect(tr.amountIn).toBe(1000000000n);
  });

  it('liefert null fuer Trades, die nicht sicher zu diesem Pool gehoeren', () => {
    const ok = trade(NOW, 'A', '1.0000000');
    expect(readPoolTrade({ ...ok, trade_type: 'orderbook' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, counter_liquidity_pool_id: 'ab'.repeat(32) }, pool)).toBeNull();
    // beide Seiten derselbe Pool
    expect(readPoolTrade({ ...ok, base_liquidity_pool_id: POOL_ID }, pool)).toBeNull();
    // anderes Asset als im Pool
    expect(readPoolTrade({ ...ok, base_asset_type: 'credit_alphanum4', base_asset_code: 'EURC', base_asset_issuer: USDC_ISSUER }, pool)).toBeNull();
    // beide Seiten dasselbe Asset
    expect(readPoolTrade({ ...ok, counter_asset_type: 'native' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, base_amount: '0.0000000' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, base_amount: '-1' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, base_amount: '1e3' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, liquidity_pool_fee_bp: 'x' }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, liquidity_pool_fee_bp: 2.5 }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, liquidity_pool_fee_bp: 10001 }, pool)).toBeNull();
    expect(readPoolTrade({ ...ok, ledger_close_time: 'kaputt' }, pool)).toBeNull();
    expect(readPoolTrade(null, pool)).toBeNull();
  });
});

describe('fetchPoolTrades', () => {
  it('blaettert per cursor ueber den eigenen Server (nicht ueber next) bis aelter als 30 Tage', async () => {
    const p1 = fullPage(NOW - 1000, 60 * 60 * 1000); // 200 Stunden, endet nach gut 8 Tagen
    const p2 = fullPage(NOW - 9 * DAY, 3 * 60 * 60 * 1000); // endet nach 34 Tagen
    const { server, calls } = fakeServer([p1, p2, fullPage(NOW - 40 * DAY, 1000)]);
    const progress = [];
    const res = await fetchPoolTrades({ server, poolId: POOL_ID, now: NOW, onProgress: (p) => progress.push(p) });
    expect(res).toMatchObject({ reachedEnd: false, pages: 2, cancelled: false });
    expect(res.records).toHaveLength(400);
    expect(calls).toEqual([
      { pool: POOL_ID, order: 'desc', limit: POOL_TRADES_PAGE_LIMIT },
      { pool: POOL_ID, order: 'desc', limit: POOL_TRADES_PAGE_LIMIT, cursor: p1[199].paging_token },
    ]);
    expect(progress).toEqual([1, 2]);
  });

  it('endet mit reachedEnd erst bei einer leeren Seite (eine kurze Seite ist kein Ende) und bei 404 auf der ersten Seite', async () => {
    const shortPage = [trade(NOW - DAY, 'A', '1.0000000')];
    const short = fakeServer([shortPage, []]);
    const res = await fetchPoolTrades({ server: short.server, poolId: POOL_ID, now: NOW });
    expect(res).toMatchObject({ reachedEnd: true, pages: 2 });
    expect(res.records).toHaveLength(1);
    expect(short.calls[1].cursor).toBe(shortPage[0].paging_token);
    // gekuerzte Seite, dann ein Fehler: kein Ende, nichts verworfen
    const cut = fakeServer([shortPage, httpError(503)]);
    expect(await fetchPoolTrades({ server: cut.server, poolId: POOL_ID, now: NOW })).toMatchObject({ reachedEnd: false, interrupted: true, pages: 1 });
    const missing = fakeServer([httpError(404)]);
    expect(await fetchPoolTrades({ server: missing.server, poolId: POOL_ID, now: NOW })).toMatchObject({ records: [], reachedEnd: true });
  });

  it('stoppt an der Obergrenze ohne reachedEnd und wirft andere Fehler weiter', async () => {
    const pages = Array.from({ length: 5 }, (_, k) => fullPage(NOW - k * 1000 * 200, 1000));
    const capped = fakeServer(pages);
    const res = await fetchPoolTrades({ server: capped.server, poolId: POOL_ID, now: NOW, maxPages: 3 });
    expect(res).toMatchObject({ reachedEnd: false, pages: 3 });
    expect(capped.calls).toHaveLength(3);
    // 404 auf einer Folgeseite ist kein leerer Verlauf: abgebrochen, die erste Seite bleibt
    const later = fakeServer([fullPage(NOW, 1000), httpError(404)]);
    const cut = await fetchPoolTrades({ server: later.server, poolId: POOL_ID, now: NOW });
    expect(cut).toMatchObject({ reachedEnd: false, interrupted: true, pages: 1 });
    expect(cut.records).toHaveLength(POOL_TRADES_PAGE_LIMIT);
    expect(cut.error.response.status).toBe(404);
    // Fehler auf der ersten Seite wird geworfen
    const limited = fakeServer([httpError(429)]);
    const err = await fetchPoolTrades({ server: limited.server, poolId: POOL_ID, now: NOW }).catch((e) => e);
    expect(isPoolStatsRateLimited(err)).toBe(true);
  });

  it('zaehlt eine Seite nicht doppelt, wenn der cursor nicht weiterkommt', async () => {
    const page = fullPage(NOW, 1000);
    const { server, calls } = fakeServer([page, page, page]);
    const res = await fetchPoolTrades({ server, poolId: POOL_ID, now: NOW });
    expect(res).toMatchObject({ stuck: true, pages: 2, reachedEnd: false });
    expect(res.records).toHaveLength(2 * POOL_TRADES_PAGE_LIMIT);
    expect(calls).toHaveLength(2);
  });

  it('blaettert ohne lesbare Zeit oder cursor nicht weiter (bleibt unvollstaendig)', async () => {
    const page = fullPage(NOW, 1000);
    page[199] = { ...page[199], ledger_close_time: '' };
    const { server, calls } = fakeServer([page, fullPage(NOW, 1000)]);
    const res = await fetchPoolTrades({ server, poolId: POOL_ID, now: NOW });
    expect(res).toMatchObject({ reachedEnd: false, pages: 1, stuck: true });
    expect(calls).toHaveLength(1);
  });

  it('verwirft die naechste Antwort, wenn inzwischen abgebrochen wurde, und blaettert nicht weiter', async () => {
    let cancelled = false;
    const { server, calls } = fakeServer([fullPage(NOW, 1000), fullPage(NOW - 200000, 1000), fullPage(NOW - 400000, 1000)]);
    const res = await fetchPoolTrades({ server, poolId: POOL_ID, now: NOW, isCancelled: () => cancelled, onProgress: () => { cancelled = true; } });
    expect(res).toMatchObject({ cancelled: true, pages: 1 });
    expect(res.records).toHaveLength(POOL_TRADES_PAGE_LIMIT);
    expect(calls).toHaveLength(2);
  });
});

describe('summarizePoolTrades', () => {
  it('summiert je Zeitraum Eingaenge und Fees und rechnet aufs Jahr, wenn der Zeitraum vollstaendig ist', () => {
    const records = [
      trade(NOW - 1 * DAY, 'A', '1000.0000000'), // XLM hinein, Fee 3 XLM
      trade(NOW - 2 * DAY, 'B', '100.0000000'), // USDC hinein, Fee 0,3 USDC
      trade(NOW - 10 * DAY, 'A', '10000.0000000'), // nur in 30 Tagen, Fee 30 XLM
      trade(NOW - 31 * DAY, 'A', '5.0000000'), // aelter als 30 Tage: belegt die Abdeckung
    ];
    const [d7, d30] = summarizePoolTrades({ records, pool, now: NOW, reachedEnd: false });
    expect(d7).toMatchObject({ key: '7d', coverage: 'complete', minimum: false, tradeCount: 2, inA: 10000000000n, inB: 1000000000n, feeA: 30000000n, feeB: 3000000n, unreadable: 0, historyStartsAt: null });
    // (3/1'000'000 + 0,3/128'000) / 2
    const share7 = (3 / 1_000_000 + 0.3 / 128_000) / 2;
    expect(d7.reserveShare).toBeCloseTo(share7, 12);
    expect(d7.annualized).toBeCloseTo(share7 * 365 / 7, 10);
    expect(d30).toMatchObject({ key: '30d', coverage: 'complete', tradeCount: 3, feeA: 330000000n, feeB: 3000000n });
    expect(d30.annualized).toBeCloseTo(((33 / 1_000_000 + 0.3 / 128_000) / 2) * 365 / 30, 10);
  });

  it('ohne aeltere Trades und ohne Verlaufsende: Mindestwerte, keine Hochrechnung', () => {
    const records = [trade(NOW - 1 * DAY, 'A', '1000.0000000'), trade(NOW - 8 * DAY, 'A', '1000.0000000')];
    const [d7, d30] = summarizePoolTrades({ records, pool, now: NOW, reachedEnd: false });
    // 7 Tage ist durch den Trade vor 8 Tagen belegt
    expect(d7.coverage).toBe('complete');
    expect(d7.annualized).not.toBeNull();
    expect(d30).toMatchObject({ coverage: 'partial', minimum: true, coveredSince: NOW - 8 * DAY, tradeCount: 2, annualized: null });
    expect(d30.reserveShare).toBeGreaterThan(0);
  });

  it('reichen die Trades nicht ueber 7 Tage: genau ein Zeitraum fuer das Geladene, ohne Hochrechnung', () => {
    const records = [
      trade(NOW - 1 * 60 * 60 * 1000, 'A', '1000.0000000'),
      trade(NOW - 30 * 60 * 60 * 1000, 'B', '100.0000000'),
      trade(NOW - 60 * 60 * 60 * 1000, 'A', '10.0000000'),
    ];
    const periods = summarizePoolTrades({ records, pool, now: NOW, reachedEnd: false });
    expect(periods).toHaveLength(1);
    const [loaded] = periods;
    expect(loaded).toMatchObject({
      key: 'loaded', days: null, spanMs: 60 * 60 * 60 * 1000, coverage: 'complete', coveredSince: NOW - 60 * 60 * 60 * 1000,
      tradeCount: 3, inA: 10100000000n, inB: 1000000000n, feeA: 30300000n, feeB: 3000000n, annualized: null, historyStartsAt: null,
    });
    expect(loaded.reserveShare).toBeCloseTo((3.03 / 1_000_000 + 0.3 / 128_000) / 2, 12);
    // nur unlesbare Records: kein geladener Zeitraum, die Zeitraeume bleiben Mindestwerte
    const onlyBad = summarizePoolTrades({ records: [{ paging_token: 'x' }], pool, now: NOW, reachedEnd: false });
    expect(onlyBad.map((p) => p.key)).toEqual(['7d', '30d']);
    expect(onlyBad[0]).toMatchObject({ coverage: 'partial', annualized: null, unreadable: 1 });
  });

  it('Verlaufsende innerhalb des Zeitraums: Werte vollstaendig, mit Beginn der Daten, aber nie hochgerechnet (PV-1)', () => {
    const [d7, d30] = summarizePoolTrades({ records: [trade(NOW - 3 * DAY, 'B', '10.0000000')], pool, now: NOW, reachedEnd: true });
    expect(d7).toMatchObject({ coverage: 'complete', minimum: false, historyStartsAt: NOW - 3 * DAY, annualized: null });
    expect(d30).toMatchObject({ coverage: 'complete', minimum: false, historyStartsAt: NOW - 3 * DAY, annualized: null });
    expect(d7.reserveShare).toBeGreaterThan(0);
    // gar keine Trades und Verlauf zu Ende: 0 Trades und 0 %, aber keine Hochrechnung
    const [empty] = summarizePoolTrades({ records: [], pool, now: NOW, reachedEnd: true });
    expect(empty).toMatchObject({ coverage: 'complete', tradeCount: 0, reserveShare: 0, annualized: null, historyStartsAt: null });
  });

  it('Trades nach now zaehlen als unlesbar, und ohne Ledger-Zeit wird nicht hochgerechnet (PV-2)', () => {
    const records = [trade(NOW + 60 * 1000, 'A', '1.0000000'), trade(NOW - DAY, 'A', '1000.0000000'), trade(NOW - 31 * DAY, 'A', '1.0000000')];
    const [d7, d30] = summarizePoolTrades({ records, pool, now: NOW, reachedEnd: false });
    expect(d7).toMatchObject({ unreadable: 1, minimum: true, tradeCount: 1, annualized: null });
    expect(d30).toMatchObject({ unreadable: 1, minimum: true, annualized: null });
    const clean = [trade(NOW - DAY, 'A', '1000.0000000'), trade(NOW - 31 * DAY, 'A', '1.0000000')];
    const [withLedger] = summarizePoolTrades({ records: clean, pool, now: NOW, reachedEnd: false });
    expect(withLedger.annualized).not.toBeNull();
    const [deviceOnly] = summarizePoolTrades({ records: clean, pool, now: NOW, reachedEnd: false, projectionAllowed: false });
    expect(deviceOnly).toMatchObject({ annualized: null, minimum: false });
  });

  it('unlesbare Eintraege im Zeitraum verhindern die Hochrechnung', () => {
    const records = [
      trade(NOW - 1 * DAY, 'A', '1000.0000000'),
      { ...trade(NOW - 2 * DAY, 'A', '1.0000000'), trade_type: 'orderbook' },
      { paging_token: 'x' }, // ohne Zeit: zaehlt in jedem Zeitraum
      trade(NOW - 31 * DAY, 'A', '1.0000000'),
    ];
    const [d7, d30] = summarizePoolTrades({ records, pool, now: NOW, reachedEnd: false });
    expect(d7).toMatchObject({ coverage: 'complete', unreadable: 2, minimum: true, annualized: null, tradeCount: 1 });
    expect(d30).toMatchObject({ unreadable: 2, annualized: null });
    // unlesbar und aelter als 7 Tage zaehlt nur in 30 Tagen
    const [o7, o30] = summarizePoolTrades({
      records: [{ ...trade(NOW - 10 * DAY, 'A', '1.0000000'), trade_type: 'orderbook' }, trade(NOW - 31 * DAY, 'A', '1.0000000')],
      pool, now: NOW, reachedEnd: false,
    });
    expect(o7.unreadable).toBe(0);
    expect(o30.unreadable).toBe(1);
  });

  it('leerer Pool: kein Verhaeltnis zu den Reserven', () => {
    const empty = { ...pool, reserveA: 0n, reserveB: 0n, totalShares: 0n };
    const [d7] = summarizePoolTrades({ records: [trade(NOW - DAY, 'A', '1.0000000')], pool: empty, now: NOW, reachedEnd: true });
    expect(d7).toMatchObject({ reserveShare: null, annualized: null, tradeCount: 1 });
  });

  it('rechnet mit den echten Trades genau in Stroops', () => {
    const now = Date.parse('2026-11-24T09:40:00Z');
    const [d7] = summarizePoolTrades({ records: fixture.records, pool, now, reachedEnd: true });
    // 501,5752362 + 83,683416 + 0,0094669 USDC hinein; Fee je Trade abgerundet
    expect(d7.inB).toBe(5015752362n + 836834160n + 94669n);
    expect(d7.feeB).toBe(15047257n + 2510502n + 284n);
    expect(d7.inA).toBe(0n);
    expect(new Asset('USDC', USDC_ISSUER).equals(pool.assetB)).toBe(true);
  });
});

describe('loadPoolTrades', () => {
  beforeEach(() => clearPoolStatsCache());

  it('cacht je Server und Pool 5 Minuten, teilt laufende Anfragen und laedt mit maxAgeMs frueher neu', async () => {
    const { server, calls } = fakeServer([[trade(NOW - DAY, 'A', '1.0000000')], [], [trade(NOW - DAY, 'A', '2.0000000')], [], [], []]);
    const [a, b] = await Promise.all([
      loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW }),
      loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW }),
    ]);
    expect(calls).toHaveLength(2);
    expect(a).toBe(b);
    expect(a).toMatchObject({ reachedEnd: true, at: NOW, fetchedAt: NOW, clock: 'ledger', interrupted: false });
    await loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW + 4 * 60 * 1000 });
    expect(calls).toHaveLength(2);
    // Aktualisieren: aelter als eine Minute, also neu
    const fresh = await loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW + 2 * 60 * 1000, maxAgeMs: POOL_STATS_REFRESH_MS });
    expect(calls).toHaveLength(4);
    expect(fresh.fetchedAt).toBe(NOW + 2 * 60 * 1000);
    await loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW + 2 * 60 * 1000 + 30 * 1000, maxAgeMs: POOL_STATS_REFRESH_MS });
    expect(calls).toHaveLength(4);
  });

  it('nimmt die Ledger-Zeit als jetzt, nicht die Geraeteuhr, und faellt ohne Root auf die Geraeteuhr zurueck', async () => {
    const ledgerNow = NOW - 3 * DAY; // Geraeteuhr geht 3 Tage vor
    const recs = [trade(ledgerNow - 1000, 'A', '1.0000000')];
    const ledger = fakeServer([recs, []], { root: { history_latest_ledger_closed_at: new Date(ledgerNow).toISOString() } });
    const res = await loadPoolTrades({ server: ledger.server, poolId: POOL_ID, deviceNow: NOW });
    expect(res).toMatchObject({ at: ledgerNow, clock: 'ledger' });
    // neuester Trade nach der Root-Antwort: jetzt ist der Trade, nicht die aeltere Root-Zeit
    clearPoolStatsCache();
    const newer = fakeServer([[trade(ledgerNow + 5000, 'A', '1.0000000')], []], { root: { history_latest_ledger_closed_at: new Date(ledgerNow).toISOString() } });
    expect((await loadPoolTrades({ server: newer.server, poolId: POOL_ID, deviceNow: NOW })).at).toBe(ledgerNow + 5000);
    clearPoolStatsCache();
    const noRoot = fakeServer([recs, []], { root: httpError(503) });
    expect(await loadPoolTrades({ server: noRoot.server, poolId: POOL_ID, deviceNow: NOW })).toMatchObject({ at: NOW, clock: 'device' });
  });

  it('cacht keinen unterbrochenen Lauf und meldet 429 beim Abbruch', async () => {
    const { server, calls } = fakeServer([fullPage(NOW, 1000), httpError(429), [trade(NOW - DAY, 'A', '1.0000000')], []]);
    const cut = await loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW });
    expect(cut).toMatchObject({ interrupted: true, rateLimited: true, reachedEnd: false });
    expect(cut.records).toHaveLength(POOL_TRADES_PAGE_LIMIT);
    const next = await loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW });
    expect(next).toMatchObject({ interrupted: false, reachedEnd: true });
    expect(calls).toHaveLength(4);
  });

  it('raeumt abgelaufene Eintraege auf und haelt hoechstens 8 fertige Eintraege', async () => {
    const make = () => fakeServer([[], []]).server;
    for (let k = 0; k < 10; k += 1) {
      // eigener Server je Lauf: eigener Schluessel
      const srv = make();
      srv.serverURL = { toString: () => `https://h${k}.test` };
      await loadPoolTrades({ server: srv, poolId: POOL_ID, deviceNow: NOW + k });
    }
    const probe = fakeServer([[], []]);
    probe.server.serverURL = { toString: () => 'https://h0.test' };
    await loadPoolTrades({ server: probe.server, poolId: POOL_ID, deviceNow: NOW + 20 });
    // h0 war der aelteste der 10 und ist verdraengt: neu geladen
    expect(probe.calls).toHaveLength(1);
    const late = fakeServer([[], []]);
    late.server.serverURL = { toString: () => 'https://h9.test' };
    await loadPoolTrades({ server: late.server, poolId: POOL_ID, deviceNow: NOW + 6 * 60 * 1000 });
    expect(late.calls).toHaveLength(1);
  });

  it('bricht den geteilten Lauf nur ab, wenn alle Wartenden abgebrochen haben, und cacht keinen Abbruch', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const calls = [];
    const server = {
      serverURL: { toString: () => 'https://horizon.test' },
      root: async () => ({ history_latest_ledger_closed_at: new Date(NOW).toISOString() }),
      trades: () => {
        const b = { forLiquidityPool: () => b, order: () => b, limit: () => b, cursor: () => b,
          call: async () => { calls.push(1); await gate; return { records: calls.length === 1 ? [trade(NOW - DAY, 'A', '1.0000000')] : [] }; } };
        return b;
      },
    };
    let firstCancelled = false;
    const first = loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW, isCancelled: () => firstCancelled });
    const second = loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW, isCancelled: () => false });
    firstCancelled = true;
    release();
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.cancelled).toBeUndefined();
    expect(r2.records).toHaveLength(1);

    clearPoolStatsCache();
    const { server: s2, calls: c2 } = fakeServer([[trade(NOW - DAY, 'A', '1.0000000')], [], []]);
    const gone = await loadPoolTrades({ server: s2, poolId: POOL_ID, deviceNow: NOW, isCancelled: () => true });
    expect(gone).toEqual({ cancelled: true });
    await loadPoolTrades({ server: s2, poolId: POOL_ID, deviceNow: NOW });
    expect(c2).toHaveLength(2);
  });

  it('cacht keinen Fehler', async () => {
    const { server, calls } = fakeServer([httpError(503), [trade(NOW - DAY, 'A', '1.0000000')], []]);
    await expect(loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW })).rejects.toThrow('HTTP 503');
    await expect(loadPoolTrades({ server, poolId: POOL_ID, deviceNow: NOW })).resolves.toMatchObject({ reachedEnd: true });
    expect(calls).toHaveLength(3);
  });
});
