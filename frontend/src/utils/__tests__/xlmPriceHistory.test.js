// Kursverlauf von XLM (CoinGecko market_chart) fuer die XLM-Detailseite (04.12.).
import {
  clearXlmHistoryCache, historyCurrency, loadXlmPriceHistory, parseMarketChart, xlmMarketChartUrl, XLM_HISTORY_CACHE_MS,
} from '../xlmPriceHistory.js';

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 4, 12);
const okRes = (json) => ({ ok: true, status: 200, json: async () => json });

beforeEach(() => clearXlmHistoryCache());

describe('xlmMarketChartUrl', () => {
  it('nur Waehrungen der Kopfzeile und bekannte Zeitraeume; ab 30 Tagen Tageswerte', () => {
    expect(xlmMarketChartUrl('EUR', '7d')).toBe('https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=eur&days=7');
    expect(xlmMarketChartUrl('chf', '24h')).toBe('https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=chf&days=1');
    expect(xlmMarketChartUrl('USD', '365d')).toBe('https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=usd&days=365&interval=daily');
    expect(xlmMarketChartUrl('JPY', '7d')).toBeNull();
    expect(xlmMarketChartUrl('eur&x=1', '7d')).toBeNull();
    expect(xlmMarketChartUrl('EUR', '2y')).toBeNull();
    expect(historyCurrency('RUB')).toBe('rub');
  });
});

describe('parseMarketChart', () => {
  it('sortiert, je Zeitpunkt ein Wert, nur endliche Preise > 0 im Zeitraum', () => {
    const json = { prices: [
      [NOW - DAY, 0.3], [NOW - 2 * DAY, 0.2], [NOW - DAY, 0.31], ['x', 1], [NOW - 3 * DAY, 0], [NOW - 3 * DAY, -1],
      [NOW - 3 * DAY, Infinity], [NOW - 40 * DAY, 0.1], [NOW + 5 * DAY, 0.4], null, [NOW, '0.25'],
    ] };
    expect(parseMarketChart(json, NOW, 7 * DAY)).toEqual([
      { t: NOW - 2 * DAY, price: 0.2, xlm: 0 },
      { t: NOW - DAY, price: 0.31, xlm: 0 },
      { t: NOW, price: 0.25, xlm: 0 },
    ]);
  });
  it('unlesbare Antwort: Fehler, nie eine leere Reihe als Erfolg', () => {
    expect(() => parseMarketChart({}, NOW, DAY)).toThrow();
    expect(() => parseMarketChart(null, NOW, DAY)).toThrow();
    expect(parseMarketChart({ prices: [] }, NOW, DAY)).toEqual([]);
  });
});

describe('loadXlmPriceHistory', () => {
  it('5 Minuten im Cache je Waehrung und Zeitraum, gleiche laufende Anfragen geteilt, force fragt neu', async () => {
    const fetchImpl = vi.fn(async () => okRes({ prices: [[NOW - 3600000, 0.25], [NOW, 0.26]] }));
    const a = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    const b = loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl });
    expect((await a)).toEqual(await b);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS - 1, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await loadXlmPriceHistory({ currency: 'USD', range: '7d', now: NOW, fetchImpl });
    await loadXlmPriceHistory({ currency: 'EUR', range: '30d', now: NOW, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    await loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW + XLM_HISTORY_CACHE_MS, fetchImpl, force: true });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    // Ohne AbortSignal (geteilte Anfrage) und ohne Kontodaten
    expect(fetchImpl.mock.calls[0][1].signal).toBeUndefined();
    expect(fetchImpl.mock.calls[0][0]).not.toMatch(/G[A-Z2-7]{55}/);
  });

  it('Fehler werden nicht gespeichert und tragen den HTTP-Status', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okRes({ prices: [[NOW, 0.25]] }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toMatchObject({ status: 429 });
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).rejects.toThrow('Failed to fetch');
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', now: NOW, fetchImpl })).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('ungueltige Waehrung: keine Anfrage', async () => {
    const fetchImpl = vi.fn();
    await expect(loadXlmPriceHistory({ currency: 'JPY', range: '7d', fetchImpl })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
