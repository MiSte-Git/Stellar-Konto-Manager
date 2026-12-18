// ChatGPT-Review XC (18.12.2026, lokal/reviews/review_xlm_preis_chatgpt.md): Alter je Angabe zum Zeitpunkt der Anzeige
// (XC-1 bis XC-3), Uhr des Servers mit Age (XC-4), kein Zurueckfallen auf einen aelteren Stand (XC-6), Uhrzeit und
// Veraenderung nur neben einem Kurs (XC-7).
import React from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import { localizePriceTimes, mergePriceData, notePriceSuccess, PRICE_CACHE_KEY, PRICE_STALE_MS, readPriceCache, serverStand, useXlmPrice } from '../useXlmPrice.js';
import XlmPriceTicker from '../../components/layout/XlmPriceTicker.jsx';

const wrapper = ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
const MIN = 60000;
const NOON = new Date(2026, 11, 18, 12, 0, 0).getTime();

function body({ xlmAt, xrpAt = xlmAt, changeAt = xlmAt, xlmValues = { eur: 0.25 }, xrp = true } = {}) {
  return {
    ok: true,
    rates: { xlm: { at: xlmAt, values: xlmValues }, ...(xrp ? { xrp: { at: xrpAt, values: { eur: 2 } } } : {}) },
    change: { at: changeAt, values: { xlm: { eur: 1.5 }, xrp: { eur: -1 } } },
  };
}
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('XC-1: Altersgrenzen gelten auf die Sekunde, nicht erst im Minutentakt', () => {
  it('119 s alter Kurs ist nach 2 s ohne neuen Abruf nicht mehr aktuell', async () => {
    const fn = vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 119000 }) }));
    vi.stubGlobal('fetch', fn);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.stale).toBe(false);
    await advance(2000);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(result.current.stale).toBe(true);
    expect(result.current.staleNote).toBe('Kurs von 11:58');
  });

  it('1199 s alter Kurs ist nach 2 s nicht mehr verfuegbar, Gegenwerte entfallen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 1199000 }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.25);
    await advance(2000);
    expect(result.current.value).toBeNull();
    expect(result.current.error).toBe('price.fetchFailed');
  });

  it('auch waehrend eines laufenden Abrufs faellt ein zu alter Kurs weg', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(() => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ ok: true, json: async () => body({ xlmAt: NOON - 1100000 }) });
      return new Promise(() => {}); // haengt bis zum Zeitlimit
    }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.25);
    await advance(MIN + 1000); // zweiter Abruf laeuft, Stand 1161 s alt
    expect(calls).toBe(2);
    expect(result.current.value).toBe(0.25);
    await advance(40000); // Stand 1201 s alt, Abruf haengt noch
    expect(result.current.value).toBeNull();
  });

  it('Gegenprobe: Grenze inklusive, genau 20 Minuten gilt noch', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 1195000 }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    await advance(5000);
    expect(result.current.value).toBe(0.25);
  });
});

describe('XC-2: XRP mit eigenem Stand', () => {
  it('frisches XLM, 15 Minuten altes XRP: XRP zeigt seine Uhrzeit, XLM keine', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON, xrpAt: NOON - 15 * MIN }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    await advance(0);
    expect(screen.getByTestId('xrp-price-stale')).toHaveTextContent('Kurs von 11:45');
    expect(screen.queryByTestId('xlm-price-stale')).toBeNull();
    const title = screen.getByTestId('xlm-price-ticker').getAttribute('title');
    expect(title).toContain('XLM aktualisiert 12:00');
    expect(title).toContain('XRP aktualisiert 11:45');
  });

  it('schmale Leiste: XRP-Uhrzeit im XRP-Feld, voller Text fuer Screenreader', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON, xrpAt: NOON - 15 * MIN }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} compact />; }
    render(<Harness />, { wrapper });
    await advance(0);
    const mark = screen.getByTestId('xrp-price-stale');
    expect(screen.getByTestId('xrp-price-ticker').contains(mark)).toBe(true);
    expect(mark.querySelector('.sr-only').textContent).toBe('Kurs von 11:45');
  });

  it('Gegenprobe: gleicher Stand fuer beide, eine Uhrzeit hinter beiden Kursen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 5 * MIN }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    await advance(0);
    expect(screen.queryByTestId('xrp-price-stale')).toBeNull();
    expect(screen.getByTestId('xlm-price-stale')).toHaveTextContent('Kurs von 11:55');
    expect(screen.getByTestId('xlm-price-ticker').getAttribute('title')).not.toContain('XRP');
  });
});

