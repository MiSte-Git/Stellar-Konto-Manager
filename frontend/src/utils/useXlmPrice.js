// XLM-Kurs (und XRP-Vergleichskurs in derselben Waehrung) von CoinGecko
// (Abruf hoechstens jede Minute) inkl. 24h-Veraenderung.
// Wird von der Titelleiste genutzt und ist damit auf allen Seiten verfuegbar.
//
// CoinGecko begrenzt die freie API je IP. Eine 429-Antwort kommt ohne
// Access-Control-Allow-Origin, der Browser meldet dann einen CORS-Fehler
// (Failed to fetch). Deshalb:
// - Ergebnis im localStorage teilen, damit mehrere Tabs nur einmal abrufen,
// - in verborgenen Tabs nicht abrufen (beim Sichtbarwerden nachholen),
// - nach Fehlern Abstand verdoppeln (bis 15 Minuten), auch tabuebergreifend.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from './amountFormat.js';

export const XLM_PRICE_PAIRS = [
  { key: 'EUR', label: '€/XLM', currency: 'eur', symbol: '€' },
  { key: 'USD', label: '$/XLM', currency: 'usd', symbol: '$' },
  { key: 'CHF', label: 'CHF/XLM', currency: 'chf', symbol: 'CHF ' },
  { key: 'GBP', label: '£/XLM', currency: 'gbp', symbol: '£' },
  { key: 'RUB', label: '₽/XLM', currency: 'rub', symbol: '₽' },
];

// CoinGecko-IDs: XLM ist der Hauptkurs, XRP wird zum Vergleich mitgeladen.
const COIN_IDS = { xlm: 'stellar', xrp: 'ripple' };

const PAIR_STORAGE_KEY = 'SKM_XLM_PRICE_PAIR';
export const PRICE_CACHE_KEY = 'SKM_XLM_PRICE_CACHE';
export const REFRESH_MS = 60000;
export const MAX_BACKOFF_MS = 15 * 60000;
// Zeitlimit je Abruf bei CoinGecko, Kopfzeile und XLM-Verlauf gleich (Review XD-2, XD-24)
export const PRICE_FETCH_TIMEOUT_MS = 15 * 1000;

// Spiegel im Speicher des Moduls (Review XD-25): ist localStorage gesperrt (Websitedaten blockiert, manche
// Privat-Modi), haelt der Backoff wenigstens innerhalb des Tabs, denn Kopfzeile und Verlauf teilen dieses Modul.
let memoryCache = {};
let storageBroken = false;

/**
 * Liest den geteilten Kurs-Cache: { at, data, failCount, retryAt, failAt }.
 * Nur oeffentliche Kursdaten, keine Kontodaten.
 */
