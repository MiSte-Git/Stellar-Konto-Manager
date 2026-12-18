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
// Format der Kursdaten im Speicher: 2 = Zeitpunkte des Servers (Review XC3-1). Andere gelten als fehlend.
export const PRICE_CACHE_VERSION = 2;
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

// Hoechstes Age, das angenommen wird (eine Antwort aus einem HTTP-Cache, Review XC-4)
const MAX_AGE_HEADER_S = 24 * 60 * 60;

/**
 * Abstand der Uhr des Geraets zur Uhr des Servers in ms (Review XP-3), aus dem Date-Header der Antwort: Geraet minus
 * Server. Ohne lesbaren Header 0 (dann wie bisher). Kommt die Antwort aus einem HTTP-Cache, ist Date ihre Entstehung
 * und Age die Zeit seither; beides zusammen ist die Uhr des Servers jetzt (Review XC-4). Age nur als ganze Zahl.
 */
export function clockOffsetFrom(res, now = Date.now()) {
  let raw = null;
  let age = null;
  try {
    raw = res?.headers?.get?.('date');
    age = res?.headers?.get?.('age');
  } catch {
    raw = null;
    age = null;
  }
  const server = typeof raw === 'string' ? Date.parse(raw) : NaN;
  if (!Number.isFinite(server)) return 0;
  const ageS = typeof age === 'string' && /^\d{1,9}$/.test(age.trim()) ? Math.min(Number(age.trim()), MAX_AGE_HEADER_S) : 0;
  return now - (server + ageS * 1000);
}

// --- Uhr des Servers (Review XC3-1 bis XC3-4) ---
// Alle Zeitpunkte der Kursdaten bleiben Zeitpunkte des Servers. Ihr Alter misst der Tab an einer Schaetzung der Uhr
// des Servers: dem hoeheren von zwei Werten,
// - Anker aus der letzten Antwort plus performance.now() seither (monoton, eine verstellte Geraeteuhr aendert ihn nicht),
// - Uhr des Geraets minus gespeichertem Versatz (gilt auch nach dem Ruhezustand, wenn performance.now() stand, und in
//   Tabs ohne eigene Antwort).
// Beide liegen hoechstens bei der wahren Uhr des Servers (Date ist auf Sekunden abgerundet, Laufzeit kommt hinzu), der
// hoehere ist also der bessere. Eine verspaetete Antwort setzt die Schaetzung nicht zurueck.

// Weicht ein neu gemessener Versatz um mehr als das vom gespeicherten ab, wurde die Uhr des Geraets verstellt.
const OFFSET_JUMP_MS = 60000;
let tabAnchor = null; // { srv, perf }

function perfNow() {
  try {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : null;
  } catch {
    return null;
  }
}

/** Nur fuer Tests: Anker des Tabs verwerfen. */
export function resetServerClockForTests() {
  tabAnchor = null;
}

/** Schaetzung der Uhr des Servers jetzt (ms). */
export function serverNow(deviceNow = Date.now()) {
  const off = Number(readPriceCache().offset);
  const dateEst = deviceNow - (Number.isFinite(off) ? off : 0);
  const p = perfNow();
  const perfEst = tabAnchor && p != null ? tabAnchor.srv + (p - tabAnchor.perf) : -Infinity;
  return Math.max(dateEst, perfEst);
}

/**
 * Uhr des Servers beim Empfang einer Antwort: Date plus Age, oder null ohne lesbaren Date-Header. Age nur als ganze
 * Zahl bis 24 h (Review XC-4).
 */
export function responseServerNow(res) {
  let raw = null;
  let age = null;
  try {
    raw = res?.headers?.get?.('date');
    age = res?.headers?.get?.('age');
  } catch {
    return null;
  }
  const server = typeof raw === 'string' ? Date.parse(raw) : NaN;
  if (!Number.isFinite(server)) return null;
  const ageS = typeof age === 'string' && /^\d{1,9}$/.test(age.trim()) ? Math.min(Number(age.trim()), MAX_AGE_HEADER_S) : 0;
  return server + ageS * 1000;
}