describe('XC-3: XRP und Veraenderung altern auch nach einem Abruffehler aus', () => {
  it('XLM frisch, XRP 19:30 alt, Veraenderung 59:30 alt; naechster Abruf scheitert: beide fallen weg', async () => {
    let fail = false;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => body({ xlmAt: NOON, xrpAt: NOON - 19.5 * MIN, changeAt: NOON - 59.5 * MIN }) };
    }));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.xrp.value).toBe(2);
    expect(result.current.changeDisplay).toBe('+1,50%');
    fail = true;
    await advance(61000);
    expect(result.current.value).toBe(0.25);
    expect(result.current.xrp.value).toBeNull();
    expect(result.current.changeDisplay).toBeNull();
    expect(result.current.xrp.changeDisplay).toBeNull();
  });
});

describe('XC-4: Antwort aus einem HTTP-Cache', () => {
  const res = (b, headers) => ({ ok: true, status: 200, headers: new Headers(headers), json: async () => b });

  it('Date 25 s alt mit Age 25: ein 1210 s alter Stand ist kein Kurs', async () => {
    const created = NOON - 25000;
    const fn = vi.fn(async () => res(body({ xlmAt: NOON - 1210000 }), { date: new Date(created).toUTCString(), age: '25' }));
    vi.stubGlobal('fetch', fn);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBeNull();
    expect(fn.mock.calls[0][1].cache).toBe('no-cache');
  });

  it('Gegenprobe: Age 0, Date jetzt, Stand 1190 s alt: Kurs mit Uhrzeit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(body({ xlmAt: NOON - 1190000 }), { date: new Date(NOON).toUTCString(), age: '0' })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.25);
  });

  it('unlesbares Age zaehlt nicht', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(body({ xlmAt: NOON - 60000 }), { date: new Date(NOON).toUTCString(), age: '-5' })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.stale).toBe(false);
  });
});

describe('XC-6: eine spaete Antwort mit aelterem Stand setzt den Kurs nicht zurueck', () => {
  it('notePriceSuccess: neuer Stand zuerst, aelterer danach: es bleibt der neuere, fetchedAt waechst nur', () => {
    notePriceSuccess(NOON - 2000, { fetchedAt: NOON - 2000, data: body({ xlmAt: NOON, xlmValues: { eur: 0.3 } }) });
    notePriceSuccess(NOON - 5000, { fetchedAt: NOON - 5000, data: body({ xlmAt: NOON - 3 * MIN, xlmValues: { eur: 0.2 } }) });
    const c = readPriceCache();
    expect(c.data.rates.xlm.values.eur).toBe(0.3);
    expect(c.at).toBe(NOON);
    expect(c.fetchedAt).toBe(NOON - 2000);
  });

  it('je Angabe der neueste Stand: neueres XRP aus der spaeten Antwort wird uebernommen', () => {
    const merged = mergePriceData(
      body({ xlmAt: NOON, xrpAt: NOON - 10 * MIN, changeAt: NOON - 5 * MIN }),
      body({ xlmAt: NOON - MIN, xrpAt: NOON - MIN, changeAt: NOON }),
    );
    expect(merged.rates.xlm.at).toBe(NOON);
    expect(merged.rates.xrp.at).toBe(NOON - MIN);
    expect(merged.change.at).toBe(NOON);
  });

  it('Tab zeigt den neueren Stand aus dem Speicher, nicht die eigene aeltere Antwort', async () => {
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      at: NOON - 10000, fetchedAt: NOON - 2 * MIN, data: body({ xlmAt: NOON - 10000, xlmValues: { eur: 0.3 } }), failCount: 0, retryAt: 0,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 3 * MIN, xlmValues: { eur: 0.2 } }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.3);
    expect(readPriceCache().data.rates.xlm.values.eur).toBe(0.3);
  });

  it('Gegenprobe: eine neuere Antwort ersetzt den Speicher', async () => {
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({
      at: NOON - 3 * MIN, fetchedAt: NOON - 2 * MIN, data: body({ xlmAt: NOON - 3 * MIN, xlmValues: { eur: 0.2 } }), failCount: 0, retryAt: 0,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 10000, xlmValues: { eur: 0.3 } }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.3);
  });
});

describe('XC-7: Uhrzeit und Trend nur neben einem Kurs', () => {
  it('EUR gewaehlt, XLM nur in USD, kein XRP, aber Veraenderungen in EUR: kein Trend, keine Uhrzeit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 5 * MIN, xlmValues: { usd: 0.3 }, xrp: false }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    await advance(0);
    const ticker = screen.getByTestId('xlm-price-ticker');
    expect(ticker.textContent).toContain('n/a');
    expect(ticker.textContent).not.toMatch(/▲|▼|Kurs von|%/);
    expect(ticker.getAttribute('title')).not.toContain('aktualisiert');
  });

  it('Gegenprobe: mit Kurs in EUR stehen Trend und Uhrzeit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 5 * MIN }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    await advance(0);
    expect(screen.getByTestId('xlm-price-ticker').textContent).toMatch(/▲ \+1,50%/);
    expect(screen.getByTestId('xlm-price-stale')).toHaveTextContent('Kurs von 11:55');
  });
});

