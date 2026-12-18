// XLM-Detailseite (/assets/XLM, 04.12.): Konto mit Reserve und Verfuegbar, Kursverlauf in der Waehrung der Kopfzeile
// von CoinGecko, Fehler mit dauerhafter Statusregion.
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import AssetDetailPage from '../AssetDetailPage.jsx';
import { XlmPriceContext } from '../../utils/xlmPriceContext.js';
import { clearXlmHistoryCache } from '../../utils/xlmPriceHistory.js';
import { notePriceFailure, PRICE_CACHE_KEY, readPriceCache, useXlmPrice } from '../../utils/useXlmPrice.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { numberLocale } from '../../utils/amountFormat.js';
import { tooltipPosition } from '../../components/assetDetail/chartTooltip.js';
import { toServer } from '../../test/xlmPriceServerFormat.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const DAY = 24 * 3600 * 1000;

const hoisted = vi.hoisted(() => ({ loadAccount: vi.fn() }));
vi.mock('../../utils/stellar/stellarUtils.js', async (orig) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await orig()),
  // Die Token-Ansicht (Wechsel XLM -> Token) braucht die Marktabfragen, hier alle leer
  getHorizonServer: () => {
    const c = { limit: () => c, order: () => c, cursor: () => c, forCode: () => c, forIssuer: () => c, forAccount: () => c, forAssetPair: () => c, call: async () => ({ records: [], bids: [], asks: [] }) };
    return {
      loadAccount: hoisted.loadAccount,
      orderbook: () => c,
      trades: () => c,
      strictSendPaths: () => c,
      tradeAggregation: () => c,
      assets: () => c,
      effects: () => c,
    };
  },
}));

const account = () => ({
  account_id: PK,
  subentry_count: 3,
  num_sponsoring: 0,
  num_sponsored: 0,
  balances: [
    { asset_type: 'native', balance: '100.0000000', selling_liabilities: '10.0000000' },
    { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '5.0000000' },
  ],
});