export function readPriceCache() {
  if (storageBroken) return { ...memoryCache };
  const store = storage();
  // Kein Speicher (localStorage null, z. B. Firefox mit dom.storage.enabled=false): Spiegel (Review XD-28)
  if (!store) return { ...memoryCache };
  try {
    const raw = store.getItem(PRICE_CACHE_KEY);
    if (!raw) return {};
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (err) {
    // Unlesbarer Inhalt: leer; gesperrter Speicher: Spiegel
    if (err instanceof SyntaxError) return {};
    return { ...memoryCache };
  }
}

/** localStorage oder null, wenn er fehlt oder der Zugriff wirft. */
function storage() {
  try {
    const store = typeof window !== 'undefined' ? window.localStorage : null;
    return store && typeof store.getItem === 'function' ? store : null;
  } catch {
    return null;
  }
}

function writePriceCache(next) {
  memoryCache = { ...next };
  const store = storage();
  if (!store) { storageBroken = true; return; }
  try {
    store.setItem(PRICE_CACHE_KEY, JSON.stringify(next));
    storageBroken = false;
  } catch {
    storageBroken = true;
  }
}

/** Wartezeit nach n Fehlern in Folge: 2, 4, 8 ... Minuten, hoechstens 15. */
export function backoffMs(failCount) {
  const n = Math.max(1, Number(failCount) || 1);
  return Math.min(REFRESH_MS * 2 ** n, MAX_BACKOFF_MS);
}

/**
 * Gueltige Sperre bis retryAt oder 0. Eine Sperre weiter in der Zukunft als der laengste Backoff ist ungueltig (Uhr
 * des Geraets war vorgestellt oder fremder Eintrag) und gilt nicht, sonst wuerde nie wieder gefragt (Review XD-15).
 */
export function activeRetryAt(cache, now) {
  const retryAt = Number(cache?.retryAt) || 0;
  if (!retryAt || now >= retryAt) return 0;
  return retryAt - now <= MAX_BACKOFF_MS ? retryAt : 0;
}

/**
 * Entscheidet, ob jetzt abgerufen wird. Liefert 'cache', 'wait' oder 'fetch'.
 * @param {{ at?: number, data?: object, retryAt?: number }} cache
 * @param {number} now
 */
export function priceFetchDecision(cache, now) {
  const at = Number(cache?.at) || 0;
  if (activeRetryAt(cache, now)) {
    // Im Backoff nur Daten zeigen, die hoechstens so alt sind wie der laengste Backoff plus ein Takt; ein Kurs von
    // gestern wuerde sonst als aktuell erscheinen (Review XD-27)
    const usable = cache?.data && at && at <= now && now - at <= MAX_BACKOFF_MS + REFRESH_MS;
    return usable ? 'cache' : 'wait';
  }
  // Ein Stand in der Zukunft (Uhr war vorgestellt) gilt nicht als frisch (XD-15)
  if (cache?.data && at && at <= now && now - at < REFRESH_MS - 1000) return 'cache';
  return 'fetch';
}

/**
 * Fehler eines CoinGecko-Abrufs fuer alle Tabs und Anzeigen vermerken: Kopfzeile und XLM-Verlauf teilen sich den
 * Backoff (Review XD-1), denn die Begrenzung gilt je IP. failAt haelt fest, wann der Fehler kam (XD-13).
 */
export function notePriceFailure(now = Date.now()) {
  const prev = readPriceCache();
  const failCount = (Number(prev.failCount) || 0) + 1;
  writePriceCache({ ...prev, failCount, retryAt: now + backoffMs(failCount), failAt: now });
}

/**
 * Erfolg eines CoinGecko-Abrufs, der um startedAt begann: hebt den Backoff nur auf, wenn kein Fehler nach diesem
 * Start vermerkt wurde. Sonst wuerde eine Antwort, die schon unterwegs war, die Sperre eines spaeteren 429 (in diesem
 * oder einem anderen Tab) loeschen und die Verdoppelung immer wieder zuruecksetzen (Review XD-13). extra: weitere
 * Felder, die mit geschrieben werden (Kursdaten der Kopfzeile).
 */
export function notePriceSuccess(startedAt, extra = null) {
  const prev = readPriceCache();
  const failAt = Number(prev.failAt) || 0;
  // Ein Fehlerzeitpunkt in der Zukunft stammt von einer vorgestellten Uhr und zaehlt nicht (Review XD-23)
  const clear = !failAt || failAt <= startedAt || failAt > Date.now();
  const next = clear ? { ...prev, failCount: 0, retryAt: 0, failAt: 0 } : { ...prev };
  if (extra) Object.assign(next, extra);
  if (extra || (clear && (prev.failCount || prev.retryAt || prev.failAt))) writePriceCache(next);
}

/** Zeitpunkt, ab dem wieder gefragt wird, oder 0 (fuer den Hinweis mit Uhrzeit, Review XD-33). */
export function priceRetryAt(now = Date.now()) {
  return activeRetryAt(readPriceCache(), now);
}

/** Steht CoinGecko gerade im gemeinsamen Backoff? */
export function priceBackoffActive(now = Date.now()) {
  return activeRetryAt(readPriceCache(), now) > 0;
}

function isDocumentHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function readStoredPair() {
  try {
    const v = window.localStorage?.getItem(PAIR_STORAGE_KEY);
    if (v && XLM_PRICE_PAIRS.some((p) => p.key === v)) return v;
  } catch { /* noop */ }
  return XLM_PRICE_PAIRS[0].key;
}

/** Zahlenformat fuer XLM-Kurse in einer Waehrung (4 bis 6 Nachkommastellen); Kopfzeile und XLM-Verlauf (XD-17). */
export function xlmFiatPriceFormat(locale) {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 4, maximumFractionDigits: 6 });
}

/** Formatiert Kurs, 24h-Veraenderung und Trend fuer eine Waehrung. */
function buildQuote(rawValue, rawChange, pair, locale) {
  const value = rawValue == null || Number.isNaN(Number(rawValue)) ? null : Number(rawValue);
  const change = rawChange == null || Number.isNaN(Number(rawChange)) ? null : Number(rawChange);
  const priceFmt = xlmFiatPriceFormat(locale);
  const changeFmt = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let trend = null;
  if (change != null) trend = change > 0.05 ? 'up' : change < -0.05 ? 'down' : 'flat';
  return {
    value,
    priceDisplay: value == null ? 'n/a' : `${pair.symbol}${priceFmt.format(value)}`,
    changeDisplay: change == null ? null : `${change > 0 ? '+' : ''}${changeFmt.format(change)}%`,
    trend,
  };
}

