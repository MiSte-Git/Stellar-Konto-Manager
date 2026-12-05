import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Networks } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import LiquidityPoolDetailPage from '../LiquidityPoolDetailPage.jsx';
import { clearPoolStatsCache, POOL_TRADES_MAX_PAGES, POOL_TRADES_PAGE_LIMIT } from '../../utils/stellar/poolStats.js';
import { resetServerNetworkCalls, serverNetworkCalls } from '../../test/horizonMock.js';
import { hasNavigationGuard } from '../../utils/navigationGuard.js';
import { poolIdFor } from '../../utils/stellar/liquidityPools.js';
import { Asset } from '@stellar/stellar-sdk';
import { clearAggregationCache } from '../../utils/stellar/assetMarket.js';

const hoisted = vi.hoisted(() => ({
  accountCall: vi.fn(),
  poolByIdCall: vi.fn(),
  assetsCall: vi.fn(),
  tradesCall: vi.fn(),
  rootCall: vi.fn(),
  aggCall: vi.fn(),
  tradeQueries: [],
}));

vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: (url) => ({
    serverURL: { toString: () => url },
    feeStats: async () => ({}),
    root: () => hoisted.rootCall(url),
    accounts: () => ({ accountId: (id) => ({ call: () => hoisted.accountCall(id) }) }),
    assets: () => ({ forCode: (code) => ({ forIssuer: (issuer) => ({ call: () => hoisted.assetsCall(code, issuer) }) }) }),
    liquidityPools: () => ({ liquidityPoolId: (id) => ({ call: () => hoisted.poolByIdCall(id) }) }),
    // Kursverlauf des Paars (LP-Graph 05.12.)
    tradeAggregation: (base, counter, start, end, resolution) => {
      const b = { limit: () => b, order: () => b, call: () => hoisted.aggCall({ base, counter, start, end, resolution }) };
      return b;
    },
    trades: () => {
      const q = { url };
      const b = {
        forLiquidityPool: (id) => { q.pool = id; return b; },
        order: (o) => { q.order = o; return b; },
        limit: (l) => { q.limit = l; return b; },
        cursor: (c) => { q.cursor = c; return b; },
        call: () => { hoisted.tradeQueries.push({ ...q }); return hoisted.tradesCall(q); },
      };
      return b;
    },
  }),
}));

// Der Abheben-Dialog hat eigene Tests; hier zaehlt nur, dass er fuer diesen Pool aufgeht und
// ein laufender Vorgang den Navigationswaechter setzt.
vi.mock('../../components/liquidity/WithdrawDialog.jsx', () => ({
  default: ({ poolId, onClose, onBusyChange }) => (
    <div data-testid="withdraw-dialog-stub">
      {poolId}
      <button type="button" onClick={() => onBusyChange?.(true)}>stub-busy</button>
      <button type="button" onClick={() => onBusyChange?.(false)}>stub-idle</button>
      <button type="button" onClick={onClose}>stub-close</button>
    </div>
  ),
}));

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const USDC_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const POOL_ID = 'a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088';
const DAY = 24 * 60 * 60 * 1000;

const poolRecord = (overrides = {}) => ({
  id: POOL_ID,
  fee_bp: 30,
  total_trustlines: '42',
  total_shares: '100.0000000',
  reserves: [
    { asset: 'native', amount: '1000.0000000' },
    { asset: `USDC:${USDC_ISSUER}`, amount: '200.0000000' },
  ],
  ...overrides,
});

// Konto gibt XLM (inSide A) oder USDC (inSide B) in den Pool (Pool ist Counter).
function trade(ageMs, inSide, amount) {
  const at = Date.now() - ageMs;
  const usdc = { type: 'credit_alphanum4', code: 'USDC', issuer: USDC_ISSUER };
  const inUsdc = inSide === 'B';
  return {
    paging_token: `${at}-${Math.random()}`,
    ledger_close_time: new Date(at).toISOString(),
    trade_type: 'liquidity_pool',
    liquidity_pool_fee_bp: 30,
    base_account: PK,
    base_amount: amount,
    base_asset_type: inUsdc ? usdc.type : 'native',
    ...(inUsdc ? { base_asset_code: usdc.code, base_asset_issuer: usdc.issuer } : {}),
    counter_liquidity_pool_id: POOL_ID,
    counter_amount: '1.0000000',
    counter_asset_type: inUsdc ? 'native' : usdc.type,
    ...(inUsdc ? {} : { counter_asset_code: usdc.code, counter_asset_issuer: usdc.issuer }),
  };
}