/**
 * Antwort empfangen: Anker des Tabs nachziehen, wenn die Antwort eine hoehere Uhr des Servers zeigt (eine verspaetete
 * Antwort zeigt eine niedrigere und aendert nichts, Review XC3-4). Rueckgabe: gemessener Versatz Geraet minus Server.
 */
export function noteServerClock(srvAtReceipt, deviceAtReceipt = Date.now()) {
  const p = perfNow();
  if (p != null) {
    const cur = tabAnchor ? tabAnchor.srv + (p - tabAnchor.perf) : -Infinity;
    if (srvAtReceipt >= cur) tabAnchor = { srv: srvAtReceipt, perf: p };
  }
  return deviceAtReceipt - srvAtReceipt;
}

/**
 * Versatz fuer den geteilten Speicher: der kleinere aus gespeichertem und gemessenem (Laufzeit macht ihn nur groesser),
 * ausser die Uhr des Geraets wurde verstellt (Abweichung ueber OFFSET_JUMP_MS): dann der gemessene.
 */
export function nextStoredOffset(stored, measured) {
  if (!Number.isFinite(measured)) return Number.isFinite(stored) ? stored : 0;
  if (!Number.isFinite(stored) || Math.abs(measured - stored) > OFFSET_JUMP_MS) return measured;
  return Math.min(stored, measured);
}

/**
 * Entfernt Angaben, deren Stand nach der Uhr des Servers beim Empfang mehr als PRICE_FUTURE_TOLERANCE_MS in der Zukunft
 * liegt (Review XC3-3): sie werden weder gespeichert noch mit anderen Staenden verglichen.
 */