export function useXlmPrice() {
  const { i18n } = useTranslation();
  const [selectedPair, setSelectedPairState] = useState(readStoredPair);
  // { xlm: { eur: 0.25, ... }, xrp: { ... } }
  const [priceMap, setPriceMap] = useState({});
  const [changeMap, setChangeMap] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const loadedRef = useRef(false);

  const setSelectedPair = useCallback((key) => {
    setSelectedPairState(key);
    try { window.localStorage?.setItem(PAIR_STORAGE_KEY, key); } catch { /* noop */ }
  }, []);

  useEffect(() => {
    let isActive = true;
    const controller = new AbortController();
    const applyData = (data, at) => {
      const nextPrice = {};
      const nextChange = {};
      Object.entries(COIN_IDS).forEach(([coin, id]) => {
        const raw = data?.[id] || {};
        nextPrice[coin] = {};
        nextChange[coin] = {};
        XLM_PRICE_PAIRS.forEach((pair) => {
          nextPrice[coin][pair.currency] = raw?.[pair.currency];
          nextChange[coin][pair.currency] = raw?.[`${pair.currency}_24h_change`];
        });
      });
      setPriceMap(nextPrice);
      setChangeMap(nextChange);
      loadedRef.current = true;
      setError('');
      setUpdatedAt(new Date(at));
    };

    let inFlight = false;
    const fetchPrices = async () => {
      if (inFlight || isDocumentHidden()) return;
      const now = Date.now();
      const cache = readPriceCache();
      const decision = priceFetchDecision(cache, now);
      if (decision === 'cache') {
        if (cache.data) applyData(cache.data, cache.at || now);
        return;
      }
      if (decision === 'wait') {
        if (!loadedRef.current) setError('price.fetchFailed');
        return;
      }
      inFlight = true;
      const startedAt = now;
      let reqController = null;
      let timer = null;
      let timedOut = false;
      const abortRequest = () => reqController?.abort();
      if (!loadedRef.current) {
        setLoading(true);
        setError('');
      }
      try {
        const currencies = XLM_PRICE_PAIRS.map((pair) => pair.currency).join(',');
        // Zeitlimit wie im XLM-Verlauf (Review XD-24): eine haengende Anfrage gibt inFlight sonst nie frei. Ein
        // Zeitlimit zaehlt als Fehler, das Aushaengen nicht.
        reqController = new AbortController();
        controller.signal.addEventListener('abort', abortRequest, { once: true });
        timer = setTimeout(() => { timedOut = true; reqController.abort(); }, PRICE_FETCH_TIMEOUT_MS);
        const res = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${Object.values(COIN_IDS).join(',')}&vs_currencies=${currencies}&include_24hr_change=true`,
          { signal: reqController.signal }
        );
        if (!res.ok) throw new Error('price.fetchFailed');
        const data = await res.json();
        if (!isActive) return;
        const at = Date.now();
        // Kursdaten immer speichern, den Backoff nur aufheben, wenn kein spaeterer Fehler vermerkt ist (XD-13)
        notePriceSuccess(startedAt, { at, data });
        applyData(data, at);
      } catch (err) {
        if (!isActive || (err?.name === 'AbortError' && !timedOut)) return;
        // Fehler (meist 429 ohne CORS-Header) fuer alle Tabs vermerken.
        notePriceFailure();
        if (!loadedRef.current) setError(String(err?.message || 'price.fetchFailed'));
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', abortRequest);
        inFlight = false;
        if (isActive) setLoading(false);
      }
    };
    const onVisible = () => { if (!isDocumentHidden()) fetchPrices(); };
    fetchPrices();
    const id = setInterval(fetchPrices, REFRESH_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      isActive = false;
      controller.abort();
      clearInterval(id);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const pair = useMemo(
    () => XLM_PRICE_PAIRS.find((p) => p.key === selectedPair) || XLM_PRICE_PAIRS[0],
    [selectedPair]
  );

  // Gleiche Zahlensprache wie ueberall (utils/amountFormat.js): App-Sprache mit Browser-Region, in der Schweiz CH.
  const locale = numberLocale(i18n) || 'de';

  const xlm = useMemo(
    () => buildQuote(priceMap?.xlm?.[pair.currency], changeMap?.xlm?.[pair.currency], pair, locale),
    [changeMap, locale, pair, priceMap]
  );
  const xrp = useMemo(
    () => buildQuote(priceMap?.xrp?.[pair.currency], changeMap?.xrp?.[pair.currency], pair, locale),
    [changeMap, locale, pair, priceMap]
  );

  // Uhrzeit, bei einem Stand von einem anderen Tag mit Datum (Review XD-27)
  const updatedLabel = useMemo(() => {
    if (!updatedAt) return '';
    const today = new Date().toDateString() === updatedAt.toDateString();
    const opts = today ? { hour: '2-digit', minute: '2-digit' } : { dateStyle: 'short', timeStyle: 'short' };
    return new Intl.DateTimeFormat(locale, opts).format(updatedAt);
  }, [locale, updatedAt]);

  return {
    pairs: XLM_PRICE_PAIRS,
    selectedPair: pair.key,
    symbol: pair.symbol,
    value: xlm.value,
    locale,
    setSelectedPair,
    loading,
    error,
    priceDisplay: xlm.priceDisplay,
    changeDisplay: xlm.changeDisplay,
    trend: xlm.trend,
    updatedLabel,
    // XRP in derselben Waehrung wie der gewaehlte XLM-Kurs.
    xrp,
  };
}
