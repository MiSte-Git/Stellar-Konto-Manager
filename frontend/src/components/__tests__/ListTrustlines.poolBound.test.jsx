import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import ListTrustlines from '../ListTrustlines.jsx';
import { poolIdFor } from '../../utils/stellar/liquidityPools.js';
import { toggleAllTrustlines } from '../../utils/stellar/trustlineUtils.js';

// LP Stufe 3: an eine Pool-Trustline gebundene Asset-Trustlines sind sichtbar, aber nicht waehlbar;
// ohne bekannte Pool-Nutzung kein Loeschen; Pool-Trustlines mit 0 Shares lassen sich entfernen.
const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const POOL = poolIdFor(Asset.native(), new Asset('USDC', ISSUER));
const TL_USDC = { assetCode: 'USDC', assetIssuer: ISSUER, assetType: 'credit_alphanum4', assetBalance: '0', limit: '1', createdAt: 'unknown' };
const TL_FREE = { assetCode: 'FREE', assetIssuer: ISSUER, assetType: 'credit_alphanum4', assetBalance: '0', limit: '1', createdAt: 'unknown' };
const poolRecord = { id: POOL, fee_bp: 30, total_shares: '5.0000000', total_trustlines: '2', reserves: [{ asset: 'native', amount: '10.0000000' }, { asset: `USDC:${ISSUER}`, amount: '1.0000000' }] };

const hoisted = vi.hoisted(() => ({ poolCall: vi.fn(), balances: [], deleteMock: vi.fn(), loadTrustlinesMock: vi.fn() }));
vi.mock('../../utils/stellar/stellarUtils.js', async (orig) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await orig()),
  getHorizonServer: () => ({
    loadAccount: async (id) => {
      const { Account } = await import('@stellar/stellar-sdk');
      return Object.assign(new Account(id, '1'), { balances: hoisted.balances });
    },
    liquidityPools: () => ({ liquidityPoolId: (id) => ({ call: () => hoisted.poolCall(id) }) }),
  }),
  deleteTrustlinesInChunks: hoisted.deleteMock,
  loadTrustlines: hoisted.loadTrustlinesMock,
}));
// Der Entfernen-Dialog hat eigene Tests; hier nur, dass er fuer diesen Pool aufgeht.
vi.mock('../../utils/stellar/fees.js', async (orig) => ({ ...(await orig()), resolveFeePerOp: vi.fn(async () => '100') }));
vi.mock('../liquidity/RemovePoolTrustDialog.jsx', () => ({
  default: ({ poolId }) => <div data-testid="remove-trust-stub">{poolId}</div>,
}));
vi.mock('../SecretKeyModal.jsx', async () => {
  const { Keypair } = await import('@stellar/stellar-sdk');
  return {
    default: ({ onConfirm, errorMessage }) => (
      <div>
        <button type="button" data-testid="secret-confirm" onClick={() => {
          const kp = Keypair.random();
          onConfirm([{ keypair: kp, publicKey: kp.publicKey(), weight: 1 }]);
        }}>confirm</button>
        <div data-testid="secret-error">{errorMessage}</div>
      </div>
    ),
  };
});

const state = {};
function Harness({ initialSelected = [], initialTrustlines = [TL_USDC, TL_FREE], publicKey = PK }) {
  const [trustlines, setTrustlines] = useState(initialTrustlines);
  const [selected, setSelected] = useState(initialSelected);
  const [processing, setProcessing] = useState(false);
  state.selected = selected;
  state.trustlines = trustlines;
  return (
    <ListTrustlines
      network="PUBLIC"
      trustlines={trustlines} itemsPerPage={10} currentPage={0} sortColumn="assetCode" sortDirection="asc"
      onSort={() => {}} filters={{}} onFilterChange={() => {}} selectedTrustlines={selected}
      onToggleAll={(page) => setSelected((prev) => toggleAllTrustlines(page, prev))}
      setSelectedTrustlines={setSelected} results={[]} setResults={() => {}} setMenuSelection={() => {}}
      menuSelection="listAll" setSecretKey={() => {}} publicKey={publicKey} setTrustlines={setTrustlines}
      isProcessing={processing} deleteProgress={null} setIsProcessing={setProcessing} setDeleteProgress={() => {}}
      setInfoMessage={() => {}}
    />
  );
}
const renderPage = (props) => render(<I18nextProvider i18n={i18n}><Harness {...props} /></I18nextProvider>);
const rerenderPage = (view, props) => view.rerender(<I18nextProvider i18n={i18n}><Harness {...props} /></I18nextProvider>);
const OTHER_PK = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const deleteButtons = () => screen.getAllByRole('button', { name: i18n.t('trustline:delete') });
async function openOverview() {
  await waitFor(() => expect(deleteButtons()[0]).toBeEnabled());
  fireEvent.click(deleteButtons()[0]);
  return screen.findByTestId('trustline-delete-overview');
}