const shares0 = () => ({ balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance: '0.0000000' }] });
const notFoundError = () => Object.assign(new Error('Not Found'), { response: { status: 404 } });

function renderAt(path, props) {
  window.history.replaceState({}, '', path);
  return render(
    <I18nextProvider i18n={i18n}>
      <LiquidityPoolDetailPage network="PUBLIC" {...props} />
    </I18nextProvider>
  );
}

describe('LiquidityPoolDetailPage', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });

  beforeEach(() => {
    clearPoolStatsCache();
    resetServerNetworkCalls();
    hoisted.tradeQueries.length = 0;
    clearAggregationCache();
    hoisted.aggCall.mockReset();
    hoisted.aggCall.mockImplementation(async ({ end }) => ({ records: [
      { timestamp: String(end - 2 * 3600000), close: '0.20', counter_volume: '10', base_volume: '50' },
      { timestamp: String(end - 3600000), close: '0.21', counter_volume: '12', base_volume: '57' },
    ] }));
    hoisted.accountCall.mockReset();
    hoisted.poolByIdCall.mockReset();
    hoisted.tradesCall.mockReset();
    hoisted.rootCall.mockReset();
    hoisted.rootCall.mockImplementation(async () => ({ network_passphrase: Networks.PUBLIC, history_latest_ledger_closed_at: new Date().toISOString() }));
    hoisted.assetsCall.mockReset();
    hoisted.assetsCall.mockImplementation(async (code, issuer) => ({ records: [{ asset_code: code, asset_issuer: issuer, accounts: { authorized: 10 } }] }));
    hoisted.poolByIdCall.mockResolvedValue(poolRecord());
    hoisted.tradesCall.mockResolvedValue({ records: [] });
    globalThis.fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
  });

  it('zeigt bei ungueltiger Pool-ID einen Hinweis und fragt Horizon nicht', () => {
    renderAt('/trading/pools/xyz', { publicKey: PK });
    expect(screen.getByTestId('pool-view-invalid')).toHaveTextContent('keine gültige Pool-ID');
    expect(hoisted.poolByIdCall).not.toHaveBeenCalled();
    expect(hoisted.tradesCall).not.toHaveBeenCalled();
  });

  it('meldet einen Pool, den es im Netz nicht gibt, ohne Trades zu laden', async () => {
    hoisted.poolByIdCall.mockRejectedValue(notFoundError());
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    expect(await screen.findByTestId('pool-view-not-found')).toHaveTextContent('im Netz Mainnet keinen Liquidity Pool');
    expect(hoisted.tradesCall).not.toHaveBeenCalled();
    expect(screen.queryByTestId('pool-fee-stats')).toBeNull();
  });

  it('zeigt ohne Konto Pool-Fakten und Gebuehren 7/30 Tage mit Erklaerung, Hochrechnung und Hinweis', async () => {
    hoisted.tradesCall.mockResolvedValueOnce({
      records: [
        trade(1 * DAY, 'A', '100.0000000'), // Fee 0,3 XLM
        trade(2 * DAY, 'B', '10.0000000'), // Fee 0,03 USDC
        trade(10 * DAY, 'A', '1000.0000000'), // nur 30 Tage, Fee 3 XLM
      ],
    });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Pool XLM / USDC' })).toBeInTheDocument();
    expect(screen.getByTestId('pool-view-own')).toHaveTextContent('Kein Konto geladen');
    expect(screen.getByTestId('pool-facts')).toHaveTextContent(POOL_ID);
    // LP Stufe 4: Erklaerung mit der Gebuehr aus dem Pool, Glossar-Icon an Total Pool Shares in der App (ST4-13).
    expect(screen.getByTestId('pool-explainer')).toHaveTextContent('0,30 %');
    expect(within(screen.getByTestId('pool-facts')).getByTestId('glossary-icon-poolShares')).not.toHaveAttribute('target');
    const stats = await screen.findByTestId('pool-fee-stats-table');
    expect(hoisted.tradeQueries[0]).toMatchObject({ pool: POOL_ID, order: 'desc', limit: POOL_TRADES_PAGE_LIMIT });
    expect(serverNetworkCalls).toContain('PUBLIC');
    const box = screen.getByTestId('pool-fee-stats');
    expect(box).toHaveTextContent('zahlt 0,30 % Gebühr');
    expect(box).toHaveTextContent('Einen festen Zins gibt es nicht');
    expect(within(stats).getByTestId('pool-fee-row-trades')).toHaveTextContent('Trades über den Pool23');
    // zweite Seite (leer) beendet den Verlauf
    expect(hoisted.tradeQueries).toHaveLength(2);
    expect(within(stats).getByTestId('pool-fee-row-feeA')).toHaveTextContent('Gebühren (XLM)0,3 XLM3,3 XLM');
    expect(within(stats).getByTestId('pool-fee-row-feeB')).toHaveTextContent('0,03 USDC:');
    // 7 Tage: (0,3/1000 + 0,03/200) / 2 = 0,0225 %; aufs Jahr * 365/7 = 1,17 %
    expect(within(stats).getByTestId('pool-fee-row-share')).toHaveTextContent('0,0225 %');
    // 7 Tage durch den Trade vor 10 Tagen belegt; 30 Tage endet mit dem Verlauf: keine Hochrechnung (PV-1)
    expect(within(stats).getByTestId('pool-fee-row-annual')).toHaveTextContent('Rechnerisch aufs Jahr (keine Prognose)1,17 %keine Hochrechnung');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('Letzte 30 Tage: Horizon kennt Trades über diesen Pool erst ab');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('Eine Hochrechnung gibt es deshalb nicht.');
    expect(screen.getByTestId('pool-fee-status')).toHaveTextContent('Stand:');
    const disclaimer = screen.getByTestId('pool-fee-disclaimer');
    expect(disclaimer).toHaveTextContent('keine Zusage für die Zukunft');
    expect(disclaimer).toHaveTextContent('Impermanent Loss');
    expect(within(disclaimer).getByRole('link', { name: 'Impermanent Loss im Glossar' })).toHaveAttribute('href', '/glossar#g-impermanentLoss');
  });

  it('an der Obergrenze: eine Spalte fuer den geladenen Zeitraum, ohne Hochrechnung, mit Hinweis', async () => {
    let page = 0;
    hoisted.tradesCall.mockImplementation(async () => {
      page += 1;
      // jede Seite 200 Tausche im Minutenabstand: 10 Seiten reichen 2000 Minuten (33,3 Stunden) zurueck
      return { records: Array.from({ length: POOL_TRADES_PAGE_LIMIT }, (_, k) => trade(((page - 1) * POOL_TRADES_PAGE_LIMIT + k + 1) * 60 * 1000, 'A', '1.0000000')) };
    });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const stats = await screen.findByTestId('pool-fee-stats-table', {}, { timeout: 5000 });
    expect(POOL_TRADES_MAX_PAGES).toBe(10);
    expect(hoisted.tradesCall).toHaveBeenCalledTimes(POOL_TRADES_MAX_PAGES);
    expect(within(stats).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Zeitraum', 'Geladen: letzte 1,4 Tage']);
    expect(within(stats).getByTestId('pool-fee-row-trades')).toHaveTextContent('Trades über den Pool2.000');
    expect(within(stats).getByTestId('pool-fee-row-trades')).not.toHaveTextContent('mindestens');
    expect(within(stats).getByTestId('pool-fee-row-feeA')).toHaveTextContent('6,0 XLM');
    expect(within(stats).getByTestId('pool-fee-row-annual')).toHaveTextContent('Rechnerisch aufs Jahr (keine Prognose)keine Hochrechnung');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('Die geladenen 2.000 Trades (höchstens 2.000) reichen nur bis');
  });

  it('zeigt einen Ladefehler mit erneutem Versuch; nach 429 erst nach einer Wartezeit', async () => {
    hoisted.tradesCall.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 503 } }));
    const view = renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const box = await screen.findByTestId('pool-fee-stats');
    await waitFor(() => expect(box).toHaveTextContent('konnten nicht geladen werden'));
    fireEvent.click(within(box).getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByTestId('pool-fee-stats-table')).toBeInTheDocument();
    view.unmount();

    clearPoolStatsCache();
    hoisted.tradesCall.mockReset();
    hoisted.tradesCall.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 429 } }));
    hoisted.tradesCall.mockResolvedValue({ records: [] });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const box2 = await screen.findByTestId('pool-fee-stats');
    await waitFor(() => expect(box2).toHaveTextContent('zu viele Anfragen'));
    expect(within(box2).getByRole('button', { name: 'Erneut versuchen (gleich möglich)' })).toBeDisabled();
  });

  it('zeigt Mindestwerte in der Tabelle, wenn ein Eintrag unlesbar ist (PV-4)', async () => {
    hoisted.tradesCall.mockResolvedValueOnce({
      records: [
        trade(1 * DAY, 'A', '100.0000000'),
        { ...trade(2 * DAY, 'A', '5.0000000'), trade_type: 'orderbook' },
        trade(31 * DAY, 'A', '1.0000000'),
      ],
    });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const stats = await screen.findByTestId('pool-fee-stats-table');
    expect(within(stats).getByTestId('pool-fee-row-trades')).toHaveTextContent('mindestens 1mindestens 1');
    expect(within(stats).getByTestId('pool-fee-row-feeA')).toHaveTextContent('mindestens 0,3 XLM');
    expect(within(stats).getByTestId('pool-fee-row-share')).toHaveTextContent('mindestens');
    expect(within(stats).getByTestId('pool-fee-row-annual')).toHaveTextContent('keine Hochrechnungkeine Hochrechnung');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('1 Einträge konnten nicht sicher gelesen werden');
  });

  it('ohne Ledger-Zeit von Horizon: Hinweis und keine Hochrechnung (PV-2); Abbruch nach Fehler behaelt die Seiten (PV-6)', async () => {
    hoisted.rootCall.mockRejectedValue(new Error('offline'));
    hoisted.tradesCall.mockResolvedValueOnce({ records: [trade(1 * DAY, 'A', '100.0000000'), trade(31 * DAY, 'A', '1.0000000')] });
    const view = renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    await screen.findByTestId('pool-fee-stats-table');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('Ledger-Zeit war bei Horizon nicht abrufbar');
    expect(screen.getByTestId('pool-fee-row-annual')).toHaveTextContent('keine Hochrechnungkeine Hochrechnung');
    view.unmount();

    clearPoolStatsCache();
    hoisted.rootCall.mockImplementation(async () => ({ history_latest_ledger_closed_at: new Date().toISOString() }));
    hoisted.tradesCall.mockReset();
    hoisted.tradesCall
      .mockResolvedValueOnce({ records: Array.from({ length: POOL_TRADES_PAGE_LIMIT }, (_, k) => trade((k + 1) * 60 * 1000, 'A', '1.0000000')) })
      .mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 503 } }));
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const stats = await screen.findByTestId('pool-fee-stats-table');
    expect(within(stats).getByTestId('pool-fee-row-trades')).toHaveTextContent('200');
    expect(screen.getByTestId('pool-fee-notes')).toHaveTextContent('Das Laden wurde nach 200 Trades wegen eines Fehlers bei Horizon abgebrochen');
  });

  it('zeigt die eigene Position mit Abheben; ohne Anteile einen Hinweis', async () => {
    hoisted.accountCall.mockResolvedValue({
      balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance: '25.0000000' }],
    });
    const view = renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    const pos = await screen.findByTestId('pool-view-position');
    expect(pos).toHaveTextContent('25 %');
    expect(pos).toHaveTextContent('Gegenwert XLM250,0 XLM');
    fireEvent.click(within(screen.getByTestId('pool-view-own')).getByRole('button', { name: 'Abheben' }));
    expect(screen.getByTestId('withdraw-dialog-stub')).toHaveTextContent(POOL_ID);
    fireEvent.click(screen.getByText('stub-close'));
    // Einzahlen aus den Pool-Fakten oeffnet den echten Dialog fuer diesen Pool
    fireEvent.click(within(screen.getByTestId('pool-facts')).getByRole('button', { name: 'Einzahlen' }));
    expect(await screen.findByTestId('deposit-dialog')).toBeInTheDocument();
    view.unmount();

    hoisted.accountCall.mockResolvedValue({ balances: [{ asset_type: 'native', balance: '10' }] });
    const view2 = renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    expect(await screen.findByText('Dein Konto hat keine Anteile an diesem Pool.')).toBeInTheDocument();
    view2.unmount();

    // 0 Shares (Trustline besteht noch): Pool-Trustline entfernen statt Abheben (LP Stufe 3)
    hoisted.accountCall.mockResolvedValue(shares0());
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    const own = await screen.findByTestId('pool-view-own');
    await waitFor(() => expect(within(own).getByRole('button', { name: 'Pool-Trustline entfernen' })).toBeInTheDocument());
    expect(within(own).queryByRole('button', { name: 'Abheben' })).toBeNull();
    fireEvent.click(within(own).getByRole('button', { name: 'Pool-Trustline entfernen' }));
    expect(await screen.findByTestId('remove-trust-dialog')).toBeInTheDocument();
  });

  it('Aktualisieren laedt die Trades neu, wenn der Stand aelter als eine Minute ist (PV-7)', async () => {
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    await screen.findByTestId('pool-fee-stats-table');
    expect(hoisted.tradesCall).toHaveBeenCalledTimes(1);
    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 2 * 60 * 1000);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Aktualisieren' }));
      await waitFor(() => expect(hoisted.tradesCall).toHaveBeenCalledTimes(2));
    } finally {
      spy.mockRestore();
    }
    expect(screen.getByText('Die Gebühren werden höchstens einmal pro Minute neu geladen.')).toBeInTheDocument();
  });

  it('Aktualisieren bleibt bedienbar, waehrend die Trades laden', async () => {
    hoisted.tradesCall.mockImplementation(() => new Promise(() => {}));
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    await screen.findByTestId('pool-facts');
    expect(screen.getByTestId('pool-fee-status')).toHaveTextContent('Trades des Pools werden geladen');
    expect(screen.getByRole('button', { name: 'Aktualisieren' })).toBeEnabled();
  });

  it('Aktualisieren laedt Pool und Position neu, ohne die Ansicht zu leeren', async () => {
    hoisted.accountCall.mockResolvedValue({ balances: [] });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    await screen.findByTestId('pool-fee-stats-table');
    let resolvePool;
    hoisted.poolByIdCall.mockImplementationOnce(() => new Promise((r) => { resolvePool = r; }));
    fireEvent.click(screen.getByRole('button', { name: 'Aktualisieren' }));
    // waehrend des Neuladens bleibt der alte Stand stehen
    expect(screen.getByTestId('pool-facts')).toBeInTheDocument();
    await act(async () => { resolvePool(poolRecord({ total_trustlines: '43' })); });
    await waitFor(() => expect(screen.getByTestId('pool-facts')).toHaveTextContent('43'));
    expect(hoisted.poolByIdCall).toHaveBeenCalledTimes(2);
    expect(hoisted.accountCall.mock.calls.length).toBeGreaterThanOrEqual(2);
    // Trades kommen innerhalb von 5 Minuten aus dem Cache
    expect(hoisted.tradesCall).toHaveBeenCalledTimes(1);
  });

  it('laedt nach einem Netzwechsel im neuen Netz und zeigt keinen alten Stand, auch nicht vor der Antwort (PV-3)', async () => {
    hoisted.accountCall.mockResolvedValue({ balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance: '25.0000000' }] });
    const view = renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    await screen.findByTestId('pool-fee-stats-table');
    await screen.findByTestId('pool-view-position');
    let rejectPool;
    hoisted.poolByIdCall.mockImplementationOnce(() => new Promise((_, rej) => { rejectPool = rej; }));
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <LiquidityPoolDetailPage network="TESTNET" publicKey={PK} />
      </I18nextProvider>
    );
    // sofort, solange das neue Netz noch nicht geantwortet hat
    expect(screen.queryByTestId('pool-facts')).toBeNull();
    expect(screen.queryByTestId('pool-fee-stats')).toBeNull();
    expect(screen.queryByTestId('pool-view-position')).toBeNull();
    await act(async () => { rejectPool(notFoundError()); });
    expect(await screen.findByTestId('pool-view-not-found')).toHaveTextContent('Testnet');
    hoisted.poolByIdCall.mockRejectedValue(notFoundError());
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <LiquidityPoolDetailPage network="TESTNET" publicKey="" />
      </I18nextProvider>
    );
    expect(await screen.findByTestId('pool-view-not-found')).toHaveTextContent('Testnet');
    expect(screen.queryByTestId('pool-facts')).toBeNull();
    expect(screen.queryByTestId('pool-fee-stats')).toBeNull();
  });

  it('laufendes Abheben setzt den Navigationswaechter; ein anderer Pool schliesst den Dialog (PV-10)', async () => {
    hoisted.accountCall.mockResolvedValue({ balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance: '25.0000000' }] });
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: PK });
    await screen.findByTestId('pool-view-position');
    fireEvent.click(within(screen.getByTestId('pool-view-own')).getByRole('button', { name: 'Abheben' }));
    expect(hasNavigationGuard()).toBe(false);
    fireEvent.click(screen.getByText('stub-busy'));
    expect(hasNavigationGuard()).toBe(true);
    fireEvent.click(screen.getByText('stub-idle'));
    expect(hasNavigationGuard()).toBe(false);

    const otherId = poolIdFor(Asset.native(), new Asset('EURC', USDC_ISSUER));
    hoisted.poolByIdCall.mockResolvedValue(poolRecord({ id: otherId, reserves: [{ asset: 'native', amount: '10.0000000' }, { asset: `EURC:${USDC_ISSUER}`, amount: '5.0000000' }] }));
    act(() => {
      window.history.pushState({}, '', `/trading/pools/${otherId}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.queryByTestId('withdraw-dialog-stub')).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Pool XLM / EURC' })).toBeInTheDocument();
  });

  it('Zurueck fuehrt zur Liste', () => {
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const back = screen.getByTestId('pool-view-back');
    expect(back).toHaveAttribute('href', '/trading/pools');
    fireEvent.click(back);
    expect(window.location.pathname).toBe('/trading/pools');
  });

  it('LP-Graph: Kursverlauf des Paars eingeklappt, laedt erst beim Aufklappen, USDC gegen XLM', async () => {
    renderAt(`/trading/pools/${POOL_ID}`, { publicKey: '' });
    const toggle = await screen.findByRole('button', { name: /Kursverlauf des Paars/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // Kopfzeile neutral mit dem Paar, die Richtung steht im Titel (Review LG-2)
    expect(toggle.textContent).toMatch(/XLM \/ USDC/);
    expect(toggle.textContent).not.toMatch(/je 1/);
    expect(hoisted.aggCall).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await waitFor(() => expect(hoisted.aggCall).toHaveBeenCalledTimes(1));
    const { base, counter, resolution } = hoisted.aggCall.mock.calls[0][0];
    expect(base.getCode()).toBe('USDC');
    expect(base.getIssuer()).toBe(USDC_ISSUER);
    expect(counter.isNative()).toBe(true);
    expect(resolution).toBe(3600000);
    expect(await screen.findByTestId('asset-chart')).toBeInTheDocument();
    expect(screen.getByTestId('asset-chart-title')).toHaveTextContent('XLM je 1 USDC');
    expect(screen.getByTestId('pool-price-history-note')).toHaveTextContent('nicht nur aus diesem Pool');
  });

  it('LG-5: Pool ohne XLM fragt mit dem zweiten Asset als Gegenwert, auch die Tageswerte; Poolwechsel klappt zu', async () => {
    const eurc = new Asset('EURC', USDC_ISSUER);
    const usdc = new Asset('USDC', USDC_ISSUER);
    const pairId = poolIdFor(eurc, usdc);
    hoisted.poolByIdCall.mockResolvedValue(poolRecord({
      id: pairId,
      reserves: [{ asset: `EURC:${USDC_ISSUER}`, amount: '100.0000000' }, { asset: `USDC:${USDC_ISSUER}`, amount: '110.0000000' }],
    }));
    renderAt(`/trading/pools/${pairId}`, { publicKey: '' });
    const toggle = await screen.findByRole('button', { name: /Kursverlauf des Paars/ });
    expect(toggle.textContent).toMatch(/EURC \/ USDC/);
    fireEvent.click(toggle);
    await waitFor(() => expect(hoisted.aggCall).toHaveBeenCalledTimes(1));
    let call = hoisted.aggCall.mock.calls[0][0];
    expect([call.base.getCode(), call.counter.getCode(), call.counter.getIssuer()]).toEqual(['EURC', 'USDC', USDC_ISSUER]);
    expect(await screen.findByTestId('asset-chart-title')).toHaveTextContent('USDC je 1 EURC');
    expect(screen.getByRole('columnheader', { name: 'Volumen (USDC)' })).toBeInTheDocument();

    // Tageswerte: eigene Jahresabfrage mit demselben Gegenwert
    fireEvent.click(screen.getByRole('button', { name: '30 Tage' }));
    await waitFor(() => expect(hoisted.aggCall).toHaveBeenCalledTimes(2));
    call = hoisted.aggCall.mock.calls[1][0];
    expect(call.resolution).toBe(DAY);
    expect(call.counter.getCode()).toBe('USDC');
    expect(call.base.getCode()).toBe('EURC');

    // Wechsel auf einen anderen Pool: Bereich zu, keine neue Abfrage, bis man aufklappt
    hoisted.poolByIdCall.mockResolvedValue(poolRecord());
    act(() => {
      window.history.pushState({}, '', `/trading/pools/${POOL_ID}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Pool XLM / USDC' })).toBeInTheDocument();
    const toggle2 = await screen.findByRole('button', { name: /Kursverlauf des Paars/ });
    expect(toggle2).toHaveAttribute('aria-expanded', 'false');
    expect(toggle2.textContent).toMatch(/XLM \/ USDC/);
    expect(screen.getByTestId('pool-price-history-status').textContent).toBe('');
    expect(hoisted.aggCall).toHaveBeenCalledTimes(2);
  });

  it('LG-10: Token namens XLM heisst in Titel, Fakten und Verlauf mit Issuer; Gegenprobe echter XLM-Pool', async () => {
    const fakeIssuer = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
    const fake = new Asset('XLM', fakeIssuer);
    const usdc = new Asset('USDC', USDC_ISSUER);
    const fakeId = poolIdFor(usdc, fake);
    const fakeLabel = `XLM:${fakeIssuer.slice(0, 8)}...${fakeIssuer.slice(-8)}`;
    hoisted.poolByIdCall.mockResolvedValue(poolRecord({
      id: fakeId,
      reserves: [{ asset: `USDC:${USDC_ISSUER}`, amount: '100.0000000' }, { asset: `XLM:${fakeIssuer}`, amount: '400.0000000' }],
    }));
    renderAt(`/trading/pools/${fakeId}`, { publicKey: '' });
    const h1 = await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(h1).toHaveTextContent(`Pool USDC / ${fakeLabel}`));
    expect(h1.textContent).not.toBe('Pool USDC / XLM');
    expect(screen.getByTestId('pool-facts')).toHaveTextContent(`USDC / ${fakeLabel}`);
    expect(screen.getByRole('button', { name: /Kursverlauf des Paars/ })).toHaveTextContent(`USDC / ${fakeLabel}`);
    // Hinweis mit der Tatsache oben, sichtbar (XLM-Lookalikes 05.12.)
    expect(screen.getByTestId('native-lookalike-notice')).toHaveTextContent('Natives XLM von Stellar hat keinen Herausgeber.');

    // Gegenprobe: echter XLM-Pool bleibt kurz
    hoisted.poolByIdCall.mockResolvedValue(poolRecord());
    act(() => {
      window.history.pushState({}, '', `/trading/pools/${POOL_ID}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Pool XLM / USDC' })).toBeInTheDocument();
    expect(screen.queryByTestId('native-lookalike-notice')).toBeNull();
  });

  it('XLM-Lookalike neben nativem XLM: natives XLM heisst ausdruecklich nativ, das Token mit Herausgeber und Abzeichen-Hinweis', async () => {
    const fakeIssuer = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
    const fake = new Asset('XLM', fakeIssuer);
    const fakeId = poolIdFor(Asset.native(), fake);
    const fakeLabel = `XLM:${fakeIssuer.slice(0, 8)}...${fakeIssuer.slice(-8)}`;
    hoisted.poolByIdCall.mockResolvedValue(poolRecord({
      id: fakeId,
      reserves: [{ asset: 'native', amount: '100.0000000' }, { asset: `XLM:${fakeIssuer}`, amount: '400.0000000' }],
    }));
    renderAt(`/trading/pools/${fakeId}`, { publicKey: '' });
    const h1 = await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(h1).toHaveTextContent(`Pool XLM (nativ) / ${fakeLabel}`));
    expect(screen.getByTestId('pool-facts')).toHaveTextContent(`XLM (nativ) / ${fakeLabel}`);
    expect(screen.getByTestId('native-lookalike-notice')).toHaveTextContent(`XLM ist hier ein Token des Herausgebers ${fakeIssuer.slice(0, 8)}`);
  });
});
