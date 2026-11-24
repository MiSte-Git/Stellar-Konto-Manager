// Gebuehren und Tauschvolumen eines nativen Liquidity Pools aus seinen Trades (Horizon
// /liquidity_pools/{id}/trades), fuer die Pool-Ansicht. Reine Rechnung plus Laden mit Cache, kein React.
//
// Ein Trade gegen einen Pool hat genau eine Seite mit liquidity_pool_id. Laut Horizon geht base_amount
// von der Base- an die Counter-Seite und counter_amount umgekehrt; der Pool erhaelt also den Betrag
// der Gegenseite (gegen die Pool-Effekte geprueft, Review PV 24.11.). Die Fee (liquidity_pool_fee_bp,
// nativ 30) steckt in diesem Eingang.
//
// Keine Bewertung: die Zahlen beschreiben die Vergangenheit. Der Anteil an den Reserven rechnet ohne
// externen Kurs (Mittel aus GebuehrA/ReserveA und GebuehrB/ReserveB, beide zu den aktuellen Reserven).
// Aufs Jahr gerechnet wird nur, wenn ein lesbarer Trade aelter als der Zeitraum belegt, dass er ganz
// abgedeckt ist, kein Eintrag unlesbar ist und die Zeit aus dem Ledger stammt (nicht von der Geraeteuhr).
import { Asset } from '@stellar/stellar-sdk';
import { toStroops } from './liquidityPools.js';

export const POOL_TRADES_PAGE_LIMIT = 200;
export const POOL_TRADES_MAX_PAGES = 10;
export const POOL_STATS_CACHE_MS = 5 * 60 * 1000;
// Aktualisieren laedt Trades neu, wenn der Stand aelter als eine Minute ist (sonst aus dem Cache).
export const POOL_STATS_REFRESH_MS = 60 * 1000;
const POOL_STATS_CACHE_MAX_ENTRIES = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
export const POOL_STATS_PERIODS = Object.freeze([
  Object.freeze({ key: '7d', days: 7 }),
  Object.freeze({ key: '30d', days: 30 }),
]);
const LONGEST_PERIOD_MS = Math.max(...POOL_STATS_PERIODS.map((p) => p.days)) * DAY_MS;

function statusOf(err) {
  return err?.response?.status ?? err?.status;
}

export function isPoolStatsRateLimited(err) {
  return statusOf(err) === 429;
}

function assetOfSide(record, side) {
  const type = record?.[`${side}_asset_type`];
  if (type === 'native') return Asset.native();
  if (type === 'credit_alphanum4' || type === 'credit_alphanum12') {
    return new Asset(String(record[`${side}_asset_code`] || ''), String(record[`${side}_asset_issuer`] || ''));
  }
  throw new Error('poolStats.invalidAsset');
}

/**
 * Ein Trade-Record als Eingang in den Pool: { at, inSide: 'A'|'B', amountIn, amountOut, feeBps }.
 * null, wenn der Record nicht sicher lesbar ist (kein Pool-Trade, nicht genau eine Seite dieser Pool,
 * Assets passen nicht zum Pool, Betrag oder Zeit ungueltig). Unlesbare Trades zaehlt der Aufrufer.
 */
export function readPoolTrade(record, pool) {
  try {
    if (!record || record.trade_type !== 'liquidity_pool') return null;
    const isBase = record.base_liquidity_pool_id === pool.poolId;
    const isCounter = record.counter_liquidity_pool_id === pool.poolId;
    if (isBase === isCounter) return null;
    const poolSide = isBase ? 'base' : 'counter';
    const otherSide = isBase ? 'counter' : 'base';
    const inAsset = assetOfSide(record, otherSide);
    const outAsset = assetOfSide(record, poolSide);
    let inSide;
    if (inAsset.equals(pool.assetA) && outAsset.equals(pool.assetB)) inSide = 'A';
    else if (inAsset.equals(pool.assetB) && outAsset.equals(pool.assetA)) inSide = 'B';
    else return null;
    const amountIn = toStroops(record[`${otherSide}_amount`]);
    const amountOut = toStroops(record[`${poolSide}_amount`]);
    if (amountIn <= 0n || amountOut <= 0n) return null;
    const feeBps = Number(record.liquidity_pool_fee_bp);
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10000) return null;
    const at = Date.parse(String(record.ledger_close_time || ''));
    if (!Number.isFinite(at)) return null;
    return { at, inSide, amountIn, amountOut, feeBps };
  } catch {
    return null;
  }
}

