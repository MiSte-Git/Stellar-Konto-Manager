// Kursverlauf von XLM in der Waehrung der Kopfzeile (EUR, USD, CHF, GBP, RUB) fuer die XLM-Detailseite (04.12.).
// Seit 18.12.2026 ueber den SKM-Server (GET /api/price/xlm/history?currency=..&source=.., services/xlmPrice.js bzw.
// api/price.php): Der Server holt CoinGecko /coins/stellar/market_chart mit eigenem Cache und Budget, der Browser
// fragt nie CoinGecko selbst. Nur oeffentliche Kursdaten, keine Kontodaten in der Anfrage. Weiterhin:
// - alle Zeitraeume mit Tageswerten aus einer Abfrage fuer 1 Jahr, zugeschnitten (3 Abfragen je Waehrung statt 6),
// - Ergebnis je Waehrung und Quelle 5 Minuten im Speicher, gleiche laufende Anfragen werden geteilt,
// - gemeinsamer Backoff mit der Kopfzeile (SKM_XLM_PRICE_CACHE), beide fragen dieselbe API: steht er, wird nicht
//   abgefragt; ein Netz- oder Serverfehler hier verlaengert ihn, ein Erfolg hebt ihn auf. Ein 503 des Servers (Verlauf
//   gerade nicht verfuegbar, etwa Budget oder Backoff bei CoinGecko) zaehlt nicht: der Kurs der Kopfzeile ist davon
//   unabhaengig,
// - Zeitlimit 15 s je Abfrage, Fehler werden nicht gespeichert (Aktualisieren fragt neu).
import { clockOffsetFrom, notePriceFailure, notePriceSuccess, PRICE_FETCH_TIMEOUT_MS, priceBackoffActive, XLM_PRICE_PAIRS } from './useXlmPrice.js';
import { apiUrl } from './apiBase.js';

export const XLM_HISTORY_CACHE_MS = 5 * 60 * 1000;
export const XLM_HISTORY_TIMEOUT_MS = PRICE_FETCH_TIMEOUT_MS;
const HOUR_MS = 3600 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// source: welche Abfrage den Zeitraum liefert. 24 h kommen in 5-Minuten-Werten, 7 Tage in Stundenwerten, 30 Tage bis
// 1 Jahr aus den Tageswerten fuer 1 Jahr (interval=daily, sonst bis 90 Tage Stundenwerte).
export const XLM_HISTORY_RANGES = Object.freeze({
  '24h': { source: '24h', spanMs: DAY_MS, daily: false },
  '7d': { source: '7d', spanMs: 7 * DAY_MS, daily: false },
  '30d': { source: 'daily', spanMs: 30 * DAY_MS, daily: true },
  '90d': { source: 'daily', spanMs: 90 * DAY_MS, daily: true },
  '180d': { source: 'daily', spanMs: 180 * DAY_MS, daily: true },
  '365d': { source: 'daily', spanMs: 365 * DAY_MS, daily: true },
});
const SOURCES = Object.freeze({
  '24h': { spanMs: DAY_MS },
  '7d': { spanMs: 7 * DAY_MS },
  daily: { spanMs: 365 * DAY_MS },
});

// Obergrenze der Punkte, die angenommen werden (366 Tageswerte, 288 Fuenf-Minuten-Werte, Reserve fuer Randwerte).
const MAX_POINTS = 1000;

const cache = new Map();

export function clearXlmHistoryCache() {
  cache.clear();
}

/** Nur eigene Schluessel, nichts aus der Prototypkette (Review XD-8). */
export function isXlmHistoryRange(range) {
  return typeof range === 'string' && Object.hasOwn(XLM_HISTORY_RANGES, range);
}

/** Waehrung aus der festen Liste der Kopfzeile, sonst null (nichts Fremdes in die URL). */
export function historyCurrency(key) {
  const pair = XLM_PRICE_PAIRS.find((p) => p.key === key || p.currency === key);
  return pair ? pair.currency : null;
}

export function xlmMarketChartUrl(currency, range) {
  const cur = historyCurrency(currency);
  if (!cur || !isXlmHistoryRange(range)) return null;
  const params = new URLSearchParams({ currency: cur, source: XLM_HISTORY_RANGES[range].source });
  return apiUrl(`price/xlm/history?${params.toString()}`);
}

/**
 * Liest prices aus der Antwort: [[ms, preis], ...] -> [{ t, price, xlm: 0 }], aufsteigend, je Zeitpunkt ein Wert, nur
 * endliche Preise > 0. Das Fenster richtet sich nach dem neuesten Zeitstempel der Antwort, nicht nach der Uhr des
 * Geraets (Review XD-5); diese dient nur als grobe Plausibilitaet (hoechstens einen Tag in der Zukunft). Unlesbare oder
 * leere Antwort: Fehler, damit die Anzeige nicht verfuegbar sagt statt zu wenig Handel.
 */
