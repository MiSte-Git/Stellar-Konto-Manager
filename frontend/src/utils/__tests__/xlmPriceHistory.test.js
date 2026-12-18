// Kursverlauf von XLM (CoinGecko market_chart) fuer die XLM-Detailseite (04.12., Review XD-1 bis XD-9).
import {
  clearXlmHistoryCache, historyCurrency, isXlmHistoryRange, loadXlmPriceHistory, parseMarketChart, xlmMarketChartUrl,
  XLM_HISTORY_CACHE_MS, XLM_HISTORY_TIMEOUT_MS,
} from '../xlmPriceHistory.js';
import {
  MAX_BACKOFF_MS, notePriceFailure, PRICE_CACHE_KEY, PRICE_STALE_MS, priceBackoffActive, priceFetchDecision, readPriceCache, REFRESH_MS,
} from '../useXlmPrice.js';

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 4, 12);
const okRes = (json) => ({ ok: true, status: 200, json: async () => json });
// Echte Form der Tageswerte: Mitternacht UTC je Tag plus der aktuelle Zeitpunkt (Review XD-3)
const dailyRows = (days, now = NOW) => {
  const midnight = Math.floor(now / DAY) * DAY;
  const rows = [];
  for (let i = days; i >= 0; i -= 1) rows.push([midnight - i * DAY, 0.2 + i / 1000]);
  rows.push([now - 600000, 0.25]);
  return rows;
};

beforeEach(() => {
  clearXlmHistoryCache();
  window.localStorage.clear();
});

describe('xlmMarketChartUrl', () => {
  it('nur Waehrungen der Kopfzeile und eigene Zeitraeume; 30 Tage bis 1 Jahr aus den Tageswerten fuer 1 Jahr; nur die eigene API', () => {
    expect(xlmMarketChartUrl('EUR', '7d')).toMatch(/\/api\/price\/xlm\/history\?currency=eur&source=7d$/);
    expect(xlmMarketChartUrl('chf', '24h')).toMatch(/\/api\/price\/xlm\/history\?currency=chf&source=24h$/);
    for (const r of ['30d', '90d', '180d', '365d']) {
      expect(xlmMarketChartUrl('USD', r)).toMatch(/\/api\/price\/xlm\/history\?currency=usd&source=daily$/);
    }
    expect(xlmMarketChartUrl('EUR', '7d')).not.toContain('coingecko');
    expect(xlmMarketChartUrl('JPY', '7d')).toBeNull();
    expect(xlmMarketChartUrl('eur&x=1', '7d')).toBeNull();
    expect(xlmMarketChartUrl('EUR', '2y')).toBeNull();
    expect(historyCurrency('RUB')).toBe('rub');
  });

  it('XD-8: Schluessel aus der Prototypkette sind keine Zeitraeume', () => {
    for (const r of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(xlmMarketChartUrl('EUR', r)).toBeNull();
      expect(isXlmHistoryRange(r)).toBe(false);
    }
  });
});