/** Fee eines Eingangs in Stroops (abgerundet). */
export function tradeFee(trade) {
  return (trade.amountIn * BigInt(trade.feeBps)) / 10000n;
}

/**
 * Laedt die Trades des Pools, neueste zuerst, bis der laengste Zeitraum abgedeckt ist, der Verlauf
 * endet oder maxPages erreicht ist. Folgeseiten per cursor ueber den konfigurierten Server, nicht ueber
 * den absoluten next-Link von Horizon (umgeht sonst den Dev-Proxy).
 *
 * Verlaufsende nur bei einer leeren Seite (Review PV-5): eine gekuerzte Seite eines eigenen Servers oder
 * Proxys gilt nicht als Ende. 404 auf der ersten Seite heisst keine Trades (Horizon antwortet so fuer
 * Pools ohne Trades, Probe 24.11.), auf einer Folgeseite ist es ein Fehler.
 *
 * Ein Fehler ab der zweiten Seite verwirft die geladenen Seiten nicht (Review PV-6): Ergebnis mit
 * interrupted und error, reachedEnd false. Ein Fehler auf der ersten Seite wird geworfen.
 * isCancelled() wird nach jeder Antwort geprueft; dann endet der Lauf mit { cancelled: true }.
 * onProgress(pages) meldet die geladenen Seiten.
 *
 * Ergebnis: { records, reachedEnd, pages, cancelled, interrupted?, error?, stuck? }.
 */
export async function fetchPoolTrades({ server, poolId, now, maxPages = POOL_TRADES_MAX_PAGES, isCancelled = () => false, onProgress }) {
  const since = now - LONGEST_PERIOD_MS;
  const records = [];
  let cursor = '';
  let pages = 0;
  while (pages < maxPages) {
    let builder = server.trades().forLiquidityPool(poolId).order('desc').limit(POOL_TRADES_PAGE_LIMIT);
    if (cursor) builder = builder.cursor(cursor);
    let res;
    try {
      res = await builder.call();
    } catch (err) {
      if (isCancelled()) return { records, reachedEnd: false, pages, cancelled: true };
      if (pages === 0 && statusOf(err) === 404) return { records, reachedEnd: true, pages: 1, cancelled: false };
      if (pages === 0) throw err;
      return { records, reachedEnd: false, pages, cancelled: false, interrupted: true, error: err };
    }
    if (isCancelled()) return { records, reachedEnd: false, pages, cancelled: true };
    pages += 1;
    onProgress?.(pages);
    const page = Array.isArray(res?.records) ? res.records : [];
    if (page.length === 0) return { records, reachedEnd: true, pages, cancelled: false };
    records.push(...page);
    const last = page[page.length - 1];
    const lastAt = Date.parse(String(last?.ledger_close_time || ''));
    // Aelter als der laengste Zeitraum: fertig. Ohne lesbare Zeit oder cursor laesst sich nicht
    // sicher weiterblaettern; der Rest bleibt dann offen (unvollstaendig, nie still vollstaendig).
    if (Number.isFinite(lastAt) && lastAt < since) return { records, reachedEnd: false, pages, cancelled: false };
    // Kein Fortschritt (gleicher cursor wie zuvor): nicht dieselbe Seite doppelt zaehlen.
    if (!Number.isFinite(lastAt) || !last?.paging_token || String(last.paging_token) === cursor) {
      return { records, reachedEnd: false, pages, cancelled: false, stuck: true };
    }
    cursor = String(last.paging_token);
  }
  return { records, reachedEnd: false, pages, cancelled: false };
}

function ratio(part, whole) {
  // Stroop-BigInt-Verhaeltnis als Number mit 1e-12 Aufloesung, ohne Float-Ueberlauf bei grossen Werten.
  if (whole <= 0n) return null;
  return Number((part * 1_000_000_000_000n) / whole) / 1e12;
}

