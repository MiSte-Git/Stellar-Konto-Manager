// XLM-Kurs ueber den SKM-Server (18.12.2026, Plan lokal/plan-xlm-kurs-server.md): Stand kommt vom Server, Alter bis
// 2 Minuten aktuell, danach Kurs von HH:MM, ab 20 Minuten nicht mehr; Veraenderung mit eigenem Stand (hoechstens 1 h);
// XRP nur mit gueltigem Stand; Daten im frueheren Format gelten als fehlend.
import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import { PRICE_CACHE_KEY, useXlmPrice } from '../useXlmPrice.js';
import XlmPriceTicker from '../../components/layout/XlmPriceTicker.jsx';

const wrapper = ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
const MIN = 60000;

function serverBody({ xlmAt, xrpAt = xlmAt, changeAt = xlmAt, eur = 0.25 } = {}) {
  return {
    ok: true,
    rates: { xlm: { at: xlmAt, values: { eur } }, xrp: { at: xrpAt, values: { eur: 2 } } },
    change: { at: changeAt, values: { xlm: { eur: 1.5 }, xrp: { eur: -1 } } },
  };
}
function stub(bodyFn) {
  const fn = vi.fn(async () => ({ ok: true, status: 200, json: async () => bodyFn() }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => window.localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// Feste Tageszeit fuer Tests mit Uhrzeit: kurz nach Mitternacht traegt ein 5 Minuten alter Stand das Datum (bewusst,
// Review XD-27), die Erwartung HH:MM gilt dann nicht (Review XC-20). Nur Date wird festgehalten, Timer laufen echt.
const fixNoon = () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 18, 12, 0, 0));
};

describe('Alter des Kurses', () => {
  beforeEach(fixNoon);
  it('Stand ist der des Servers: ein 5 Minuten alter Kurs steht sofort mit Kurs von HH:MM', async () => {
    const at = Date.now() - 5 * MIN;
    stub(() => serverBody({ xlmAt: at }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(true);
    const time = new Intl.DateTimeFormat(result.current.locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(at));
    expect(result.current.staleNote).toBe(`Kurs von ${time}`);
  });

  it('Gegenprobe: ein 1 Minute alter Kurs gilt als aktuell, ohne Hinweis', async () => {
    stub(() => serverBody({ xlmAt: Date.now() - MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(false);
    expect(result.current.staleNote).toBe('');
  });

  it('ein Kurs, der beim Laden frisch war, bekommt nach 3 Minuten ohne neue Antwort den Hinweis', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 18, 12, 0, 0));
    let fail = false;
    const fn = vi.fn(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => serverBody({ xlmAt: Date.now() }) };
    });
    vi.stubGlobal('fetch', fn);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.stale).toBe(false);
    fail = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * MIN); });
    expect(result.current.value).toBe(0.25);
    expect(result.current.stale).toBe(true);
    expect(result.current.staleNote).toMatch(/^Kurs von 12:00$/);
  });

  it('ein Stand in der Zukunft (Uhr des Geraets geht nach) gilt als jetzt, nicht als unbrauchbar', async () => {
    stub(() => serverBody({ xlmAt: Date.now() + 90 * 1000 }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(false);
  });

  it('ein Stand aelter als 20 Minuten wird nicht als Kurs gezeigt', async () => {
    stub(() => serverBody({ xlmAt: Date.now() - 21 * MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.value).toBeNull();
    expect(result.current.error).toBe('price.fetchFailed');
  });
});

describe('Uhr des Geraets weicht ab (Review XP-3): Alter nach der Uhr des Servers aus dem Date-Header', () => {
  const withDate = (body, serverNow) => vi.fn(async () => ({
    ok: true, status: 200, headers: new Headers({ date: new Date(serverNow).toUTCString() }), json: async () => body,
  }));

  it('Geraet geht 1 h nach: ein 5 Minuten alter Stand steht mit Kurs von HH:MM, nicht als aktuell', async () => {
    const serverNow = Date.now() + 3600000;
    vi.stubGlobal('fetch', withDate(serverBody({ xlmAt: serverNow - 5 * MIN }), serverNow));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(true);
    expect(result.current.staleNote).toMatch(/^Kurs von /);
  });

  it('Geraet geht 1 h nach: ein 30 Minuten alter Stand wird nicht als Kurs gezeigt', async () => {
    const serverNow = Date.now() + 3600000;
    vi.stubGlobal('fetch', withDate(serverBody({ xlmAt: serverNow - 30 * MIN }), serverNow));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.value).toBeNull();
  });

  it('Geraet geht 25 Minuten vor: ein 10 s alter Stand ist aktuell', async () => {
    const serverNow = Date.now() - 25 * MIN;
    vi.stubGlobal('fetch', withDate(serverBody({ xlmAt: serverNow - 10000 }), serverNow));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(false);
  });

  it('ohne Date-Header gilt die Uhr des Geraets: ein Stand weit in der Zukunft ist nicht einzuordnen (Review XC2-1)', async () => {
    const serverNow = Date.now() + 3600000;
    stub(() => serverBody({ xlmAt: serverNow - 5 * MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.value).toBeNull();
  });
});

describe('Stand im geteilten Speicher (Review XP-2)', () => {
  it('eben gefragt, aber Stand des Servers aelter als 20 Minuten: kein Kurs, kein neuer Abruf', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      v: 2,
      at: now - 25 * MIN, fetchedAt: now - 10000, data: serverBody({ xlmAt: now - 25 * MIN }), failCount: 0, retryAt: 0,
    }));
    const fn = stub(() => serverBody({ xlmAt: Date.now() }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.value).toBeNull();
    expect(result.current.error).toBe('price.fetchFailed');
    expect(fn).not.toHaveBeenCalled();
  });

  it('Gegenprobe: eben gefragt, Stand 5 Minuten alt: Kurs mit Uhrzeit', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      v: 2,
      at: now - 5 * MIN, fetchedAt: now - 10000, data: serverBody({ xlmAt: now - 5 * MIN }), failCount: 0, retryAt: 0,
    }));
    stub(() => serverBody({ xlmAt: Date.now() }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.stale).toBe(true);
  });
});