describe('parseMarketChart', () => {
  it('sortiert, je Zeitpunkt ein Wert, nur endliche Preise > 0, nur JSON-Zahlen (Review XC2-10)', () => {
    const json = { prices: [
      [NOW - DAY, 0.3], [NOW - 2 * DAY, 0.2], [NOW - DAY, 0.31], ['x', 1], [NOW - 3 * DAY, 0], [NOW - 3 * DAY, -1],
      [NOW - 3 * DAY, Infinity], null, [NOW, '0.25'], [true, 0.12], [NOW - 4 * DAY, true], [String(NOW), 0.5], [NOW, 0.26],
    ] };
    expect(parseMarketChart(json, NOW, 7 * DAY)).toEqual([
      { t: NOW - 2 * DAY, price: 0.2, xlm: 0 },
      { t: NOW - DAY, price: 0.31, xlm: 0 },
      { t: NOW, price: 0.26, xlm: 0 },
    ]);
  });

  it('XC2-10: nur boolesche oder Text-Werte ergeben keinen Verlauf', () => {
    expect(() => parseMarketChart({ prices: [[true, 0.12], [NOW, true], [NOW, '0.25']] }, NOW, DAY)).toThrow('xlmHistory.empty');
  });

  it('XC3-13: Zeitpunkt als Text allein ergibt keinen Verlauf, gemischt nur der gueltige Punkt', () => {
    expect(() => parseMarketChart({ prices: [[String(NOW), 0.5]] }, NOW, DAY)).toThrow('xlmHistory.empty');
    expect(parseMarketChart({ prices: [[String(NOW - 3600000), 0.5], [NOW, 0.26]] }, NOW, DAY)).toEqual([{ t: NOW, price: 0.26, xlm: 0 }]);
  });

  it('XD-5: Fenster am neuesten Punkt der Antwort, nicht an der Uhr des Geraets', () => {
    const json = { prices: [[NOW - 23 * 3600000, 0.2], [NOW - 3600000, 0.21], [NOW, 0.22]] };
    // Geraeteuhr 2 Tage vor: frueher fiel im 24-h-Verlauf alles aus dem Fenster
    expect(parseMarketChart(json, NOW + 2 * DAY, DAY)).toHaveLength(3);
    // Geraeteuhr 2 Stunden nach: die neuesten Punkte bleiben
    expect(parseMarketChart(json, NOW - 2 * 3600000, DAY)).toHaveLength(3);
    // Mehr als einen Tag in der Zukunft der Geraeteuhr: unplausibel, faellt weg
    expect(parseMarketChart({ prices: [[NOW, 0.2], [NOW + 3 * DAY, 0.3]] }, NOW, DAY)).toEqual([{ t: NOW, price: 0.2, xlm: 0 }]);
  });

  it('unlesbare oder leere Antwort: Fehler, nie eine leere Reihe als Erfolg', () => {
    expect(() => parseMarketChart({}, NOW, DAY)).toThrow('xlmHistory.invalid');
    expect(() => parseMarketChart(null, NOW, DAY)).toThrow('xlmHistory.invalid');
    expect(() => parseMarketChart({ prices: [] }, NOW, DAY)).toThrow('xlmHistory.empty');
    expect(() => parseMarketChart({ prices: [['x', 0]] }, NOW, DAY)).toThrow('xlmHistory.empty');
  });

  it('XD-9: bei sehr grosser Antwort bleiben die neuesten Punkte', () => {
    const rows = Array.from({ length: 3000 }, (_, i) => [NOW - (3000 - i) * 60000, 0.2 + i / 1e6]);
    const series = parseMarketChart({ prices: rows }, NOW, 7 * DAY);
    expect(series[series.length - 1].t).toBe(rows[rows.length - 1][0]);
    expect(series.length).toBeLessThanOrEqual(1000);
  });
});