/**
 * Kennzahlen je Zeitraum aus den geladenen Records.
 *
 * Je Zeitraum: { key, days, spanMs, coverage: 'complete'|'partial', coveredSince, firstTradeAt,
 * historyStartsAt, tradeCount, unreadable, minimum, inA, inB, feeA, feeB, reserveShare, annualized }.
 * - complete: ein lesbarer Trade aelter als der Zeitraumbeginn wurde gesehen, oder der Verlauf ist
 *   zu Ende (es gibt keine aelteren Trades). Sonst partial mit coveredSince (aeltester gesehener Trade).
 * - historyStartsAt: bei Verlaufsende innerhalb des Zeitraums der aelteste Trade (der Pool kann juenger
 *   sein als der Zeitraum, oder Horizon haelt nicht weiter zurueck); sonst null.
 * - unreadable: unlesbare Records im Zeitraum, dazu Trades mit Zeit nach now (Uhr, Review PV-2) und
 *   Records ohne lesbare Zeit (zaehlen in jedem Zeitraum).
 * - minimum: die Werte sind Mindestwerte (partial oder unreadable > 0), die Anzeige schreibt
 *   dann "mindestens" (Review PV-4).
 * - reserveShare: (feeA/reserveA + feeB/reserveB) / 2 zu den aktuellen Reserven; null bei leerem Pool.
 * - annualized: reserveShare * 365 / Tage nur, wenn ein Trade aelter als der Zeitraum gesehen wurde
 *   (Verlaufsende reicht nicht: der Pool kann juenger sein oder Horizon vergessen haben, Review PV-1),
 *   nichts unlesbar ist und projectionAllowed (Zeit aus dem Ledger); sonst null.
 *
 * Reichen die geladenen Trades nicht ueber 7 Tage (grosser Pool, Obergrenze an Seiten), gibt es statt
 * zweier gleicher Mindestwerte genau einen Zeitraum key 'loaded': vom aeltesten lesbaren Trade bis jetzt
 * (spanMs), vollstaendig fuer diesen Zeitraum, aber nie hochgerechnet (Entscheidung Michael 24.11.).
 */
export function summarizePoolTrades({ records, pool, now, reachedEnd, projectionAllowed = true }) {
  const list = Array.isArray(records) ? records : [];
  const parsed = list.map((r) => ({ raw: r, trade: readPoolTrade(r, pool) }));
  const readable = parsed.filter((p) => p.trade && p.trade.at <= now);
  const future = parsed.filter((p) => p.trade && p.trade.at > now).length;
  const oldestReadableAt = readable.length ? Math.min(...readable.map((p) => p.trade.at)) : null;
  // Unlesbare Records ohne lesbare Zeit lassen sich keinem Zeitraum sicher zuordnen: sie zaehlen in jedem.
  const unreadableTimes = parsed.filter((p) => !p.trade).map((p) => Date.parse(String(p.raw?.ledger_close_time || '')));
  const emptyPool = pool.reserveA <= 0n || pool.reserveB <= 0n;

  const summarize = ({ key, days, start, complete, allowProjection }) => {
    const inPeriod = readable.filter((p) => p.trade.at >= start).map((p) => p.trade);
    const unreadable = future + unreadableTimes.filter((at) => !Number.isFinite(at) || at >= start).length;
    let inA = 0n; let inB = 0n; let feeA = 0n; let feeB = 0n;
    for (const tr of inPeriod) {
      const fee = tradeFee(tr);
      if (tr.inSide === 'A') { inA += tr.amountIn; feeA += fee; } else { inB += tr.amountIn; feeB += fee; }
    }
    const firstTradeAt = inPeriod.length ? Math.min(...inPeriod.map((tr) => tr.at)) : null;
    const sawOlder = oldestReadableAt != null && oldestReadableAt < start;
    const historyStartsAt = key !== 'loaded' && !sawOlder && reachedEnd === true && oldestReadableAt != null ? oldestReadableAt : null;
    let reserveShare = null;
    if (!emptyPool) {
      const a = ratio(feeA, pool.reserveA);
      const b = ratio(feeB, pool.reserveB);
      reserveShare = a != null && b != null ? (a + b) / 2 : null;
    }
    const annualized = allowProjection && projectionAllowed && sawOlder && unreadable === 0 && reserveShare != null
      ? reserveShare * (365 / days)
      : null;
    return {
      key,
      days,
      spanMs: now - start,
      coverage: complete ? 'complete' : 'partial',
      coveredSince: complete ? start : oldestReadableAt,
      firstTradeAt,
      historyStartsAt,
      tradeCount: inPeriod.length,
      unreadable,
      minimum: !complete || unreadable > 0,
      inA, inB, feeA, feeB,
      reserveShare,
      annualized,
    };
  };

  const periods = POOL_STATS_PERIODS.map(({ key, days }) => {
    const start = now - days * DAY_MS;
    const sawOlder = oldestReadableAt != null && oldestReadableAt < start;
    return summarize({ key, days, start, complete: sawOlder || reachedEnd === true, allowProjection: true });
  });
  if (periods[0].coverage === 'partial' && oldestReadableAt != null) {
    return [summarize({ key: 'loaded', days: null, start: oldestReadableAt, complete: true, allowProjection: false })];
  }
  return periods;
}

