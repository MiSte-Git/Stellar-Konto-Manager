// XLM-Kurs (und XRP-Vergleichskurs in derselben Waehrung) inkl. 24h-Veraenderung, ueber den SKM-Server
// (GET /api/price/xlm, services/xlmPrice.js bzw. api/price.php; Plan lokal/plan-xlm-kurs-server.md, 18.12.2026).
// Der Browser fragt nie einen Kursanbieter direkt: Der Server holt den Kurs bei Coinbase, die Veraenderung bei
// CoinGecko, und liefert beides mit Stand (at). Abruf hoechstens jede Minute.
// Wird von der Titelleiste genutzt und ist damit auf allen Seiten verfuegbar. Weiterhin:
// - Ergebnis im localStorage teilen, damit mehrere Tabs nur einmal abrufen,
// - in verborgenen Tabs nicht abrufen (beim Sichtbarwerden nachholen),
// - nach Fehlern der eigenen API Abstand verdoppeln (bis 15 Minuten), auch tabuebergreifend.
// Alter des Kurses: bis 2 Minuten aktuell, danach mit Uhrzeit (Kurs von HH:MM, auch bei Gegenwerten), ab 20 Minuten
// nicht mehr als Kurs gezeigt (Entscheidung Michael 18.12.).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from './amountFormat.js';
import { apiUrl } from './apiBase.js';

export const XLM_PRICE_PAIRS = [
  { key: 'EUR', label: '€/XLM', currency: 'eur', symbol: '€' },
  { key: 'USD', label: '$/XLM', currency: 'usd', symbol: '$' },
  { key: 'CHF', label: 'CHF/XLM', currency: 'chf', symbol: 'CHF ' },
  { key: 'GBP', label: '£/XLM', currency: 'gbp', symbol: '£' },
  { key: 'RUB', label: '₽/XLM', currency: 'rub', symbol: '₽' },
];

// XLM ist der Hauptkurs, XRP wird zum Vergleich mitgeladen (Schluessel der Server-Antwort).
const COINS = ['xlm', 'xrp'];

const PAIR_STORAGE_KEY = 'SKM_XLM_PRICE_PAIR';
export const PRICE_CACHE_KEY = 'SKM_XLM_PRICE_CACHE';
export const REFRESH_MS = 60000;
export const MAX_BACKOFF_MS = 15 * 60000;
// Zeitlimit je Abruf bei der eigenen API, Kopfzeile und XLM-Verlauf gleich (Review XD-2, XD-24)
export const PRICE_FETCH_TIMEOUT_MS = 15 * 1000;
// Bis zu diesem Alter gilt der Kurs als aktuell, danach steht die Uhrzeit dabei (Entscheidung Michael 18.12.).
export const PRICE_FRESH_MS = 2 * 60000;
// Aeltester Stand, der noch als Kurs gezeigt wird (Entscheidung Michael 18.12.). Gilt fuer Daten aus dem Speicher
// (XD-27) und fuer den Stand, den ein offener Tab schon zeigt (Review XD-34).
export const PRICE_STALE_MS = 20 * 60000;
// Die 24h-Veraenderung kommt mit eigenem Stand (CoinGecko, Server-Cache 10 min); aelter als 1 h wird sie nicht gezeigt.
export const PRICE_CHANGE_MAX_AGE_MS = 60 * 60000;

// Spiegel im Speicher des Moduls (Review XD-25): ist localStorage gesperrt (Websitedaten blockiert, manche
// Privat-Modi), haelt der Backoff wenigstens innerhalb des Tabs, denn Kopfzeile und Verlauf teilen dieses Modul.
let memoryCache = {};
let storageBroken = false;

/**
 * Liest den geteilten Kurs-Cache: { at, fetchedAt, data, failCount, retryAt, failAt }. at ist der Stand der Daten
 * (Antwort), fetchedAt der Start des Abrufs, nach dem sich der Takt richtet (Review XD-35).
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

/**
 * Abstand der Uhr des Geraets zur Uhr des Servers in ms (Review XP-3), aus dem Date-Header der Antwort: Geraet minus
 * Server. Ohne lesbaren Header 0 (dann wie bisher). Header und Body gehoeren auch aus dem HTTP-Cache zusammen.
 */