describe('XC-20: Tageswechsel', () => {
  it('kurz nach Mitternacht traegt ein 5 Minuten alter Stand das Datum', async () => {
    const t = new Date(2026, 11, 18, 0, 2, 0).getTime();
    vi.setSystemTime(t);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: t - 5 * MIN }) })));
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    const expected = new Intl.DateTimeFormat(result.current.locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(t - 5 * MIN));
    expect(result.current.staleNote).toBe(`Kurs von ${expected}`);
  });
});

// --- ChatGPT-Review Runde 2 (XC2) ---

describe('XC2-1: Reihenfolge nach der Uhr des Servers, auch nach einer Uhrkorrektur', () => {
  const at = (serverNow, b) => ({ ok: true, status: 200, headers: new Headers({ date: new Date(serverNow).toUTCString() }), json: async () => b });

  it('Uhr 1 h vor, dann korrigiert: neuere Antworten setzen sich durch', async () => {
    let eur = 0.2;
    vi.stubGlobal('fetch', vi.fn(async () => at(Date.now() - (skew ? 3600000 : 0), body({ xlmAt: Date.now() - (skew ? 3600000 : 0), xlmValues: { eur } }))));
    let skew = true;
    vi.setSystemTime(NOON + 3600000);
    const { result } = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(result.current.value).toBe(0.2);
    // Uhr korrigiert: jetzt wieder NOON, der Server liefert neuere Staende mit 0,30
    skew = false;
    eur = 0.3;
    vi.setSystemTime(NOON + 60000);
    await advance(61000);
    expect(result.current.value).toBe(0.3);
    expect(readPriceCache().data.rates.xlm.values.eur).toBe(0.3);
  });

  it('Gegenprobe Reihenfolge: spaet empfangener aelterer Stand verdraengt den neueren nicht', () => {
    notePriceSuccess(NOON, { fetchedAt: NOON, data: localizePriceTimes(body({ xlmAt: NOON + 3000, xlmValues: { eur: 0.3 } }), 0) });
    // Gleicher Server, aber mit Versatz empfangen (Uhr dazwischen verstellt): at waere groesser, srvAt ist aelter
    notePriceSuccess(NOON + 2000, { fetchedAt: NOON + 2000, data: localizePriceTimes(body({ xlmAt: NOON, xlmValues: { eur: 0.2 } }), 5000) });
    expect(readPriceCache().data.rates.xlm.values.eur).toBe(0.3);
  });

  it('ein Stand mehr als 2 Minuten in der Zukunft gilt nicht als jetzt', () => {
    expect(serverStand(NOON + 3 * MIN, NOON)).toBe(0);
    expect(serverStand(NOON + 90000, NOON)).toBe(NOON);
  });
});

describe('XC2-2: eine zwischen Rendern und Effekt verstrichene Grenze wird nachgezogen', () => {
  it('Timer ab dem gezeigten Zeitpunkt, bereits verstrichene Grenze sofort', async () => {
    // Stand 10 ms vor der 20-Minuten-Grenze, gemessen am Zeitpunkt der Antwort
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: Date.now() - (PRICE_STALE_MS - 10) }) })));
    function Slow() {
      const p = useXlmPrice();
      // Langsames Rendern: Uhr laeuft 30 ms weiter, bevor der Effekt den Timer setzt
      React.useLayoutEffect(() => { vi.setSystemTime(Date.now() + 30); });
      return <span data-testid="v">{String(p.value)}</span>;
    }
    render(<Slow />, { wrapper });
    await advance(0);
    await advance(50);
    expect(screen.getByTestId('v').textContent).toBe('null');
  });
});

describe('XC2-3: XLM nicht verfuegbar, XRP verfuegbar', () => {
  it('XRP behaelt Uhrzeit und Hinweis, Tooltip ordnet den Fehler XLM zu', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 21 * MIN, xrpAt: NOON - 5 * MIN }) })));
    function Harness() { return <XlmPriceTicker price={useXlmPrice()} />; }
    render(<Harness />, { wrapper });
    await advance(0);
    expect(screen.getByTestId('xrp-price-stale')).toHaveTextContent('Kurs von 11:55');
    const title = screen.getByTestId('xlm-price-ticker').getAttribute('title');
    expect(title).toContain('XLM Kurs nicht verfügbar');
    expect(title).toContain('XRP aktualisiert 11:55');
  });
});

describe('XC2-4: zweiter Tab uebernimmt gueltige Teildaten aus dem Speicher', () => {
  it('XLM zu alt, XRP 1 Minute alt: auch der zweite Tab zeigt XRP, ohne neuen Abruf', async () => {
    const fn = vi.fn(async () => ({ ok: true, json: async () => body({ xlmAt: NOON - 21 * MIN, xrpAt: NOON - MIN }) }));
    vi.stubGlobal('fetch', fn);
    const first = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(first.result.current.xrp.value).toBe(2);
    const second = renderHook(() => useXlmPrice(), { wrapper });
    await advance(0);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(second.result.current.xrp.value).toBe(2);
    expect(second.result.current.value).toBeNull();
  });
});
