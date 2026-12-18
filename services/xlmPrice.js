// XLM-Kurs ueber den SKM-Server (Plan lokal/plan-xlm-kurs-server.md, Entscheidung Michael 18.12.2026, Review XD-29).
// Der Browser fragt nur noch SKM; der Server holt
// - den aktuellen Kurs von XLM und XRP bei Coinbase (/v2/exchange-rates, ohne Schluessel, Cache 60 s),
// - die 24h-Veraenderung bei CoinGecko (simple/price, Demo-Key, Cache 10 min),
// - den Verlauf von XLM bei CoinGecko (market_chart je Waehrung und Quelle, nur auf Anfrage, lange Cache-Zeiten).
// Abgerufen wird lazy: Ist ein Stand abgelaufen, holt ihn die naechste Anfrage, gleichzeitige Anfragen bekommen den
// letzten Stand (laeuft schon ein Abruf und gibt es noch keinen Stand: 503). Feste URLs ohne Nutzereingabe, Zeitlimit
// 10 s, Antwort hoechstens 512 KB, keine Weiterleitungen. Antworten werden streng gelesen und nie roh durchgereicht.
// CoinGecko hat ein hartes Monatsbudget je Art (Veraenderung 4'600, Verlauf 4'400, zusammen 9'000; Review XP-1),
// beide Quellen einen eigenen Backoff.
// Pendant: api/price.php, gemeinsame Faelle test/assets/xlm-price.json. Nur Node-Dev: Zustand im Speicher je Prozess.

const FIXTURE_CONSTANTS = Object.freeze({
  currencies: Object.freeze(['usd', 'eur', 'chf', 'gbp', 'rub']),
  ratesTtlMs: 60 * 1000,
  changeTtlMs: 10 * 60 * 1000,
  historyTtlMs: Object.freeze({ '24h': 30 * 60 * 1000, '7d': 60 * 60 * 1000, daily: 6 * 60 * 60 * 1000 }),
  maxServedAgeMs: 24 * 60 * 60 * 1000,
  // Getrennte Zaehler je Art (Review XP-1): Last auf den Verlauf kann die 24h-Veraenderung nicht aufbrauchen.
  budgetChangeLimit: 4600,
  budgetHistoryLimit: 4400,
  maxBackoffMs: 15 * 60 * 1000,
  fetchTimeoutMs: 10 * 1000,
  maxResponseBytes: 512 * 1024,
  maxPoints: 1000,
});

const CURRENCIES = FIXTURE_CONSTANTS.currencies;
const COINS = Object.freeze({ xlm: { coinbase: 'XLM', gecko: 'stellar' }, xrp: { coinbase: 'XRP', gecko: 'ripple' } });
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_SOURCES = Object.freeze({
  '24h': Object.freeze({ days: '1', interval: null, spanMs: DAY_MS }),
  '7d': Object.freeze({ days: '7', interval: null, spanMs: 7 * DAY_MS }),
  daily: Object.freeze({ days: '365', interval: 'daily', spanMs: 365 * DAY_MS }),
});
const BACKOFF_BASE_MS = 60 * 1000;
// Dezimalzahl wie Coinbase sie liefert: keine fuehrenden Nullen, kein Exponent, kein Vorzeichen, hoechstens 12 Stellen
// vor dem Komma.
const DECIMAL_RE = /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,40})?$/;
const CHANGE_MIN_EXCLUSIVE = -100;
const CHANGE_MAX = 100000;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Kurse aus /v2/exchange-rates?currency=XLM: { usd, eur, ... } nur mit gueltigen Werten > 0, sonst null. */
function parseCoinbaseRates(json, coin) {
  const expected = COINS[coin]?.coinbase;
  if (!expected || !isPlainObject(json) || !isPlainObject(json.data)) return null;
  if (json.data.currency !== expected || !isPlainObject(json.data.rates)) return null;
  const out = {};
  for (const cur of CURRENCIES) {
    const raw = Object.hasOwn(json.data.rates, cur.toUpperCase()) ? json.data.rates[cur.toUpperCase()] : undefined;
    if (typeof raw !== 'string' || !DECIMAL_RE.test(raw)) continue;
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) out[cur] = value;
  }
  return Object.keys(out).length ? out : null;
}