const statsCache = new Map();

export function clearPoolStatsCache() {
  statsCache.clear();
}

function cacheKey(server, poolId) {
  return `${server?.serverURL?.toString?.() || ''}|${poolId}`;
}

// Abgelaufene Eintraege entfernen und die Zahl fertiger Eintraege begrenzen (Review PV-8).
function pruneCache(deviceNow) {
  const done = [];
  for (const [key, entry] of statsCache) {
    if (!entry.data) continue;
    if (deviceNow - entry.data.fetchedAt >= POOL_STATS_CACHE_MS) statsCache.delete(key);
    else done.push([key, entry.data.fetchedAt]);
  }
  done.sort((a, b) => a[1] - b[1]);
  while (done.length > POOL_STATS_CACHE_MAX_ENTRIES) statsCache.delete(done.shift()[0]);
}

async function ledgerTime(server) {
  try {
    const root = await server.root();
    const at = Date.parse(String(root?.history_latest_ledger_closed_at || ''));
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

/**
 * Laedt die Trades mit Cache je Server und Pool (5 Minuten, mit maxAgeMs kuerzer, z. B. beim
 * Aktualisieren). Gleiche laufende Anfragen werden geteilt; ein abgebrochener oder unterbrochener
 * Lauf landet nicht im Cache.
 *
 * Zeitanker (Review PV-2): zuerst die Ledger-Zeit aus dem Root-Dokument von Horizon
 * (history_latest_ledger_closed_at), als "jetzt" das Spaetere aus ihr und dem neuesten Trade. Ist sie
 * nicht abrufbar, gilt die Uhr des Geraets (clock 'device'), und es wird nicht hochgerechnet.
 *
 * Ergebnis: { records, reachedEnd, pages, at, fetchedAt, clock, interrupted, rateLimited } oder
 * { cancelled: true }.
 */
export async function loadPoolTrades({ server, poolId, deviceNow = Date.now(), maxAgeMs = POOL_STATS_CACHE_MS, isCancelled, onProgress, maxPages }) {
  pruneCache(deviceNow);
  const key = cacheKey(server, poolId);
  const hit = statsCache.get(key);
  if (hit?.data && deviceNow - hit.data.fetchedAt < Math.min(maxAgeMs, POOL_STATS_CACHE_MS)) return hit.data;
  const waiter = { isCancelled: isCancelled || (() => false), onProgress };
  // Der geteilte Lauf bricht nur ab, wenn jeder Wartende abgebrochen hat; so stoppt ein StrictMode-
  // Doppelaufruf den Lauf nicht fuer den zweiten.
  if (hit?.promise) {
    hit.waiters.add(waiter);
    return hit.promise;
  }
  const waiters = new Set([waiter]);
  const allCancelled = () => [...waiters].every((w) => w.isCancelled());
  const promise = (async () => {
    const ledgerNow = await ledgerTime(server);
    if (allCancelled()) return { cancelled: true };
    const anchor = ledgerNow ?? deviceNow;
    const res = await fetchPoolTrades({
      server, poolId, now: anchor, maxPages,
      isCancelled: allCancelled,
      onProgress: (p) => waiters.forEach((w) => w.onProgress?.(p)),
    });
    if (res.cancelled) return { cancelled: true };
    const newest = res.records.length ? Date.parse(String(res.records[0]?.ledger_close_time || '')) : NaN;
    const at = ledgerNow != null && Number.isFinite(newest) ? Math.max(ledgerNow, newest) : anchor;
    return {
      records: res.records,
      reachedEnd: res.reachedEnd,
      pages: res.pages,
      at,
      fetchedAt: deviceNow,
      clock: ledgerNow != null ? 'ledger' : 'device',
      interrupted: !!res.interrupted,
      rateLimited: !!res.interrupted && isPoolStatsRateLimited(res.error),
    };
  })();
  statsCache.set(key, { promise, waiters });
  try {
    const data = await promise;
    if (data.cancelled || data.interrupted) statsCache.delete(key);
    else statsCache.set(key, { data });
    return data;
  } catch (err) {
    statsCache.delete(key);
    throw err;
  }
}
