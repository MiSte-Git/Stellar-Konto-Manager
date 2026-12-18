// Gemeinsamer Backoff von Kopfzeile (useXlmPrice) und XLM-Verlauf (xlmPriceHistory), Review XD-1, XD-20: ein Fehler
// des Verlaufs laesst die Kopfzeile warten, ohne eigenen Abruf.
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import {
  PRICE_CACHE_KEY, PRICE_FETCH_TIMEOUT_MS, PRICE_STALE_MS, readPriceCache, useXlmPrice,
} from '../useXlmPrice.js';
import { clearXlmHistoryCache, loadXlmPriceHistory } from '../xlmPriceHistory.js';
import { toServer } from '../../test/xlmPriceServerFormat.js';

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
    const tickerFetch = vi.fn(async () => ({ ok: true, json: async () => toServer({ stellar: { eur: 0.25 } }) }));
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
      v: 2,
      at: now - 24 * 3600000, data: toServer({ stellar: { eur: 0.11 } }, now - 24 * 3600000), failCount: 1, retryAt: now + 60000,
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
      v: 2,
      at: now - 3 * 60000, data: toServer({ stellar: { eur: 0.11 } }, now - 3 * 60000), failCount: 1, retryAt: now + 60000,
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
      v: 2,
        at: now - 10 * 60000, data: toServer({ stellar: { eur: 0.11 } }, now - 10 * 60000), failCount: 1, retryAt: now + 60000,
      }));
      vi.stubGlobal('fetch', vi.fn());
      const { result } = renderHook(() => useXlmPrice(), { wrapper });
      await waitFor(() => expect(result.current.value).toBe(0.11));
      expect(result.current.updatedLabel).toMatch(/3\D+12\D+26.*23\D?55/);
    } finally {
      vi.useRealTimers();
    }
  });

  // Review XD-34: Der offene Tab behaelt einen Kurs bei andauernden Fehlern nicht unbegrenzt
  const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  async function openTabThenFailures() {
    let ok = true;
    const tickerFetch = vi.fn(async () => {
      if (!ok) throw new TypeError('Failed to fetch');
      ok = false;
      return { ok: true, json: async () => toServer({ stellar: { eur: 0.25 } }) };
    });
    vi.stubGlobal('fetch', tickerFetch);
    const hook = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(hook.result.current.value).toBe(0.25);
    return { hook, tickerFetch };
  }

  it('XD-34: nach mehr als 20 Minuten nur Fehlern zeigt der offene Tab keinen Kurs mehr (Grenze 18.12.2026)', async () => {
    vi.useFakeTimers();
    try {
      const { hook, tickerFetch } = await openTabThenFailures();
      await advance(21 * 60000);
      expect(tickerFetch.mock.calls.length).toBeGreaterThan(2);
      expect(hook.result.current.value).toBeNull();
      expect(hook.result.current.error).toBe('price.fetchFailed');
      expect(hook.result.current.updatedLabel).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-34 Gegenprobe: nach 10 Minuten steht der Kurs noch, mit seiner Uhrzeit', async () => {
    vi.useFakeTimers();
    // Feste Tageszeit: lief der Test kurz vor Mitternacht, wechselte in den 10 Minuten das Datum, und die Uhrzeit trug
    // dann das Datum mit (bewusstes Verhalten der Anzeige, nicht Gegenstand dieses Tests).
    vi.setSystemTime(new Date(2026, 11, 17, 12, 0, 0));
    try {
      const { hook } = await openTabThenFailures();
      const label = hook.result.current.updatedLabel;
      await advance(10 * 60000);
      expect(hook.result.current.value).toBe(0.25);
      expect(hook.result.current.error).toBe('');
      expect(hook.result.current.updatedLabel).toBe(label);
      expect(PRICE_STALE_MS).toBe(20 * 60000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-35: bei einer Antwortzeit von 1,5 s wird trotzdem jede Minute gefragt', async () => {
    vi.useFakeTimers();
    try {
      const tickerFetch = vi.fn(() => new Promise((resolve) => {
        setTimeout(() => resolve({ ok: true, json: async () => toServer({ stellar: { eur: 0.25 } }) }), 1500);
      }));
      vi.stubGlobal('fetch', tickerFetch);
      renderHook(() => useXlmPrice(), { wrapper });
      await advance(10 * 60000);
      expect(tickerFetch).toHaveBeenCalledTimes(11);
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-35 Gegenprobe: ein frischer Eintrag eines anderen Tabs fuehrt zu keinem Abruf', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      v: 2,
      at: now - 18000, fetchedAt: now - 20000, data: toServer({ stellar: { eur: 0.3 } }, now - 18000),
    }));
    const tickerFetch = vi.fn();
    vi.stubGlobal('fetch', tickerFetch);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.3));
    expect(tickerFetch).not.toHaveBeenCalled();
  });

  it('XD-40: die Waehrungswahl eines anderen Tabs gilt sofort', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => toServer({ stellar: { eur: 0.25, chf: 0.23 } }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_XLM_PRICE_PAIR', newValue: 'CHF' }));
    });
    expect(result.current.selectedPair).toBe('CHF');
    expect(result.current.value).toBe(0.23);
    // Unbekannter Wert wird ignoriert
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_XLM_PRICE_PAIR', newValue: 'XYZ' }));
    });
    expect(result.current.selectedPair).toBe('CHF');
  });
});