/** 24h-Veraenderung aus simple/price: { xlm: {...}, xrp: {...} }; ohne einen Wert fuer XLM null. */
function parseCoingeckoChange(json) {
  if (!isPlainObject(json)) return null;
  const out = {};
  for (const [coin, ids] of Object.entries(COINS)) {
    const raw = Object.hasOwn(json, ids.gecko) ? json[ids.gecko] : null;
    if (!isPlainObject(raw)) continue;
    const values = {};
    for (const cur of CURRENCIES) {
      const key = `${cur}_24h_change`;
      const v = Object.hasOwn(raw, key) ? raw[key] : undefined;
      if (typeof v === 'number' && Number.isFinite(v) && v > CHANGE_MIN_EXCLUSIVE && v <= CHANGE_MAX) values[cur] = v;
    }
    if (Object.keys(values).length) out[coin] = values;
  }
  return out.xlm ? out : null;
}

/**
 * Verlauf aus market_chart: [[ms, preis], ...] aufsteigend, je Zeit ein Wert (der letzte), nur JSON-Zahlen, Preis > 0,
 * hoechstens einen Tag in der Zukunft, Fenster ab dem neuesten Punkt minus Zeitraum minus ein Tag, hoechstens 1000.
 * Wirft Error('invalid') ohne prices-Liste und Error('empty') ohne brauchbare Zeile.
 */
function parseMarketChart(json, now, spanMs) {
  const prices = isPlainObject(json) ? json.prices : null;
  if (!Array.isArray(prices)) throw new Error('invalid');
  const byTime = new Map();
  for (const row of prices.slice(-FIXTURE_CONSTANTS.maxPoints * 2)) {
    if (!Array.isArray(row)) continue;
    const [t, p] = row;
    if (typeof t !== 'number' || typeof p !== 'number') continue;
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(p) || p <= 0) continue;
    if (t > now + DAY_MS) continue;
    byTime.set(t, p);
  }
  if (!byTime.size) throw new Error('empty');
  const maxT = Math.max(...byTime.keys());
  return [...byTime.entries()]
    .filter(([t]) => t >= maxT - spanMs - DAY_MS)
    .sort((a, b) => a[0] - b[0])
    .slice(-FIXTURE_CONSTANTS.maxPoints);
}

