// Gemeinsamer Backoff von Kopfzeile (useXlmPrice) und XLM-Verlauf (xlmPriceHistory), Review XD-1, XD-20: ein Fehler
// des Verlaufs laesst die Kopfzeile warten, ohne eigenen Abruf.
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import { PRICE_CACHE_KEY, PRICE_FETCH_TIMEOUT_MS, readPriceCache, useXlmPrice } from '../useXlmPrice.js';
import { clearXlmHistoryCache, loadXlmPriceHistory } from '../xlmPriceHistory.js';

const wrapper = ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;

beforeEach(() => {
  clearXlmHistoryCache();
  window.localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('gemeinsamer Backoff', () => {
  it('nach einem 429 des Verlaufs fragt die Kopfzeile nicht, sondern wartet', async () => {
    const tickerFetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal('fetch', tickerFetch);
    const historyFetch = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }));
    await expect(loadXlmPriceHistory({ currency: 'EUR', range: '7d', fetchImpl: historyFetch })).rejects.toMatchObject({ status: 429 });
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.error).toBe('price.fetchFailed'));
    expect(tickerFetch).not.toHaveBeenCalled();
  });

  it('Gegenprobe: ohne Fehler des Verlaufs fragt die Kopfzeile', async () => {
    const tickerFetch = vi.fn(async () => ({ ok: true, json: async () => ({ stellar: { eur: 0.25 } }) }));
    vi.stubGlobal('fetch', tickerFetch);
    renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(tickerFetch).toHaveBeenCalledTimes(1));
  });

  it('XD-24: eine haengende Anfrage der Kopfzeile endet nach dem Zeitlimit und zaehlt als Fehler', async () => {
    vi.useFakeTimers();
    try {
      const tickerFetch = vi.fn((url, opts) => new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      vi.stubGlobal('fetch', tickerFetch);
      renderHook(() => useXlmPrice(), { wrapper });
      await vi.advanceTimersByTimeAsync(PRICE_FETCH_TIMEOUT_MS);
      expect(tickerFetch).toHaveBeenCalledTimes(1);
      expect(tickerFetch.mock.calls[0][1].signal.aborted).toBe(true);
      expect(readPriceCache().failCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-24 Gegenprobe: Aushaengen waehrend des Abrufs zaehlt keinen Fehler', async () => {
    const tickerFetch = vi.fn((url, opts) => new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    vi.stubGlobal('fetch', tickerFetch);
    const { unmount } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(tickerFetch).toHaveBeenCalledTimes(1));
    unmount();
    await new Promise((r) => setTimeout(r, 0));
    expect(tickerFetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(readPriceCache().failCount).toBeUndefined();
  });

  it('XD-27: ein Kurs von gestern erscheint im Backoff nicht als aktuell', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      at: now - 24 * 3600000, data: { stellar: { eur: 0.11 } }, failCount: 1, retryAt: now + 60000,
    }));
    const tickerFetch = vi.fn();
    vi.stubGlobal('fetch', tickerFetch);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.error).toBe('price.fetchFailed'));
    expect(result.current.value).toBeNull();
    expect(tickerFetch).not.toHaveBeenCalled();
  });

  it('XD-27 Gegenprobe: ein Kurs von vor 3 Minuten bleibt im Backoff stehen, mit Uhrzeit', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      at: now - 3 * 60000, data: { stellar: { eur: 0.11 } }, failCount: 1, retryAt: now + 60000,
    }));
    vi.stubGlobal('fetch', vi.fn());
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.11));
    expect(result.current.updatedLabel).toMatch(/^\d{1,2}:\d{2}$/);
  });

  it('XD-27: ein Stand von einem anderen Tag traegt das Datum', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const now = new Date(2026, 11, 4, 0, 5).getTime();
      vi.setSystemTime(now);
      window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
        at: now - 10 * 60000, data: { stellar: { eur: 0.11 } }, failCount: 1, retryAt: now + 60000,
      }));
      vi.stubGlobal('fetch', vi.fn());
      const { result } = renderHook(() => useXlmPrice(), { wrapper });
      await waitFor(() => expect(result.current.value).toBe(0.11));
      expect(result.current.updatedLabel).toMatch(/3\D+12\D+26.*23\D?55/);
    } finally {
      vi.useRealTimers();
    }
  });
});