describe('Veraenderung und XRP mit eigenem Stand', () => {
  it('Veraenderung aelter als 1 h fehlt, der Kurs bleibt', async () => {
    const now = Date.now();
    stub(() => serverBody({ xlmAt: now, changeAt: now - 61 * MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.changeDisplay).toBeNull();
  });

  it('Gegenprobe: Veraenderung von vor 30 Minuten wird gezeigt', async () => {
    const now = Date.now();
    stub(() => serverBody({ xlmAt: now, changeAt: now - 30 * MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.changeDisplay).toBe('+1,50%'));
  });

  it('XRP mit einem Stand aelter als 20 Minuten fehlt, XLM bleibt', async () => {
    const now = Date.now();
    stub(() => serverBody({ xlmAt: now, xrpAt: now - 25 * MIN }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(result.current.xrp.value).toBeNull();
  });
});

describe('Daten im Speicher', () => {
  it('frueheres Format (CoinGecko direkt) gilt als fehlend: es wird neu gefragt', async () => {
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      at: Date.now(), fetchedAt: Date.now(), data: { stellar: { eur: 0.3 } }, failCount: 0, retryAt: 0,
    }));
    const fn = stub(() => serverBody({ xlmAt: Date.now() }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.25));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('Gegenprobe: frischer Eintrag im neuen Format wird ohne Abruf genutzt', async () => {
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      v: 2,
      at: now, fetchedAt: now, data: serverBody({ xlmAt: now, eur: 0.3 }), failCount: 0, retryAt: 0,
    }));
    const fn = stub(() => serverBody({ xlmAt: Date.now() }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await waitFor(() => expect(result.current.value).toBe(0.3));
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('Titelleiste', () => {
  beforeEach(fixNoon);
  it('zeigt Kurs von HH:MM sichtbar, wenn der Kurs aelter als 2 Minuten ist', async () => {
    stub(() => serverBody({ xlmAt: Date.now() - 5 * MIN }));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    expect(await screen.findByTestId('xlm-price-stale')).toHaveTextContent(/^Kurs von \d{1,2}:\d{2}$/);
    expect(screen.getByTestId('xlm-price-ticker').getAttribute('title')).toContain('Coinbase');
  });

  it('schmale Leiste: sichtbar nur die Uhrzeit, voller Text im Tooltip und fuer Screenreader', async () => {
    stub(() => serverBody({ xlmAt: Date.now() - 5 * MIN }));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} compact />; }
    render(<Harness />, { wrapper });
    const stale = await screen.findByTestId('xlm-price-stale');
    expect(stale.getAttribute('title')).toMatch(/^Kurs von \d{1,2}:\d{2}$/);
    expect(stale.querySelector('[aria-hidden="true"]').textContent).toMatch(/^\d{1,2}:\d{2}$/);
    expect(stale.querySelector('.sr-only').textContent).toBe(stale.getAttribute('title'));
    // Die Leiste darf umbrechen, statt Kurse zu ueberlagern
    expect(screen.getByTestId('xlm-price-ticker').className).toContain('flex-wrap');
  });

  it('Gegenprobe: frischer Kurs ohne Hinweis', async () => {
    stub(() => serverBody({ xlmAt: Date.now() }));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    expect(await screen.findByText(/▲/)).toBeInTheDocument();
    expect(screen.queryByTestId('xlm-price-stale')).toBeNull();
  });
});