function monthKey(now) {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

const BUDGET_KINDS = Object.freeze(['change', 'history']);
const MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

function budgetLimit(kind) {
  return kind === 'change' ? FIXTURE_CONSTANTS.budgetChangeLimit : FIXTURE_CONSTANTS.budgetHistoryLimit;
}

/**
 * Zaehler einer Art im laufenden Monat (UTC). Kein Zustand (null, Erststart): 0. Ein gueltiger Zustand eines anderen
 * Monats: 0 (neuer Monat). Ein vorhandener, aber unklarer Zustand (kein Objekt, Monat unlesbar, im laufenden Monat ein
 * Zaehler ungueltig oder frueheres Format) gilt als erschoepft: CoinGecko pausiert bis Monatsende, statt mit einem
 * verlorenen Zaehler neu zu beginnen (Review XC-13).
 */
function budgetCount(state, kind, now) {
  if (state === null || state === undefined) return 0;
  if (!isPlainObject(state) || typeof state.month !== 'string' || !MONTH_RE.test(state.month)) return budgetLimit(kind);
  if (state.month !== monthKey(now)) return 0;
  // Nur sichere ganze Zahlen (Review XC2-8: 1e20 ist in Node eine ganze Zahl, in PHP ein float; gleiche Schranke)
  for (const k of BUDGET_KINDS) {
    if (!Number.isSafeInteger(state[k]) || state[k] < 0) return budgetLimit(kind);
  }
  return state[kind];
}

/** Ist ein vorhandener Budgetzustand unklar (nicht Erststart, nicht gueltig)? */
function budgetUnclear(state, now) {
  if (state === null || state === undefined) return false;
  if (!isPlainObject(state) || typeof state.month !== 'string' || !MONTH_RE.test(state.month)) return true;
  // Ein anderer Monat mit gueltigem Namen ist ein Monatswechsel, kein unklarer Zustand
  if (state.month !== monthKey(now)) return false;
  return !BUDGET_KINDS.every((k) => Number.isSafeInteger(state[k]) && state[k] >= 0);
}

/**
 * Zustand fuer die weitere Arbeit: Ein unklarer Zustand wird als erschoepfter laufender Monat festgehalten, damit die
 * Pause zum Monatswechsel endet (Review XC2-7). Erststart (null) und gueltige Zustaende bleiben, wie sie sind.
 */
function budgetNormalize(state, now) {
  if (!budgetUnclear(state, now)) return state ?? null;
  return { month: monthKey(now), change: FIXTURE_CONSTANTS.budgetChangeLimit, history: FIXTURE_CONSTANTS.budgetHistoryLimit };
}

/** Darf CoinGecko fuer diese Art noch gefragt werden? change bis 4'600, history bis 4'400 im Monat (Review XP-1). */
function budgetAllows(state, kind, now) {
  return budgetCount(state, kind, now) < budgetLimit(kind);
}

/** Neuer Zustand nach einem Abruf dieser Art: { month, change, history }. */
function budgetSpend(state, kind, now) {
  const next = { month: monthKey(now) };
  for (const k of BUDGET_KINDS) next[k] = budgetCount(state, k, now) + (k === kind ? 1 : 0);
  return next;
}

/** Wartezeit nach n Fehlern in Folge: 2, 4, 8 ... Minuten, hoechstens 15 (wie bisher im Browser). */
function backoffMs(failCount) {
  const n = Math.max(1, Number.isInteger(failCount) ? failCount : 1);
  return Math.min(BACKOFF_BASE_MS * 2 ** n, FIXTURE_CONSTANTS.maxBackoffMs);
}

/** Gueltige Sperre bis retryAt oder 0; eine Sperre weiter als der laengste Backoff in der Zukunft gilt nicht. */
function activeRetryAt(state, now) {
  const r = Number(state?.retryAt) || 0;
  if (!r || now >= r || r - now > FIXTURE_CONSTANTS.maxBackoffMs) return 0;
  return r;
}

/**
 * Abfrage des Verlaufs: { currency, source } nur aus den festen Listen, sonst null. Weitere Parameter sind ungueltig
 * (Review XC-16), damit ein falsch benannter Parameter auffaellt statt still ignoriert zu werden.
 */
function parseHistoryQuery(query) {
  const q = isPlainObject(query) ? query : {};
  if (Object.keys(q).some((k) => k !== 'currency' && k !== 'source')) return null;
  const currency = Object.hasOwn(q, 'currency') ? q.currency : null;
  const source = Object.hasOwn(q, 'source') ? q.source : null;
  if (typeof currency !== 'string' || typeof source !== 'string') return null;
  if (!CURRENCIES.includes(currency) || !Object.hasOwn(HISTORY_SOURCES, source)) return null;
  return { currency, source };
}

/**
 * Rohe Query der Anfrage (ohne ?): jedes nichtleere Paar braucht einen erlaubten Namen, jeder Name hoechstens einmal
 * (Review XC2-11: Express und PHP verwerfen Paare ohne Namen wie =1 still). kind: price (keine Namen) oder history
 * (currency, source). Leere Segmente (a&&b, & am Ende) zaehlen nicht.
 */
function rawQueryValid(raw, kind) {
  if (typeof raw !== 'string') return false;
  const allowed = kind === 'history' ? ['currency', 'source'] : [];
  const seen = new Set();
  for (const seg of raw.split('&')) {
    if (seg === '') continue;
    const eq = seg.indexOf('=');
    const rawName = eq === -1 ? seg : seg.slice(0, eq);
    let name;
    try { name = decodeURIComponent(rawName.replace(/\+/g, ' ')); } catch { return false; }
    if (name === '' || !allowed.includes(name) || seen.has(name)) return false;
    seen.add(name);
  }
  return true;
}

/** Abfrage des Kurses: keine Parameter (Review XC-16). */
function priceQueryValid(query) {
  return query === undefined || query === null || (isPlainObject(query) && Object.keys(query).length === 0);
}

function coinbaseUrl(coin) {
  return `https://api.coinbase.com/v2/exchange-rates?currency=${COINS[coin].coinbase}`;
}

function coingeckoChangeUrl() {
  const ids = Object.values(COINS).map((c) => c.gecko).join(',');
  return `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=${CURRENCIES.join(',')}&include_24hr_change=true`;
}

function coingeckoHistoryUrl(currency, source) {
  const src = HISTORY_SOURCES[source];
  const params = new URLSearchParams({ vs_currency: currency, days: src.days });
  if (src.interval) params.set('interval', src.interval);
  return `https://api.coingecko.com/api/v3/coins/stellar/market_chart?${params.toString()}`;
}

/**
 * Bytes streng als UTF-8 lesen (Review XC-15): ein ungueltiges Byte ist ein Fehler wie in PHP (json_decode), keine
 * Ersetzung. Ein BOM bleibt stehen und laesst JSON.parse scheitern, wie in PHP.
 */
function decodeUtf8Strict(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('invalid_utf8');
  }
}