describe('loadXlmPriceHistory', () => {
  it('5 Minuten im Cache, geteilte Anfragen, force fragt neu; at ist der Zeitpunkt des Abrufs (XD-4)', async () => {
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW - 3600000, 0.25], [NOW, 0.26]] }));
    const a = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    const b = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect(await a).toEqual(await b);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const later = await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS - 1, fetchImpl });
    expect(later.at).toBe(NOW);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await loadXlmPriceHistory({ currency: 'USD', range: '7d', now: NOW, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const fresh = await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS, fetchImpl });
    expect(fresh.at).toBe(NOW + XLM_HISTORY_CACHE_MS);
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS, fetchImpl, force: true });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls[0][0]).not.toMatch(/G[A-Z2-7]{55}/);
  });

  it('XD-1: 30 Tage, 3 Monate, 6 Monate und 1 Jahr aus einer Abfrage, je Zeitraum zugeschnitten', async () => {
    const fetchImpl = vi.fn(async () => okRes({ prices: dailyRows(365) }));
    const m1 = await loadXlmPriceHistory({ currency: 'EUR', range: '30d', now: NOW, fetchImpl });
    const m3 = await loadXlmPriceHistory({ currency: 'EUR', range: '90d', now: NOW, fetchImpl });
    const y1 = await loadXlmPriceHistory({ currency: 'EUR', range: '365d', now: NOW, fetchImpl });
    await loadXlmPriceHistory({ currency: 'EUR', range: '180d', now: NOW, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(m1.series.length).toBeGreaterThanOrEqual(31);
    expect(m1.series.length).toBeLessThanOrEqual(33);
    expect(m3.series.length).toBeGreaterThan(m1.series.length);
    expect(y1.series.length).toBeGreaterThan(m3.series.length);
    expect(m1.series[m1.series.length - 1]).toEqual(y1.series[y1.series.length - 1]);
  });

  it('XD-1: steht der gemeinsame Backoff der Kopfzeile, wird nicht abgefragt; ein Cache-Treffer gilt weiter', async () => {
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW, 0.25]] }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now: NOW, fetchImpl });
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 2, retryAt: NOW + 60000 }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toMatchObject({ backoff: true });
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl, force: true })).rejects.toMatchObject({ backoff: true });
    expect((await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now: NOW, fetchImpl })).series).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('XD-1: Netzfehler und HTTP-Fehler zaehlen in den gemeinsamen Backoff, ein Erfolg hebt ihn auf', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) })
      .mockResolvedValueOnce(okRes({ prices: [[NOW, 0.25]] }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toMatchObject({ status: 429 });
    expect(readPriceCache().failCount).toBe(1);
    expect(readPriceCache().retryAt).toBeGreaterThan(Date.now());
    // Backoff von Hand aufheben, damit der zweite Abruf laufen darf
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: 1 }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect(readPriceCache().failCount).toBe(0);
  });

  it('Fehler werden nicht gespeichert; eine leere Antwort zaehlt nicht in den Backoff', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okRes({ prices: [] }))
      .mockResolvedValueOnce(okRes({ prices: [[NOW, 0.25]] }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toThrow('Failed to fetch');
    window.localStorage.clear();
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toThrow('xlmHistory.empty');
    expect(readPriceCache().failCount).toBeUndefined();
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).resolves.toMatchObject({ at: NOW });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('XD-2: haengende Anfrage endet nach dem Zeitlimit, danach wird neu gefragt', async () => {
    vi.useFakeTimers();
    try {
      let signal;
      const fetchImpl = vi.fn((url, opts) => {
        signal = opts.signal;
        return new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      });
      const p = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
      const caught = p.catch((e) => e);
      await vi.advanceTimersByTimeAsync(XLM_HISTORY_TIMEOUT_MS);
      expect(signal.aborted).toBe(true);
      expect(await caught).toMatchObject({ timeout: true });
      window.localStorage.clear();
      fetchImpl.mockImplementationOnce(async () => okRes({ prices: [[NOW, 0.25]] }));
      await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).resolves.toMatchObject({ at: NOW });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ungueltige Waehrung: keine Anfrage', async () => {
    const fetchImpl = vi.fn();
    await expect(loadXlmPriceHistory({ currency: 'JPY', range: '7d', fetchImpl })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('XD-13: ein Fehler waehrend der laufenden Anfrage bleibt bestehen, auch wenn die Antwort danach 200 ist', async () => {
    let open;
    const gate = new Promise((r) => { open = r; });
    const fetchImpl = vi.fn(async () => { await gate; return okRes({ prices: [[NOW, 0.25]] }); });
    const p = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    const tick = () => new Promise((r) => setTimeout(r, 5));
    await tick();
    // Die Kopfzeile scheitert zweimal, waehrend der Verlauf noch laedt (nach dessen Start, nicht in der Zukunft)
    notePriceFailure(Date.now());
    notePriceFailure(Date.now());
    await tick();
    open();
    await p;
    expect(readPriceCache().failCount).toBe(2);
    expect(priceBackoffActive()).toBe(true);
  });

  it('XD-13 Gegenprobe: ein Fehler vor dem Start wird durch den Erfolg aufgehoben', async () => {
    notePriceFailure(Date.now() - 10 * 60000);
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ ...readPriceCache(), retryAt: 1 }));
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW, 0.25]] }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect(readPriceCache().failCount).toBe(0);
  });

  it('XD-14: Aktualisieren im Backoff liefert vorhandene Daten mit Hinweis statt eines Fehlers, ohne Abfrage', async () => {
    const t0 = Date.now();
    const fetchImpl = vi.fn(async () => okRes({ prices: [[t0 - 3600000, 0.24], [t0, 0.25]] }));
    const first = await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: t0, fetchImpl });
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: t0 + 5 * 60000 }));
    const again = await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: t0 + 120000, fetchImpl, force: true });
    expect(again).toEqual({ ...first, backoff: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('XD-15: eine Sperre weiter in der Zukunft als der laengste Backoff gilt nicht; ein Stand in der Zukunft ist nicht frisch', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 3, retryAt: now + 365 * DAY }));
    expect(priceBackoffActive(now)).toBe(false);
    expect(priceFetchDecision({ retryAt: now + 365 * DAY }, now)).toBe('fetch');
    expect(priceFetchDecision({ retryAt: now + 60000 }, now)).toBe('wait');
    expect(priceFetchDecision({ retryAt: now + MAX_BACKOFF_MS, data: {}, at: now - 60000 }, now)).toBe('cache');
    expect(priceFetchDecision({ at: now + 365 * DAY, data: {} }, now)).toBe('fetch');
    expect(priceFetchDecision({ at: now - REFRESH_MS / 2, data: {} }, now)).toBe('cache');
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW, 0.25]] }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).resolves.toMatchObject({ at: NOW });
  });

  it('XD-20: zwei Aufrufer einer geteilten Anfrage enden beide am Zeitlimit, der Fehler zaehlt einmal', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((url, opts) => new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      const a = loadXlmPriceHistory({ currency: 'EUR', range: '30d', now: NOW, fetchImpl }).catch((e) => e);
      const b = loadXlmPriceHistory({ currency: 'EUR', range: '365d', now: NOW, fetchImpl }).catch((e) => e);
      await vi.advanceTimersByTimeAsync(XLM_HISTORY_TIMEOUT_MS);
      expect(await a).toMatchObject({ timeout: true });
      expect(await b).toMatchObject({ timeout: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(readPriceCache().failCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-23: ein Fehlerzeitpunkt in der Zukunft (vorgestellte Uhr) verhindert das Aufheben nicht', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 3, failAt: now + 3600000, retryAt: now + 3600000 + 8 * 60000 }));
    expect(priceBackoffActive(now)).toBe(false);
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW, 0.25]] }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect(readPriceCache().failCount).toBe(0);
  });

  it('XD-23: ein Cache-Stand in der Zukunft gilt als abgelaufen', async () => {
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW, 0.25]] }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + 3600000, fetchImpl });
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('XD-25: gesperrter localStorage: der Backoff haelt im Speicher des Tabs', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    try {
      const fetchImpl = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
      await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl, force: true })).rejects.toMatchObject({ status: 429 });
      await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl, force: true })).rejects.toMatchObject({ backoff: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(priceBackoffActive()).toBe(true);
    } finally {
      get.mockRestore();
      set.mockRestore();
      // Speicher wieder frei: der naechste Schreibvorgang setzt den Spiegel zurueck
      notePriceFailure(0);
      window.localStorage.clear();
    }
  });

  it('XD-28: fehlender localStorage (null) wird wie gesperrter behandelt', async () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => null });
    try {
      const fetchImpl = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
      await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl, force: true })).rejects.toMatchObject({ status: 429 });
      await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl, force: true })).rejects.toMatchObject({ backoff: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'localStorage', desc);
      notePriceFailure(0);
      window.localStorage.clear();
    }
  });

  it('XD-27: im Backoff gelten nur Daten, die hoechstens 20 Minuten alt sind (Grenze 18.12.2026)', () => {
    const now = Date.now();
    const retryAt = now + 60000;
    expect(priceFetchDecision({ retryAt, data: {}, at: now - 24 * 3600000 }, now)).toBe('wait');
    expect(priceFetchDecision({ retryAt, data: {}, at: now - 3 * 60000 }, now)).toBe('cache');
    expect(priceFetchDecision({ retryAt, data: {}, at: now - PRICE_STALE_MS - 1 }, now)).toBe('wait');
    expect(priceFetchDecision({ retryAt, data: {}, at: now - PRICE_STALE_MS }, now)).toBe('cache');
  });
});

