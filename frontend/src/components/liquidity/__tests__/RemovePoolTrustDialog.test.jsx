import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Asset, Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import RemovePoolTrustDialog from '../RemovePoolTrustDialog.jsx';
import { readAccountEntry, resetAccountSendGuardMemory } from '../../../utils/submitGuard/accountSendGuard.js';
import { AmbiguousSubmitResultError } from '../../../utils/stellar/submitTransactionSafely.js';
import { poolIdFor } from '../../../utils/stellar/liquidityPools.js';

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

// Pool-ID aus dem Pool-Asset der Operation nachgerechnet (Review TO-5)
const poolIdOfLine = (line) => { const p = line.getLiquidityPoolParameters(); return poolIdFor(p.assetA, p.assetB); };

const renderRemove = (props = {}) => wrap(
  <RemovePoolTrustDialog poolId={POOL_ID} publicKey={owner.publicKey()} network="PUBLIC" onClose={vi.fn()} onDone={vi.fn()} {...props} />
);

describe('RemovePoolTrustDialog (LP Stufe 3)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    hoisted.loadAccount.mockReset();
    hoisted.poolCall.mockReset();
    hoisted.submit.mockReset();
    hoisted.createJob.mockReset();
    hoisted.collected = [{ keypair: owner }];
    hoisted.passphrase = null;
    hoisted.poolCall.mockResolvedValue(poolRecord());
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '0.0000000' }));
    hoisted.submit.mockResolvedValue({ hash: 'r1' });
  });
  afterEach(() => {
    window.localStorage.removeItem('stm.multisigTimeoutSeconds');
    window.localStorage.clear();
    resetAccountSendGuardMemory();
  });

  async function review(props) {
    renderRemove(props);
    fireEvent.click(await screen.findByRole('button', { name: 'Operationen prüfen' }));
  }
  async function signDirect() {
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
  }
  const multisigAccount = (cosigner) => makeAccount({
    shares: '0.0000000',
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
    signers: [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { key: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
  });

  it('zeigt Pool, 0 Shares und frei werdende Reserve und sendet genau changeTrust(Pool, 0)', async () => {
    const onDone = vi.fn();
    renderRemove({ onDone });
    const dialog = await screen.findByTestId('remove-trust-dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('Frei werdende Reserve1,0 XLM'));
    expect(dialog).toHaveTextContent('Pool Shares0,0 Pool Shares');
    expect(within(dialog).getByTestId('glossary-icon-poolShares')).toHaveAttribute('target', '_blank');
    fireEvent.click(screen.getByRole('button', { name: 'Operationen prüfen' }));
    expect(screen.getByTestId('liquidity-ops')).toHaveTextContent('Trustline für Pool XLM/USD');
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    await screen.findByTestId('liquidity-success');
    const tx = hoisted.submit.mock.calls[0][1];
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0]).toMatchObject({ type: 'changeTrust', limit: '0.0000000' });
    expect(tx.operations[0].line.getAssetType()).toBe('liquidity_pool_shares');
    // die angefragte Pool-ID, nicht nur irgendein Pool-Asset (Review TO-5)
    expect(poolIdOfLine(tx.operations[0].line)).toBe(POOL_ID);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('sendet nichts, wenn bis zum Signieren Shares dazugekommen sind', async () => {
    renderRemove();
    fireEvent.click(await screen.findByRole('button', { name: 'Operationen prüfen' }));
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '1.0000000' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByText(/inzwischen wieder Pool Shares oder besteht nicht mehr. Es wurde nichts gesendet/)).toBeInTheDocument();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('mit Shares: Hinweis, kein Pruefen moeglich', async () => {
    hoisted.loadAccount.mockImplementation(async () => makeAccount({ shares: '5.0000000' }));
    renderRemove();
    expect(await screen.findByTestId('remove-trust-problem')).toHaveTextContent('Auf der Pool-Trustline liegen Pool Shares');
    expect(screen.getByRole('button', { name: 'Operationen prüfen' })).toBeDisabled();
  });

  it('Multisig-Konto: legt einen Job mit genau changeTrust(Pool, 0) an, ohne Key-Dialog', async () => {
    const cosigner = Keypair.random();
    window.localStorage.setItem('stm.multisigTimeoutSeconds', '3600');
    hoisted.loadAccount.mockImplementation(async () => makeAccount({
      shares: '0.0000000',
      thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
      signers: [{ key: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { key: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
    }));
    hoisted.createJob.mockResolvedValue({ id: 'job-9', hash: 'h9', xdr: 'AAAA' });
    renderRemove();
    fireEvent.click(await screen.findByRole('button', { name: 'Operationen prüfen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
    await waitFor(() => expect(hoisted.createJob).toHaveBeenCalledTimes(1));
    const tx = TransactionBuilder.fromXDR(hoisted.createJob.mock.calls[0][0].txXdr, Networks.PUBLIC);
    expect(tx.operations.map((op) => [op.type, op.limit])).toEqual([['changeTrust', '0.0000000']]);
    expect(screen.queryByTestId('secret-modal')).toBeNull();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('Sendeschutz wie beim Abheben: Eintrag vor dem Senden mit Herkunft liquidity, danach success (TO-5)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    let during = null;
    hoisted.submit.mockImplementation(async () => { during = readAccountEntry('PUBLIC', owner.publicKey()); return { hash: 'r2' }; });
    await review();
    await signDirect();
    await screen.findByTestId('liquidity-success');
    expect(during).toMatchObject({ status: 'ambiguous', origin: 'liquidity', source: owner.publicKey() });
    expect(during.summary.action).toContain('Pool-Trustline entfernen');
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'success', hash: during.hash });
  });

  it('unklarer Ausgang: Hash sichtbar, Eintrag bleibt unklar, nicht erneut gesendet (TO-5)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    hoisted.submit.mockRejectedValue(new AmbiguousSubmitResultError('deadbeef', new TypeError('Failed to fetch')));
    await review();
    await signDirect();
    expect(await screen.findByTestId('liquidity-ambiguous')).toHaveTextContent('deadbeef');
    expect(readAccountEntry('PUBLIC', owner.publicKey())).toMatchObject({ status: 'ambiguous', origin: 'liquidity' });
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
  });

  it('lokal alle Signaturen bei zu wenig Gewicht: Hinweis, nichts gesendet (TO-5)', async () => {
    const cosigner = Keypair.random();
    hoisted.loadAccount.mockImplementation(async () => multisigAccount(cosigner));
    await review();
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Alle Signaturen lokal eingeben/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await act(async () => { fireEvent.click(await screen.findByText('keys-ok')); });
    expect(await screen.findByTestId('modal-error')).toHaveTextContent('Benötigt: 2, vorhanden: 1');
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('XDR-Export: unsigniert genau changeTrust(Pool, 0), ohne Job und ohne Senden (TO-5)', async () => {
    const cosigner = Keypair.random();
    window.localStorage.setItem('stm.multisigTimeoutSeconds', '3600');
    hoisted.loadAccount.mockImplementation(async () => multisigAccount(cosigner));
    await review();
    const before = Math.floor(Date.now() / 1000);
    fireEvent.click(screen.getByRole('button', { name: 'Signieren und senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /XDR exportieren/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Weiter' })); });
    await screen.findByTestId('multisig-result-dialog');
    const tx = TransactionBuilder.fromXDR(document.querySelector('textarea').value, Networks.PUBLIC);
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0]).toMatchObject({ type: 'changeTrust', limit: '0.0000000' });
    expect(poolIdOfLine(tx.operations[0].line)).toBe(POOL_ID);
    expect(tx.signatures).toHaveLength(0);
    expect(Number(tx.timeBounds.maxTime)).toBeGreaterThanOrEqual(before + 3600);
    expect(hoisted.createJob).not.toHaveBeenCalled();
    expect(hoisted.submit).not.toHaveBeenCalled();
  });

  it('gesponserte Pool-Trustline: Reserve geht an den Sponsor (TO-7); unlesbarer Bestand sperrt (TO-2)', async () => {
    const sponsor = Keypair.random().publicKey();
    hoisted.loadAccount.mockImplementation(async () => {
      const acc = makeAccount({ shares: '0.0000000' });
      acc.balances = acc.balances.map((b) => (b.asset_type === 'liquidity_pool_shares' ? { ...b, sponsor } : b));
      return acc;
    });
    const view = renderRemove();
    const dialog = await screen.findByTestId('remove-trust-dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('Frei werdende Reservegeht an den Sponsor dieser Trustline'));
    view.unmount();

    hoisted.loadAccount.mockImplementation(async () => {
      const acc = makeAccount({ shares: '0.0000000' });
      acc.balances = acc.balances.map((b) => (b.asset_type === 'liquidity_pool_shares' ? { ...b, balance: 'abc' } : b));
      return acc;
    });
    renderRemove();
    expect(await screen.findByTestId('remove-trust-problem')).toHaveTextContent('ließ sich nicht lesen');
    expect(screen.getByTestId('remove-trust-dialog')).toHaveTextContent('Pool Sharesnicht lesbar');
    expect(screen.getByRole('button', { name: 'Operationen prüfen' })).toBeDisabled();
  });
});
