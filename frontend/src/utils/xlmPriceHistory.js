// Kursverlauf von XLM in der Waehrung der Kopfzeile (EUR, USD, CHF, GBP, RUB) fuer die XLM-Detailseite (04.12.).
// Quelle CoinGecko /coins/stellar/market_chart, wie der Kurs in der Kopfzeile (useXlmPrice.js) direkt aus dem Browser
// (CSP connect-src erlaubt api.coingecko.com schon). Nur oeffentliche Kursdaten, keine Kontodaten in der Anfrage.
//
// Die freie API ist je IP eng begrenzt; eine 429-Antwort kommt ohne CORS-Header, der Browser meldet dann nur
// Failed to fetch. Deshalb: Ergebnis je Waehrung und Zeitraum 5 Minuten im Speicher, gleiche laufende Anfragen werden
// geteilt, Fehler werden nicht gespeichert (Aktualisieren fragt neu), und die Anzeige nennt die Begrenzung als
// moeglichen Grund, ohne ihn zu behaupten.
import { XLM_PRICE_PAIRS } from './useXlmPrice.js';

export const XLM_HISTORY_CACHE_MS = 5 * 60 * 1000;
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

// days und interval fuer CoinGecko. Ab 30 Tagen Tageswerte (interval=daily), sonst liefert CoinGecko bis 90 Tage
// Stundenwerte (bis zu 2160 Punkte). 24 h kommen in 5-Minuten-Werten, 7 Tage in Stundenwerten.
export const XLM_HISTORY_RANGES = Object.freeze({
  '24h': { days: 1, daily: false, spanMs: DAY_MS },
  '7d': { days: 7, daily: false, spanMs: 7 * DAY_MS },
  '30d': { days: 30, daily: true, spanMs: 30 * DAY_MS },
  '90d': { days: 90, daily: true, spanMs: 90 * DAY_MS },
  '180d': { days: 180, daily: true, spanMs: 180 * DAY_MS },
  '365d': { days: 365, daily: true, spanMs: 365 * DAY_MS },
});

// Obergrenze der Punkte, die angenommen werden (365 Tageswerte, 288 Fuenf-Minuten-Werte, Reserve fuer Randwerte).
const MAX_POINTS = 1000;

const cache = new Map();

export function clearXlmHistoryCache() {
  cache.clear();
}

/** Waehrung aus der festen Liste der Kopfzeile, sonst null (nichts Fremdes in die URL). */
export function historyCurrency(key) {
  const pair = XLM_PRICE_PAIRS.find((p) => p.key === key || p.currency === key);
  return pair ? pair.currency : null;
}

export function xlmMarketChartUrl(currency, range) {
  const cur = historyCurrency(currency);
  const r = XLM_HISTORY_RANGES[range];
  if (!cur || !r) return null;
  const params = new URLSearchParams({ vs_currency: cur, days: String(r.days) });
  if (r.daily) params.set('interval', 'daily');
  return `https://api.coingecko.com/api/v3/coins/stellar/market_chart?${params.toString()}`;
}

/**
 * Liest prices aus der Antwort: [[ms, preis], ...] -> [{ t, price, xlm: 0 }], aufsteigend, je Zeitpunkt ein Wert,
 * nur endliche Preise > 0 und Zeiten im Zeitraum (mit einem Tag Spielraum vor dem Anfang, CoinGecko liefert den
 * Tageswert davor mit). Unlesbare Antwort: Fehler.
 */
export function parseMarketChart(json, now, spanMs) {
  const prices = json?.prices;
  if (!Array.isArray(prices)) throw new Error('xlmHistory.invalid');
  const byTime = new Map();
  for (const row of prices.slice(0, MAX_POINTS * 2)) {
    if (!Array.isArray(row)) continue;
    const t = Number(row[0]);
    const price = Number(row[1]);
    if (!Number.isFinite(t) || !Number.isFinite(price) || price <= 0) continue;
    if (t < now - spanMs - DAY_MS || t > now + HOUR_MS) continue;
    byTime.set(t, price);
  }
  return [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(-MAX_POINTS)
    .map(([t, price]) => ({ t, price, xlm: 0 }));
}

/**
 * Laedt den Verlauf. force: Cache uebergehen (Aktualisieren). Wirft bei Netzfehler, HTTP-Fehler oder unlesbarer
 * Antwort; err.status traegt den HTTP-Status, falls es einen gab.
 */
export async function loadXlmPriceHistory({ currency, range, now = Date.now(), force = false, fetchImpl } = {}) {
  const url = xlmMarketChartUrl(currency, range);
  if (!url) throw new Error('xlmHistory.invalidRequest');
  const key = `${historyCurrency(currency)}|${range}`;
  const hit = cache.get(key);
  if (!force && hit) {
    if (hit.promise) return hit.promise;
    if (now - hit.at < XLM_HISTORY_CACHE_MS) return hit.series;
  }
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw new Error('xlmHistory.noFetch');
  const promise = (async () => {
    // Ohne AbortSignal: die Anfrage wird geteilt, ein Abbruch eines Aufrufers traefe alle. Spaete Antworten verwirft
    // der Hook selbst.
    const res = await doFetch(url, { headers: { Accept: 'application/json' } });
    if (!res?.ok) throw Object.assign(new Error('xlmHistory.http'), { status: res?.status });
    const json = await res.json();
    return parseMarketChart(json, now, XLM_HISTORY_RANGES[range].spanMs);
  })();
  cache.set(key, { promise });
  try {
    const series = await promise;
    cache.set(key, { at: now, series });
    return series;
  } catch (err) {
    if (cache.get(key)?.promise === promise) cache.delete(key);
    throw err;
  }
}