export function clockOffsetFrom(res, now = Date.now()) {
  let raw = null;
  try { raw = res?.headers?.get?.('date'); } catch { raw = null; }
  const server = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(server) ? now - server : 0;
}

/** Antwort von /api/price/xlm mit allen Zeitpunkten auf der Uhr des Geraets (at + offset). */
export function localizePriceTimes(data, offset) {
  if (!data || typeof data !== 'object' || !offset) return data;
  const shift = (entry) => (entry && typeof entry === 'object' && Number.isFinite(entry.at) ? { ...entry, at: entry.at + offset } : entry);
  const rates = data.rates && typeof data.rates === 'object'
    ? Object.fromEntries(Object.entries(data.rates).map(([k, v]) => [k, shift(v)]))
    : data.rates;
  return { ...data, rates, change: shift(data.change) };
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

// Ereignis im selben Tab nach jedem Schreiben des Caches; andere Tabs melden sich ueber storage (Review XD-48)
export const PRICE_CACHE_EVENT = 'skm-xlm-price-cache';

function writePriceCache(next) {
  memoryCache = { ...next };
  const store = storage();
  if (!store) {
    storageBroken = true;
  } else {
    try {
      store.setItem(PRICE_CACHE_KEY, JSON.stringify(next));
      storageBroken = false;
    } catch {
      storageBroken = true;
    }
  }
  try { window.dispatchEvent(new Event(PRICE_CACHE_EVENT)); } catch { /* noop */ }
}

/**
 * Abo auf Aenderungen des Kurs-Caches (dieser Tab und andere Tabs), fuer useSyncExternalStore: Anzeigen wie die
 * Backoff-Uhrzeit folgen so einer Verlaengerung durch die Kopfzeile oder einen anderen Tab (Review XD-48).
 */
export function subscribePriceCache(onChange) {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e) => { if (!e || e.key === PRICE_CACHE_KEY || e.key === null) onChange(); };
  window.addEventListener(PRICE_CACHE_EVENT, onChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PRICE_CACHE_EVENT, onChange);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * Hat die Antwort des Servers fuer XLM einen Stand und in mindestens einer Waehrung der Kopfzeile eine Zahl > 0?
 * Sonst gilt sie als Fehler (XD-47).
 */
export function priceDataUsable(data) {
  const xlm = data?.rates?.xlm;
  if (!xlm || typeof xlm !== 'object' || !Number.isFinite(xlm.at) || xlm.at <= 0) return false;
  const values = xlm.values;
  if (!values || typeof values !== 'object') return false;
  return XLM_PRICE_PAIRS.some((pair) => {
    const v = values[pair.currency];
    return typeof v === 'number' && Number.isFinite(v) && v > 0;
  });
}

/**
 * Stand einer Server-Angabe auf der Uhr des Geraets. Die Zeitpunkte sind vorher mit clockOffsetFrom auf die Uhr des
 * Geraets umgerechnet (Review XP-3); was danach noch in der Zukunft liegt (Rundung des Date-Headers auf Sekunden), gilt
 * als jetzt.
 */
export function serverStand(at, now) {
  const t = Number(at);
  if (!Number.isFinite(t) || t <= 0) return 0;
  return Math.min(t, now);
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
    // Im Backoff nur Daten zeigen, die hoechstens PRICE_STALE_MS alt sind; ein Kurs von gestern wuerde sonst als
    // aktuell erscheinen (Review XD-27)
    return priceStandUsable(at, now) && cache?.data ? 'cache' : 'wait';
  }
  // Frische ab dem Start des Abrufs, nicht ab der Antwort: sonst faellt bei einer Antwortzeit ueber 1 s jeder zweite
  // Takt aus (Review XD-35). Aeltere Eintraege ohne fetchedAt nutzen at. Ein Zeitpunkt in der Zukunft (Uhr war
  // vorgestellt) gilt nicht als frisch (XD-15).
  const fetchedAt = Number(cache?.fetchedAt) || at;
  if (cache?.data && at && fetchedAt && fetchedAt <= now && now - fetchedAt < REFRESH_MS - 1000) {
    // Eben gefragt, aber der Stand des Servers ist zu alt: nicht als Kurs zeigen und nicht sofort neu fragen, der
    // naechste Takt fragt (Review XP-2; at ist seit 18.12. der Stand des Servers, nicht mehr der Empfang hier)
    return priceStandUsable(at, now) ? 'cache' : 'wait';
  }
  return 'fetch';
}