// Kurs-API des SKM-Servers (/api/price/...) je URL: Antwort oder Funktion (seit 18.12.2026 statt CoinGecko direkt)
let coingecko;
const chart = (price = 0.25) => {
  const now = Date.now();
  return { prices: [[now - 2 * DAY, price - 0.01], [now - DAY, price], [now, price + 0.01]] };
};
function stubFetch() {
  const fn = vi.fn(async (url) => {
    const u = String(url);
    if (u.includes('/api/price/')) return coingecko(u);
    return { ok: true, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const priceCtx = (o = {}) => ({ selectedPair: 'EUR', symbol: '€', value: 0.25, priceDisplay: '€0,2500', changeDisplay: '+1,20%', ...o });

function renderXlm({ ctx = priceCtx(), network = 'PUBLIC', publicKey = PK } = {}) {
  window.history.replaceState({}, '', '/assets/XLM');
  const ui = (c, n) => (
    <I18nextProvider i18n={i18n}>
      <XlmPriceContext.Provider value={c}>
        <AssetDetailPage publicKey={publicKey} network={n} />
      </XlmPriceContext.Provider>
    </I18nextProvider>
  );
  const view = render(ui(ctx, network));
  return { ...view, rerenderWith: (c, n = network) => view.rerender(ui(c, n)) };
}

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => {
  clearXlmHistoryCache();
  window.localStorage.clear();
  hoisted.loadAccount.mockReset().mockResolvedValue(account());
  coingecko = async () => ok(chart());
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('XLM-Detailseite', () => {
  it('Konto: Saldo, Wert, Mindestreserve, gebunden und verfuegbar exakt; keine Token-Angaben', async () => {
    stubFetch();
    renderXlm();
    expect(await screen.findByTestId('xlm-detail-balance-value')).toHaveTextContent('100 XLM');
    // (2 + 3 Subentries) * 0,5 = 2,5; verfuegbar 100 - 2,5 - 10 = 87,5
    expect(screen.getByTestId('xlm-detail-reserve')).toHaveTextContent(/2[.,]5 XLM/);
    expect(screen.getByTestId('xlm-detail-available')).toHaveTextContent(/87[.,]5 XLM/);
    expect(screen.getByTestId('xlm-detail-value')).toHaveTextContent(/€25[.,]00/);
    expect(screen.getByTestId('asset-detail-code')).toHaveTextContent('XLM');
    expect(screen.queryByTestId('asset-detail-invalid')).toBeNull();
    expect(screen.queryByTestId('asset-detail-issuer')).toBeNull();
    expect(screen.queryByTestId('asset-detail-trade')).toBeNull();
  });

  it('Kursverlauf in der Waehrung der Kopfzeile; Waehrungswechsel oben laedt in der neuen Waehrung', async () => {
    const fetchFn = stubFetch();
    const view = renderXlm();
    expect(await screen.findByTestId('asset-chart')).toBeInTheDocument();
    expect(screen.getByTestId('xlm-chart-title')).toHaveTextContent('EUR je 1 XLM');
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('€0,2500');
    const cgCalls = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/api/price/'));
    expect(cgCalls()).toHaveLength(1);
    expect(cgCalls()[0]).toMatch(/\/api\/price\/xlm\/history\?currency=eur&source=7d$/);
    view.rerenderWith(priceCtx({ selectedPair: 'USD', symbol: '$' }));
    await waitFor(() => expect(screen.getByTestId('xlm-chart-title')).toHaveTextContent('USD je 1 XLM'));
    await waitFor(() => expect(cgCalls()).toHaveLength(2));
    expect(cgCalls()[1]).toContain('currency=usd&source=7d');
    // Kein Volumen in XLM beim Kurs in einer Waehrung
    fireEvent.keyDown(screen.getByTestId('asset-chart'), { key: 'End' });
    expect(screen.getByTestId('asset-chart-tooltip')).not.toHaveTextContent(/Volumen/);
  });

  it('Zeitraum: ab 30 Tagen Tageswerte; spaete Antwort eines alten Zeitraums erscheint nicht', async () => {
    let releaseWeek;
    coingecko = (u) => (u.includes('source=7d')
      ? new Promise((resolve) => { releaseWeek = () => resolve(ok(chart(9))); })
      : Promise.resolve(ok(chart(0.25))));
    const fetchFn = stubFetch();
    renderXlm();
    await waitFor(() => expect(releaseWeek).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    await screen.findByTestId('asset-chart');
    expect(fetchFn.mock.calls.map((c) => String(c[0])).some((u) => u.includes('source=daily'))).toBe(true);
    await act(async () => { releaseWeek(); });
    fireEvent.keyDown(screen.getByTestId('asset-chart'), { key: 'End' });
    expect(screen.getByTestId('asset-chart-tooltip')).not.toHaveTextContent(/9[.,]01/);
    expect(screen.getByRole('button', { name: '1 Jahr' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('Netzfehler (429 ohne CORS): nicht verfuegbar mit Grund, eine Statusregion; im Backoff wird nicht gefragt; danach fragt Aktualisieren neu', async () => {
    let fail = true;
    coingecko = async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return ok(chart());
    };
    const fetchFn = stubFetch();
    renderXlm();
    const region = screen.getByTestId('xlm-price-status');
    expect(region).toHaveAttribute('role', 'status');
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(await screen.findByTestId('xlm-chart-error')).toHaveTextContent('Kursverlauf für diesen Zeitraum nicht verfügbar.');
    expect(screen.getByTestId('xlm-chart-error')).toHaveTextContent('Der Kursdienst hat nicht geantwortet');
    await waitFor(() => expect(region).toHaveTextContent('Der Kursdienst hat nicht geantwortet'));
    expect(screen.getByTestId('xlm-price-status')).toBe(region);
    expect(screen.queryByRole('alert')).toBeNull();
    // Der Fehler zaehlt in den gemeinsamen Backoff der Kopfzeile (Review XD-1)
    expect(readPriceCache().failCount).toBe(1);
    fail = false;
    const btn = screen.getByTestId('xlm-price-reload');
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('xlm-chart-error')).toHaveTextContent(/fragt deshalb erst ab etwa \d{1,2}:\d{2} wieder/));
    expect(fetchFn.mock.calls.filter((c) => String(c[0]).includes('/api/price/'))).toHaveLength(1);
    // Backoff vorbei
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: 1 }));
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByTestId('xlm-chart-error')).toBeNull());
    await screen.findByTestId('asset-chart');
    expect(document.activeElement).toBe(btn);
    expect(fetchFn.mock.calls.filter((c) => String(c[0]).includes('/api/price/'))).toHaveLength(2);
  });

  it('lesbares 429: Hinweis auf die Begrenzung', async () => {
    coingecko = async () => ({ ok: false, status: 429, json: async () => ({}) });
    stubFetch();
    renderXlm();
    expect(await screen.findByTestId('xlm-chart-error')).toHaveTextContent('Der Kursdienst begrenzt gerade die Anfragen');
  });

  it('Kurs aelter als 2 Minuten: der Wert traegt die Uhrzeit des Kurses (18.12.2026)', async () => {
    stubFetch();
    renderXlm({ ctx: priceCtx({ stale: true, staleNote: 'Kurs von 14:00' }) });
    expect(await screen.findByTestId('xlm-detail-value')).toHaveTextContent(/€25[.,]00 \(Kurs von 14:00\)/);
  });

  it('Gegenprobe: aktueller Kurs ohne Uhrzeit beim Wert', async () => {
    stubFetch();
    renderXlm();
    const v = await screen.findByTestId('xlm-detail-value');
    expect(v).toHaveTextContent(/€25[.,]00/);
    expect(v).not.toHaveTextContent('Kurs von');
  });

  it('Testnet: Hinweis zum Mainnet-Kurs, kein Wert in Waehrung', async () => {
    stubFetch();
    renderXlm({ network: 'TESTNET' });
    expect(await screen.findByTestId('xlm-detail-balance-value')).toBeInTheDocument();
    expect(screen.getByTestId('xlm-price-testnet')).toHaveTextContent('XLM im Testnet hat keinen Wert');
    expect(screen.queryByTestId('xlm-detail-value')).toBeNull();
  });

  it('ohne Konto: Hinweis, Kursverlauf trotzdem', async () => {
    stubFetch();
    renderXlm({ publicKey: '' });
    expect(await screen.findByTestId('asset-chart')).toBeInTheDocument();
    expect(screen.getByText(/Kein Konto geladen/)).toBeInTheDocument();
    expect(hoisted.loadAccount).not.toHaveBeenCalled();
  });

  it('XD-3: Tageswerte ohne doppeltes Datum; Mitternacht als Schluss des Vortags, der letzte Punkt mit Uhrzeit', async () => {
    const now = Date.now();
    const midnight = Math.floor(now / DAY) * DAY;
    const rows = [];
    for (let i = 40; i >= 0; i -= 1) rows.push([midnight - i * DAY, 0.2 + i / 1000]);
    rows.push([now - 60000, 0.25]);
    coingecko = async () => ok({ prices: rows });
    stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    fireEvent.click(screen.getByRole('button', { name: '30 Tage' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '30 Tage' })).toHaveAttribute('aria-pressed', 'true'));
    await screen.findByTestId('asset-chart');
    const firstCells = [...document.querySelectorAll('[data-testid="xlm-price"] tbody tr')].map((tr) => tr.cells[0].textContent);
    expect(new Set(firstCells).size).toBe(firstCells.length);
    const dayFmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeZone: 'UTC' });
    // Mitternacht heute ist der Schluss von gestern
    expect(firstCells[firstCells.length - 2]).toBe(dayFmt.format(new Date(midnight - 1)));
    expect(firstCells[firstCells.length - 1]).not.toBe(dayFmt.format(new Date(midnight)));
    expect(firstCells[firstCells.length - 1]).toMatch(/\d{1,2}:\d{2}/);
    // Keine Volumen-Spalte
    expect(document.querySelectorAll('[data-testid="xlm-price"] thead th')).toHaveLength(2);
  });

  it('XD-4: Stand ist der Zeitpunkt des Abrufs, auch aus dem Cache', async () => {
    const t0 = Date.UTC(2026, 11, 4, 11, 0);
    const spy = vi.spyOn(Date, 'now').mockReturnValue(t0);
    try {
      coingecko = async () => ok({ prices: [[t0 - 3 * 3600000, 0.24], [t0 - 3600000, 0.25]] });
      stubFetch();
      renderXlm();
      await screen.findByTestId('asset-chart');
      const fmtDate = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
      const stand = (v) => `Stand ${fmtDate.format(new Date(v))}`;
      expect(screen.getByTestId('xlm-price')).toHaveTextContent(stand(t0));
      spy.mockReturnValue(t0 + 4 * 60000);
      fireEvent.click(screen.getByRole('button', { name: '24 h' }));
      fireEvent.click(screen.getByRole('button', { name: '7 Tage' }));
      await waitFor(() => expect(screen.getByRole('button', { name: '7 Tage' })).toHaveAttribute('aria-pressed', 'true'));
      await screen.findByTestId('asset-chart');
      expect(screen.getByTestId('xlm-price')).toHaveTextContent(stand(t0));
    } finally {
      spy.mockRestore();
    }
  });

  it('XD-5: leere Antwort ist nicht verfuegbar mit Ansage, nicht zu wenig Handel', async () => {
    coingecko = async () => ok({ prices: [] });
    stubFetch();
    renderXlm();
    expect(await screen.findByTestId('xlm-chart-error')).toHaveTextContent('Kursverlauf für diesen Zeitraum nicht verfügbar.');
    expect(screen.queryByText(/Zu wenig Handel/)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('xlm-price-status')).toHaveTextContent('nicht verfügbar'));
  });

  it('XD-6: erster Render mit Konto zeigt Laden, keinen Ladefehler; ein Ladefehler wird angesagt', async () => {
    stubFetch();
    window.history.replaceState({}, '', '/assets/XLM');
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <XlmPriceContext.Provider value={priceCtx()}>
          <AssetDetailPage publicKey={PK} network="PUBLIC" />
        </XlmPriceContext.Provider>
      </I18nextProvider>,
    );
    expect(html).toContain('Konto wird geladen');
    expect(html).not.toContain('Kontodaten konnten nicht geladen werden');
    hoisted.loadAccount.mockRejectedValue(Object.assign(new Error('boom'), { response: { status: 500 } }));
    renderXlm();
    expect(await screen.findByRole('alert')).toHaveTextContent('Kontodaten konnten nicht geladen werden');
  });

  it('XD-10/XD-17: Kurse im Format der Kopfzeile, Aktuell und der letzte Punkt sehen gleich aus', async () => {
    const now = Date.now();
    coingecko = async () => ok({ prices: [[now - 7200000, 11.1], [now - 60000, 11.2345678]] });
    stubFetch();
    // Kopfzeile mit demselben Wert, formatiert wie in useXlmPrice (4 bis 6 Nachkommastellen)
    const head = new Intl.NumberFormat(numberLocale(i18n), { minimumFractionDigits: 4, maximumFractionDigits: 6 });
    renderXlm({ ctx: priceCtx({ selectedPair: 'RUB', symbol: '₽', value: 11.2345678, priceDisplay: `₽${head.format(11.2345678)}` }) });
    await screen.findByTestId('asset-chart');
    fireEvent.keyDown(screen.getByTestId('asset-chart'), { key: 'End' });
    const shown = screen.getByTestId('asset-chart-tooltip').children[1].textContent.replace(' RUB', '');
    expect(shown).toBe(head.format(11.2345678));
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent(`₽${shown}`);
  });

  it('XD-14: Aktualisieren im Backoff laesst die Kurve stehen, mit Hinweis, ohne Abfrage', async () => {
    const fetchFn = stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    const standBefore = screen.getByTestId('xlm-price').textContent.match(/Stand [^.]*\./)[0];
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: Date.now() + 5 * 60000 }));
    fireEvent.click(screen.getByTestId('xlm-price-reload'));
    expect(await screen.findByTestId('xlm-price-backoff')).toHaveTextContent(/fragt deshalb erst ab etwa \d{1,2}:\d{2} wieder/);
    expect(screen.getByTestId('asset-chart')).toBeInTheDocument();
    expect(screen.queryByTestId('xlm-chart-error')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('xlm-price-status')).toHaveTextContent('fragt deshalb erst'));
    expect(screen.getByTestId('xlm-price').textContent).toContain(standBefore);
    expect(fetchFn.mock.calls.filter((c) => String(c[0]).includes('/api/price/'))).toHaveLength(1);
  });

  it('XD-19: Begriffe passend zu CoinGecko: Kurs statt Schlusskurs, ein Wert statt Handelszeitraum', async () => {
    const now = Date.now();
    coingecko = async () => ok({ prices: [[now - 3600000, 0.24], [now, 0.25]] });
    stubFetch();
    const view = renderXlm();
    await screen.findByTestId('asset-chart');
    const head = [...document.querySelectorAll('[data-testid="xlm-price"] thead th')].map((th) => th.textContent);
    expect(head).toEqual(['Zeit', 'Kurs (EUR)']);
    expect(screen.getByTestId('xlm-price').textContent).not.toMatch(/Schlusskurs|Handelszeitraum/);
    view.unmount();
    clearXlmHistoryCache();
    coingecko = async () => ok({ prices: [[now, 0.25]] });
    renderXlm();
    expect(await screen.findByTestId('asset-chart-single')).toHaveTextContent(/^Nur ein Wert: .*, Kurs 0[.,]2500 EUR\./);
  });

  it('XD-12: Sponsoring in Reserve und Verfuegbar; Konto nicht gefunden ohne Wertzeile', async () => {
    stubFetch();
    hoisted.loadAccount.mockResolvedValue({ ...account(), num_sponsoring: 2, num_sponsored: 1 });
    const view = renderXlm();
    // (2 + 3 + 2 - 1) * 0,5 = 3; verfuegbar 100 - 3 - 10 = 87
    expect(await screen.findByTestId('xlm-detail-reserve')).toHaveTextContent(/^3 XLM$/);
    expect(screen.getByTestId('xlm-detail-available')).toHaveTextContent(/^87 XLM$/);
    view.unmount();
    hoisted.loadAccount.mockRejectedValue(Object.assign(new Error('nf'), { response: { status: 404 } }));
    renderXlm();
    expect(await screen.findByText(/existiert in diesem Netz noch nicht/)).toBeInTheDocument();
    expect(screen.queryByTestId('xlm-detail-value')).toBeNull();
  });

  it('XD-12: Wechsel XLM, Token, XLM ueber Zurueck bei gemounteter Seite', async () => {
    stubFetch();
    renderXlm();
    await screen.findByTestId('xlm-price');
    await act(async () => {
      window.history.pushState({}, '', `/assets/XLM-${ISSUER}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.queryByTestId('xlm-detail')).toBeNull();
    expect(screen.queryByTestId('xlm-price')).toBeNull();
    expect(screen.getByTestId('asset-detail-issuer')).toHaveTextContent(ISSUER);
    await act(async () => {
      window.history.pushState({}, '', '/assets/XLM');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('xlm-detail')).toBeInTheDocument();
    expect(screen.queryByTestId('asset-detail-issuer')).toBeNull();
  });

  it('XD-12: Aktualisieren und Zeitraumwechsel sagen Laedt an, eine Region, Fokus bleibt', async () => {
    let release;
    stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    coingecko = () => new Promise((resolve) => { release = () => resolve(ok(chart())); });
    const btn = screen.getByTestId('xlm-price-reload');
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.getByTestId('xlm-price-status')).toHaveTextContent('Lädt …'));
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(screen.getByTestId('asset-chart')).toBeInTheDocument();
    expect(document.activeElement).toBe(btn);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId('xlm-price-status').textContent).toBe(''));
    const range = screen.getByRole('button', { name: '24 h' });
    act(() => { range.focus(); });
    fireEvent.click(range);
    await waitFor(() => expect(screen.getByTestId('xlm-price-status')).toHaveTextContent('Lädt …'));
    expect(document.activeElement).toBe(range);
    await act(async () => { release(); });
    await screen.findByTestId('asset-chart');
    expect(document.activeElement).toBe(range);
  });

  for (const tz of ['Asia/Tokyo', 'America/Los_Angeles', 'Europe/Berlin']) {
    it(`XD-21: Tageswerte durchgehend in UTC, kein Tag fehlt oder steht doppelt (${tz})`, async () => {
      const oldTz = globalThis.process.env.TZ;
      globalThis.process.env.TZ = tz;
      // 03.12. 23:30 UTC: in Tokio schon der 04.12., in Los Angeles noch der 03.12. 15:30
      const now = Date.UTC(2026, 11, 3, 23, 30);
      const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        const midnight = Date.UTC(2026, 11, 3);
        const rows = [];
        for (let i = 40; i >= 0; i -= 1) rows.push([midnight - i * DAY, 0.2 + i / 1000]);
        rows.push([now, 0.25]);
        coingecko = async () => ok({ prices: rows });
        stubFetch();
        renderXlm();
        await screen.findByTestId('asset-chart');
        fireEvent.click(screen.getByRole('button', { name: '30 Tage' }));
        await waitFor(() => expect(screen.getByRole('button', { name: '30 Tage' })).toHaveAttribute('aria-pressed', 'true'));
        await screen.findByTestId('asset-chart');
        const cells = [...document.querySelectorAll('[data-testid="xlm-price"] tbody tr')].map((tr) => tr.cells[0].textContent);
        const last = cells[cells.length - 1];
        expect(last).toMatch(/UTC$/);
        const dayFmt = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeZone: 'UTC' });
        // Letzter Tagesschluss ist der 02.12. (Kurs um 00:00 UTC am 03.12.), danach der aktuelle Kurs vom 03.12.
        expect(cells[cells.length - 2]).toBe(dayFmt.format(new Date(Date.UTC(2026, 11, 2))));
        expect(last.startsWith(dayFmt.format(new Date(now)))).toBe(true);
        // Datumsteile lueckenlos und ohne Doppel
        const dates = cells.map((c) => c.split(',')[0]);
        expect(dates.slice(-3)).toEqual([1, 2, 3].map((d) => dayFmt.format(new Date(Date.UTC(2026, 11, d)))));
        expect(new Set(dates).size).toBe(dates.length);
        expect(screen.getByTestId('xlm-chart-daily-hint')).toHaveTextContent('00:00 UTC');
        // XD-26: Stand des Verlaufs im selben UTC-Format wie der letzte Punkt
        const stand = screen.getByTestId('xlm-price-stand').textContent;
        expect(stand).toMatch(/UTC\.$/);
        expect(stand).toContain(last);
        // XD-32: Hinweis an der Grafik, Zeitspalte nennt UTC
        const hintId = screen.getByTestId('xlm-chart-daily-hint').id;
        expect(hintId).toBeTruthy();
        expect(screen.getByTestId('asset-chart')).toHaveAttribute('aria-describedby', hintId);
        expect(document.querySelector('[data-testid="xlm-price"] thead th').textContent).toBe('Tag (UTC)');
      } finally {
        spy.mockRestore();
        globalThis.process.env.TZ = oldTz;
      }
    });
  }

  it('XD-26/XD-32: im Modus 7 Tage Stand in Ortszeit ohne UTC, Grafik ohne Hinweis, Zeitspalte Zeit', async () => {
    stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    expect(screen.getByTestId('xlm-price-stand').textContent).not.toMatch(/UTC/);
    expect(screen.getByTestId('asset-chart')).not.toHaveAttribute('aria-describedby');
    expect(document.querySelector('[data-testid="xlm-price"] thead th').textContent).toBe('Zeit');
  });

  it('XD-27/XD-30: Aktuell nennt den Stand der Kopfzeile; ohne Kurs nicht verfuegbar; der Knopf heisst Verlauf aktualisieren', async () => {
    stubFetch();
    const view = renderXlm({ ctx: priceCtx({ updatedLabel: '15:21' }) });
    await screen.findByTestId('asset-chart');
    expect(screen.getByTestId('xlm-price-current-at')).toHaveTextContent('15:21');
    expect(screen.getByTestId('xlm-price-reload')).toHaveTextContent('Verlauf aktualisieren');
    view.rerenderWith(priceCtx({ value: null, priceDisplay: 'n/a', changeDisplay: null, error: 'price.fetchFailed' }));
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('Aktuellnicht verfügbar');
    expect(screen.queryByTestId('xlm-price-current-at')).toBeNull();
  });

  it('XD-31: Zeitraum-Knoepfe duerfen umbrechen', async () => {
    stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    const group = screen.getByRole('group', { name: 'Zeitraum' });
    expect(group.className).toMatch(/\bflex-wrap\b/);
    expect(group.className).not.toMatch(/\binline-flex\b/);
  });

  it('XD-33: Kaufauftraege als eigene Zeile, Wert mit klarer Beschriftung, kein sichtbares Laedt ueber der Kurve', async () => {
    let release;
    stubFetch();
    hoisted.loadAccount.mockResolvedValue({ ...account(), balances: [{ asset_type: 'native', balance: '100.0000000', selling_liabilities: '10.0000000', buying_liabilities: '4.5000000' }] });
    renderXlm();
    expect(await screen.findByTestId('xlm-detail-buying')).toHaveTextContent(/4[.,]5 XLM/);
    expect(screen.getByText('Ungefährer Wert (zum Kurs oben)')).toBeInTheDocument();
    await screen.findByTestId('asset-chart');
    coingecko = () => new Promise((resolve) => { release = () => resolve(ok(chart())); });
    fireEvent.click(screen.getByTestId('xlm-price-reload'));
    await waitFor(() => expect(screen.getByTestId('xlm-price-status')).toHaveTextContent('Lädt …'));
    // Sichtbar nur der Knopf mit Laedt, kein zusaetzlicher Text ueber der Kurve
    expect(screen.getAllByText('Lädt …').filter((el) => el.getAttribute('aria-hidden') === 'true')).toHaveLength(0);
    await act(async () => { release(); });
  });

  describe('Datumsformate mit Browser-Region (Review XD-36)', () => {
    const origEnv = globalThis.__SKM_NUMBER_LOCALE_ENV__;
    afterEach(async () => {
      globalThis.__SKM_NUMBER_LOCALE_ENV__ = origEnv;
      await i18n.changeLanguage('de');
    });
    async function dailyCells(languages) {
      globalThis.__SKM_NUMBER_LOCALE_ENV__ = { languages, timeZone: '' };
      await i18n.changeLanguage('en');
      const now = Date.now();
      const midnight = Math.floor(now / DAY) * DAY;
      const rows = [];
      for (let i = 40; i >= 0; i -= 1) rows.push([midnight - i * DAY, 0.2 + i / 1000]);
      rows.push([now - 60000, 0.25]);
      coingecko = async () => ok({ prices: rows });
      stubFetch();
      renderXlm();
      await screen.findByTestId('asset-chart');
      fireEvent.click(screen.getByTestId('xlm-price').querySelector('[aria-pressed="false"]:nth-child(3)'));
      await waitFor(() => expect(document.querySelectorAll('[data-testid="xlm-price"] tbody tr').length).toBeGreaterThan(20));
      const cells = [...document.querySelectorAll('[data-testid="xlm-price"] tbody tr')].map((tr) => tr.cells[0].textContent);
      return { cells, midnight };
    }

    it('en-GB: Tageswerte als TT/MM/JJJJ, der letzte Punkt in 24 Stunden', async () => {
      const { cells, midnight } = await dailyCells(['en-GB']);
      const expected = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeZone: 'UTC' }).format(new Date(midnight - 1));
      expect(expected).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      expect(cells[cells.length - 2]).toBe(expected);
      expect(cells[cells.length - 1]).not.toMatch(/[AP]M/);
    });

    it('Gegenprobe en-US: Tageswerte als M/T/JJ', async () => {
      const { cells, midnight } = await dailyCells(['en-US']);
      const expected = new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeZone: 'UTC' }).format(new Date(midnight - 1));
      expect(expected).toMatch(/^\d{1,2}\/\d{1,2}\/\d{2}$/);
      expect(cells[cells.length - 2]).toBe(expected);
      expect(cells[cells.length - 1]).toMatch(/[AP]M/);
    });
  });

  it('XD-37: Aktuell sagt Laedt, solange die Kopfzeile fragt; erst bei einem Fehler nicht verfuegbar, im Backoff mit Uhrzeit', async () => {
    stubFetch();
    const view = renderXlm({ ctx: priceCtx({ value: null, priceDisplay: '…', changeDisplay: null, loading: true, error: '' }) });
    await screen.findByTestId('asset-chart');
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('AktuellLädt …');
    view.rerenderWith(priceCtx({ value: null, priceDisplay: 'n/a', changeDisplay: null, error: 'price.fetchFailed' }));
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('Aktuellnicht verfügbar');
    expect(screen.getByTestId('xlm-price-current')).not.toHaveTextContent('neuer Versuch');
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: Date.now() + 4 * 60000 }));
    view.rerenderWith(priceCtx({ value: null, priceDisplay: 'n/a', changeDisplay: null, error: 'price.fetchFailed', loading: false }));
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent(/nicht verfügbar, neuer Versuch ab etwa \d{1,2}:\d{2}/);
  });

  it('XD-40: nach Ablauf der Wartezeit nennt der Hinweis keine vergangene Uhrzeit mehr', async () => {
    const fetchFn = stubFetch();
    renderXlm();
    await screen.findByTestId('asset-chart');
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: Date.now() + 1200 }));
    fireEvent.click(screen.getByTestId('xlm-price-reload'));
    expect(await screen.findByTestId('xlm-price-backoff')).toHaveTextContent(/erst ab etwa \d{1,2}:\d{2}/);
    await waitFor(() => expect(screen.getByTestId('xlm-price-backoff')).toHaveTextContent('Du kannst den Verlauf jetzt aktualisieren.'), { timeout: 4000 });
    expect(screen.getByTestId('xlm-price-backoff')).not.toHaveTextContent(/\d{1,2}:\d{2}/);
    expect(fetchFn.mock.calls.filter((c) => String(c[0]).includes('/api/price/'))).toHaveLength(1);
  });

  it('XD-40: Kontozeilen in derselben Reihenfolge wie auf der Token-Seite (Saldo, Verfuegbar, dann die Posten)', async () => {
    stubFetch();
    renderXlm();
    await screen.findByTestId('xlm-detail-balance-value');
    const ids = [...screen.getByTestId('xlm-detail-balance').querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'));
    expect(ids.indexOf('xlm-detail-available')).toBeLessThan(ids.indexOf('xlm-detail-reserve'));
    expect(ids.indexOf('xlm-detail-balance-value')).toBeLessThan(ids.indexOf('xlm-detail-available'));
  });

  it('XD-39: Tooltip am rechten Rand ist rechts ausgerichtet, am linken links', async () => {
    stubFetch();
    renderXlm();
    const chartEl = await screen.findByTestId('asset-chart');
    fireEvent.keyDown(chartEl, { key: 'End' });
    let tip = screen.getByTestId('asset-chart-tooltip');
    expect(tip.style.right).toBe('0%');
    expect(tip.style.left).toBe('');
    expect(tip.className).toMatch(/\bmax-w-full\b/);
    fireEvent.keyDown(chartEl, { key: 'Home' });
    tip = screen.getByTestId('asset-chart-tooltip');
    expect(tip.style.left).toBe('0%');
    expect(tip.style.right).toBe('');
    expect(tooltipPosition(60)).toEqual({ right: '25%' });
    expect(tooltipPosition(40)).toEqual({ left: '25%' });
  });

  // Review XD-43: Zusammenspiel mit dem echten useXlmPrice statt eines festen Kontexts
  function RealPriceProvider({ children }) {
    const price = useXlmPrice();
    return <XlmPriceContext.Provider value={price}>{children}</XlmPriceContext.Provider>;
  }

  it('XD-43: echte Kopfzeile: erst Laedt, dann der Kurs mit Stand; ein 429 des Verlaufs laesst den Kurs stehen', async () => {
    let releasePrice;
    const priceGate = new Promise((r) => { releasePrice = r; });
    coingecko = async (u) => {
      if (/\/api\/price\/xlm$/.test(u)) {
        await priceGate;
        return ok(toServer({ stellar: { eur: 0.25, eur_24h_change: 1.2 }, ripple: { eur: 2 } }));
      }
      return { ok: false, status: 429, json: async () => ({}) };
    };
    const fetchFn = stubFetch();
    window.history.replaceState({}, '', '/assets/XLM');
    render(
      <I18nextProvider i18n={i18n}>
        <RealPriceProvider>
          <AssetDetailPage publicKey={PK} network="PUBLIC" />
        </RealPriceProvider>
      </I18nextProvider>
    );
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('AktuellLädt …');
    expect(await screen.findByTestId('xlm-chart-error')).toHaveTextContent('begrenzt gerade die Anfragen');
    expect(readPriceCache().failCount).toBe(1);
    // Die Antwort der Kopfzeile war schon unterwegs: Sie zeigt den Kurs, hebt den Backoff aber nicht auf (XD-13)
    releasePrice();
    await waitFor(() => expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('€0,2500'));
    expect(screen.getByTestId('xlm-price-current-at')).toHaveTextContent(/\d{1,2}:\d{2}/);
    expect(screen.getByTestId('xlm-detail-value')).toHaveTextContent(/€25[.,]00/);
    expect(readPriceCache().failCount).toBe(1);
    const cgCalls = fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/api/price/'));
    expect(cgCalls.filter((u) => /\/api\/price\/xlm$/.test(u))).toHaveLength(1);
    expect(cgCalls.filter((u) => u.includes('/history'))).toHaveLength(1);
  });

  function renderReal() {
    window.history.replaceState({}, '', '/assets/XLM');
    return render(
      <I18nextProvider i18n={i18n}>
        <RealPriceProvider>
          <AssetDetailPage publicKey={PK} network="PUBLIC" />
        </RealPriceProvider>
      </I18nextProvider>
    );
  }

  it('XD-47: Antwort ohne Wert fuer die gewaehlte Waehrung zeigt nicht verfuegbar statt dauerhaft Laedt', async () => {
    coingecko = async (u) => (/\/api\/price\/xlm$/.test(u) ? ok(toServer({ stellar: { usd: 0.27 }, ripple: {} })) : ok(chart()));
    const fetchFn = stubFetch();
    renderReal();
    await waitFor(() => expect(fetchFn.mock.calls.some((c) => /\/api\/price\/xlm$/.test(String(c[0])))).toBe(true));
    await waitFor(() => expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('Aktuellnicht verfügbar'));
    expect(screen.getByTestId('xlm-price-current')).not.toHaveTextContent('Lädt');
  });

  it('XD-47 Gegenprobe: solange die Kopfzeile fragt, steht Laedt', async () => {
    coingecko = (u) => (/\/api\/price\/xlm$/.test(u) ? new Promise(() => {}) : ok(chart()));
    stubFetch();
    renderReal();
    await screen.findByTestId('asset-chart');
    expect(screen.getByTestId('xlm-price-current')).toHaveTextContent('AktuellLädt …');
  });

  it('XD-48: die Backoff-Uhrzeit folgt einer Verlaengerung im selben Tab und aus einem anderen Tab', async () => {
    stubFetch();
    const fmt = (ms) => new Intl.DateTimeFormat(numberLocale(i18n), { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
    const now = Date.now();
    window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ failCount: 1, retryAt: now + 2 * 60000, failAt: now }));
    renderXlm({ ctx: priceCtx({ value: null, priceDisplay: 'n/a', changeDisplay: null, error: 'price.fetchFailed', loading: false }) });
    // Im Backoff fragt der Verlauf nicht, es gibt keine Grafik
    const current = await screen.findByTestId('xlm-price-current');
    expect(current).toHaveTextContent(`neuer Versuch ab etwa ${fmt(now + 2 * 60000)}`);

    // Kopfzeile scheitert erneut: Sperre verdoppelt, die Karte zeigt die neue Uhrzeit ohne eigenes Rendern
    act(() => notePriceFailure(now));
    const extended = readPriceCache().retryAt;
    expect(extended).toBe(now + 4 * 60000);
    expect(current).toHaveTextContent(`neuer Versuch ab etwa ${fmt(extended)}`);

    // Anderer Tab verlaengert: storage-Ereignis
    const later = now + 10 * 60000;
    act(() => {
      window.localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify({ ...readPriceCache(), failCount: 3, retryAt: later }));
      window.dispatchEvent(new StorageEvent('storage', { key: PRICE_CACHE_KEY }));
    });
    expect(current).toHaveTextContent(`neuer Versuch ab etwa ${fmt(later)}`);
  });
});