export function dropImplausible(data, srvNowAtReceipt) {
  if (!data || typeof data !== 'object') return data;
  const ok = (e) => e && typeof e === 'object' && Number.isFinite(e.at) && e.at > 0 && e.at <= srvNowAtReceipt + PRICE_FUTURE_TOLERANCE_MS;
  const rates = {};
  if (data.rates && typeof data.rates === 'object') {
    COINS.forEach((coin) => { if (ok(data.rates[coin])) rates[coin] = data.rates[coin]; });
  }
  return { ...data, rates, change: ok(data.change) ? data.change : null };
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

// Wie weit ein Stand nach der Uhr des Geraets in der Zukunft liegen darf und dann als jetzt gilt (Rundung des
// Date-Headers, Antwort ohne Date bei leicht nachgehender Uhr). Weiter in der Zukunft: die Uhr wurde seit dem Empfang
// zurueckgestellt, der Stand ist nicht einzuordnen und gilt nicht (Review XC2-1).
export const PRICE_FUTURE_TOLERANCE_MS = 2 * 60000;

/**
 * Stand einer Server-Angabe auf der Uhr des Geraets. Die Zeitpunkte sind vorher mit clockOffsetFrom auf die Uhr des
 * Geraets umgerechnet (Review XP-3); was danach bis PRICE_FUTURE_TOLERANCE_MS in der Zukunft liegt, gilt als jetzt,
 * was weiter in der Zukunft liegt, als fehlend (0).
 */
export function serverStand(at, now) {
  const t = Number(at);
  if (!Number.isFinite(t) || t <= 0) return 0;
  if (t > now + PRICE_FUTURE_TOLERANCE_MS) return 0;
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
export function priceFetchDecision(cache, now, srvNow = now) {
  const at = Number(cache?.at) || 0;
  // Takt und Sperre nach der Uhr des Geraets (fetchedAt, retryAt), das Alter des Stands nach der Uhr des Servers
  // (srvNow, Review XC3-1 bis XC3-4)
  if (activeRetryAt(cache, now)) {
    // Im Backoff nur Daten zeigen, die hoechstens PRICE_STALE_MS alt sind; ein Kurs von gestern wuerde sonst als
    // aktuell erscheinen (Review XD-27)
    return priceStandUsable(at, srvNow) && cache?.data ? 'cache' : 'wait';
  }
  // Frische ab dem Start des Abrufs, nicht ab der Antwort: sonst faellt bei einer Antwortzeit ueber 1 s jeder zweite
  // Takt aus (Review XD-35). Aeltere Eintraege ohne fetchedAt nutzen at. Ein Zeitpunkt in der Zukunft (Uhr war
  // vorgestellt) gilt nicht als frisch (XD-15).
  const fetchedAt = Number(cache?.fetchedAt) || at;
  if (cache?.data && at && fetchedAt && fetchedAt <= now && now - fetchedAt < REFRESH_MS - 1000) {
    // Eben gefragt, aber der Stand des Servers ist zu alt: nicht als Kurs zeigen und nicht sofort neu fragen, der
    // naechste Takt fragt (Review XP-2; at ist seit 18.12. der Stand des Servers, nicht mehr der Empfang hier)
    return priceStandUsable(at, srvNow) ? 'cache' : 'wait';
  }
  return 'fetch';
}

/**
 * Darf ein Stand von `at` (Uhr des Servers) noch als Kurs gezeigt werden? Nicht aelter als PRICE_STALE_MS, hoechstens
 * PRICE_FUTURE_TOLERANCE_MS in der Zukunft (gilt dann als jetzt).
 */
export function priceStandUsable(at, now) {
  const t = serverStand(at, now);
  return t > 0 && now - t <= PRICE_STALE_MS;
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
 * Neuester Stand je Kurs und je Veraenderung aus zwei Antworten (Review XC-6): Eine spaete Antwort mit aelterem Stand
 * setzt den Kurs nicht zurueck. Eine Angabe, die nur die aeltere Antwort hat, bleibt mit ihrem Stand (die Anzeige
 * prueft ihr Alter). Ist eine Seite unbrauchbar, gilt die andere.
 */
export function mergePriceData(prev, next) {
  if (!priceDataUsable(prev)) return next;
  if (!priceDataUsable(next)) return prev;
  // at ist der Zeitpunkt des Servers, unabhaengig von der Uhr des Geraets (Review XC2-1, XC3-1)
  const pick = (a, b) => {
    const okA = a && typeof a === 'object' && Number.isFinite(a.at);
    const okB = b && typeof b === 'object' && Number.isFinite(b.at);
    if (!okB) return okA ? a : undefined;
    if (!okA) return b;
    return b.at >= a.at ? b : a;
  };
  const rates = {};
  COINS.forEach((coin) => {
    const v = pick(prev.rates?.[coin], next.rates?.[coin]);
    if (v) rates[coin] = v;
  });
  return { ...next, rates, change: pick(prev.change, next.change) ?? null };
}

/**
 * Erfolg eines Abrufs der eigenen API, der um startedAt begann: hebt den Backoff nur auf, wenn kein Fehler nach diesem
 * Start vermerkt wurde. Sonst wuerde eine Antwort, die schon unterwegs war, die Sperre eines spaeteren Fehlers (in
 * diesem oder einem anderen Tab) loeschen und die Verdoppelung immer wieder zuruecksetzen (Review XD-13). extra:
 * weitere Felder (Kursdaten der Kopfzeile: data, fetchedAt). data wird mit dem gespeicherten Stand zusammengefuehrt
 * (je Angabe der neueste, Review XC-6), fetchedAt waechst nur. Rueckgabe: der Cache danach.
 */
export function notePriceSuccess(startedAt, extra = null) {
  const prev = readPriceCache();
  const failAt = Number(prev.failAt) || 0;
  const nowMs = Date.now();
  // Ein Fehlerzeitpunkt in der Zukunft stammt von einer vorgestellten Uhr und zaehlt nicht (Review XD-23)
  const clear = !failAt || failAt <= startedAt || failAt > nowMs;
  const next = clear ? { ...prev, failCount: 0, retryAt: 0, failAt: 0 } : { ...prev };
  if (extra) {
    const { offsetMeasured, ...add } = extra;
    if (extra.data) {
      // Nur Daten im aktuellen Format zusammenfuehren; aeltere Formate hatten Zeitpunkte auf der Uhr des Geraets und
      // gelten als fehlend (Review XC3-1). Backoff und Takt bleiben.
      const prevData = prev.v === PRICE_CACHE_VERSION && priceDataUsable(prev.data) ? prev.data : null;
      const data = prevData ? mergePriceData(prevData, extra.data) : extra.data;
      add.v = PRICE_CACHE_VERSION;
      add.data = data;
      add.at = Number(data?.rates?.xlm?.at) || 0;
      add.offset = nextStoredOffset(Number(prev.offset), offsetMeasured);
      // Ein Abrufzeitpunkt in der Zukunft (vorgestellte Uhr) zaehlt nicht
      const prevFetched = Number(prev.fetchedAt) || 0;
      const own = Number(extra.fetchedAt) || 0;
      add.fetchedAt = prevFetched <= nowMs ? Math.max(prevFetched, own) : own;
    }
    Object.assign(next, add);
  }
  if (extra || (clear && (prev.failCount || prev.retryAt || prev.failAt))) writePriceCache(next);
  return next;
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

/** Uhrzeit eines Stands, bei einem anderen Tag mit Datum (Review XD-27). */
function standLabel(at, now, locale) {
  const d = new Date(at);
  const today = new Date(now).toDateString() === d.toDateString();
  const opts = today ? { hour: '2-digit', minute: '2-digit' } : { dateStyle: 'short', timeStyle: 'short' };
  return new Intl.DateTimeFormat(locale, opts).format(d);
}

/**
 * Naechster Zeitpunkt, an dem sich die Anzeige allein durch das Alter aendert (aktuell -> Kurs von HH:MM -> kein Kurs,
 * Veraenderung faellt weg), oder 0. Damit wechselt die Anzeige auf die Sekunde, nicht erst im Minutentakt (Review XC-1).
 */
export function nextAgeChangeAt(data, now) {
  if (!data || typeof data !== 'object') return 0;
  const points = [];
  COINS.forEach((coin) => {
    const at = serverStand(data.rates?.[coin]?.at, now);
    if (at) points.push(at + PRICE_FRESH_MS, at + PRICE_STALE_MS);
  });
  const changeAt = serverStand(data.change?.at, now);
  if (changeAt) points.push(changeAt + PRICE_CHANGE_MAX_AGE_MS);
  const next = points.filter((p) => p >= now);
  return next.length ? Math.min(...next) : 0;
}

/**
 * Anzeige eines Coins zum Zeitpunkt now: Kurs nur mit eigenem Stand bis PRICE_STALE_MS, Veraenderung nur neben einem
 * Kurs und mit eigenem Stand bis PRICE_CHANGE_MAX_AGE_MS, Uhrzeit nur bei einem Kurs (Review XC-2, XC-3, XC-7).
 */
function coinView(data, coin, now, pair, locale) {
  const entry = data?.rates?.[coin];
  const at = serverStand(entry?.at, now);
  const raw = priceStandUsable(at, now) ? entry?.values?.[pair.currency] : undefined;
  const value = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
  const changeAt = serverStand(data?.change?.at, now);
  const changeOk = value != null && changeAt > 0 && now - changeAt <= PRICE_CHANGE_MAX_AGE_MS;
  const rawChange = changeOk ? data?.change?.values?.[coin]?.[pair.currency] : undefined;
  const change = typeof rawChange === 'number' && Number.isFinite(rawChange) ? rawChange : null;
  const quote = buildQuote(value, change, pair, locale);
  const updatedLabel = value != null ? standLabel(at, now, locale) : '';
  return { ...quote, at: value != null ? at : null, updatedLabel, stale: value != null && now - at > PRICE_FRESH_MS };
}

export function useXlmPrice() {
  const { t, i18n } = useTranslation(['common']);
  const [selectedPair, setSelectedPairState] = useState(readStoredPair);
  // Letzte Antwort, Zeitpunkte auf der Uhr des Geraets. Was davon gezeigt wird, entscheidet das Alter jeder Angabe zum
  // Zeitpunkt clockNow (Review XC-1 bis XC-3), nicht der Zeitpunkt des Einlesens.
  const [shown, setShown] = useState(null);
  // Anfangs laedt die Kopfzeile, bis der Effekt Cache, Sperre oder Abruf entschieden hat: sonst stuende vor dem ersten
  // Effekt weder Laden noch Fehler da (Review XD-47)
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState('');
  // Uhr des Servers (Schaetzung, siehe serverNow) zum Zeitpunkt der Anzeige
  const [clockNow, setClockNow] = useState(() => serverNow());
  // Gezeigte Daten als Ref, denn fetchPrices liest sie im Intervall (Review XD-34)
  const shownRef = useRef(null);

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
    // Nie einen aelteren Stand ueber einen neueren legen, auch nicht aus dem Speicher (Review XC-6)
    const show = (data) => {
      const next = shownRef.current ? mergePriceData(shownRef.current, data) : data;
      shownRef.current = next;
      setShown(next);
      setClockNow(serverNow());
    };
    const xlmStandUsable = (now) => priceStandUsable(serverStand(shownRef.current?.rates?.xlm?.at, now), now);

    let inFlight = false;
    const fetchPrices = async () => {
      if (inFlight || isDocumentHidden()) return;
      const now = Date.now();
      const srvNow = serverNow(now);
      const stored = readPriceCache();
      // Daten in einem frueheren Format (CoinGecko direkt vor dem 18.12.2026, Zeitpunkte auf der Uhr des Geraets bis
      // Review XC3-1) oder unbrauchbare Daten gelten als fehlend
      const cache = stored.v === PRICE_CACHE_VERSION && priceDataUsable(stored.data) ? stored : { ...stored, data: undefined };
      const decision = priceFetchDecision(cache, now, srvNow);
      if (decision === 'cache') {
        if (cache.data) show(cache.data);
        setFetchError('');
        setLoading(false);
        return;
      }
      if (decision === 'wait') {
        // Ob der gezeigte Stand noch gilt, entscheidet sein Alter (Ableitung unten), nicht der Fehler. Gespeicherte
        // Teildaten (etwa noch gueltiges XRP neben zu altem XLM) uebernehmen, ohne neu zu fragen (Review XC2-4).
        if (cache.data) show(cache.data);
        setFetchError('price.fetchFailed');
        setClockNow(srvNow);
        setLoading(false);
        return;
      }
      // Zurueck aus einem versteckten Tab oder dem Ruhezustand: Ein zu alter Stand wird schon waehrend des Abrufs nicht
      // mehr als Kurs gezeigt, sondern als Laden (Review XD-46). Sonst stuende er bis zum Zeitlimit von 15 s da.
      inFlight = true;
      const startedAt = now;
      let reqController = null;
      let timer = null;
      let timedOut = false;
      const abortRequest = () => reqController?.abort();
      if (!xlmStandUsable(srvNow)) {
        setLoading(true);
        setFetchError('');
      }
      try {
        // Zeitlimit wie im XLM-Verlauf (Review XD-24): eine haengende Anfrage gibt inFlight sonst nie frei. Ein
        // Zeitlimit zaehlt als Fehler, das Aushaengen nicht.
        reqController = new AbortController();
        controller.signal.addEventListener('abort', abortRequest, { once: true });
        timer = setTimeout(() => { timedOut = true; reqController.abort(); }, PRICE_FETCH_TIMEOUT_MS);
        // no-cache: der Browser fragt den Server immer neu oder laesst sich die Antwort bestaetigen, damit Date zum
        // Stand passt (Review XC-4)
        const res = await fetch(apiUrl('price/xlm'), { signal: reqController.signal, cache: 'no-cache', headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error('price.fetchFailed');
        const json = await res.json();
        if (!isActive) return;
        // Uhr des Servers beim Empfang (Date plus Age); ohne Date die des Geraets. Zeitpunkte bleiben die des Servers;
        // unplausible Staende (weit in der Zukunft) werden verworfen (Review XC3-1 bis XC3-4)
        const received = Date.now();
        const srvAtReceipt = responseServerNow(res) ?? received;
        const offsetMeasured = noteServerClock(srvAtReceipt, received);
        const data = dropImplausible(json, srvAtReceipt);
        // Antwort ohne Zahl fuer XLM (leer, Teilantwort, Proxy): Fehler mit Backoff statt dauerhaft Laedt (XD-47)
        if (!priceDataUsable(data)) throw new Error('price.fetchFailed');
        // Kursdaten immer speichern (je Angabe der neueste Stand), den Backoff nur aufheben, wenn kein spaeterer Fehler
        // vermerkt ist (XD-13). Gezeigt wird der zusammengefuehrte Stand, nicht die eigene, vielleicht spaetere Antwort.
        const written = notePriceSuccess(startedAt, { fetchedAt: startedAt, data, offsetMeasured });
        show(priceDataUsable(written?.data) ? written.data : data);
        // Der Server liefert bei eigenen Fehlern den letzten Stand; ist der zu alt, gilt er nicht als Kurs (Ableitung
        // unten). Das ist kein Fehler der Abfrage hier (kein Backoff).
        setFetchError('');
      } catch (err) {
        if (!isActive || (err?.name === 'AbortError' && !timedOut)) return;
        // Fehler der eigenen API (Netz, 503 ohne Stand, unlesbare Antwort) fuer alle Tabs vermerken.
        notePriceFailure();
        setFetchError(String(err?.message || 'price.fetchFailed'));
        setClockNow(serverNow());
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', abortRequest);
        inFlight = false;
        if (isActive) setLoading(false);
      }
    };
    const onVisible = () => { if (!isDocumentHidden()) { setClockNow(serverNow()); fetchPrices(); } };
    fetchPrices();
    const id = setInterval(() => { setClockNow(serverNow()); fetchPrices(); }, REFRESH_MS);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      isActive = false;
      controller.abort();
      clearInterval(id);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Anzeige an der naechsten Altersgrenze neu berechnen, unabhaengig vom Abruf (Review XC-1). Die Grenze zaehlt ab dem
  // gezeigten clockNow, nicht ab jetzt: Ist sie zwischen Rendern und Effekt schon verstrichen, wird sofort nachgezogen
  // (Review XC2-2).
  useEffect(() => {
    const next = nextAgeChangeAt(shown, clockNow);
    if (!next) return undefined;
    const id = setTimeout(() => setClockNow(serverNow()), Math.max(0, next - serverNow() + 1));
    return () => clearTimeout(id);
  }, [shown, clockNow]);

  const pair = useMemo(
    () => XLM_PRICE_PAIRS.find((p) => p.key === selectedPair) || XLM_PRICE_PAIRS[0],
    [selectedPair]
  );

  // Gleiche Zahlensprache wie ueberall (utils/amountFormat.js): App-Sprache mit Browser-Region, in der Schweiz CH.
  const locale = numberLocale(i18n) || 'de';

  const view = useMemo(() => {
    const note = (c) => (c.stale && c.updatedLabel
      ? t('common:xlmPrice.staleAt', { time: c.updatedLabel, defaultValue: 'Kurs von {{time}}' })
      : '');
    const xlm = coinView(shown, 'xlm', clockNow, pair, locale);
    const xrp = coinView(shown, 'xrp', clockNow, pair, locale);
    return {
      xlm: { ...xlm, staleNote: note(xlm) },
      xrp: { ...xrp, staleNote: note(xrp) },
      standUsable: priceStandUsable(serverStand(shown?.rates?.xlm?.at, clockNow), clockNow),
    };
  }, [clockNow, locale, pair, shown, t]);

  // Fehler nur, solange kein gueltiger XLM-Stand da ist; ein gueltiger Stand ohne die gewaehlte Waehrung zeigt n/a
  const error = loading || view.standUsable ? '' : (fetchError || 'price.fetchFailed');

  return {
    pairs: XLM_PRICE_PAIRS,
    selectedPair: pair.key,
    symbol: pair.symbol,
    value: view.xlm.value,
    locale,
    setSelectedPair,
    loading,
    error,
    priceDisplay: view.xlm.priceDisplay,
    changeDisplay: view.xlm.changeDisplay,
    trend: view.xlm.trend,
    // Stand des XLM-Kurses; Alter bis 2 Minuten aktuell, danach Kurs von HH:MM (auch bei Gegenwerten)
    updatedLabel: view.xlm.updatedLabel,
    stale: view.xlm.stale,
    staleNote: view.xlm.staleNote,
    // XRP in derselben Waehrung wie der gewaehlte XLM-Kurs, mit eigenem Stand (Review XC-2)
    xrp: view.xrp,
  };
}