describe('Review XD-46, XD-47: Stand beim Zurueckkehren, unvollstaendige Antwort', () => {
  const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  let hidden = false;
  beforeEach(() => {
    hidden = false;
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  });
  afterEach(() => {
    delete document.visibilityState;
  });
  const setHidden = (v) => act(() => {
    hidden = v;
    document.dispatchEvent(new Event('visibilitychange'));
  });

  async function hiddenFor(ms) {
    let first = true;
    const tickerFetch = vi.fn((url, opts) => {
      if (first) {
        first = false;
        return Promise.resolve({ ok: true, json: async () => toServer({ stellar: { eur: 0.25 } }) });
      }
      // Zweiter Abruf haengt, bis das Zeitlimit greift
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });
    vi.stubGlobal('fetch', tickerFetch);
    const hook = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(hook.result.current.value).toBe(0.25);
    await setHidden(true);
    await advance(ms);
    await setHidden(false);
    await advance(0);
    expect(tickerFetch).toHaveBeenCalledTimes(2);
    return hook;
  }

  it('XD-46: nach 30 Minuten versteckt zeigt der Tab waehrend des Abrufs keinen alten Kurs, sondern Laden', async () => {
    vi.useFakeTimers();
    try {
      const hook = await hiddenFor(30 * 60000);
      expect(hook.result.current.value).toBeNull();
      expect(hook.result.current.loading).toBe(true);
      expect(hook.result.current.error).toBe('');
      expect(hook.result.current.updatedLabel).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-46 Gegenprobe: nach 5 Minuten versteckt bleibt der Kurs mit seiner Uhrzeit stehen', async () => {
    vi.useFakeTimers();
    try {
      const hook = await hiddenFor(5 * 60000);
      expect(hook.result.current.value).toBe(0.25);
      expect(hook.result.current.loading).toBe(false);
      expect(hook.result.current.updatedLabel).not.toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('XD-47: eine Antwort ohne Zahl fuer XLM zaehlt als Fehler mit Backoff', async () => {
    const tickerFetch = vi.fn(async () => ({ ok: true, json: async () => toServer({ stellar: {}, ripple: {} }) }));
    vi.stubGlobal('fetch', tickerFetch);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.error).toBe('price.fetchFailed'));
    expect(result.current.loading).toBe(false);
    expect(readPriceCache().failCount).toBe(1);
    expect(readPriceCache().data).toBeUndefined();
  });

  it('XD-47 Gegenprobe: Wert nur in einer anderen Waehrung ist kein Fehler, Laden endet ohne Wert', async () => {
    const tickerFetch = vi.fn(async () => ({ ok: true, json: async () => toServer({ stellar: { usd: 0.27 }, ripple: {} }) }));
    vi.stubGlobal('fetch', tickerFetch);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    // Vor dem ersten Ergebnis gilt Laden (Anfangswert)
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('');
    expect(result.current.value).toBeNull();
    expect(readPriceCache().failCount || 0).toBe(0);
  });
});