/** Holt JSON mit Zeitlimit, ohne Weiterleitung und mit Groessengrenze; wirft bei jedem Fehler. */
async function fetchJsonLimited(url, { headers = {}, fetchImpl = fetch, timeoutMs = FIXTURE_CONSTANTS.fetchTimeoutMs } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', ...headers },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res || !res.ok) throw Object.assign(new Error('http'), { status: res?.status });
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > FIXTURE_CONSTANTS.maxResponseBytes) throw new Error('too_large');
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > FIXTURE_CONSTANTS.maxResponseBytes) {
          try { await reader.cancel(); } catch { /* noop */ }
          throw new Error('too_large');
        }
        chunks.push(value);
      }
      text = decodeUtf8Strict(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    } else if (typeof res.arrayBuffer === 'function') {
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.byteLength > FIXTURE_CONSTANTS.maxResponseBytes) throw new Error('too_large');
      text = decodeUtf8Strict(bytes);
    } else {
      // Nur nachgebildete Antworten in Tests haben weder body noch arrayBuffer
      text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > FIXTURE_CONSTANTS.maxResponseBytes) throw new Error('too_large');
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Zustand und Abrufe eines Prozesses. options: { apiKey, fetchImpl, now } (now und fetchImpl fuer Tests).
 * Alle Methoden werfen nicht; Fehler landen im Backoff und als fehlender Stand.
 */
