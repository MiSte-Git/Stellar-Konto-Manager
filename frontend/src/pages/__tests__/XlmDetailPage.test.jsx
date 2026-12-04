// XLM-Detailseite (/assets/XLM, 04.12.): Konto mit Reserve und Verfuegbar, Kursverlauf in der Waehrung der Kopfzeile
// von CoinGecko, Fehler mit dauerhafter Statusregion.
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import AssetDetailPage from '../AssetDetailPage.jsx';
import { XlmPriceContext } from '../../utils/xlmPriceContext.js';
import { clearXlmHistoryCache } from '../../utils/xlmPriceHistory.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const DAY = 24 * 3600 * 1000;

const hoisted = vi.hoisted(() => ({ loadAccount: vi.fn() }));
vi.mock('../../utils/stellar/stellarUtils.js', async (orig) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await orig()),
  getHorizonServer: () => ({ loadAccount: hoisted.loadAccount }),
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

// CoinGecko je URL: Antwort oder Funktion
let coingecko;
const chart = (price = 0.25) => {
  const now = Date.now();
  return { prices: [[now - 2 * DAY, price - 0.01], [now - DAY, price], [now, price + 0.01]] };
};
function stubFetch() {
  const fn = vi.fn(async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.coingecko.com/')) return coingecko(u);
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
    const cgCalls = () => fetchFn.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('coingecko'));
    expect(cgCalls()).toEqual(['https://api.coingecko.com/api/v3/coins/stellar/market_chart?vs_currency=eur&days=7']);
    view.rerenderWith(priceCtx({ selectedPair: 'USD', symbol: '$' }));
    await waitFor(() => expect(screen.getByTestId('xlm-chart-title')).toHaveTextContent('USD je 1 XLM'));
    await waitFor(() => expect(cgCalls()).toHaveLength(2));
    expect(cgCalls()[1]).toContain('vs_currency=usd');
    // Kein Volumen in XLM beim Kurs in einer Waehrung
    fireEvent.keyDown(screen.getByTestId('asset-chart'), { key: 'End' });
    expect(screen.getByTestId('asset-chart-tooltip')).not.toHaveTextContent(/Volumen/);
  });

  it('Zeitraum: ab 30 Tagen Tageswerte; spaete Antwort eines alten Zeitraums erscheint nicht', async () => {
    let releaseWeek;
    coingecko = (u) => (u.includes('days=7')
      ? new Promise((resolve) => { releaseWeek = () => resolve(ok(chart(9))); })
      : Promise.resolve(ok(chart(0.25))));
    const fetchFn = stubFetch();
    renderXlm();
    await waitFor(() => expect(releaseWeek).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    await screen.findByTestId('asset-chart');
    expect(fetchFn.mock.calls.map((c) => String(c[0])).some((u) => u.includes('days=365&interval=daily'))).toBe(true);
    await act(async () => { releaseWeek(); });
    fireEvent.keyDown(screen.getByTestId('asset-chart'), { key: 'End' });
    expect(screen.getByTestId('asset-chart-tooltip')).not.toHaveTextContent(/9[.,]01/);
    expect(screen.getByRole('button', { name: '1 Jahr' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('Netzfehler (429 ohne CORS): nicht verfuegbar mit Grund, eine Statusregion, Aktualisieren fragt neu', async () => {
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
    expect(screen.getByTestId('xlm-chart-error')).toHaveTextContent('oft wegen der Begrenzung');
    await waitFor(() => expect(region).toHaveTextContent('oft wegen der Begrenzung'));
    expect(screen.getByTestId('xlm-price-status')).toBe(region);
    expect(screen.queryByRole('alert')).toBeNull();
    fail = false;
    const btn = screen.getByTestId('xlm-price-reload');
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByTestId('xlm-chart-error')).toBeNull());
    await screen.findByTestId('asset-chart');
    expect(document.activeElement).toBe(btn);
    expect(fetchFn.mock.calls.filter((c) => String(c[0]).includes('coingecko'))).toHaveLength(2);
  });

  it('lesbares 429: Hinweis auf die Begrenzung', async () => {
    coingecko = async () => ({ ok: false, status: 429, json: async () => ({}) });
    stubFetch();
    renderXlm();
    expect(await screen.findByTestId('xlm-chart-error')).toHaveTextContent('CoinGecko begrenzt gerade die Anfragen');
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
});