/** Darf ein Stand von `at` noch als Kurs gezeigt werden? Nicht aelter als PRICE_STALE_MS, nicht in der Zukunft. */
export function priceStandUsable(at, now) {
  const t = Number(at) || 0;
  return t > 0 && t <= now && now - t <= PRICE_STALE_MS;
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

/** Steht die Kursabfrage gerade im gemeinsamen Backoff? */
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
  const { t, i18n } = useTranslation(['common']);
  const [selectedPair, setSelectedPairState] = useState(readStoredPair);
  // { xlm: { eur: 0.25, ... }, xrp: { ... } }
  const [priceMap, setPriceMap] = useState({});
  const [changeMap, setChangeMap] = useState({});
  // Anfangs laedt die Kopfzeile, bis der Effekt Cache, Sperre oder Abruf entschieden hat: sonst stuende vor dem ersten
  // Effekt weder Laden noch Fehler da (Review XD-47)
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  // Uhr fuer das Alter des Kurses (aktuell, Kurs von HH:MM, nicht verfuegbar), jede Minute neu
  const [clockNow, setClockNow] = useState(() => Date.now());
  const loadedRef = useRef(false);
  // Stand des angezeigten Kurses als Ref, denn fetchPrices liest ihn im Intervall (Review XD-34)
  const shownAtRef = useRef(0);

  // Waehrungswahl aus einem anderen Tab uebernehmen (Review XD-40)
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStorage = (e) => {
      if (e.key !== PAIR_STORAGE_KEY) return;
      if (e.newValue && XLM_PRICE_PAIRS.some((p) => p.key === e.newValue)) setSelectedPairState(e.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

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
      const now = Date.now();
      // Veraenderung nur mit eigenem, nicht zu altem Stand; XRP nur, solange sein Stand als Kurs gilt
      const changeAt = serverStand(data?.change?.at, now);
      const changeOk = changeAt > 0 && now - changeAt <= PRICE_CHANGE_MAX_AGE_MS;
      COINS.forEach((coin) => {
        const entry = data?.rates?.[coin];
        const coinAt = serverStand(entry?.at, now);
        const coinOk = coin === 'xlm' || priceStandUsable(coinAt, now);
        nextPrice[coin] = {};
        nextChange[coin] = {};
        XLM_PRICE_PAIRS.forEach((pair) => {
          const v = coinOk ? entry?.values?.[pair.currency] : undefined;
          nextPrice[coin][pair.currency] = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
          const c = changeOk ? data?.change?.values?.[coin]?.[pair.currency] : undefined;
          nextChange[coin][pair.currency] = typeof c === 'number' && Number.isFinite(c) ? c : undefined;
        });
      });
      setClockNow(now);
      setPriceMap(nextPrice);
      setChangeMap(nextChange);
      loadedRef.current = true;
      shownAtRef.current = at;
      setError('');
      setUpdatedAt(new Date(at));
    };
    // Kein Abruf moeglich (Backoff oder Fehler): Ist der gezeigte Stand zu alt, wird er nicht weiter als Kurs gezeigt,
    // sondern als nicht verfuegbar (Review XD-34). Sonst bleibt er mit seiner Uhrzeit stehen.
    const clearShown = () => {
      setPriceMap({});
      setChangeMap({});
      setUpdatedAt(null);
      loadedRef.current = false;
      shownAtRef.current = 0;
    };
    const noteUnavailable = (message, now) => {
      if (loadedRef.current && priceStandUsable(shownAtRef.current, now)) return;
      if (loadedRef.current) clearShown();
      setError(message);
    };

    let inFlight = false;
    const fetchPrices = async () => {
      if (inFlight || isDocumentHidden()) return;
      const now = Date.now();
      const stored = readPriceCache();
      // Daten im frueheren Format (CoinGecko direkt, vor dem 18.12.2026) oder unbrauchbare Daten gelten als fehlend
      const cache = priceDataUsable(stored.data) ? stored : { ...stored, data: undefined };
      const decision = priceFetchDecision(cache, now);
      if (decision === 'cache') {
        if (cache.data) applyData(cache.data, cache.at || now);
        setLoading(false);
        return;
      }
      if (decision === 'wait') {
        noteUnavailable('price.fetchFailed', now);
        setLoading(false);
        return;
      }
      // Zurueck aus einem versteckten Tab oder dem Ruhezustand: Ein zu alter Stand wird schon waehrend des Abrufs nicht
      // mehr als Kurs gezeigt, sondern als Laden (Review XD-46). Sonst stuende er bis zum Zeitlimit von 15 s da.
      if (loadedRef.current && !priceStandUsable(shownAtRef.current, now)) clearShown();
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
        // Zeitlimit wie im XLM-Verlauf (Review XD-24): eine haengende Anfrage gibt inFlight sonst nie frei. Ein
        // Zeitlimit zaehlt als Fehler, das Aushaengen nicht.
        reqController = new AbortController();
        controller.signal.addEventListener('abort', abortRequest, { once: true });
        timer = setTimeout(() => { timedOut = true; reqController.abort(); }, PRICE_FETCH_TIMEOUT_MS);
        const res = await fetch(apiUrl('price/xlm'), { signal: reqController.signal, headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error('price.fetchFailed');
        // Zeitpunkte auf die Uhr des Geraets umrechnen, bevor sie gespeichert oder verglichen werden (Review XP-3)
        const data = localizePriceTimes(await res.json(), clockOffsetFrom(res));
        if (!isActive) return;
        // Antwort ohne Zahl fuer XLM (leer, Teilantwort, Proxy): Fehler mit Backoff statt dauerhaft Laedt (XD-47)
        if (!priceDataUsable(data)) throw new Error('price.fetchFailed');
        // Stand ist der des Servers (Abruf bei Coinbase), nicht der Empfang hier
        const at = serverStand(data.rates.xlm.at, Date.now());
        // Kursdaten immer speichern, den Backoff nur aufheben, wenn kein spaeterer Fehler vermerkt ist (XD-13)
        notePriceSuccess(startedAt, { at, fetchedAt: startedAt, data });
        // Der Server liefert bei eigenen Fehlern den letzten Stand; ist der zu alt, gilt er nicht als Kurs. Das ist
        // kein Fehler der Abfrage hier (kein Backoff), die Daten werden fuer andere Tabs trotzdem gespeichert.
        if (!priceStandUsable(at, Date.now())) {
          noteUnavailable('price.fetchFailed', Date.now());
          return;
        }
        applyData(data, at);
      } catch (err) {
        if (!isActive || (err?.name === 'AbortError' && !timedOut)) return;
        // Fehler der eigenen API (Netz, 503 ohne Stand, unlesbare Antwort) fuer alle Tabs vermerken.
        notePriceFailure();
        noteUnavailable(String(err?.message || 'price.fetchFailed'), Date.now());
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', abortRequest);
        inFlight = false;
        if (isActive) setLoading(false);
      }
    };
    const onVisible = () => { if (!isDocumentHidden()) { setClockNow(Date.now()); fetchPrices(); } };
    fetchPrices();
    const id = setInterval(() => { setClockNow(Date.now()); fetchPrices(); }, REFRESH_MS);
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

  // Alter des gezeigten Kurses: bis 2 Minuten aktuell, danach Kurs von HH:MM (auch bei Gegenwerten)
  const stale = !!updatedAt && clockNow - updatedAt.getTime() > PRICE_FRESH_MS;
  const staleNote = stale && updatedLabel
    ? t('common:xlmPrice.staleAt', { time: updatedLabel, defaultValue: 'Kurs von {{time}}' })
    : '';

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
    stale,
    staleNote,
    // XRP in derselben Waehrung wie der gewaehlte XLM-Kurs.
    xrp,
  };
}
