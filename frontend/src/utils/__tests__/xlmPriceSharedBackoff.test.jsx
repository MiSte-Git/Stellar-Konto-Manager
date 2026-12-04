// Gemeinsamer Backoff von Kopfzeile (useXlmPrice) und XLM-Verlauf (xlmPriceHistory), Review XD-1, XD-20: ein Fehler
// des Verlaufs laesst die Kopfzeile warten, ohne eigenen Abruf.
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import { PRICE_FETCH_TIMEOUT_MS, readPriceCache, useXlmPrice } from '../useXlmPrice.js';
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
});