describe('ListTrustlines: Trustlines mit Pool-Bindung (LP Stufe 3)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.poolCall.mockReset();
    hoisted.poolCall.mockResolvedValue(poolRecord);
    hoisted.deleteMock.mockReset();
    hoisted.loadTrustlinesMock.mockReset();
    hoisted.loadTrustlinesMock.mockResolvedValue([TL_USDC, TL_FREE]);
    hoisted.balances = [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL, balance: '0.0000000' }];
    window.localStorage.clear();
  });

  it('zeigt die gebundene Trustline mit Hinweis und Link, nicht waehlbar; Alle waehlen nimmt nur die freie', async () => {
    renderPage();
    const hint = await screen.findByTestId('trustline-bound-hint');
    expect(hint).toHaveTextContent('Gebunden an Pool XLM / USDC');
    expect(within(hint).getByRole('link')).toHaveAttribute('href', `/trading/pools/${POOL}`);
    const row = screen.getByTestId('trustline-row-bound');
    expect(within(row).getByRole('checkbox')).toBeDisabled();
    const all = screen.getAllByRole('checkbox')[0];
    fireEvent.click(all);
    expect(state.selected.map((tl) => tl.assetCode)).toEqual(['FREE']);
  });

  it('zeigt die Pool-Trustline mit 0 Shares und oeffnet Pool-Trustline entfernen', async () => {
    renderPage();
    const panel = await screen.findByTestId('pool-trustlines-panel');
    const rowEl = await within(panel).findByTestId('pool-trustline-row');
    expect(rowEl).toHaveTextContent('Pool XLM / USDC');
    fireEvent.click(within(rowEl).getByRole('button', { name: 'Pool-Trustline entfernen' }));
    expect(screen.getByTestId('remove-trust-stub')).toHaveTextContent(POOL);
  });

  it('mit Shares: kein Entfernen, Hinweis erst abheben', async () => {
    hoisted.balances = [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL, balance: '2.0000000' }];
    renderPage();
    const rowEl = await screen.findByTestId('pool-trustline-row');
    expect(rowEl).toHaveTextContent('Mit Pool Shares, erst abheben');
    expect(within(rowEl).queryByRole('button')).toBeNull();
  });

  it('fail-closed: Pool-Nutzung nicht ladbar, Loeschen gesperrt mit Hinweis und erneutem Versuch', async () => {
    hoisted.poolCall.mockRejectedValue(new Error('offline'));
    renderPage({ initialSelected: [TL_FREE] });
    expect(await screen.findByTestId('pool-usage-error')).toBeInTheDocument();
    expect(screen.getByText(/ließ sich nicht prüfen. Löschen ist deshalb gesperrt/)).toBeInTheDocument();
    for (const btn of screen.getAllByRole('button', { name: i18n.t('trustline:delete') })) expect(btn).toBeDisabled();
    hoisted.poolCall.mockResolvedValue(poolRecord);
    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    await waitFor(() => {
      for (const btn of screen.getAllByRole('button', { name: i18n.t('trustline:delete') })) expect(btn).toBeEnabled();
    });
  });

  it('eine schon gewaehlte gebundene Trustline wird nicht gesendet und als gebunden genannt', async () => {
    hoisted.deleteMock.mockResolvedValue([{ ...TL_FREE, txId: 'h1' }]);
    renderPage({ initialSelected: [TL_USDC, TL_FREE] });
    expect(await screen.findByTestId('trustline-bound-skipped')).toHaveTextContent('1 ausgewählte Trustline ist an einen Liquidity Pool gebunden');
    await waitFor(() => expect(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]);
    const overview = await screen.findByTestId('trustline-delete-overview');
    expect(overview).toHaveTextContent('FREE');
    expect(overview).not.toHaveTextContent('USDC');
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    await waitFor(() => expect(hoisted.deleteMock).toHaveBeenCalledTimes(1));
    expect(hoisted.deleteMock.mock.calls[0][0].trustlines.map((tl) => tl.assetCode)).toEqual(['FREE']);
  });

  it('op_cannot_delete aus dem Netz: verstaendlicher Hinweis', async () => {
    hoisted.balances = [];
    hoisted.deleteMock.mockRejectedValue(Object.assign(new Error('Transaction failed'), {
      response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_cannot_delete'] } } } },
    }));
    renderPage({ initialSelected: [TL_FREE] });
    await waitFor(() => expect(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]);
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    expect((await screen.findAllByText(/noch von einer Pool-Trustline genutzt wird \(op_cannot_delete\)/)).length).toBeGreaterThan(0);
    // Richtige Reihenfolge statt oder (TO-3); ohne Teilerfolg: nichts geloescht
    expect(screen.getAllByText(/Hebe zuerst alle Pool Shares ab und entferne dann die Pool-Trustline/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Es wurde nichts gelöscht/).length).toBeGreaterThan(0);
  });

  it('op_cannot_delete nach einem gesendeten Block: Teilerfolg ohne nichts geloescht (TO-3)', async () => {
    hoisted.balances = [];
    hoisted.deleteMock.mockRejectedValue(Object.assign(new Error('Transaction failed'), {
      response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_cannot_delete'] } } } },
      deleted: [{ ...TL_FREE, txId: 'h1' }], total: 2,
    }));
    renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    const partial = i18n.t('trustline:deleted.partial', { done: 1, total: 2, open: 1 });
    expect((await screen.findAllByText(partial)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/noch von einer Pool-Trustline genutzt wird/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Es wurde nichts gelöscht/)).toBeNull();
  });

  it('Multisig-Job zum Loeschen: Zusammenfassung nennt, dass die Pool-Pruefung beim Anlegen gilt (TO-4)', async () => {
    hoisted.balances = [];
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-7', txHash: 'h7', status: 'pending' }) }));
    renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    await act(async () => { fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    expect(await screen.findByText(/Geprüft wurde beim Anlegen, dass keine dieser Trustlines an einen Liquidity Pool gebunden ist/)).toBeInTheDocument();
  });

  it('Kontowechsel waehrend des Loeschens: keine Liste und Meldung des alten Kontos (TO-9)', async () => {
    hoisted.balances = [];
    let finish;
    hoisted.deleteMock.mockImplementation(() => new Promise((r) => { finish = r; }));
    hoisted.loadTrustlinesMock.mockResolvedValue([{ ...TL_FREE, assetCode: 'OLD' }]);
    const view = renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    rerenderPage(view, { initialSelected: [TL_FREE], publicKey: OTHER_PK });
    await act(async () => { finish([{ ...TL_FREE, txId: 'h1' }]); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(state.trustlines.map((tl) => tl.assetCode)).toEqual(['USDC', 'FREE']);
    expect(screen.queryByText(i18n.t('trustline:deleted.success', { count: 1 }))).toBeNull();
  });

  it('Multisig-Job: inzwischen gebunden, kein Job und Hinweis (TP-2)', async () => {
    hoisted.balances = [];
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
    globalThis.fetch = fetchSpy;
    renderPage({ initialSelected: [TL_USDC] });
    const overview = await openOverview();
    // Zwischen Anzeige und Job entsteht die Pool-Trustline
    hoisted.balances = [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL, balance: '0.0000000' }];
    await act(async () => { fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    expect(await screen.findByText(/inzwischen an einen Liquidity Pool gebunden. Es wurde kein Job angelegt/)).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('multisig/jobs'))).toBe(false);
  });

  it('Multisig-Job: Pool-Nutzung nicht ladbar, kein Job und fester Hinweis (TP-2, TP-3)', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
    globalThis.fetch = fetchSpy;
    renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    hoisted.poolCall.mockRejectedValue(new Error('offline'));
    await act(async () => { fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    expect((await screen.findAllByText(/ließ sich nicht prüfen. Löschen ist deshalb gesperrt/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/poolTrustlineUsage|offline/)).toBeNull();
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('multisig/jobs'))).toBe(false);
  });

  it('Dialog offen, Pool-Nutzung wird neu geprueft: Hinweis und beide Wege gesperrt (TP-5b)', async () => {
    const view = renderPage({ initialSelected: [TL_FREE] });
    await openOverview();
    hoisted.poolCall.mockImplementation(() => new Promise(() => {}));
    rerenderPage(view, { initialSelected: [TL_FREE], publicKey: OTHER_PK });
    expect(await screen.findByTestId('overview-pool-checking')).toHaveTextContent('Es wird geprüft');
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })).toBeDisabled();
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })).toBeDisabled();
  });

  it('Key-Dialog offen, Pool-Nutzung wird neu geprueft: nichts gesendet, Hinweis noch nicht geprueft (TP-2)', async () => {
    const view = renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await screen.findByTestId('secret-confirm');
    hoisted.poolCall.mockImplementation(() => new Promise(() => {}));
    rerenderPage(view, { initialSelected: [TL_FREE], publicKey: OTHER_PK });
    await act(async () => { fireEvent.click(screen.getByTestId('secret-confirm')); });
    expect((await screen.findAllByText(/ist noch nicht geprüft. Es wurde nichts gesendet/)).length).toBeGreaterThan(0);
    expect(hoisted.deleteMock).not.toHaveBeenCalled();
  });

  it('nennt die tatsaechlich geloeschten und die beim Senden ausgelassenen gebundenen (TP-1)', async () => {
    hoisted.balances = [];
    hoisted.deleteMock.mockImplementation(async ({ onSkippedBound }) => {
      onSkippedBound([TL_USDC]);
      return [{ ...TL_FREE, txId: 'h1' }];
    });
    renderPage({ initialSelected: [TL_USDC, TL_FREE] });
    const overview = await openOverview();
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    expect(await screen.findByText(i18n.t('trustline:deleted.success', { count: 1 }))).toBeInTheDocument();
    expect(screen.getByText(/1 Trustline war beim Senden inzwischen an einen Liquidity Pool gebunden/)).toBeInTheDocument();
  });

  it('alles beim Senden gebunden: Grund statt nicht gefunden (TP-1)', async () => {
    hoisted.balances = [];
    hoisted.deleteMock.mockRejectedValue(Object.assign(new Error('trustline:pool.boundNow'), { code: 'pool_bound', skippedBound: [TL_FREE] }));
    renderPage({ initialSelected: [TL_FREE] });
    const overview = await openOverview();
    fireEvent.click(within(overview).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') }));
    await act(async () => { fireEvent.click(await screen.findByTestId('secret-confirm')); });
    expect((await screen.findAllByText('Die ausgewählten Trustlines sind inzwischen an einen Liquidity Pool gebunden. Es wurde nichts gelöscht.')).length).toBeGreaterThan(0);
  });

  it('alle Zeilen gebunden: Alle waehlen nicht gesetzt und gesperrt; nur gebundene gewaehlt: Loeschen gesperrt (TP-4, TP-5c)', async () => {
    renderPage({ initialTrustlines: [TL_USDC], initialSelected: [TL_USDC] });
    await screen.findByTestId('trustline-bound-hint');
    const all = screen.getAllByRole('checkbox')[0];
    expect(all).not.toBeChecked();
    expect(all).toBeDisabled();
    for (const btn of deleteButtons()) expect(btn).toBeDisabled();
  });
});