describe('Verlauf ueber den SKM-Server (18.12.2026)', () => {
  beforeEach(() => { clearXlmHistoryCache(); window.localStorage.clear(); });

  it('Stand ist der des Servers; der Cache richtet sich nach dem Abruf hier', async () => {
    const now = Date.now();
    const serverAt = now - 20 * 60000;
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, at: serverAt, prices: [[now - 3600000, 0.1], [now - 60000, 0.11]] }) }));
    const first = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(first.at).toBe(serverAt);
    // Server-Stand 20 Minuten alt, Abruf hier eben: aus dem Cache, keine zweite Abfrage
    await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now: now + 60000, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  // Review XC-5 (ersetzt XP-3 hier): Stand und Punkte bleiben Zeitpunkte des Servers; die Uhr des Servers aus dem
  // Date-Header gilt nur fuer die Plausibilitaet. Punkte relativ zum simulierten Server, nicht zum Geraet.
  const atServer = (serverNow, body, extra = {}) => vi.fn(async () => ({
    ok: true, status: 200, headers: new Headers({ date: new Date(serverNow).toUTCString(), ...extra }), json: async () => body,
  }));

  it('XC-5: Geraet geht 1 h nach: Stand und letzter Punkt in Serverzeit, passend zueinander', async () => {
    const now = Date.now();
    const serverNow = Math.floor((now + 3600000) / 1000) * 1000;
    const fetchImpl = atServer(serverNow, { ok: true, at: serverNow, prices: [[serverNow - 3600000, 0.1], [serverNow - 10000, 0.11]] });
    const r = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(r.at).toBe(serverNow);
    expect(r.series[r.series.length - 1].t).toBe(serverNow - 10000);
    expect(r.at - r.series[r.series.length - 1].t).toBe(10000);
  });

  it('XC-5: Geraet geht 26 h nach: aktuelle Punkte des Servers werden nicht verworfen', async () => {
    const now = Date.now();
    const serverNow = Math.floor((now + 26 * 3600000) / 1000) * 1000;
    const fetchImpl = atServer(serverNow, { ok: true, at: serverNow, prices: [[serverNow - 3600000, 0.1], [serverNow - 60000, 0.11]] });
    const r = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(r.series).toHaveLength(2);
  });

  it('XC-5 Gegenprobe: ein Punkt mehr als einen Tag nach der Uhr des Servers wird verworfen', async () => {
    const now = Date.now();
    const serverNow = Math.floor(now / 1000) * 1000;
    const fetchImpl = atServer(serverNow, { ok: true, at: serverNow, prices: [[serverNow - 60000, 0.11], [serverNow + 2 * 86400000, 0.5]] });
    const r = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(r.series.map((p) => p.price)).toEqual([0.11]);
  });

  it('XC-5: ein Stand nach der Uhr des Servers gilt als jetzt (Server)', async () => {
    const now = Date.now();
    const serverNow = Math.floor((now - 3600000) / 1000) * 1000;
    const fetchImpl = atServer(serverNow, { ok: true, at: serverNow + 5000, prices: [[serverNow - 60000, 0.11]] });
    const r = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(r.at).toBe(serverNow);
  });

  it('XC-4: Antwort aus einem HTTP-Cache (Age): die Uhr des Servers ist Date plus Age', async () => {
    const now = Date.now();
    const created = Math.floor((now - 25000) / 1000) * 1000;
    // Ohne Age laege der Stand 25 s vor der Uhr des Servers; mit Age 25 ist er genau jetzt minus 25 s
    const fetchImpl = atServer(created, { ok: true, at: created + 30000, prices: [[created - 60000, 0.11]] }, { age: '25' });
    const r = await loadXlmPriceHistory({ currency: 'EUR', range: '24h', now, fetchImpl });
    expect(r.at).toBe(created + 25000);
  });

  it('XC-4/XC-5: der Abruf fragt ohne HTTP-Cache (no-cache)', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, at: Date.now(), prices: [[Date.now() - 1000, 0.1]] }) }));
    await loadXlmPriceHistory({ currency: 'EUR', range: '24h', fetchImpl });
    expect(fetchImpl.mock.calls[0][1].cache).toBe('no-cache');
  });

  it('XC-14: Zeitstempel 0 oder negativ wird verworfen', () => {
    // Fenster gross genug, dass nur die Pruefung des Zeitpunkts die Zeilen 0 und -5 verwirft
    expect(parseMarketChart({ prices: [[0, 0.1], [-5, 0.2], [1000, 0.3]] }, 2000, 86400000).map((p) => p.price)).toEqual([0.3]);
  });

  it('503 des Servers (Verlauf nicht verfuegbar) zaehlt nicht in den gemeinsamen Backoff', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ ok: false }) }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl })).rejects.toMatchObject({ status: 503, unavailable: true });
    expect(priceBackoffActive()).toBe(false);
  });

  it('Gegenprobe: 500 des Servers zaehlt in den Backoff', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl })).rejects.toMatchObject({ status: 500 });
    expect(priceBackoffActive()).toBe(true);
  });
});