function createXlmPriceService(options = {}) {
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : '';
  const fetchImpl = options.fetchImpl || fetch;
  const clock = options.now || (() => Date.now());
  // Gescheiterte Abrufe ins Log (Quelle, Grund, HTTP-Status), ohne Angaben zu Anfragen von Nutzern
  const log = typeof options.log === 'function' ? options.log : (...args) => console.warn(...args);
  const reasonOf = (err) => (err?.status ? `http ${err.status}` : String(err?.message || err || 'unknown').slice(0, 80));
  const state = {
    rates: { xlm: null, xrp: null }, // { at, values }
    change: null, // { at, values: { xlm, xrp } }
    history: new Map(), // key currency|source -> { at, prices }
    // null: noch kein Abruf in diesem Prozess (Erststart, Review XC-13)
    budget: null,
    // seq zaehlt Fehler; ein Erfolg hebt den Backoff nur auf, wenn seit seinem Start kein Fehler kam (Review XC-10)
    backoff: { coinbase: { failCount: 0, retryAt: 0, seq: 0 }, coingecko: { failCount: 0, retryAt: 0, seq: 0 } },
  };
  const inFlight = new Map();

  const geckoHeaders = () => (apiKey ? { 'x-cg-demo-api-key': apiKey } : {});

  const noteFailure = (source) => {
    const b = state.backoff[source];
    b.failCount += 1;
    b.seq += 1;
    b.retryAt = clock() + backoffMs(b.failCount);
  };
  // Erfolg eines Abrufs, der bei Fehlerstand seqAtStart begann: Kam seither ein Fehler (anderer Abruf derselben Quelle,
  // etwa ein 429 beim Verlauf waehrend dieser Abruf lief), bleibt dessen Backoff (Review XC-10).
  const noteSuccess = (source, seqAtStart) => {
    const b = state.backoff[source];
    if (b.seq !== seqAtStart) return;
    b.failCount = 0;
    b.retryAt = 0;
  };
  const seqOf = (source) => state.backoff[source].seq;
  const inBackoff = (source) => activeRetryAt(state.backoff[source], clock()) > 0;

  // Ein Abruf je Schluessel; wer ihn nicht ausloest, wartet nicht darauf.
  const once = (key, run) => {
    if (inFlight.has(key)) return null;
    const p = (async () => {
      try { await run(); } catch { /* im Backoff vermerkt */ } finally { inFlight.delete(key); }
    })();
    inFlight.set(key, p);
    return p;
  };

  const refreshRates = () => once('rates', async () => {
    const seq = seqOf('coinbase');
    const results = await Promise.allSettled(Object.keys(COINS).map(async (coin) => {
      try {
        const json = await fetchJsonLimited(coinbaseUrl(coin), { fetchImpl });
        const values = parseCoinbaseRates(json, coin);
        if (!values) throw new Error('invalid');
        // Stand je Coin beim Lesen, nicht am Ende des langsameren Abrufs (Review XC-9)
        return { coin, values, at: clock() };
      } catch (err) {
        throw Object.assign(err instanceof Error ? err : new Error(String(err)), { coin });
      }
    }));
    let anyOk = false;
    let anyFail = false;
    for (const r of results) {
      if (r.status === 'fulfilled') {
        state.rates[r.value.coin] = { at: r.value.at, values: r.value.values };
        anyOk = true;
      } else {
        anyFail = true;
        log('xlmPrice.fetch.failed', 'coinbase', r.reason?.coin || '', reasonOf(r.reason));
      }
    }
    // XLM entscheidet ueber den Backoff; ein Fehler nur bei XRP sperrt XLM nicht
    if (results[0].status === 'fulfilled') noteSuccess('coinbase', seq);
    else noteFailure('coinbase');
    if (!anyOk && anyFail) throw new Error('rates_failed');
  });

  const spend = (kind) => { state.budget = budgetSpend(state.budget, kind, clock()); };
  // Unklaren Budgetzustand einmal als erschoepften Monat festhalten (Review XC2-7)
  const normalizeBudget = () => {
    const next = budgetNormalize(state.budget, clock());
    if (next !== state.budget) {
      log('xlmPrice.budget.unclear', 'coingecko', 'pausiert bis Monatsende');
      state.budget = next;
    }
  };

  const refreshChange = () => once('change', async () => {
    spend('change');
    const seq = seqOf('coingecko');
    try {
      const json = await fetchJsonLimited(coingeckoChangeUrl(), { fetchImpl, headers: geckoHeaders() });
      const values = parseCoingeckoChange(json);
      if (!values) throw new Error('invalid');
      state.change = { at: clock(), values };
      noteSuccess('coingecko', seq);
    } catch (err) {
      log('xlmPrice.fetch.failed', 'coingecko', 'change', reasonOf(err));
      noteFailure('coingecko');
      throw err;
    }
  });

  const refreshHistory = (currency, source) => once(`history|${currency}|${source}`, async () => {
    spend('history');
    const seq = seqOf('coingecko');
    try {
      const json = await fetchJsonLimited(coingeckoHistoryUrl(currency, source), { fetchImpl, headers: geckoHeaders() });
      const prices = parseMarketChart(json, clock(), HISTORY_SOURCES[source].spanMs);
      state.history.set(`${currency}|${source}`, { at: clock(), prices });
      noteSuccess('coingecko', seq);
    } catch (err) {
      // Eine unlesbare oder leere Antwort ist kein Begrenzungsfehler; sie zaehlt trotzdem in den Backoff, damit
      // eine kaputte Quelle nicht jede Minute das Budget verbraucht.
      log('xlmPrice.fetch.failed', 'coingecko', `history ${currency} ${source}`, reasonOf(err));
      noteFailure('coingecko');
      throw err;
    }
  });

  const usable = (entry) => {
    if (!entry) return null;
    const now = clock();
    if (entry.at > now || now - entry.at > FIXTURE_CONSTANTS.maxServedAgeMs) return null;
    return entry;
  };
  const stale = (entry, ttl) => !entry || clock() - entry.at >= ttl || entry.at > clock();

  /** Antwort fuer GET /api/price/xlm: { status, body, retryAfter? }; mit Parametern 400 (Review XC-16). */
  async function getPrice(query) {
    if (!priceQueryValid(query)) return { status: 400, body: { ok: false, error: 'invalid_request' } };
    normalizeBudget();
    const waits = [];
    if (stale(state.rates.xlm, FIXTURE_CONSTANTS.ratesTtlMs) && !inBackoff('coinbase')) {
      const p = refreshRates();
      if (p) waits.push(p);
    }
    if (stale(state.change, FIXTURE_CONSTANTS.changeTtlMs) && !inBackoff('coingecko')
      && budgetAllows(state.budget, 'change', clock())) {
      const p = refreshChange();
      if (p) waits.push(p);
    }
    await Promise.all(waits);
    const xlm = usable(state.rates.xlm);
    if (!xlm) return { status: 503, body: { ok: false, error: 'price_unavailable' }, retryAfter: retryAfterSeconds('coinbase') };
    const xrp = usable(state.rates.xrp);
    const change = usable(state.change);
    return {
      status: 200,
      body: {
        ok: true,
        rates: { xlm: { at: xlm.at, values: xlm.values }, ...(xrp ? { xrp: { at: xrp.at, values: xrp.values } } : {}) },
        change: change ? { at: change.at, values: change.values } : null,
      },
    };
  }

  /** Antwort fuer GET /api/price/xlm/history */
  async function getHistory(query) {
    const req = parseHistoryQuery(query);
    if (!req) return { status: 400, body: { ok: false, error: 'invalid_request' } };
    const key = `${req.currency}|${req.source}`;
    normalizeBudget();
    const entry = state.history.get(key);
    if (stale(entry, FIXTURE_CONSTANTS.historyTtlMs[req.source]) && !inBackoff('coingecko')
      && budgetAllows(state.budget, 'history', clock())) {
      const p = refreshHistory(req.currency, req.source);
      if (p) await p;
    }
    const hit = usable(state.history.get(key));
    if (!hit) return { status: 503, body: { ok: false, error: 'history_unavailable' }, retryAfter: retryAfterSeconds('coingecko') };
    return { status: 200, body: { ok: true, at: hit.at, prices: hit.prices } };
  }

  function retryAfterSeconds(source) {
    const r = activeRetryAt(state.backoff[source], clock());
    return r ? Math.max(1, Math.ceil((r - clock()) / 1000)) : 5;
  }

  return { getPrice, getHistory, _state: state };
}

