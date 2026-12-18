import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Asset, Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import DepositDialog from '../DepositDialog.jsx';
import WithdrawDialog from '../WithdrawDialog.jsx';
import { shortenKey } from '../../trading/assetSearchUtils.js';
import BackgroundResultNote from '../BackgroundResultNote.jsx';
import { poolIdFor } from '../../../utils/stellar/liquidityPools.js';
import { txHashHex } from '../../../utils/stellar/txHash.js';
import { consumePendingTrustlineAsset, setMainMounted } from '../../../utils/appNavigation.js';
import { takeMultisigJobToken } from '../../multisig/multisigNavigation.js';
import { clearAllSessionSecrets } from '../../../utils/sessionSecrets.js';
import { readAccountEntry, resetAccountSendGuardMemory, writeAccountEntry } from '../../../utils/submitGuard/accountSendGuard.js';
import { AmbiguousSubmitResultError } from '../../../utils/stellar/submitTransactionSafely.js';
import { withSendLock } from '../../../utils/submitGuard/sendLock.js';

const hoisted = vi.hoisted(() => ({
  loadAccount: vi.fn(),
  poolCall: vi.fn(),
  submit: vi.fn(),
  createJob: vi.fn(),
  collected: [],
  passphrase: null,
  txLookup: vi.fn(),
  ledger: vi.fn(),
}));

vi.mock('../../../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createMultisigJobFromXdr: (...args) => hoisted.createJob(...args),
}));

vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: (id) => hoisted.loadAccount(id),
    liquidityPools: () => ({ liquidityPoolId: (id) => ({ call: () => hoisted.poolCall(id) }) }),
    feeStats: async () => { throw new Error('offline'); },
    root: async () => ({ network_passphrase: hoisted.passphrase || Networks.PUBLIC }),
    transactions: () => ({ transaction: (hash) => ({ call: () => hoisted.txLookup(hash) }) }),
    ledgers: () => ({ order: () => ({ limit: () => ({ call: () => hoisted.ledger() }) }) }),
  }),
}));

vi.mock('../../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: (...args) => hoisted.submit(...args),
}));

// Schlanker Ersatz fuer das SecretKeyModal: liefert die vorbereiteten Signer.
vi.mock('../../SecretKeyModal.jsx', () => ({
  default: ({ onConfirm, onCancel, errorMessage, secretContext, initialCollectAllSignaturesLocally, onBackToSelection, waitingForLock }) => (
    <div data-testid="secret-modal" data-context={secretContext || ''} data-local={String(!!initialCollectAllSignaturesLocally)}>
      {waitingForLock && <div data-testid="modal-waiting">waiting</div>}
      <button type="button" onClick={() => onConfirm(hoisted.collected)}>keys-ok</button>
      <button type="button" onClick={onCancel}>keys-cancel</button>
      {onBackToSelection && <button type="button" onClick={onBackToSelection}>keys-back</button>}
      {errorMessage && <div data-testid="modal-error">{errorMessage}</div>}
    </div>
  ),
}));

const owner = Keypair.random();
const issuer = Keypair.random().publicKey();
const usd = new Asset('USD', issuer);
const POOL_ID = poolIdFor(Asset.native(), usd);
// Asset, dessen Issuer das Konto selbst ist
const own = new Asset('OWN', owner.publicKey());
const OWN_POOL_ID = poolIdFor(Asset.native(), own);
const ownPoolRecord = () => ({
  id: OWN_POOL_ID,
  fee_bp: 30,
  total_trustlines: '2',
  total_shares: '300.0000000',
  reserves: [{ asset: 'native', amount: '1000.0000000' }, { asset: `OWN:${owner.publicKey()}`, amount: '100.0000000' }],
});

const poolRecord = (rA = '1000.0000000', rB = '100.0000000', shares = '300.0000000') => ({
  id: POOL_ID,
  fee_bp: 30,
  total_trustlines: '5',
  total_shares: shares,
  reserves: [{ asset: 'native', amount: rA }, { asset: `USD:${issuer}`, amount: rB }],
});