export function parseMarketChart(json, now, spanMs) {
  const prices = json?.prices;
  if (!Array.isArray(prices)) throw new Error('xlmHistory.invalid');
  const byTime = new Map();
  // Die neuesten Zeilen behalten (CoinGecko liefert aufsteigend, Review XD-9)
  for (const row of prices.slice(-MAX_POINTS * 2)) {
    if (!Array.isArray(row)) continue;
    const [t, price] = row;
    // Nur JSON-Zahlen, keine Umwandlung (Review XC2-10: true wuerde sonst 1); nur positive Zeitpunkte (Review XC-14)
    if (typeof t !== 'number' || typeof price !== 'number') continue;
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(price) || price <= 0) continue;
    if (t > now + DAY_MS) continue;
    byTime.set(t, price);
  }
  if (!byTime.size) throw new Error('xlmHistory.empty');
  const maxT = Math.max(...byTime.keys());
  const series = [...byTime.entries()]
    .filter(([t]) => t >= maxT - spanMs - DAY_MS)
    .sort((a, b) => a[0] - b[0])
    .slice(-MAX_POINTS)
    .map(([t, price]) => ({ t, price, xlm: 0 }));
  return series;
}

/** Ausschnitt eines Zeitraums aus einer Quelle (Tageswerte fuer 1 Jahr), am neuesten Punkt ausgerichtet. */
function cutToRange(series, range) {
  const { spanMs } = XLM_HISTORY_RANGES[range];
  if (!series.length) return series;
  const maxT = series[series.length - 1].t;
  return series.filter((p) => p.t >= maxT - spanMs - DAY_MS);
}

async function fetchSource(url, now, spanMs, doFetch) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), XLM_HISTORY_TIMEOUT_MS);
  try {
    // Ein Abbruch trifft alle Aufrufer der geteilten Anfrage; das ist bei einem Zeitlimit gewollt (XD-2).
    // no-cache: Antwort neu oder bestaetigt, damit Date zum Stand passt (Review XC-4)
    const res = await doFetch(url, { headers: { Accept: 'application/json' }, cache: 'no-cache', signal: controller?.signal });
    if (!res?.ok) throw Object.assign(new Error('xlmHistory.http'), { status: res?.status, unavailable: res?.status === 503 });
    const json = await res.json();
    // Punkte und Stand bleiben Zeitpunkte des Servers (UTC), denn die Punkte kommen so vom Server; nur die Plausibilitaet
    // (hoechstens einen Tag in der Zukunft, Stand nicht in der Zukunft) rechnet mit der Uhr des Servers aus dem
    // Date-Header (Review XC-5, XP-3). Ohne Header die Uhr des Geraets (now).
    const serverNow = now - clockOffsetFrom(res, now);
    const series = parseMarketChart(json, serverNow, spanMs);
    const at = Number.isFinite(json?.at) && json.at > 0 ? Math.min(json.at, serverNow) : serverNow;
    return { series, at };
  } catch (err) {
    if (err?.name === 'AbortError') throw Object.assign(new Error('xlmHistory.timeout'), { timeout: true });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Laedt den Verlauf eines Zeitraums. Liefert { series, at } (at: Stand des Servers als Zeitpunkt in UTC, auch aus dem
 * Cache, Review XD-4, XC-5). force: Cache uebergehen (Aktualisieren), der gemeinsame Backoff gilt trotzdem; dann kommen vorhandene Daten
 * mit backoff: true zurueck (XD-14). Wirft bei Backoff ohne Daten
 * (err.backoff), Netzfehler, Zeitlimit (err.timeout), HTTP-Fehler (err.status) oder unlesbarer bzw. leerer Antwort.
 */
export async function loadXlmPriceHistory({ currency, range, now = Date.now(), force = false, fetchImpl } = {}) {
  const url = xlmMarketChartUrl(currency, range);
  if (!url) throw new Error('xlmHistory.invalidRequest');
  const source = XLM_HISTORY_RANGES[range].source;
  const key = `${historyCurrency(currency)}|${source}`;
  const cut = (entry) => ({ series: cutToRange(entry.series, range), at: entry.at });
  const hit = cache.get(key);
  if (!force && hit) {
    if (hit.promise) return cut(await hit.promise);
    // Ein Stand in der Zukunft (vorgestellte Uhr) gilt als abgelaufen (Review XD-23)
    // Frische nach dem Abruf hier, nicht nach dem Stand des Servers (der kann laenger zurueckliegen)
    const fetchedAt = hit.fetchedAt ?? hit.at;
    if (fetchedAt <= now && now - fetchedAt < XLM_HISTORY_CACHE_MS) return cut(hit);
  }
  if (priceBackoffActive(now)) {
    // Aktualisieren im Backoff: vorhandene Daten bleiben sichtbar, mit Hinweis, statt die Kurve zu loeschen (XD-14)
    if (hit && !hit.promise) return { ...cut(hit), backoff: true };
    throw Object.assign(new Error('xlmHistory.backoff'), { backoff: true });
  }
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new Error('xlmHistory.noFetch');
  const startedAt = Date.now();
  const promise = fetchSource(url, now, SOURCES[source].spanMs, doFetch).then((r) => ({ ...r, fetchedAt: now }));
  cache.set(key, { promise });
  try {
    const entry = await promise;
    cache.set(key, entry);
    notePriceSuccess(startedAt);
    return cut(entry);
  } catch (err) {
    if (cache.get(key)?.promise === promise) cache.delete(key);
    // Netzfehler, Zeitlimit und HTTP-Fehler zaehlen in den gemeinsamen Backoff; eine unlesbare Antwort und ein 503
    // (Verlauf beim Server gerade nicht verfuegbar) nicht
    if (!err?.unavailable && !/^xlmHistory\.(invalid|empty)$/.test(String(err?.message || ''))) notePriceFailure(Date.now());
    throw err;
  }
}