/** Express-Router: GET /api/price/xlm und GET /api/price/xlm/history, ohne Rate-Limit je IP. */
function createPriceRouter(express, service) {
  const router = express.Router();
  const send = (res, result, maxAge) => {
    if (result.status === 200) {
      res.set('Cache-Control', `public, max-age=${maxAge}`);
    } else {
      res.set('Cache-Control', 'no-store');
      if (result.retryAfter) res.set('Retry-After', String(result.retryAfter));
    }
    res.status(result.status).json(result.body);
  };
  // Rohe Query vor dem Parser pruefen (Review XC2-11)
  const rawQuery = (req) => {
    const url = String(req.originalUrl || '');
    const i = url.indexOf('?');
    return i === -1 ? '' : url.slice(i + 1);
  };
  const invalid = { status: 400, body: { ok: false, error: 'invalid_request' } };
  // Werte aus denselben gepruefte Paaren wie die Rohpruefung, nicht aus dem Parser von Express: der nimmt nur die
  // ersten 1000 Segmente, auch leere (Review XC3-10). Namen sind nach rawQueryValid eindeutig.
  const fromRaw = (raw) => {
    const out = {};
    for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
    return out;
  };
  router.get('/xlm', async (req, res) => {
    const raw = rawQuery(req);
    send(res, rawQueryValid(raw, 'price') ? await service.getPrice(fromRaw(raw)) : invalid, 30);
  });
  router.get('/xlm/history', async (req, res) => {
    const raw = rawQuery(req);
    send(res, rawQueryValid(raw, 'history') ? await service.getHistory(fromRaw(raw)) : invalid, 300);
  });
  return router;
}

module.exports = {
  FIXTURE_CONSTANTS,
  HISTORY_SOURCES,
  parseCoinbaseRates,
  parseCoingeckoChange,
  parseMarketChart,
  parseHistoryQuery,
  priceQueryValid,
  rawQueryValid,
  budgetAllows,
  budgetNormalize,
  budgetSpend,
  backoffMs,
  activeRetryAt,
  coinbaseUrl,
  coingeckoChangeUrl,
  coingeckoHistoryUrl,
  fetchJsonLimited,
  createXlmPriceService,
  createPriceRouter,
};