function makeAccount({ shares = null, usdLine = {}, thresholds = { low_threshold: 0, med_threshold: 0, high_threshold: 0 }, signers } = {}) {
  const balances = [
    { asset_type: 'native', balance: '500.0000000', selling_liabilities: '0' },
    { asset_type: 'credit_alphanum4', asset_code: 'USD', asset_issuer: issuer, balance: '50.0000000', limit: '1000', selling_liabilities: '0', buying_liabilities: '0', is_authorized: true, ...usdLine },
  ];
  if (shares !== null) balances.push({ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance: shares });
  return Object.assign(new Account(owner.publicKey(), '100'), {
    balances,
    subentry_count: shares !== null ? 3 : 1,
    num_sponsoring: 0,
    num_sponsored: 0,
    thresholds,
    signers: signers || [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
  });
}

function wrap(node) {
  return render(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

// Einzelne Tests setzen das gespeicherte Netz passend zum Dialog; danach wieder Standard.
afterEach(() => window.localStorage.removeItem('SKM_NETWORK'));

const renderDeposit = (props = {}) => wrap(
  <DepositDialog poolId={POOL_ID} firstAsset={null} publicKey={owner.publicKey()} network="PUBLIC" onClose={vi.fn()} onDone={vi.fn()} {...props} />
);
const renderWithdraw = (props = {}) => wrap(
  <WithdrawDialog poolId={POOL_ID} publicKey={owner.publicKey()} network="PUBLIC" onClose={vi.fn()} onDone={vi.fn()} {...props} />
);

// Seit 28.11. liegen Slippage, Preis und weitere Fakten eingeklappt unter Details und Slippage.
function openDetails(testId) {
  const toggle = within(screen.getByTestId(testId)).getAllByRole('button')[0];
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
}

async function enterDeposit(value) {
  await screen.findByLabelText(/^Betrag XLM/);
  fireEvent.change(screen.getByLabelText(/^Betrag XLM/), { target: { value } });
}

describe('DepositDialog', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount());
  });

  it('berechnet die Gegenseite, zeigt Hinweis und Operationen und sendet in der richtigen Reihenfolge', async () => {
    hoisted.submit.mockResolvedValue({ hash: 'abc123' });
    const onDone = vi.fn();
    renderDeposit({ onDone });
    await enterDeposit('10');
    expect(screen.getByTestId('deposit-risk')).toHaveTextContent('Impermanent Loss');
    const dialog = screen.getByTestId('deposit-dialog');
    // Label kurz, Erklaerung als Zusatzzeile, Betrag mit Einheit (Token mit gekuerztem Issuer)
    expect(dialog).toHaveTextContent(new RegExp(`Einzahlung USDHöchstbetrag1,0 USD:${issuer.slice(0, 8)}\\.\\.\\.${issuer.slice(-8)}`));
    expect(dialog).toHaveTextContent('Einzahlung XLMHöchstbetrag10,0 XLM');
    expect(dialog).toHaveTextContent('Zusätzliche Mindestreserve1,0 XLM');
    expect(dialog).not.toHaveTextContent('Zulässiger Preis');
    openDetails('deposit-details');
    expect(dialog).toHaveTextContent(/Zulässiger Preis.*9,95 bis 10,05 XLM je USD:/);

    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    const ops = screen.getByTestId('liquidity-ops');
    expect(ops).toHaveTextContent('Trustline für Pool XLM/USD');
    expect(ops).toHaveTextContent('Liquidität einzahlen in Pool');

    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
    const tx = hoisted.submit.mock.calls[0][1];
    expect(tx.operations.map((op) => op.type)).toEqual(['changeTrust', 'liquidityPoolDeposit']);
    expect(tx.operations[1]).toMatchObject({ liquidityPoolId: POOL_ID, maxAmountA: '10.0000000', maxAmountB: '1.0000000' });
    expect(tx.signatures).toHaveLength(1);
    expect(onDone).toHaveBeenCalled();
  });

  it.each([
    ['PUBLIC', 'https://stellar.expert/explorer/public/tx/abc123', 'https://stellarchain.io/tx/abc123'],
    ['TESTNET', 'https://stellar.expert/explorer/testnet/tx/abc123', 'https://testnet.stellarchain.io/transactions/abc123'],
  ])('verlinkt den Hash nach dem Senden im Netz %s auf beide Explorer', async (network, expert, stellarchain) => {
    hoisted.passphrase = Networks[network];
    window.localStorage.setItem('SKM_NETWORK', network);
    hoisted.submit.mockResolvedValue({ hash: 'abc123' });
    renderDeposit({ network });
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    const note = await screen.findByTestId('liquidity-success');
    expect(note).toHaveTextContent('abc123');
    expect(within(note).getByRole('link', { name: 'stellar.expert' })).toHaveAttribute('href', expert);
    const link = within(note).getByRole('link', { name: 'Stellarchain.io' });
    expect(link).toHaveAttribute('href', stellarchain);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('zeigt ohne Hash keine Explorer-Links', async () => {
    hoisted.submit.mockResolvedValue({});
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(within(await screen.findByTestId('liquidity-success')).queryByRole('link')).toBeNull();
  });

  it('bietet bei fehlender Asset-Trustline den Weg zur Trustline-Seite mit vorausgefuelltem Asset an', async () => {
    hoisted.loadAccount.mockImplementation(async (id) => (id === owner.publicKey()
      ? Object.assign(makeAccount(), { balances: makeAccount().balances.filter((b) => b.asset_type === 'native') })
      : { flags: {} }));
    const onClose = vi.fn();
    const openMenu = vi.fn();
    setMainMounted(true);
    window.addEventListener('stm:openMenu', openMenu);
    try {
      renderDeposit({ onClose });
      await enterDeposit('10');
      const problems = await screen.findByTestId('liquidity-problems');
      expect(problems).toHaveTextContent('besteht keine Trustline');
      fireEvent.click(within(problems).getByRole('button', { name: /^Trustline für USD:.+ hinzufügen$/ }));
      expect(onClose).toHaveBeenCalledTimes(1);
      const detail = openMenu.mock.calls[0][0].detail;
      expect(detail.id).toBe('listAll');
      // Vorgemerkt wird erst mit dem Wechsel (Main ruft before), nicht schon beim Klick (Review C5-3)
      expect(consumePendingTrustlineAsset()).toBeNull();
      detail.before();
      expect(consumePendingTrustlineAsset()).toEqual({ code: 'USD', issuer });
      expect(hoisted.submit).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('stm:openMenu', openMenu);
      setMainMounted(false);
    }
  });

  it('zeigt den Trustline-Button nur bei fehlender Trustline', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ usdLine: { balance: '0.0000000' } }));
    renderDeposit();
    await enterDeposit('10');
    const problems = await screen.findByTestId('liquidity-problems');
    expect(problems).toHaveTextContent('reicht nicht');
    expect(within(problems).queryByRole('button')).toBeNull();
  });

  it('Vorschau Pool Shares (26.11.): vorhanden, erhalten, danach und Anteil am Pool danach', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '30.0000000' }));
    renderDeposit();
    await enterDeposit('10');
    openDetails('deposit-details');
    const dialog = screen.getByTestId('deposit-dialog');
    // 10 XLM in 1000/100 mit 300 Shares: 3 neue; 30 + 3 = 33 von 303
    expect(dialog).toHaveTextContent(/Deine Pool Shares30,0 /);
    expect(dialog).toHaveTextContent(/Erwartete Pool Shares.*3,0 /);
    expect(dialog).toHaveTextContent(/Pool Shares danach33,0 /);
    expect(dialog).toHaveTextContent(/Anteil am Pool danach.*10,9 %/);
  });

  it('Vorschau ohne bisherige Shares: 0 vorhanden, Anteil nur aus den neuen; ohne gueltigen Betrag kein danach', async () => {
    renderDeposit();
    await screen.findByLabelText(/^Betrag XLM/);
    openDetails('deposit-details');
    const dialog = screen.getByTestId('deposit-dialog');
    expect(dialog).toHaveTextContent(/Deine Pool Shares0,0 /);
    expect(dialog).not.toHaveTextContent('Pool Shares danach');
    await enterDeposit('10');
    expect(dialog).toHaveTextContent(/Pool Shares danach3,0 /);
    expect(dialog).toHaveTextContent(/Anteil am Pool danach.*0,99 %/);
    fireEvent.change(screen.getByLabelText(/^Betrag XLM/), { target: { value: '' } });
    expect(dialog).not.toHaveTextContent('Pool Shares danach');
  });

  it('Gegenprobe: unlesbarer Share-Saldo zeigt einen Strich und keine Vorschau danach', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: 'kaputt' }));
    renderDeposit();
    await enterDeposit('10');
    openDetails('deposit-details');
    const dialog = screen.getByTestId('deposit-dialog');
    expect(dialog).toHaveTextContent(/Deine Pool Shares—/);
    expect(dialog).not.toHaveTextContent('Pool Shares danach');
  });

  it('zeigt die Nutzerreihenfolge (USD zuerst) mit invertiertem Preis', async () => {
    renderDeposit({ firstAsset: usd });
    await screen.findByLabelText(/^Betrag USD/);
    openDetails('deposit-details');
    expect(screen.getByTestId('deposit-current-price').children[0]).toHaveTextContent(/^1 XLM = 0,1 USD:\S+$/);
    // Kurs in beide Richtungen (26.11.): zweite Zeile umgekehrt
    expect(screen.getByTestId('deposit-current-price').children[1]).toHaveTextContent(/^1 USD:\S+ = 10 XLM$/);
  });

  it('Entschlackung 28.11.: Details eingeklappt, ungueltige Slippage bleibt auch zugeklappt sichtbar', async () => {
    renderDeposit();
    await enterDeposit('10');
    const dialog = screen.getByTestId('deposit-dialog');
    expect(screen.getByTestId('deposit-summary')).toHaveTextContent('Erwartete Pool Shares');
    expect(screen.queryByLabelText(/^Slippage-Toleranz/)).toBeNull();
    openDetails('deposit-details');
    fireEvent.change(screen.getByLabelText(/^Slippage-Toleranz/), { target: { value: '9' } });
    // zuklappen: Hinweis bleibt, Pruefen gesperrt
    fireEvent.click(within(screen.getByTestId('deposit-details')).getAllByRole('button')[0]);
    expect(screen.queryByLabelText(/^Slippage-Toleranz/)).toBeNull();
    expect(dialog).toHaveTextContent('Bitte eine Slippage zwischen 0,1 und 5 %');
    expect(screen.getByRole('button', { name: 'Operationen prüfen' })).toBeDisabled();
  });

  it('zeigt den Pool-Preis in Pool-Reihenfolge ebenfalls in beide Richtungen', async () => {
    renderDeposit();
    await screen.findByLabelText(/^Betrag XLM/);
    openDetails('deposit-details');
    expect(screen.getByTestId('deposit-current-price').children[0]).toHaveTextContent(/^1 USD:\S+ = 10 XLM$/);
    expect(screen.getByTestId('deposit-current-price').children[1]).toHaveTextContent(/^1 XLM = 0,1 USD:\S+$/);
  });

  it('bricht ab und zeigt neue Werte, wenn sich der Preis vor dem Signieren aendert', async () => {
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    hoisted.poolCall.mockResolvedValue(poolRecord('1100.0000000', '90.0000000'));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByRole('alert')).toHaveTextContent('außerhalb der bestätigten Grenzen');
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('liquidity-ops')).toBeNull();
    // neue Gegenseite nach neuem Kurs: 10 * 90/1100 = 0.8181819 (aufgerundet)
    expect(screen.getByTestId('deposit-dialog')).toHaveTextContent('0,8181819');
  });

  it('bricht bei zu wenig gesammeltem Gewicht ab, ohne zu senden', async () => {
    // high_threshold 3 macht das Konto zum Multisig-Konto: Weg ueber "Alle Signaturen lokal eingeben"
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 } }));
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Alle Signaturen lokal eingeben/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByTestId('modal-error')).toHaveTextContent('Benötigt: 2, vorhanden: 1');
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('sendet bei Doppelklick nur einmal', async () => {
    let resolveSubmit;
    hoisted.submit.mockImplementation(() => new Promise((resolve) => { resolveSubmit = resolve; }));
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    const ok = await screen.findByText('keys-ok');
    await act(async () => { fireEvent.click(ok); fireEvent.click(ok); });
    await waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));
    await act(async () => { resolveSubmit({ hash: 'h' }); });
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
  });

  it('zeigt ein unklares Ergebnis wie im Trading und sendet nicht erneut', async () => {
    const { AmbiguousSubmitResultError } = await import('../../../utils/stellar/submitTransactionSafely.js');
    hoisted.submit.mockRejectedValue(new AmbiguousSubmitResultError('deadbeef'));
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByTestId('liquidity-ambiguous')).toHaveTextContent('deadbeef');
    expect(screen.queryByTestId('secret-modal')).toBeNull();
  });

  it('zeigt Clawback auf der Trustline als Info und sperrt das Einzahlen nicht', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ usdLine: { is_clawback_enabled: true } }));
    renderDeposit();
    await enterDeposit('10');
    expect(screen.getByTestId('liquidity-infos')).toHaveTextContent('Clawback aktiv. Der Issuer kann Beträge zurückfordern, auch Auszahlungen aus dem Pool.');
    expect(screen.queryByTestId('liquidity-problems')).toBeNull();
    expect(screen.getByRole('button', { name: 'Operationen prüfen' })).toBeEnabled();
  });

  it('nennt die erwarteten Shares als Richtwert, nicht als Mindestwert', async () => {
    renderDeposit();
    await enterDeposit('10');
    const dialog = screen.getByTestId('deposit-dialog');
    // Kurzes Label, Erklaerung als Zusatzzeile, Wert mit Einheit
    expect(dialog).toHaveTextContent(/Erwartete Pool SharesRichtwert, kann bei Kursbewegung innerhalb der Slippage niedriger ausfallen[\d.,]+ Pool Shares/);
    expect(dialog).not.toHaveTextContent('mindestens');
    expect(within(dialog).getByTestId('glossary-icon-poolShares')).toHaveAttribute('target', '_blank');
  });

  it('zahlt als Issuer des eigenen Assets ohne Trustline dafuer ein', async () => {
    hoisted.poolCall.mockResolvedValue(ownPoolRecord());
    hoisted.submit.mockResolvedValue({ hash: 'own1' });
    renderDeposit({ poolId: OWN_POOL_ID });
    await enterDeposit('10');
    expect(screen.queryByTestId('liquidity-problems')).toBeNull();
    // kein Issuer-Flags-Request fuer das eigene Asset: nur das Laden des Kontos selbst
    await act(async () => {});
    expect(hoisted.loadAccount).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    const tx = hoisted.submit.mock.calls[0][1];
    // nur die Pool-Trustline, kein changeTrust fuer OWN
    expect(tx.operations.map((op) => op.line?.getAssetType?.() || op.type)).toEqual(['liquidity_pool_shares', 'liquidityPoolDeposit']);
    expect(tx.operations[1]).toMatchObject({ liquidityPoolId: OWN_POOL_ID, maxAmountA: '10.0000000', maxAmountB: '1.0000000' });
  });

  it('laedt Issuer-Flags fuer ein fremdes Asset ohne Trustline weiterhin', async () => {
    hoisted.loadAccount.mockImplementation(async (id) => (id === owner.publicKey()
      ? Object.assign(makeAccount(), { balances: makeAccount().balances.filter((b) => b.asset_type === 'native') })
      : { flags: {} }));
    renderDeposit();
    await enterDeposit('10');
    await waitFor(() => expect(hoisted.loadAccount).toHaveBeenCalledWith(issuer));
  });

  it('meldet inkonsistente Pool-Daten (Pool-ID passt nicht zu den Assets) als Ladefehler', async () => {
    hoisted.poolCall.mockResolvedValue({ ...poolRecord(), id: 'b'.repeat(64) });
    renderDeposit();
    expect(await screen.findByText(/passen nicht zur Pool-ID/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Betrag XLM/)).toBeNull();
  });

  it('sperrt Schliessen waehrend des Sendens', async () => {
    let resolveSubmit;
    hoisted.submit.mockImplementation(() => new Promise((resolve) => { resolveSubmit = resolve; }));
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));
    // Seit 23.11.: X klickbar, schliesst aber nicht und zeigt den Hinweis.
    expect(screen.getByRole('button', { name: 'Schließen' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
    expect(screen.getByTestId('dialog-busy-hint')).toBeInTheDocument();
    // B2b: auch Escape schliesst nicht, waehrend gesendet wird.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => { resolveSubmit({ hash: 'h' }); });
    await screen.findByTestId('liquidity-success');
    expect(screen.getAllByRole('button', { name: 'Schließen' })[0]).not.toHaveAttribute('aria-disabled');
  });

  it.each([
    ['Erfolg', (resolve) => resolve({ hash: 'bg-ok' }), { type: 'success', hash: 'bg-ok' }],
    ['unklarer Status', async (resolve, reject) => {
      const { AmbiguousSubmitResultError } = await import('../../../utils/stellar/submitTransactionSafely.js');
      reject(new AmbiguousSubmitResultError('bg-hash'));
    }, { type: 'ambiguous', hash: 'bg-hash' }],
    ['Fehler', (resolve, reject) => reject(Object.assign(new Error('rejected'), {
      response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_success', 'op_bad_price'] } } } },
    })), { type: 'error', message: expect.stringContaining('op_bad_price') }],
  ])('meldet das Ergebnis (%s) an die Seite, wenn der Dialog waehrend des Submits abgebaut wird', async (_label, settle, expected) => {
    let resolveSubmit;
    let rejectSubmit;
    hoisted.submit.mockImplementation(() => new Promise((resolve, reject) => { resolveSubmit = resolve; rejectSubmit = reject; }));
    const onBackgroundResult = vi.fn();
    const onDone = vi.fn();
    const view = renderDeposit({ onBackgroundResult, onDone });
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { await settle(resolveSubmit, rejectSubmit); });
    await waitFor(() => expect(onBackgroundResult).toHaveBeenCalledWith({ ...expected, network: 'PUBLIC', publicKey: owner.publicKey() }));
    expect(onBackgroundResult).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('sperrt leere Pools', async () => {
    hoisted.poolCall.mockResolvedValue(poolRecord('0.0000000', '0.0000000', '0.0000000'));
    renderDeposit();
    expect(await screen.findByText(/Pool eröffnen/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Operationen prüfen' })).toBeNull();
  });

  it('verwirft eine laufende Signatur, wenn der Dialog geschlossen wird', async () => {
    let resolvePool;
    const view = renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    hoisted.poolCall.mockImplementation(() => new Promise((resolve) => { resolvePool = resolve; }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    // work() laeuft erst im Sende-Lock: abwarten, bis es den Pool laedt (und dort haengt).
    await waitFor(() => expect(resolvePool).toBeDefined());
    // Konto-/Netzwechsel: die Seite unmountet den Dialog
    view.unmount();
    await act(async () => { resolvePool(poolRecord()); });
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('meldet nichts an die Seite, wenn vor dem Senden abgebaut wurde', async () => {
    let resolvePool;
    const onBackgroundResult = vi.fn();
    const view = renderDeposit({ onBackgroundResult });
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    hoisted.poolCall.mockImplementation(() => new Promise((resolve) => { resolvePool = resolve; }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await waitFor(() => expect(resolvePool).toBeDefined());
    view.unmount();
    await act(async () => { resolvePool(poolRecord()); });
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(onBackgroundResult).not.toHaveBeenCalled();
  });
});

describe('WithdrawDialog', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '30.0000000' }));
    hoisted.submit.mockResolvedValue({ hash: 'w1' });
  });

  async function pickPercent(p) {
    fireEvent.click(await screen.findByRole('button', { name: `${p} %` }));
  }

  it('Vorschau Pool Shares danach (26.11.): 25 % von 30 ergibt danach 22,5, 100 % ergibt 0,0', async () => {
    renderWithdraw();
    await pickPercent('25');
    const dialog = screen.getByTestId('withdraw-dialog');
    expect(dialog).toHaveTextContent(/Deine Pool Shares30,0 /);
    expect(dialog).toHaveTextContent(/Pool Shares danach22,5 /);
    await pickPercent('100');
    expect(dialog).toHaveTextContent(/Pool Shares danach0,0 /);
  });

  it('Gegenprobe Abheben: mehr als vorhanden zeigt keine Vorschau danach', async () => {
    renderWithdraw();
    fireEvent.click(await screen.findByRole('tab', { name: 'Pool Shares' }));
    fireEvent.change(screen.getByLabelText('Pool Shares'), { target: { value: '31' } });
    const dialog = screen.getByTestId('withdraw-dialog');
    expect(dialog).toHaveTextContent('mehr Pool Shares, als das Konto hält');
    expect(dialog).not.toHaveTextContent('Pool Shares danach');
  });

  it('entfernt bei 100 % standardmaessig die Pool-Trustline', async () => {
    renderWithdraw();
    await pickPercent('100');
    const box = screen.getByRole('checkbox');
    expect(box).toBeChecked();
    expect(screen.getByTestId('withdraw-dialog')).toHaveTextContent('1 XLM Mindestreserve frei');
    // LP Stufe 4: Glossar-Icon an Deine Pool Shares oeffnet aus dem Dialog einen neuen Tab (ST4-13).
    expect(within(screen.getByTestId('withdraw-dialog')).getByTestId('glossary-icon-poolShares')).toHaveAttribute('target', '_blank');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByTestId('liquidity-ops')).toHaveTextContent('Trustline für Pool XLM/USD');
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    const tx = hoisted.submit.mock.calls[0][1];
    expect(tx.operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw', 'changeTrust']);
    // 30 von 300 Shares: 100 XLM / 10 USD, minus 0,5 %
    expect(tx.operations[0]).toMatchObject({ amount: '30.0000000', minAmountA: '99.5000000', minAmountB: '9.9500000' });
  });

  it('verlinkt den Hash auch nach dem Abheben, im Netz des Dialogs', async () => {
    hoisted.passphrase = Networks.TESTNET;
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    renderWithdraw({ network: 'TESTNET' });
    await pickPercent('50');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    const note = await screen.findByTestId('liquidity-success');
    expect(within(note).getByRole('link', { name: 'stellar.expert' })).toHaveAttribute('href', 'https://stellar.expert/explorer/testnet/tx/w1');
  });

  it('laesst die Trustline bei 100 % ohne Haken stehen', async () => {
    renderWithdraw();
    await pickPercent('100');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit.mock.calls[0][1].operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw']);
  });

  it('bietet die Entfernung bei Teilabhebung nicht an', async () => {
    renderWithdraw();
    await pickPercent('50');
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByTestId('liquidity-ops')).not.toHaveTextContent('Trustline');
  });

  it('bricht ab, wenn die Auszahlung nach neuem Stand unter den Mindestbetraegen laege', async () => {
    renderWithdraw();
    await pickPercent('50');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    hoisted.poolCall.mockResolvedValue(poolRecord('900.0000000', '111.0000000'));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByRole('alert')).toHaveTextContent('unter den bestätigten Mindestbeträgen');
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('hebt als Issuer des eigenen Assets ohne Trustline dafuer ab', async () => {
    hoisted.poolCall.mockResolvedValue(ownPoolRecord());
    hoisted.loadAccount.mockImplementation(async () => {
      const acc = makeAccount();
      acc.balances.push({ asset_type: 'liquidity_pool_shares', liquidity_pool_id: OWN_POOL_ID, balance: '30.0000000' });
      return acc;
    });
    renderWithdraw({ poolId: OWN_POOL_ID });
    await pickPercent('100');
    expect(screen.queryByTestId('liquidity-problems')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    const tx = hoisted.submit.mock.calls[0][1];
    expect(tx.operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw', 'changeTrust']);
    expect(tx.operations[0]).toMatchObject({ liquidityPoolId: OWN_POOL_ID, amount: '30.0000000', minAmountA: '99.5000000', minAmountB: '9.9500000' });
  });
});

describe('Multisig-Konten: Optionsdialog (Job, lokal, XDR)', () => {
  const cosigner = Keypair.random();
  const multisigProps = {
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
    signers: [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { key: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
  };
  const decodeJobTx = (call = 0) => TransactionBuilder.fromXDR(hoisted.createJob.mock.calls[call][0].txXdr, Networks.PUBLIC);
  const JOB = /Multisig-Job erstellen/;
  const LOCAL = /Alle Signaturen lokal eingeben/;
  const XDR = /XDR exportieren/;

  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.createJob.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount(multisigProps));
    hoisted.createJob.mockResolvedValue({ id: 'job-42', hash: 'jobhash', xdr: 'AAAA' });
    window.localStorage.setItem('stm.multisigTimeoutSeconds', '3600');
  });
  afterEach(() => { window.localStorage.removeItem('stm.multisigTimeoutSeconds'); });

  async function reviewDeposit(props = {}) {
    const view = renderDeposit(props);
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    return view;
  }

  // "Signieren und senden" -> Optionsdialog -> Option waehlen -> Weiter
  async function chooseOption(option) {
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: option }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
  }

  it('oeffnet den Optionsdialog mit Zusammenfassung und Job als Standard', async () => {
    await reviewDeposit();
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    expect(await screen.findByText('Option wählen')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: JOB })).toBeChecked();
    expect(screen.getByText('Empfohlen')).toBeInTheDocument();
    const summary = screen.getByTestId('liquidity-signing-summary');
    expect(summary).toHaveTextContent(`PoolXLM / USD:${issuer.slice(0, 8)}...${issuer.slice(-8)}`);
    expect(summary).toHaveTextContent('Einzahlung XLMHöchstbetrag10,0 XLM');
    expect(summary).toHaveTextContent('NetzwerkMainnet');
    expect(screen.queryByTestId('secret-modal')).toBeNull();
    // Abbrechen schliesst nur den Optionsdialog (× und Textbutton heissen beide "Abbrechen")
    const cancelButtons = screen.getAllByRole('button', { name: 'Abbrechen' });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    expect(screen.queryByText('Option wählen')).toBeNull();
    expect(hoisted.createJob).not.toHaveBeenCalled();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('hat keinen eigenen Job-Button mehr', async () => {
    await reviewDeposit();
    expect(screen.queryByRole('button', { name: 'Multisig-Job vorbereiten' })).toBeNull();
  });

  it('Option Job: erstellt den Job ohne SecretKeyModal, mit Gueltigkeit aus den Einstellungen', async () => {
    await reviewDeposit();
    expect(screen.getByTestId('liquidity-job-hint')).toHaveTextContent('scheitert die Transaktion (op_bad_price) und der Job muss neu erstellt werden');
    const before = Math.floor(Date.now() / 1000);
    await chooseOption(JOB);
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('secret-modal')).toBeNull();
    expect(hoisted.createJob.mock.calls[0][0]).toMatchObject({ network: 'public', accountId: owner.publicKey() });
    const tx = decodeJobTx();
    expect(tx.operations.map((op) => op.type)).toEqual(['changeTrust', 'liquidityPoolDeposit']);
    expect(tx.operations[1]).toMatchObject({ liquidityPoolId: POOL_ID, maxAmountA: '10.0000000', maxAmountB: '1.0000000' });
    expect(Number(tx.timeBounds.maxTime)).toBeGreaterThanOrEqual(before + 3600);
    expect(Number(tx.timeBounds.maxTime)).toBeLessThanOrEqual(before + 3600 + 60);
    expect(tx.signatures).toHaveLength(0);

    const summary = await screen.findByTestId('liquidity-job-summary');
    // gemeinsamer Ergebnisdialog: Job-ID, Signaturstand, fehlende Signer, Frist, "Zum Job"
    const result = screen.getByTestId('multisig-result-dialog');
    expect(result).toHaveTextContent('job-42');
    expect(within(result).getByTestId('multisig-result-progress')).toHaveTextContent('Signaturgewicht: gesammelt 0 von 2.');
    const missing = within(result).getByTestId('multisig-result-missing');
    expect(missing).toHaveTextContent(`${owner.publicKey().slice(0, 8)}…${owner.publicKey().slice(-8)} (Gewicht 1)`);
    expect(missing).toHaveTextContent(`${cosigner.publicKey().slice(0, 8)}…${cosigner.publicKey().slice(-8)} (Gewicht 1)`);
    expect(within(result).getByTestId('multisig-result-deadline')).toHaveTextContent(/^Muss bis .+ vollständig signiert und eingereicht sein\.$/);
    expect(within(result).getByRole('button', { name: 'Zum Job' })).toBeInTheDocument();
    expect(summary).not.toHaveTextContent('Gültig bis');
    expect(summary).toHaveTextContent(owner.publicKey());
    expect(summary).toHaveTextContent('Mainnet');
    expect(summary).toHaveTextContent('wird in derselben Transaktion angelegt');
    expect(summary).toHaveTextContent('0,5 %');
    expect(summary).toHaveTextContent('Einzahlung XLMHöchstbetrag10,0 XLM');
    expect(summary).toHaveTextContent(/Erwartete Pool SharesRichtwert, kann bei Kursbewegung innerhalb der Slippage niedriger ausfallen[\d.,]+ Pool Shares/);
    expect(summary).toHaveTextContent(/Zulässiger Preis9,95 bis 10,05 XLM je USD:/);
    expect(summary).toHaveTextContent('Hinweis: Die Preisgrenzen beziehen sich auf den aktuellen Kurs.');
    // S12: Fee des Jobs (10x Basisgebuehr je Operation, 2 Operationen), nicht die Vorschau-Fee
    expect(tx.fee).toBe('2000');
    expect(summary).toHaveTextContent(/Maximale FeeFür Multisig-Jobs bietet SKM eine höhere Fee.*0,0002 XLM/);
    // jobCreated-Sperre: kein weiterer Job, kein direkter Weg
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('Option Job: "Zum Job" schliesst den Dialog und oeffnet das Job-Detail mit Zugriffstoken', async () => {
    const LIQ_TOKEN = `tok-77_${'x'.repeat(32)}`;
    hoisted.createJob.mockResolvedValue({ id: 'job-77', hash: 'h77', xdr: 'AAAA', requiredWeight: 2, collectedSigners: [], accessToken: LIQ_TOKEN });
    const onClose = vi.fn();
    const popstate = vi.fn();
    window.addEventListener('popstate', popstate);
    try {
      await reviewDeposit({ onClose });
      await chooseOption(JOB);
      const result = await screen.findByTestId('multisig-result-dialog');
      fireEvent.click(within(result).getByRole('button', { name: 'Zum Job' }));
      expect(onClose).toHaveBeenCalled();
      expect(window.location.pathname).toMatch(/\/multisig\/jobs\/job-77$/);
      // Token bleibt im Speicher, nicht in Adresszeile und Verlauf
      expect(window.location.search).toBe('');
      expect(window.location.href).not.toContain(LIQ_TOKEN);
      expect(takeMultisigJobToken('job-77')).toBe(LIQ_TOKEN);
      expect(popstate).toHaveBeenCalled();
    } finally {
      window.removeEventListener('popstate', popstate);
      window.history.replaceState({}, '', '/');
    }
  });

  // Review SGG-3: Das Token des Ergebnisses gilt nur in der Sperr-Epoche der Anlage. Sperre nach dem Ergebnis oder
  // Antwort erst nach einer Sperre: Zum Job oeffnet das Detail ohne Token (Anmeldung dort). Node- und PHP-Form.
  it.each([
    ['Node', 'nach dem Ergebnis', 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk'],
    ['PHP', 'nach dem Ergebnis', '0b'.repeat(32)],
    ['Node', 'waehrend der Anlage', 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk'],
    ['PHP', 'waehrend der Anlage', '0b'.repeat(32)],
  ])('SGG-3: Token in %s-Form, Sperre %s: Zum Job ohne Token', async (_n, when, token) => {
    let release;
    hoisted.createJob.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve({ id: 'job-78', hash: 'h78', xdr: 'AAAA', requiredWeight: 2, collectedSigners: [], accessToken: token });
      if (when === 'nach dem Ergebnis') release();
    }));
    try {
      await reviewDeposit();
      await chooseOption(JOB);
      if (when === 'waehrend der Anlage') {
        await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
        act(() => { clearAllSessionSecrets(); });
        await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
      }
      const result = await screen.findByTestId('multisig-result-dialog');
      if (when === 'nach dem Ergebnis') act(() => { clearAllSessionSecrets(); });
      fireEvent.click(within(result).getByRole('button', { name: 'Zum Job' }));
      expect(window.location.pathname).toMatch(/\/multisig\/jobs\/job-78$/);
      expect(takeMultisigJobToken('job-78')).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  // Review SGG-10: Anlage ohne gueltige Job-ID (createMultisigJobFromXdr liefert den offenen Ausgang): kein Fehler, kein
  // Zum Job, lokaler Hash, allgemeiner Hinweis auf die Jobliste, kein zweiter Job; nach dem Schliessen des Dialogs
  // meldet die Seite den offenen Ausgang statt "Job erstellt".
  const OPEN_RESULT = { id: '', outcomeOpen: true, hash: '', xdr: 'AAAA', requiredWeight: null, collectedSigners: [], accessToken: '', status: '', submitReason: '' };
  it('SGG-10: Anlage ohne gueltige Job-ID: offener Ausgang, kein Zum Job, lokaler Hash, kein zweiter Job', async () => {
    hoisted.createJob.mockResolvedValue(OPEN_RESULT);
    await reviewDeposit();
    await chooseOption(JOB);
    const result = await screen.findByTestId('multisig-result-dialog');
    expect(within(result).getByTestId('multisig-result-outcome-open')).toHaveTextContent(i18n.t('multisig:confirm.result.job.outcomeOpenCreateNoIdTx'));
    expect(within(result).queryByRole('button', { name: 'Zum Job' })).toBeNull();
    expect(within(result).getByText(txHashHex(decodeJobTx()))).toBeInTheDocument();
    expect(screen.queryByTestId('liquidity-job-error')).toBeNull();
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
    expect(hoisted.createJob).toHaveBeenCalledTimes(1);
    // Review SGH-2: der Dialog darunter bestaetigt keinen Job, die Sperre gegen eine zweite Anlage bleibt.
    expect(screen.queryByText(i18n.t('liquidity:job.created'))).toBeNull();
  });

  it('SGH-2 Gegenprobe: Anlage mit gueltiger ID bestaetigt den Job im Dialog', async () => {
    hoisted.createJob.mockResolvedValue({ id: '0123456789abcdef01234567', hash: 'h', xdr: 'AAAA', requiredWeight: 2, collectedSigners: [] });
    await reviewDeposit();
    await chooseOption(JOB);
    await screen.findByTestId('multisig-result-dialog');
    expect(screen.getByText(i18n.t('liquidity:job.created'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
  });

  it('SGH-2: alle drei Liquidity-Dialoge geben JobNotes nur die bestaetigte Anlage', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
    for (const f of ['DepositDialog.jsx', 'WithdrawDialog.jsx', 'RemovePoolTrustDialog.jsx']) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(src, f).toContain('<JobNotes jobError={action.jobError} jobCreated={action.jobConfirmed} />');
      expect(src, f).not.toMatch(/<JobNotes[^>]*jobCreated=\{action\.jobCreated\}/);
    }
  });

  it('SGG-10: Dialog waehrend der Anlage abgebaut, Antwort ohne ID: Seite meldet offenen Ausgang, nicht Job erstellt', async () => {
    let resolveJob;
    hoisted.createJob.mockImplementation(() => new Promise((resolve) => { resolveJob = resolve; }));
    const onBackgroundResult = vi.fn();
    const view = await reviewDeposit({ onBackgroundResult });
    await chooseOption(JOB);
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { resolveJob(OPEN_RESULT); });
    expect(onBackgroundResult).toHaveBeenCalledWith({ type: 'jobOutcomeOpen', hash: txHashHex(decodeJobTx()), network: 'PUBLIC', publicKey: owner.publicKey() });
  });

  it('SGG-10: Seitenhinweis zum offenen Ausgang warnt und nennt keine Job-ID', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <BackgroundResultNote result={{ type: 'jobOutcomeOpen', hash: 'a'.repeat(64), network: 'PUBLIC', publicKey: owner.publicKey() }} onDismiss={() => {}} />
      </I18nextProvider>
    );
    const note = screen.getByTestId('liquidity-background-result');
    expect(note).toHaveAttribute('role', 'alert');
    expect(note).toHaveTextContent(i18n.t('multisig:confirm.result.job.outcomeOpenCreateNoIdTx'));
    expect(note).not.toHaveTextContent(i18n.t('liquidity:background.jobCreated'));
    // Review SGH-1: keine Versandaussage, neutrale Zeile mit Netz und Konto, Hash bleibt.
    expect(note).not.toHaveTextContent('Gesendet');
    expect(note).toHaveTextContent(i18n.t('liquidity:background.jobOpenContext', { network: 'Mainnet', account: shortenKey(owner.publicKey()) }));
    expect(note).toHaveTextContent('a'.repeat(64));
    expect(note).not.toHaveTextContent(/Erstellt im Netz/);
  });

  it.each([
    ['Node UUID', '3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b37'],
    ['Node Rueckfall', 'lq8x2k-9f3a1b2c'],
    ['PHP 24 Hex', '0123456789abcdef01234567'],
  ])('SGG-10 Gegenprobe: Anlage mit ID %s: Zum Job, kein offener Ausgang', async (_n, id) => {
    hoisted.createJob.mockResolvedValue({ id, hash: 'h', xdr: 'AAAA', requiredWeight: 2, collectedSigners: [] });
    await reviewDeposit();
    await chooseOption(JOB);
    const result = await screen.findByTestId('multisig-result-dialog');
    expect(within(result).getByRole('button', { name: 'Zum Job' })).toBeInTheDocument();
    expect(within(result).queryByTestId('multisig-result-outcome-open')).toBeNull();
  });

  it('Option Job: waehrend der Erstellung kein zweiter Start', async () => {
    let resolveJob;
    hoisted.createJob.mockImplementation(() => new Promise((resolve) => { resolveJob = resolve; }));
    await reviewDeposit();
    await chooseOption(JOB);
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
    await act(async () => { resolveJob({ id: 'job-1', hash: 'h', xdr: 'x' }); });
    expect(hoisted.createJob).toHaveBeenCalledTimes(1);
  });

  it('Option lokal: SecretKeyModal im Kontext local, Ruckweg zur Auswahl, mit zu wenig Gewicht kein Senden', async () => {
    await reviewDeposit();
    await chooseOption(LOCAL);
    const modal = await screen.findByTestId('secret-modal');
    expect(modal).toHaveAttribute('data-context', 'local');
    expect(modal).toHaveAttribute('data-local', 'true');
    fireEvent.click(screen.getByText('keys-back'));
    expect(screen.queryByTestId('secret-modal')).toBeNull();
    expect(await screen.findByText('Option wählen')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: LOCAL }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    const err = await screen.findByTestId('modal-error');
    expect(err).toHaveTextContent('Benötigt: 2, vorhanden: 1');
    expect(err).not.toHaveTextContent('Multisig-Job');
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(hoisted.createJob).not.toHaveBeenCalled();
  });

  it('Option lokal: sendet mit ausreichendem Gewicht', async () => {
    hoisted.collected = [{ keypair: owner }, { keypair: cosigner }];
    hoisted.submit.mockResolvedValue({ hash: 'direct' });
    await reviewDeposit();
    await chooseOption(LOCAL);
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit.mock.calls[0][1].signatures).toHaveLength(2);
    expect(hoisted.createJob).not.toHaveBeenCalled();
  });

  it('Option XDR: baut die Transaktion mit den bestaetigten Werten, ohne Job und ohne Senden', async () => {
    await reviewDeposit();
    const before = Math.floor(Date.now() / 1000);
    await chooseOption(XDR);
    const summary = await screen.findByTestId('liquidity-job-summary');
    expect(hoisted.createJob).not.toHaveBeenCalled();
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('secret-modal')).toBeNull();
    expect(summary).not.toHaveTextContent('Job-ID');
    expect(summary).toHaveTextContent('Einzahlung XLMHöchstbetrag10,0 XLM');
    const xdr = document.querySelector('textarea').value;
    const tx = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
    expect(tx.operations.map((op) => op.type)).toEqual(['changeTrust', 'liquidityPoolDeposit']);
    expect(tx.operations[1]).toMatchObject({ maxAmountA: '10.0000000', maxAmountB: '1.0000000' });
    expect(tx.signatures).toHaveLength(0);
    // Gueltigkeit wie beim Job
    expect(Number(tx.timeBounds.maxTime)).toBeGreaterThanOrEqual(before + 3600);
    expect(screen.getByText(txHashHex(tx))).toBeInTheDocument();
    const result = screen.getByTestId('multisig-result-dialog');
    expect(result).toHaveTextContent('Es wurde kein Multisig-Job angelegt.');
    expect(result).toHaveTextContent('Es wurde nichts an das Netzwerk gesendet.');
    expect(within(result).getByTestId('multisig-result-deadline')).toHaveTextContent(/^Muss bis /);
    expect(within(result).queryByRole('button', { name: 'Zum Job' })).toBeNull();
    // keine Sperre: Dialog schliessen (unten rechts), Signieren bleibt moeglich
    const closeButtons = within(result).getAllByRole('button', { name: 'Schließen' });
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    expect(screen.queryByTestId('liquidity-job-summary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeEnabled();
  });

  it('Option XDR: bricht bei bewegtem Kurs ab, ohne XDR zu zeigen', async () => {
    await reviewDeposit();
    hoisted.poolCall.mockResolvedValue(poolRecord('1100.0000000', '90.0000000'));
    await chooseOption(XDR);
    expect(await screen.findByRole('alert')).toHaveTextContent('außerhalb der bestätigten Grenzen');
    expect(screen.queryByTestId('liquidity-job-summary')).toBeNull();
  });

  it('Nicht-Multisig-Konto: kein Optionsdialog, direkt das SecretKeyModal', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount());
    await reviewDeposit();
    expect(screen.queryByTestId('liquidity-job-hint')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    expect(await screen.findByTestId('secret-modal')).toHaveAttribute('data-context', '');
    expect(screen.queryByText('Option wählen')).toBeNull();
  });

  it('erstellt keinen Job, wenn sich der Kurs seit der Bestaetigung bewegt hat', async () => {
    await reviewDeposit();
    hoisted.poolCall.mockResolvedValue(poolRecord('1100.0000000', '90.0000000'));
    await chooseOption(JOB);
    expect(await screen.findByRole('alert')).toHaveTextContent('außerhalb der bestätigten Grenzen');
    expect(hoisted.createJob).not.toHaveBeenCalled();
  });

  it('verwirft den Job, wenn der Dialog vor dem Erstellen abgebaut wird', async () => {
    let resolvePool;
    const onBackgroundResult = vi.fn();
    const view = await reviewDeposit({ onBackgroundResult });
    hoisted.poolCall.mockImplementation(() => new Promise((resolve) => { resolvePool = resolve; }));
    await chooseOption(JOB);
    await waitFor(() => expect(resolvePool).toBeDefined());
    view.unmount();
    await act(async () => { resolvePool(poolRecord()); });
    expect(hoisted.createJob).not.toHaveBeenCalled();
    expect(onBackgroundResult).not.toHaveBeenCalled();
  });

  it('meldet einen bereits erstellten Job an die Seite, wenn der Dialog waehrenddessen abgebaut wird', async () => {
    let resolveJob;
    hoisted.createJob.mockImplementation(() => new Promise((resolve) => { resolveJob = resolve; }));
    const onBackgroundResult = vi.fn();
    const view = await reviewDeposit({ onBackgroundResult });
    await chooseOption(JOB);
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { resolveJob({ id: 'job-bg', hash: 'bghash', xdr: 'x' }); });
    // Review SGG-10: Hash lokal aus der gebauten Transaktion, nicht aus der Antwort.
    expect(onBackgroundResult).toHaveBeenCalledWith({ type: 'jobCreated', jobId: 'job-bg', hash: txHashHex(decodeJobTx()), network: 'PUBLIC', publicKey: owner.publicKey() });
  });

  it('stellt als Issuer des eigenen Assets im Job kein changeTrust fuer dieses Asset voran', async () => {
    hoisted.poolCall.mockResolvedValue(ownPoolRecord());
    await reviewDeposit({ poolId: OWN_POOL_ID });
    await chooseOption(JOB);
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    const tx = decodeJobTx();
    expect(tx.operations.map((op) => op.line?.getAssetType?.() || op.type)).toEqual(['liquidity_pool_shares', 'liquidityPoolDeposit']);
  });

  async function reviewWithdraw100() {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '30.0000000', ...multisigProps }));
    renderWithdraw();
    fireEvent.click(await screen.findByRole('button', { name: '100 %' }));
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
  }

  it('Abheben 100 %, Option Job: Trustline-Entfernung, Hinweise und bestaetigte Mindestbetraege', async () => {
    await reviewWithdraw100();
    const hints = screen.getAllByTestId('liquidity-job-hint').map((el) => el.textContent).join(' ');
    expect(hints).toContain('(op_under_minimum)');
    expect(hints).toContain('Ändert sich der Share-Bestand bis dahin, scheitert die gesamte Transaktion.');
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    const optionSummary = await screen.findByTestId('liquidity-signing-summary');
    expect(optionSummary).toHaveTextContent('Abzuhebende Pool Shares30,0 Pool Shares');
    expect(optionSummary).toHaveTextContent('Mindestens XLM99,5 XLM');
    expect(optionSummary).toHaveTextContent('NetzwerkMainnet');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    const tx = decodeJobTx();
    expect(tx.operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw', 'changeTrust']);
    expect(tx.operations[0]).toMatchObject({ amount: '30.0000000', minAmountA: '99.5000000', minAmountB: '9.9500000' });
    expect(tx.operations[1].limit).toBe('0.0000000');
    const summary = await screen.findByTestId('liquidity-job-summary');
    expect(summary).toHaveTextContent('wird nach dem Abheben entfernt');
    expect(summary).toHaveTextContent('Abzuhebende Pool Shares30,0 Pool Shares');
    expect(summary).toHaveTextContent(/Mindestens XLMUntergrenze nach Slippage; darunter scheitert die Abhebung \(op_under_minimum\)99,5 XLM/);
    expect(summary).toHaveTextContent(/Maximale Fee.*0,0002 XLM/);
  });

  it('Abheben, Option lokal: SecretKeyModal im Kontext local und Senden', async () => {
    hoisted.collected = [{ keypair: owner }, { keypair: cosigner }];
    hoisted.submit.mockResolvedValue({ hash: 'w-local' });
    await reviewWithdraw100();
    await chooseOption(LOCAL);
    expect(await screen.findByTestId('secret-modal')).toHaveAttribute('data-context', 'local');
    await act(async () => { fireEvent.click(screen.getByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit.mock.calls[0][1].operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw', 'changeTrust']);
    expect(hoisted.createJob).not.toHaveBeenCalled();
  });

  it('Abheben, Option XDR: kein Job, kein Senden, XDR mit bestaetigten Mindestbetraegen', async () => {
    await reviewWithdraw100();
    await chooseOption(XDR);
    await screen.findByTestId('liquidity-job-summary');
    expect(hoisted.createJob).not.toHaveBeenCalled();
    expect(hoisted.submit).not.toHaveBeenCalled();
    const tx = TransactionBuilder.fromXDR(document.querySelector('textarea').value, Networks.PUBLIC);
    expect(tx.operations[0]).toMatchObject({ amount: '30.0000000', minAmountA: '99.5000000', minAmountB: '9.9500000' });
    expect(tx.signatures).toHaveLength(0);
  });
});


// ---- Buendel 4c: Sendeschutz fuer Liquidity (Einzahlen und Abheben) --------------------------

const nowSec = () => Math.floor(Date.now() / 1000);
const notFound = () => Object.assign(new Error('not found'), { response: { status: 404 } });
const ledgerAt = (sec) => ({ records: [{ closed_at: new Date(sec * 1000).toISOString(), base_reserve_in_stroops: 5000000 }] });
const guardEntry = (o = {}) => ({
  hash: 'a'.repeat(64), at: Date.now() - 5000, status: 'ambiguous', maxTime: nowSec() + 170, seq: '101', source: owner.publicKey(),
  origin: 'liquidity', cause: { kind: 'network', status: null }, summary: { action: 'Einzahlen' }, ...o,
});

describe('Sendeschutz (Buendel 4c): Liquidity', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.txLookup.mockReset();
    hoisted.ledger.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '30.0000000' }));
    hoisted.txLookup.mockImplementation(async () => { throw notFound(); });
    hoisted.ledger.mockImplementation(async () => ledgerAt(nowSec()));
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });

  async function signDeposit(view = null) {
    const v = view || renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    return v;
  }

  it('Einzahlen: der Eintrag steht vor dem Submit im Speicher (unklar, Herkunft liquidity), danach Erfolg', async () => {
    let during = null;
    hoisted.submit.mockImplementation(async () => { during = readAccountEntry('PUBLIC', owner.publicKey()); return { hash: 'ok1' }; });
    await signDeposit();
    await screen.findByTestId('liquidity-success');
    expect(during).toMatchObject({ status: 'ambiguous', origin: 'liquidity', source: owner.publicKey() });
    expect(during.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(during.summary.action).toContain('USD');
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'success', hash: during.hash });
  });

  it('Abheben: der Eintrag steht vor dem Submit im Speicher (Herkunft liquidity)', async () => {
    let during = null;
    hoisted.submit.mockImplementation(async () => { during = readAccountEntry('PUBLIC', owner.publicKey()); return { hash: 'w1' }; });
    renderWithdraw();
    fireEvent.click(await screen.findByRole('button', { name: '50 %' }));
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    expect(during).toMatchObject({ status: 'ambiguous', origin: 'liquidity' });
    expect(during.summary.action).toContain('USD');
  });

  it('unklarer Ausgang: Eintrag bleibt, Kasten sichtbar, kein Neuversuch (auch nicht in einem neuen Dialog)', async () => {
    hoisted.submit.mockRejectedValue(new AmbiguousSubmitResultError('deadbeef', new TypeError('Failed to fetch')));
    const first = await signDeposit();
    expect(await screen.findByTestId('liquidity-ambiguous')).toHaveTextContent('deadbeef');
    expect(screen.getByTestId('send-ambiguous')).toBeInTheDocument();
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'ambiguous', origin: 'liquidity' });
    first.unmount();

    // Neuer Dialog (auch nach Neuladen): gleiche Sperre, Signieren gesperrt, nichts wird gesendet.
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByTestId('send-ambiguous')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
  });

  it('Freigabe nur mit Horizon-Beleg: ohne Beleg bleibt es gesperrt, mit gefundener Transaktion wird frei', async () => {
    writeAccountEntry('PUBLIC', owner.publicKey(), guardEntry());
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();

    // Horizon kennt die Transaktion nicht, maxTime ist noch nicht vorbei: keine Freigabe.
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(hoisted.txLookup).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('send-ambiguous-check')).not.toBeDisabled());
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'ambiguous' });
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();

    // Horizon zeigt die Transaktion als erfolgreich: freigegeben, Hinweis "angewendet".
    hoisted.txLookup.mockImplementation(async (hash) => ({ hash, successful: true }));
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(screen.queryByTestId('send-ambiguous')).toBeNull());
    expect(screen.getByTestId('send-ambiguous-resolved').dataset.kind).toBe('applied');
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'success' });
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).not.toBeDisabled();
  });

  it('Sperre eines anderen Sendewegs (Zahlung senden) gilt auch hier', async () => {
    writeAccountEntry('PUBLIC', owner.publicKey(), guardEntry({ origin: 'payment', summary: { recipient: 'GDEST', amountDisplay: '5', asset: 'XLM' } }));
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).toBeDisabled();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('Eintrag erscheint nach dem Oeffnen des Dialogs (anderer Tab): guardedSubmit sendet nicht', async () => {
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    writeAccountEntry('PUBLIC', owner.publicKey(), guardEntry({ origin: 'payment' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await waitFor(() => expect(screen.getByTestId('send-ambiguous')).toBeInTheDocument());
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('offener Pin mit passender Sequence: gesendet wird mit genau der gepinnten Sequence, Pin danach erledigt', async () => {
    // Konto-Sequence 100, Pin auf 101 (frueheres, nicht ausgefuehrtes Senden)
    writeAccountEntry('PUBLIC', owner.publicKey(), {
      hash: 'c'.repeat(64), at: Date.now() - 60000, status: 'notApplied', pin: true, maxTime: nowSec() - 300, seq: '101', source: owner.publicKey(), origin: 'payment',
    });
    hoisted.submit.mockResolvedValue({ hash: 'pinned' });
    await signDeposit();
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit.mock.calls[0][1].sequence).toBe('101');
  });

  it('offener Pin, der nicht mehr passt: nichts gesendet, fruehere Transaktion wieder unklar, Kasten sichtbar', async () => {
    writeAccountEntry('PUBLIC', owner.publicKey(), {
      hash: 'c'.repeat(64), at: Date.now() - 60000, status: 'notApplied', pin: true, maxTime: nowSec() - 300, seq: '999', source: owner.publicKey(), origin: 'payment',
    });
    await signDeposit();
    await waitFor(() => expect(screen.getByTestId('send-ambiguous')).toBeInTheDocument());
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
  });

  describe('Job und XDR (Multisig-Konto) bauen nur ohne Sperre und mit dem Pin', () => {
    const cosigner = Keypair.random();
    const multisigProps = {
      thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
      signers: [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { key: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
    };
    beforeEach(() => {
      hoisted.createJob.mockReset();
      hoisted.createJob.mockResolvedValue({ id: 'job-1', hash: 'jobhash', xdr: 'AAAA' });
      hoisted.loadAccount.mockImplementation(async () => makeAccount(multisigProps));
      window.localStorage.setItem('stm.multisigTimeoutSeconds', '3600');
    });
    afterEach(() => window.localStorage.removeItem('stm.multisigTimeoutSeconds'));

    async function openOptions() {
      renderDeposit();
      await enterDeposit('10');
      fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
      await screen.findByText('Option wählen');
    }
    const proceed = async (option) => {
      fireEvent.click(await screen.findByRole('radio', { name: option }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
    };

    it('Job: Eintrag erscheint nach dem Oeffnen der Optionen -> kein Job, Hinweistext', async () => {
      await openOptions();
      writeAccountEntry('PUBLIC', owner.publicKey(), guardEntry({ origin: 'payment' }));
      await proceed(/Multisig-Job erstellen/);
      expect(await screen.findByText(/Nicht erstellt: Von diesem Konto ist eine Transaktion mit unklarem Status offen/)).toBeInTheDocument();
      expect(hoisted.createJob).not.toHaveBeenCalled();
    });

    it('XDR: gleiche Sperre, kein XDR', async () => {
      await openOptions();
      writeAccountEntry('PUBLIC', owner.publicKey(), guardEntry({ origin: 'payment' }));
      await proceed(/XDR exportieren/);
      expect(await screen.findByText(/Nicht erstellt: Von diesem Konto ist eine Transaktion mit unklarem Status offen/)).toBeInTheDocument();
      expect(screen.queryByText(/XDR vorbereitet/)).toBeNull();
      expect(hoisted.createJob).not.toHaveBeenCalled();
    });

    it('Job mit Pin, der nicht mehr passt: nichts gebaut, Eintrag wieder unklar', async () => {
      await openOptions();
      writeAccountEntry('PUBLIC', owner.publicKey(), {
        hash: 'c'.repeat(64), at: Date.now() - 60000, status: 'notApplied', pin: true, maxTime: nowSec() - 300, seq: '999', source: owner.publicKey(), origin: 'payment',
      });
      await proceed(/Multisig-Job erstellen/);
      expect(await screen.findByText(/Nicht erstellt: Die Sequence einer früheren, nicht ausgeführten Transaktion/)).toBeInTheDocument();
      expect(hoisted.createJob).not.toHaveBeenCalled();
      expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
    });

    it('Job mit passendem Pin: die Transaktion nutzt genau die gepinnte Sequence', async () => {
      await openOptions();
      writeAccountEntry('PUBLIC', owner.publicKey(), {
        hash: 'c'.repeat(64), at: Date.now() - 60000, status: 'notApplied', pin: true, maxTime: nowSec() - 300, seq: '101', source: owner.publicKey(), origin: 'payment',
      });
      await proceed(/Multisig-Job erstellen/);
      await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
      const tx = TransactionBuilder.fromXDR(hoisted.createJob.mock.calls[0][0].txXdr, Networks.PUBLIC);
      expect(tx.sequence).toBe('101');
    });
  });
});

// ---- Buendel 4c-Fix: Warten am Sende-Lock (M4) --------------------------------------------------

async function holdSendLock(network = 'PUBLIC') {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let held;
  const started = new Promise((resolve) => { held = resolve; });
  const done = withSendLock(network, async () => { held(); await gate; });
  await started;
  return async () => { release(); await done; };
}

describe('Buendel 4c-Fix: Liquidity wartet am Sende-Lock (M4)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.createJob.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '30.0000000' }));
    hoisted.submit.mockResolvedValue({ hash: 'ok1' });
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });

  async function startDeposit() {
    renderDeposit();
    await enterDeposit('10');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
  }

  it('Einzahlen: Warten wird angezeigt, "Abbrechen" im Secret-Key-Dialog beendet es, danach wird nie gesendet', async () => {
    const release = await holdSendLock();
    await startDeposit();
    await screen.findByTestId('modal-waiting');
    expect(hoisted.submit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('keys-cancel'));
    await screen.findByText('Warten abgebrochen. Nicht gesendet.');
    expect(screen.queryByTestId('secret-modal')).toBeNull();

    await release();
    await new Promise((r) => setTimeout(r, 1500));
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toBeNull();
    // Kein zweites Senden aus dem Hintergrund, und ein neuer Versuch ist moeglich (nicht gesperrt).
    expect(screen.getByRole('button', { name: 'Signieren und senden' })).not.toBeDisabled();
  });

  it('Einzahlen: ohne Abbrechen wird nach dem Warten genau einmal gesendet', async () => {
    const release = await holdSendLock();
    await startDeposit();
    await screen.findByTestId('modal-waiting');
    await release();
    await screen.findByTestId('liquidity-success');
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
  });

  it('Abheben: Abbrechen waehrend des Wartens, danach wird nie gesendet', async () => {
    const release = await holdSendLock();
    renderWithdraw();
    fireEvent.click(await screen.findByRole('button', { name: '50 %' }));
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('modal-waiting');
    fireEvent.click(screen.getByText('keys-cancel'));
    await screen.findByText('Warten abgebrochen. Nicht gesendet.');
    await release();
    await new Promise((r) => setTimeout(r, 1500));
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toBeNull();
  });

  describe('Job (Multisig-Konto)', () => {
    const cosigner = Keypair.random();
    beforeEach(() => {
      hoisted.createJob.mockResolvedValue({ id: 'job-1', hash: 'jobhash', xdr: 'AAAA' });
      hoisted.loadAccount.mockImplementation(async () => makeAccount({
        thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
        signers: [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { key: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
      }));
      window.localStorage.setItem('stm.multisigTimeoutSeconds', '3600');
    });
    afterEach(() => window.localStorage.removeItem('stm.multisigTimeoutSeconds'));

    it('wartet auf den Lock: Hinweis mit "Warten abbrechen", danach entsteht nie ein Job', async () => {
      renderDeposit();
      await enterDeposit('10');
      fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
      fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
      await screen.findByText('Option wählen');
      const release = await holdSendLock();
      fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
      expect(await screen.findByTestId('send-lock-waiting')).toHaveTextContent(/Wartet auf einen anderen Sendevorgang/);
      fireEvent.click(screen.getByTestId('send-lock-waiting-cancel'));
      expect(await screen.findByText(/Warten abgebrochen\. Nicht erstellt\./)).toBeInTheDocument();
      await release();
      await new Promise((r) => setTimeout(r, 1500));
      expect(hoisted.createJob).not.toHaveBeenCalled();
    });
  });
});

// Der Sendeschutz speichert einen unklaren Ausgang pro Konto: kein Zustand zwischen den Tests.
beforeEach(() => {
  Object.keys(window.localStorage).filter((k) => k.startsWith('skm_')).forEach((k) => window.localStorage.removeItem(k));
  resetAccountSendGuardMemory();
});
