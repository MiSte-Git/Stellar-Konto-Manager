import React from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair, MuxedAccount, TransactionBuilder } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';
import i18n from '../../../i18n.js';
import BatchPaymentPanel from '../BatchPaymentPanel.jsx';
import {
  BATCH_PAYMENT_STORAGE_KEY, createEmptyRow, readSentEntry, saveBatchRows, sentEntryKey, writeSentEntry,
} from '../../../utils/batchPayment/batchPaymentStore.js';
import { paymentFingerprint, routingFingerprint } from '../../../utils/batchPayment/batchPaymentLogic.js';
import { RESEND_WINDOW_MS } from '../../../utils/batchPayment/batchPaymentStore.js';
import { AmbiguousSubmitResultError } from '../../../utils/stellar/submitTransactionSafely.js';
import { resolveOrValidateAccount } from '../../../utils/stellar/stellarUtils.js';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

const SENDER = Keypair.random();
const SENDER2 = Keypair.random();
const DEST_A = Keypair.random().publicKey();
const DEST_B = Keypair.random().publicKey();

const hoisted = vi.hoisted(() => ({
  ledgerClosedAt: { value: undefined },
  loadAccountMock: vi.fn(),
  getSessionSecretMock: vi.fn(),
  submitMock: vi.fn(),
  txLookupMock: vi.fn(),
  serverNetworkMock: vi.fn(),
  paymentsMock: vi.fn(),
  requestInterceptors: [],
}));
// Wie der Request-Interceptor des SDK: jeder Horizon-Request ruft die registrierten Handler.
const countRequest = () => hoisted.requestInterceptors.forEach((fn) => fn?.({}));

const fakeServer = () => ({
  httpClient: {
    interceptors: {
      request: {
        use: (fn) => hoisted.requestInterceptors.push(fn) - 1,
        eject: (id) => { hoisted.requestInterceptors[id] = null; },
      },
    },
  },
  loadAccount: hoisted.loadAccountMock,
  ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [{ base_reserve_in_stroops: 5000000, closed_at: hoisted.ledgerClosedAt.value }] }) }) }) }),
  transactions: () => ({ transaction: (hash) => ({ call: () => hoisted.txLookupMock(hash) }) }),
  payments: () => {
    const b = { forAccount: () => b, order: () => b, limit: () => b, join: () => b, call: () => hoisted.paymentsMock() };
    return b;
  },
});
vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getHorizonServer: () => fakeServer(),
  getHorizonServerForNetwork: (network) => { hoisted.serverNetworkMock(network); return fakeServer(); },
  resolveOrValidateAccount: vi.fn(async (input) => {
    if (input === 'friend*example.com') return { accountId: DEST_A, muxedAddress: null };
    const { MuxedAccount: Mx, StrKey: SK } = await import('@stellar/stellar-sdk');
    if (SK.isValidMed25519PublicKey(input)) return { accountId: Mx.fromAddress(input, '0').baseAccount().accountId(), muxedAddress: input };
    return { accountId: input, muxedAddress: null };
  }),
}));
vi.mock('../../../utils/stellar/fees.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveFeePerOp: vi.fn(async () => '100'),
}));
vi.mock('../../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecret: hoisted.getSessionSecretMock,
}));
vi.mock('../../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: hoisted.submitMock,
}));

const hashOf = (tx) => Buffer.from(tx.hash()).toString('hex');
const memoOf = (tx) => Buffer.from(tx.memo.value).toString();

function account(id, sequence = '100') {
  return Object.assign(new Account(id, sequence), {
    account_id: id,
    subentry_count: 0,
    balances: [{ asset_type: 'native', balance: '1000' }],
    signers: [{ key: id, weight: 1 }],
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    // Horizon liefert data_attr immer (leer ohne Data-Entries); fehlt es, gilt die Memo-Pflicht als nicht pruefbar (SFR-8).
    data_attr: {},
  });
}

function renderDialog() {
  return render(
    <I18nextProvider i18n={i18n}>
      <BatchPaymentPanel />
    </I18nextProvider>
  );
}

const rowA = (o = {}) => createEmptyRow({ source: SENDER.publicKey(), dest: DEST_A, amount: '5', memoVal: 'a', ...o });
const rowB = (o = {}) => createEmptyRow({ source: SENDER.publicKey(), dest: DEST_B, amount: '6', memoVal: 'b', ...o });
const fpOf = (row, destination) => paymentFingerprint({ network: 'PUBLIC', row, destination });

// Fake-Uhr ohne Echtzeit. Mit shouldAdvanceTime lief unter Last echte Zeit in die Fake-Uhr ein
// (Flakes 13.11. und 15.11.: Countdown verschoben, Wiederholungsabfrage zu frueh). Testing Library
// erkennt Fake-Timer nur ueber ein globales jest und schiebt dann in waitFor die Fake-Zeit in
// kleinen Schritten selbst weiter; die Zeit im Test haengt damit nicht mehr von der Rechnerlast ab.
function startDeterministicClock(toFake) {
  vi.useFakeTimers({ toFake });
  globalThis.jest = { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) };
}
function restoreClock() {
  delete globalThis.jest;
  vi.useRealTimers();
}

async function checkAndWait(readyCount) {
  fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
  if (readyCount) await waitFor(() => expect(screen.getAllByText('Bereit')).toHaveLength(readyCount));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  hoisted.requestInterceptors.length = 0;
  hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id); });
  hoisted.getSessionSecretMock.mockImplementation(async (acc) => (acc === SENDER.publicKey() ? SENDER.secret() : acc === SENDER2.publicKey() ? SENDER2.secret() : ''));
  hoisted.submitMock.mockImplementation(async (_server, tx) => ({ hash: hashOf(tx) }));
  hoisted.txLookupMock.mockImplementation(async () => { const e = new Error('nf'); e.response = { status: 404 }; throw e; });
  hoisted.ledgerClosedAt.value = undefined;
  hoisted.paymentsMock.mockImplementation(async () => ({ records: [] }));
});

afterEach(() => vi.restoreAllMocks());

describe('BatchPaymentPanel', () => {
  it('saves the entered list without a secret and loads it again', async () => {
    const first = renderDialog();
    fireEvent.change(screen.getByRole('textbox', { name: 'Sender' }), { target: { value: SENDER.publicKey() } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Empfänger' }), { target: { value: DEST_A } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Betrag' }), { target: { value: '7' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: 'Runde' } });
    first.unmount();

    expect(window.localStorage.getItem(BATCH_PAYMENT_STORAGE_KEY)).not.toContain(SENDER.secret());
    renderDialog();
    expect(screen.getByRole('textbox', { name: 'Sender' }).value).toBe(SENDER.publicKey());
    expect(screen.getByRole('textbox', { name: 'Betrag' }).value).toBe('7');
    expect(screen.getByRole('textbox', { name: 'Memo' }).value).toBe('Runde');
  });

  it('sends each row as its own transaction and shows a summary with explorer links', async () => {
    const a = rowA(); const b = rowB();
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));

    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('2 von 2 Zahlungen gesendet'));
    expect(hoisted.submitMock.mock.calls.map(([, tx]) => memoOf(tx))).toEqual(['a', 'b']);
    expect(hoisted.getSessionSecretMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('batch-summary').textContent).toContain('11 XLM');
    const hash = hashOf(hoisted.submitMock.mock.calls[0][1]);
    const links = screen.getAllByRole('link').filter((l) => l.getAttribute('href').includes(hash));
    expect(links.length).toBeGreaterThan(0);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'success', hash });
  });

  it('preselects nothing that was already sent, but allows a deliberate resend', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'c'.repeat(64), at: Date.now() - 1000, status: 'success' });
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/bereits gesendet/)).toBeInTheDocument());
    const cb = screen.getByRole('checkbox');
    expect(cb.checked).toBe(false);
    expect(screen.getByRole('button', { name: '0 Zahlungen senden' })).toBeDisabled();

    fireEvent.click(cb);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('protects even after the row was removed and entered again', async () => {
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'c'.repeat(64), at: Date.now(), status: 'success' });
    saveBatchRows('PUBLIC', [rowA({ memoType: 'text' })]); // neue Zeile, neue ID, gleiche Zahlung
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/bereits gesendet/)).toBeInTheDocument());
  });

  it('skips a payment that another tab sent after the check', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'd'.repeat(64), at: Date.now(), status: 'success' });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/inzwischen bereits gesendet/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('collects all keys first and sends nothing when one is cancelled', async () => {
    saveBatchRows('PUBLIC', [rowA(), createEmptyRow({ source: SENDER2.publicKey(), dest: DEST_B, amount: '1', memoVal: 'x' })]);
    hoisted.getSessionSecretMock.mockImplementation(async (acc) => (acc === SENDER.publicKey() ? SENDER.secret() : ''));
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));

    await waitFor(() => expect(screen.getByTestId('secret-modal-subtitle').textContent).toContain(SENDER2.publicKey()));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /abbrechen/i }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('0 von 2'));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it.each(['fremder Hash', '503 mit unbekanntem Code'])('SKM-03/20: %s stoppt den Lauf bis zur Klärung des ursprünglichen Hashes', async (cause) => {
    const { submitTransactionSafely } = await vi.importActual('../../../utils/stellar/submitTransactionSafely.js');
    const post = vi.fn().mockResolvedValue({ hash: 'ff'.repeat(32) });
    if (cause.startsWith('503')) {
      post.mockRejectedValue(Object.assign(new Error('503'), {
        response: { status: 503, data: { extras: { result_codes: { transaction: 'tx_unbekannt' } } } },
      }));
      // Der erste GET findet den Hash, aber noch kein eindeutiges Ledger-Ergebnis.
      hoisted.txLookupMock.mockImplementationOnce(async hash => ({ hash }));
    }
    hoisted.submitMock.mockImplementation((server, tx, options) =>
      submitTransactionSafely({ ...server, submitTransaction: post }, tx, options));
    const a = rowA();
    const b = rowB({ source: SENDER2.publicKey() });
    saveBatchRows('PUBLIC', [a, b]);
    const first = renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await screen.findByText(/gestoppt wegen unklarem Status/);
    expect(post).toHaveBeenCalledTimes(1);
    const hash = hashOf(post.mock.calls[0][0]);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash });
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();

    first.unmount();
    renderDialog();
    await checkAndWait(1);
    await screen.findByText(/Gesperrt: Der Status/);
    expect(screen.getAllByRole('checkbox')[0]).toBeDisabled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash });
    hoisted.txLookupMock.mockResolvedValue({ hash: 'ef'.repeat(32), inner_transaction: { hash }, successful: true });
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await screen.findByText(/bereits gesendet/);
    expect(hoisted.txLookupMock).toHaveBeenCalledWith(hash);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'success', hash });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('marks a payment as unclear before submitting, stops after an ambiguous result and blocks it', async () => {
    const a = rowA(); const b = rowB();
    let entryDuringSubmit = null;
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => {
      entryDuringSubmit = readSentEntry('PUBLIC', fpOf(a, DEST_A));
      throw new AmbiguousSubmitResultError(hashOf(tx), new Error('timeout'));
    });
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));

    await waitFor(() => expect(screen.getByText(/gestoppt wegen unklarem Status/)).toBeInTheDocument());
    expect(screen.getByText(/Ursache: timeout/)).toBeInTheDocument();
    expect(entryDuringSubmit).toMatchObject({ status: 'ambiguous' });
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('ambiguous');
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();

    // Neu pruefen: Horizon kennt die Transaktion noch nicht -> hart gesperrt, Hash sichtbar.
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/Gesperrt: Der Status/)).toBeInTheDocument());
    expect(screen.getAllByRole('checkbox')[0]).toBeDisabled();
    expect(screen.getAllByRole('checkbox')[0].checked).toBe(false);

    // Horizon findet sie jetzt erfolgreich -> wird zu "bereits gesendet" (Antwort mit
    // passendem Hash, siehe F5).
    hoisted.txLookupMock.mockImplementation(async (hash) => ({ hash, successful: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/bereits gesendet/)).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('success');
  });

  it('restores the previous state after a definite failure', async () => {
    const a = rowA();
    hoisted.submitMock.mockImplementationOnce(async () => {
      const e = new Error('bad');
      e.response = { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } };
      throw e;
    });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/op_underfunded/)).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toBeNull();
  });

  it('stops after the current payment when the dialog is unmounted mid-run, and keeps the log', async () => {
    const a = rowA(); const b = rowB();
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [a, b]);
    const view = renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });

    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('success');
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
  });

  it('refuses to send when storage is not writable', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/nicht beschreibbar/));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('#19: sendet nicht, wenn der Sender zwischen Pruefen und Senden Multisig geworden ist', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    // Nach dem Pruefen kommt ein zweiter Signer dazu.
    hoisted.loadAccountMock.mockImplementation(async (id) => {
      countRequest();
      const acc = account(id);
      if (id === SENDER.publicKey()) acc.signers = [...acc.signers, { key: SENDER2.publicKey(), weight: 1 }];
      return acc;
    });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('0 von 1'));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Sender ist ein Multisig-Konto/)).toBeInTheDocument();
    // Nichts als gesendet oder unklar vermerkt.
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toBeFalsy();
  });

  it('shows the resolved account for a federation address and blocks duplicates in the list', async () => {
    saveBatchRows('PUBLIC', [rowA({ dest: 'friend*example.com' }), rowA()]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText('friend*example.com')).toBeInTheDocument());
    expect(screen.getAllByTitle(DEST_A).length).toBeGreaterThan(0);
    expect(screen.getByText(/schon weiter oben in der Liste/)).toBeInTheDocument();
  });

  it('blocks a multisig sender in the review', async () => {
    hoisted.loadAccountMock.mockImplementation(async (id) => (id === SENDER.publicKey()
      ? Object.assign(account(id), { signers: [{ key: id, weight: 1 }, { key: DEST_B, weight: 1 }] })
      : account(id)));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/Multisig-Konto/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '0 Zahlungen senden' })).toBeDisabled();
  });

  it('sends again normally when the earlier send is older than 20 hours (entry still in the log)', async () => {
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'c'.repeat(64), at: Date.now() - RESEND_WINDOW_MS - 60000, status: 'success' });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('sends to M-addresses of any shape and protects them', async () => {
    let m;
    do { m = new MuxedAccount(new Account(Keypair.random().publicKey(), '0'), '7').accountId(); } while (!/S/.test(m.slice(1, 14)));
    const a = rowA({ dest: m, memoType: 'none', memoVal: '' });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(readSentEntry('PUBLIC', fpOf(a, m)).status).toBe('success');
  });

  it('releases an unclear payment once Horizon has a ledger after its maxTime (sequence still free: with pin)', async () => {
    const a = rowA();
    const maxTime = Math.floor(Date.now() / 1000) - 120;
    // Konto-Sequence 100 (Mock), Transaktion hatte 101: Sequence noch frei.
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'e'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime, seq: '101', source: SENDER.publicKey() });
    hoisted.ledgerClosedAt.value = new Date((maxTime + 65) * 1000).toISOString();
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText('Bereit')).toBeInTheDocument(), { timeout: 5000 });
    // Nicht geloescht, sondern als nicht ausgefuehrt mit Pin vermerkt
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'notApplied', pin: true, seq: '101', hash: 'e'.repeat(64) });
  });

  it('keeps an unclear payment blocked while the ledger has not passed maxTime, whatever the client clock says', async () => {
    const a = rowA();
    const maxTime = Math.floor(Date.now() / 1000) - 3600; // Client-Uhr: laengst abgelaufen
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'e'.repeat(64), at: Date.now() - 3600000, status: 'ambiguous', maxTime });
    hoisted.ledgerClosedAt.value = new Date((maxTime - 30) * 1000).toISOString(); // Horizon im Rueckstand
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/Gesperrt: Der Status/)).toBeInTheDocument());
  });

  it('shows issuers, keeps equal codes apart and marks a token named XLM instead of blocking it (NL-2)', async () => {
    const issuer1 = Keypair.random().publicKey();
    const issuer2 = Keypair.random().publicKey();
    hoisted.loadAccountMock.mockImplementation(async (id) => Object.assign(account(id), {
      balances: [
        { asset_type: 'native', balance: '1000' },
        { asset_code: 'USDC', asset_issuer: issuer1, balance: '100', is_authorized: true },
        { asset_code: 'USDC', asset_issuer: issuer2, balance: '100', is_authorized: true },
        { asset_code: 'XLM', asset_issuer: issuer1, balance: '100', is_authorized: true },
      ],
    }));
    saveBatchRows('PUBLIC', [
      rowA({ assetKey: `USDC:${issuer1}` }),
      rowB({ assetKey: `USDC:${issuer2}` }),
      rowA({ dest: DEST_B, memoVal: 'z', assetKey: `XLM:${issuer1}` }),
    ]);
    renderDialog();
    // Entscheidung 05.12. (Review NL-2): keine Sperre, alle drei Zeilen kommen in die Pruefung, das Token namens XLM
    // mit Herausgeber und Abzeichen
    await checkAndWait(3);
    expect(screen.getByTestId('batch-total').textContent).toContain(`XLM:${issuer1.slice(0, 8)}...${issuer1.slice(-8)}`);
    // NL-12: natives XLM daneben ausdruecklich nativ
    expect(screen.getByTestId('batch-total').textContent).toContain('XLM (nativ) von');
    expect(screen.queryByText(/Es wird nicht gesendet\./)).toBeNull();
    expect(screen.getAllByTestId('activity-fake-native').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('native-lookalike-notice').length).toBeGreaterThan(0);
  });

  it('shows two issuers of the same code separately in the review totals', async () => {
    const issuer1 = Keypair.random().publicKey();
    const issuer2 = Keypair.random().publicKey();
    hoisted.loadAccountMock.mockImplementation(async (id) => Object.assign(account(id), {
      balances: [
        { asset_type: 'native', balance: '1000' },
        { asset_code: 'USDC', asset_issuer: issuer1, balance: '100', is_authorized: true },
        { asset_code: 'USDC', asset_issuer: issuer2, balance: '100', is_authorized: true },
      ],
    }));
    saveBatchRows('PUBLIC', [rowA({ assetKey: `USDC:${issuer1}` }), rowB({ assetKey: `USDC:${issuer2}` })]);
    renderDialog();
    await checkAndWait(2);
    const total = screen.getByTestId('batch-total').textContent;
    expect(total).toContain(`USDC:${issuer1.slice(0, 8)}...${issuer1.slice(-8)}`);
    expect(total).toContain(`USDC:${issuer2.slice(0, 8)}...${issuer2.slice(-8)}`);
    // Gegenprobe NL-12: ohne Lookalike heisst natives XLM schlicht XLM
    expect(total).not.toContain('nativ');
  });

  it('warns when the same payment was sent before via M-address instead of G plus memo id', async () => {
    const m = new MuxedAccount(new Account(DEST_A, '0'), '42').accountId();
    const viaM = rowA({ dest: m, memoType: 'none', memoVal: '' });
    const route = routingFingerprint({ network: 'PUBLIC', row: viaM, destination: m });
    writeSentEntry('PUBLIC', route, { hash: 'f'.repeat(64), at: Date.now(), status: 'success' });
    saveBatchRows('PUBLIC', [rowA({ memoType: 'id', memoVal: '42' })]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/gleicher ID/)).toBeInTheDocument());
    const cb = screen.getByRole('checkbox');
    expect(cb.checked).toBe(false);
    expect(cb).not.toBeDisabled();
  });

  it('reports when the success entry could not be written, the payment stays unclear in the log', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    const original = Storage.prototype.setItem;
    let writes = 0;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(key, value) {
      if (String(key).startsWith('skm_batch_sent_v1:PUBLIC:')) {
        writes += 1;
        if (writes > 1) throw new Error('quota');
      }
      return original.call(this, key, value);
    });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(screen.getAllByText(/Protokoll konnte nicht aktualisiert werden/).length).toBeGreaterThan(0);
    vi.restoreAllMocks();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('ambiguous');
  });

  it('ends the run without sending when unmounted during the key prompt', async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    saveBatchRows('PUBLIC', [rowA()]);
    const view = renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('secret-modal-subtitle')).toBeInTheDocument());
    view.unmount();
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('runs the send loop under a per-network lock when Web Locks exist', async () => {
    const request = vi.fn((name, opts, cb) => (typeof opts === 'function' ? opts() : cb({})));
    Object.defineProperty(window.navigator, 'locks', { value: { request }, configurable: true });
    try {
      saveBatchRows('PUBLIC', [rowA()]);
      renderDialog();
      await checkAndWait(1);
      fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
      await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
      expect(request).toHaveBeenCalledWith('skm-batch-send-PUBLIC', { ifAvailable: true }, expect.any(Function));
    } finally {
      delete window.navigator.locks;
    }
  });

  it('copies the details of all payments', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('2 von 2'));
    fireEvent.click(screen.getByRole('button', { name: 'Details kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0][0];
    expect(text).toContain(DEST_A);
    expect(text).toContain(DEST_B);
    expect(text).toContain('5 XLM');
    expect(text).toContain(`TX: ${hashOf(hoisted.submitMock.mock.calls[0][1])}`);
    expect(text).not.toContain(SENDER.secret());
  });

  it('stops with concurrentRun when another tab overwrites the entry right after our write', async () => {
    const a = rowA(); const b = rowB();
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    const original = Storage.prototype.setItem;
    const foreign = JSON.stringify({ hash: '9'.repeat(64), at: Date.now(), status: 'ambiguous' });
    let done = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(key, value) {
      original.call(this, key, value);
      if (!done && String(key).startsWith('skm_batch_sent_v1:PUBLIC:') && value.includes('ambiguous')) {
        done = true;
        original.call(this, key, foreign); // anderer Tab schreibt dazwischen
      }
    });
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(screen.getAllByText(/eine andere Sammelzahlung sendet/).length).toBeGreaterThan(0);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).hash).toBe('9'.repeat(64));
  });

  it('restores after a definite failure only where its own entry still stands', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    hoisted.submitMock.mockImplementationOnce(async () => {
      writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: '8'.repeat(64), at: Date.now(), status: 'ambiguous' });
      const e = new Error('bad');
      e.response = { data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } };
      throw e;
    });
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/tx_bad_seq/)).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).hash).toBe('8'.repeat(64));
  });

  it('writes the routing entry as unclear too and blocks the other form while unclear', async () => {
    const m = new MuxedAccount(new Account(DEST_A, '0'), '42').accountId();
    const viaM = rowA({ dest: m, memoType: 'none', memoVal: '' });
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => { throw new AmbiguousSubmitResultError(hashOf(tx), new Error('t')); });
    saveBatchRows('PUBLIC', [viaM]);
    const view = renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    const route = routingFingerprint({ network: 'PUBLIC', row: viaM, destination: m });
    expect(readSentEntry('PUBLIC', route).status).toBe('ambiguous');
    view.unmount();

    saveBatchRows('PUBLIC', [rowA({ memoType: 'id', memoVal: '42' })]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/gleicher ID .* unklaren Status/)).toBeInTheDocument());
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });

  it('waits for another tab holding the send lock and can cancel the wait', async () => {
    window.localStorage.setItem('skm_batch_send_lock_v1:skm-batch-send-PUBLIC', JSON.stringify({ owner: 'other-tab', at: Date.now() }));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-waiting-lock')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Warten abbrechen' }));
    await waitFor(() => expect(screen.getByText(/Warten auf andere Sammelzahlung abgebrochen/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('sends nothing when unmounted while waiting for the lock', async () => {
    window.localStorage.setItem('skm_batch_send_lock_v1:skm-batch-send-PUBLIC', JSON.stringify({ owner: 'other-tab', at: Date.now() }));
    saveBatchRows('PUBLIC', [rowA()]);
    const view = renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-waiting-lock')).toBeInTheDocument());
    view.unmount();
    window.localStorage.removeItem('skm_batch_send_lock_v1:skm-batch-send-PUBLIC');
    await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('warns in the form when a field contains something like a secret key', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: `key ${SENDER.secret()}` } });
    expect(screen.getByText(/wie ein Secret Key aussieht/)).toBeInTheDocument();
  });

  it('stops with lockLost when another tab took over the storage lock during the run', async () => {
    const a = rowA(); const b = rowB();
    saveBatchRows('PUBLIC', [a, b]);
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => {
      window.localStorage.setItem('skm_batch_send_lock_v1:skm-batch-send-PUBLIC', JSON.stringify({ owner: 'other-tab', at: Date.now() }));
      return { hash: hashOf(tx) };
    });
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 2'));
    expect(screen.getByText(/ein anderer Tab übernommen hat/)).toBeInTheDocument();
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('takes back its own main entry when writing the routing entry fails', async () => {
    const m = new MuxedAccount(new Account(DEST_A, '0'), '42').accountId();
    const a = rowA({ dest: m, memoType: 'none', memoVal: '' });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    const original = Storage.prototype.setItem;
    let sentWrites = 0;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(key, value) {
      if (String(key).startsWith('skm_batch_sent_v1:PUBLIC:')) {
        sentWrites += 1;
        if (sentWrites === 2) throw new Error('quota'); // Routing-Eintrag
      }
      return original.call(this, key, value);
    });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    vi.restoreAllMocks();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readSentEntry('PUBLIC', fpOf(a, m))).toBeNull();
  });

  it('flags the same payment as M-address and as G plus memo id in one list already in the check', async () => {
    const m = new MuxedAccount(new Account(DEST_A, '0'), '42').accountId();
    saveBatchRows('PUBLIC', [rowA({ dest: m, memoType: 'none', memoVal: '' }), rowA({ memoType: 'id', memoVal: '42' })]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/dort als M-Adresse/)).toBeInTheDocument());
    expect(screen.getAllByText('Bereit')).toHaveLength(1);
  });

  it('never resolves a destination that contains a secret', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    fireEvent.change(screen.getByRole('textbox', { name: 'Empfänger' }), { target: { value: `${SENDER.secret()}*evil.example` } });
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/die Zeile wird nicht geprüft/)).toBeInTheDocument());
    expect(resolveOrValidateAccount).not.toHaveBeenCalled();
  });

  it('does not block the other form of a payment when the first row is not selected', async () => {
    const m = new MuxedAccount(new Account(DEST_A, '0'), '42').accountId();
    const viaM = rowA({ dest: m, memoType: 'none', memoVal: '' });
    writeSentEntry('PUBLIC', fpOf(viaM, m), { hash: 'c'.repeat(64), at: Date.now(), status: 'success' });
    saveBatchRows('PUBLIC', [viaM, rowA({ memoType: 'id', memoVal: '42' })]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/bereits gesendet/)).toBeInTheDocument());
    expect(screen.queryByText(/dort als M-Adresse/)).not.toBeInTheDocument();
    expect(screen.getByText('Bereit')).toBeInTheDocument();
  });

  it('stops with lockLost when the lock is lost while the account is loading', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    hoisted.loadAccountMock.mockImplementation(async (id) => {
      window.localStorage.setItem('skm_batch_send_lock_v1:skm-batch-send-PUBLIC', JSON.stringify({ owner: 'other-tab', at: Date.now() }));
      return account(id);
    });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/ein anderer Tab übernommen hat/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readSentEntry('PUBLIC', fpOf(rowA(), DEST_A))).toBeNull();
  });

  it('warnt bei markiertem Absenderkonto im Quellfeld und in der Pruefansicht (Buendel 2)', async () => {
    window.localStorage.setItem('stm_trusted_wallets', JSON.stringify({ wallets: [
      { address: rowA().source, label: 'Altkonto', compromised: true },
    ] }));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    expect(screen.getByText(/Dieses Absenderkonto ist in der Vertrauensliste als kompromittiert markiert/)).toBeInTheDocument();
    // Gegenprobe: kein Empfaenger-Text, nur der Absender ist markiert
    expect(screen.queryByText(/Dieser Empfänger/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getAllByText(/Dieses Absenderkonto ist in der Vertrauensliste als kompromittiert markiert/).length).toBeGreaterThan(0));
  });

  it('warns about a compromised or deactivated recipient and does not preselect the row', async () => {
    const m = new MuxedAccount(new Account(DEST_B, '0'), '7').accountId();
    window.localStorage.setItem('stm_trusted_wallets', JSON.stringify({ wallets: [
      { address: DEST_A, label: 'Alt', compromised: true },
      { address: DEST_B, label: 'Weg', deactivated: true },
    ] }));
    saveBatchRows('PUBLIC', [rowA(), rowB({ dest: m, memoType: 'none', memoVal: '' })]);
    renderDialog();
    expect(screen.getByText(/als kompromittiert markiert/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getAllByText(/nicht vorgewählt/)).toHaveLength(2));
    expect(screen.getByText(/als kompromittiert markiert/)).toBeInTheDocument();
    // M-Adresse: Markierung des Basis-G-Kontos greift.
    expect(screen.getByText(/als deaktiviert markiert/)).toBeInTheDocument();
    expect(screen.queryByText('Bereit')).not.toBeInTheDocument();
    const boxes = screen.getAllByRole('checkbox', { name: 'Senden' });
    expect(boxes.map((b) => b.checked)).toEqual([false, false]);
    expect(boxes.every((b) => !b.disabled)).toBe(true);
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(memoOf(hoisted.submitMock.mock.calls[0][1])).toBe('a');
  });

  it('shows the memo type in the review and in the copied details', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    saveBatchRows('PUBLIC', [rowA({ memoType: 'id', memoVal: '12345' }), rowB({ memoVal: '12345' })]);
    renderDialog();
    await checkAndWait(2);
    expect(screen.getByText('12345 (ID)')).toBeInTheDocument();
    expect(screen.getByText('12345 (Text)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Details kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0][0];
    expect(text).toContain('Memo: 12345 (ID)');
    expect(text).toContain('Memo: 12345 (Text)');
  });
});

describe('BatchPaymentPanel: Seite statt Dialog (Review SZ-9)', () => {
  it('ohne Dialog-Rahmen und ohne Schliessen; Waechter nur waehrend des Sendens', async () => {
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    expect(screen.getByTestId('batch-payment-page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: i18n.t('batchPayment:title') })).toBeInTheDocument();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(hasNavigationGuard()).toBe(true);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hasNavigationGuard()).toBe(false);
    expect(screen.queryByRole('button', { name: 'Schliessen' })).toBeNull();
  });

  it('Pruefen ohne Waechter; offene Key-Abfrage sendet nichts', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    let releaseLoad;
    hoisted.loadAccountMock.mockImplementation((id) => new Promise((resolve) => { releaseLoad = () => resolve(account(id)); }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(releaseLoad).toBeTypeOf('function'));
    expect(hasNavigationGuard()).toBe(false);
    hoisted.loadAccountMock.mockImplementation(async (id) => account(id));
    await act(async () => { releaseLoad(); });
    await waitFor(() => expect(screen.getAllByText('Bereit')).toHaveLength(1));
    hoisted.getSessionSecretMock.mockImplementation(async () => '');
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('Verlassen waehrend des Pruefens bricht ab: keine weiteren Abfragen (Review SZ-6)', async () => {
    saveBatchRows('PUBLIC', [rowA(), rowB({ source: SENDER2.publicKey() })]);
    const view = renderDialog();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    let releaseLoad;
    hoisted.loadAccountMock.mockImplementation((id) => new Promise((resolve) => { releaseLoad = () => resolve(account(id)); }));
    const before = hoisted.loadAccountMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(hoisted.loadAccountMock.mock.calls.length).toBe(before + 1));
    view.unmount();
    await act(async () => { releaseLoad(); await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.loadAccountMock.mock.calls.length).toBe(before + 1);
  });
});

describe('BatchPaymentPanel: CSV-Export', () => {
  // Download abfangen: Inhalt aus dem Blob, Dateiname aus dem Link, keine Navigation in jsdom.
  function captureDownloads() {
    const files = [];
    let pending = null;
    if (!URL.createObjectURL) URL.createObjectURL = () => '';
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { pending = blob; return 'blob:test'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() {
      files.push({ name: this.download, blob: pending });
    });
    return files;
  }
  const textOf = (blob) => new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.readAsText(blob);
  });

  it('Liste als CSV: ausgefuellte Zeilen im Importformat, gesperrt bei leerer Liste', async () => {
    const files = captureDownloads();
    renderDialog();
    const btn = screen.getByTestId('batch-csv-export-list');
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Sender' }), { target: { value: SENDER.publicKey() } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Empfänger' }), { target: { value: DEST_A } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Betrag' }), { target: { value: '7' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: 'Runde' } });
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(files).toHaveLength(1);
    expect(files[0].name).toMatch(/^skm-sammelzahlung-public-\d{4}-\d{2}-\d{2}-\d{4}\.csv$/);
    const text = await textOf(files[0].blob);
    expect(text).toContain('Sender;Empfaenger;Asset;Betrag;Memo Typ;Memo');
    expect(text).toContain(`${SENDER.publicKey()};${DEST_A};XLM;7;text;Runde`);
    // CE-6: Hinweis auf Tabellenprogramme nach dem Download, keine Fehlermeldung.
    expect(screen.getByTestId('batch-csv-export-info').textContent).toContain('007 zu 7');
    expect(screen.queryByTestId('batch-csv-export-error')).toBeNull();
  });

  it('Liste als CSV: Download nicht moeglich ergibt eine Meldung, Link wird aufgeraeumt', () => {
    if (!URL.createObjectURL) URL.createObjectURL = () => '';
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:test');
    const revoke = vi.fn();
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { throw new Error('blocked'); });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    fireEvent.click(screen.getByTestId('batch-csv-export-list'));
    expect(screen.getByTestId('batch-csv-export-error').textContent).toContain('konnte nicht erstellt werden');
    expect(revoke).toHaveBeenCalledWith('blob:test');
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('Liste als CSV: kein Download, wenn eine Zeile wie ein Secret Key aussieht (Gegenprobe ohne Secret)', async () => {
    const files = captureDownloads();
    // Gespeichert wird nie ein Secret (saveBatchRows leert es), deshalb von Hand eintippen.
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Memo' })[1], { target: { value: `x ${SENDER.secret()}` } });
    fireEvent.click(screen.getByTestId('batch-csv-export-list'));
    expect(files).toHaveLength(0);
    expect(screen.getByTestId('batch-csv-export-error').textContent).toContain('Es wurde keine Datei erstellt');
    // Gegenprobe: Secret entfernt, Meldung weg, Download moeglich.
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Memo' })[1], { target: { value: 'b' } });
    expect(screen.queryByTestId('batch-csv-export-error')).toBeNull();
    fireEvent.click(screen.getByTestId('batch-csv-export-list'));
    expect(files).toHaveLength(1);
    expect(await textOf(files[0].blob)).not.toContain(SENDER.secret());
  });

  it('Ergebnis als CSV: Status, Hash und Netz je Zahlung, ohne Secret', async () => {
    const files = captureDownloads();
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('2 von 2'));
    fireEvent.click(screen.getByTestId('batch-csv-export-result'));
    expect(files).toHaveLength(1);
    expect(files[0].name).toMatch(/^skm-sammelzahlung-ergebnis-public-/);
    const lines = (await textOf(files[0].blob)).split('\r\n');
    expect(lines[0]).toContain('Netz;Senderkonto;Empfaengerkonto;Federation;Asset;Zahlungsbetrag;Memo Typ;Memo;Status;Status-Code;Hinweis;Hash (nur bei success bestaetigt);Meldung;Stand (UTC)');
    const hashA = hashOf(hoisted.submitMock.mock.calls[0][1]);
    expect(lines[1]).toContain(`PUBLIC;${SENDER.publicKey()};${DEST_A};;XLM;5;text;a;Gesendet;success;;${hashA};`);
    expect(lines[2]).toContain(`;${DEST_B};`);
    expect(lines.join('\n')).not.toContain(SENDER.secret());
  });

  it('CE-2: Ergebnis als CSV mit unklarer und nicht versuchter Zahlung: Codes getrennt, Hinweis nicht erneut senden', async () => {
    const files = captureDownloads();
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => { throw new AmbiguousSubmitResultError(hashOf(tx), new Error('timeout')); });
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByText(/gestoppt wegen unklarem Status/)).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('batch-csv-export-result'));
    const lines = (await textOf(files[0].blob)).split('\r\n');
    const unclear = lines.find((l) => l.includes(DEST_A));
    const other = lines.find((l) => l.includes(DEST_B));
    expect(unclear).toContain(';ambiguous;');
    expect(unclear).toContain('Nicht erneut senden');
    expect(unclear).toContain(hashOf(hoisted.submitMock.mock.calls[0][1]));
    // Gegenprobe: die zweite Zahlung hat einen anderen Code, ihr Hinweis rät nicht zum Senden ohne Pruefung.
    expect(other).not.toContain(';ambiguous;');
    expect(other).toMatch(/;(skipped|notSent);/);
    expect(other).toContain('Liste neu prüfen');
  });

  it('Ergebnis als CSV: fehlgeschlagene Zahlung mit Status-Code und Meldung', async () => {
    const files = captureDownloads();
    hoisted.submitMock.mockImplementationOnce(async () => {
      const e = new Error('bad');
      e.response = { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } };
      throw e;
    });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('0 von 1'));
    fireEvent.click(screen.getByTestId('batch-csv-export-result'));
    const line = (await textOf(files[0].blob)).split('\r\n')[1];
    expect(line).toContain(';Fehlgeschlagen;failed;');
    expect(line).toContain('op_underfunded');
  });
});

describe('BatchPaymentPanel: Netzwechsel', () => {
  const renderWith = (props) => render(
    <I18nextProvider i18n={i18n}>
      <BatchPaymentPanel {...props} />
    </I18nextProvider>
  );
  const switchTo = async (net) => {
    window.localStorage.setItem('SKM_NETWORK', net);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: net })); });
  };

  it('schliesst ohne aktiven Lauf und behaelt die gespeicherte Liste', async () => {
    const a = rowA();
    saveBatchRows('PUBLIC', [a]);
    const onNetworkChangeClose = vi.fn();
    renderWith({ onNetworkChangeClose });
    await checkAndWait(1); // Pruefung fertig, Lauf nicht gestartet
    await switchTo('TESTNET');
    expect(onNetworkChangeClose).toHaveBeenCalledTimes(1);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(BATCH_PAYMENT_STORAGE_KEY)).toContain(DEST_A);
  });

  it('ein Event fuer dasselbe Netz schliesst nicht', async () => {
    const onNetworkChangeClose = vi.fn();
    renderWith({ onNetworkChangeClose });
    await switchTo('PUBLIC');
    expect(onNetworkChangeClose).not.toHaveBeenCalled();
  });

  it('mit aktivem Lauf: laufende Zahlung endet, keine weitere Zahlung, Hinweis, Liste bleibt', async () => {
    const a = rowA(); const b = rowB();
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [a, b]);
    const onNetworkChangeClose = vi.fn();
    renderWith({ onNetworkChangeClose });
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));

    await switchTo('TESTNET');
    expect(onNetworkChangeClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('batch-network-stopped').textContent).toBe(i18n.t('batchPayment:networkChanged.stopped'));
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });

    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('success');
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.networkChanged')))).toBeInTheDocument();
    expect(window.localStorage.getItem(BATCH_PAYMENT_STORAGE_KEY)).toContain(DEST_B);
  });

  it('Anhalten: laufende Zahlung endet und wird ausgewertet, keine weitere, Knopf gesperrt, Liste bleibt', async () => {
    const a = rowA(); const b = rowB();
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [a, b]);
    renderWith({});
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));

    const stop = screen.getByTestId('batch-stop');
    expect(stop).toHaveTextContent(i18n.t('batchPayment:actions.stopAfterCurrent'));
    fireEvent.click(stop);
    expect(screen.getByTestId('batch-stop')).toBeDisabled();
    expect(screen.getByTestId('batch-stop')).toHaveTextContent(i18n.t('batchPayment:status.stopRequested'));
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });

    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('success');
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.stoppedByUser')))).toBeInTheDocument();
    expect(window.localStorage.getItem(BATCH_PAYMENT_STORAGE_KEY)).toContain(DEST_B);
  });

  it('AH-7: Anhalten waehrend Konto laden: kein Eintrag, kein Submit, beide von dir angehalten', async () => {
    const a = rowA(); const b = rowB();
    saveBatchRows('PUBLIC', [a, b]);
    renderWith({});
    await checkAndWait(2);
    let releaseLoad;
    const orig = hoisted.loadAccountMock.getMockImplementation();
    hoisted.loadAccountMock.mockImplementation((id) => new Promise((resolve) => { releaseLoad = () => resolve(orig(id)); }));
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(releaseLoad).toBeTypeOf('function'));
    fireEvent.click(screen.getByTestId('batch-stop'));
    hoisted.loadAccountMock.mockImplementation(orig);
    await act(async () => { releaseLoad(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toBeNull();
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.getAllByText(new RegExp(i18n.t('batchPayment:errors.stoppedByUser')))).toHaveLength(2);
  });

  it('AH-7: wird die laufende Zahlung unklar, gilt fuer den Rest der unklare Status, nicht das Anhalten', async () => {
    const a = rowA(); const b = rowB();
    let fail;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((_r, reject) => { fail = () => reject(new AmbiguousSubmitResultError(hashOf(tx), new Error('t'))); }));
    saveBatchRows('PUBLIC', [a, b]);
    renderWith({});
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('batch-stop'));
    await act(async () => { fail(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('ambiguous');
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.stoppedAmbiguous')))).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(i18n.t('batchPayment:errors.stoppedByUser')))).toBeNull();
  });

  it('AH-3: angehalten, waehrend der gemerkte Key des naechsten Senders gelesen wird: keine Key-Abfrage mehr', async () => {
    let releaseSecret;
    hoisted.getSessionSecretMock.mockImplementation((acc) => (acc === SENDER.publicKey()
      ? Promise.resolve(SENDER.secret())
      : new Promise((resolve) => { releaseSecret = () => resolve(''); })));
    saveBatchRows('PUBLIC', [rowA(), createEmptyRow({ source: SENDER2.publicKey(), dest: DEST_B, amount: '1', memoVal: 'x' })]);
    renderWith({});
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(releaseSecret).toBeTypeOf('function'));
    fireEvent.click(screen.getByTestId('batch-stop'));
    await act(async () => { releaseSecret(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(screen.getAllByText(new RegExp(i18n.t('batchPayment:errors.stoppedByUser')))).toHaveLength(2);
  });

  // Absicherung des Codepfads (Review AH-2): in der Oberflaeche verdeckt das Key-Modal den Knopf, der Klick kann nur
  // genau beim Wechsel ankommen. Der Lauf endet dann ohne Senden mit dem Grund des Nutzers.
  it('Codepfad: Anhalten bei offener Key-Abfrage sendet nichts', async () => {
    hoisted.getSessionSecretMock.mockImplementation(async () => '');
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderWith({});
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(document.querySelector('input[type="password"], input[placeholder="z.B."]')).not.toBeNull());
    fireEvent.click(screen.getByTestId('batch-stop'));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(screen.getAllByText(new RegExp(i18n.t('batchPayment:errors.stoppedByUser')))).toHaveLength(2);
  });

  it('Wechsel waehrend der Key-Abfrage: nichts gesendet', async () => {
    hoisted.getSessionSecretMock.mockImplementation(async () => '');
    saveBatchRows('PUBLIC', [rowA()]);
    renderWith({});
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(document.querySelector('input[type="password"], input[placeholder="z.B."]')).not.toBeNull());
    await switchTo('TESTNET');
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.networkChanged')))).toBeInTheDocument();
  });
});


describe('BatchPaymentPanel: Server und Key-Abfrage beim Netzwechsel (N2, N3)', () => {
  const switchTo = async (net) => {
    window.localStorage.setItem('SKM_NETWORK', net);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: net })); });
  };

  it('erzeugt den Server mit dem Netz des Dialogs (N2)', () => {
    renderDialog();
    expect(hoisted.serverNetworkMock).toHaveBeenCalledWith('PUBLIC');
    expect(hoisted.serverNetworkMock).not.toHaveBeenCalledWith('TESTNET');
  });

  it('Netzwechsel waehrend die Session-Secrets gelesen werden: keine Key-Abfrage (N3)', async () => {
    let releaseSecret;
    hoisted.getSessionSecretMock.mockImplementation(() => new Promise((r) => { releaseSecret = () => r(''); }));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(releaseSecret).toBeTypeOf('function'));

    await switchTo('TESTNET');
    await act(async () => { releaseSecret(); await new Promise((r) => setTimeout(r, 0)); });

    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(document.querySelector('input[placeholder="z.B."]')).toBeNull();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.networkChanged')))).toBeInTheDocument();
  });

});

describe('BatchPaymentPanel: unklarer Status: Uhrzeit, Status jetzt pruefen, automatische Pruefung', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  const isoAt = (sec) => new Date(sec * 1000).toISOString();
  const clearTimeOf = (maxTime) => {
    const d = new Date((maxTime + 60) * 1000);
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString() : d.toLocaleString();
  };
  const netError = async () => { throw new TypeError('Failed to fetch'); };
  const checkNow = () => fireEvent.click(screen.getByRole('button', { name: 'Status jetzt prüfen' }));

  async function blockedReview(entryOverrides = {}) {
    const a = rowA();
    const maxTime = nowSec() + 100;
    // Sequence 101 bei Konto-Sequence 100 (Mock): Sequence noch frei.
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), {
      hash: 'e'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime, seq: '101', source: SENDER.publicKey(), ...entryOverrides,
    });
    hoisted.ledgerClosedAt.value = isoAt(nowSec()); // Netz: noch innerhalb der Gueltigkeit
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/Gesperrt: Der Status/)).toBeInTheDocument());
    return { a, maxTime };
  }

  it('zeigt die Uhrzeit, ab der der Status eindeutig wird (maxTime plus 60 s), ohne maxTime den Hinweis', async () => {
    const { maxTime } = await blockedReview();
    const line = screen.getByTestId('batch-ambiguous-clear-at').textContent;
    expect(line).toContain(`Eindeutig ab ca. ${clearTimeOf(maxTime)}`);
    // Gegenprobe: nicht maxTime selbst (ohne Puffer)
    const d = new Date(maxTime * 1000);
    expect(line).not.toContain(d.toLocaleTimeString());
    expect(screen.queryByText(/3 Minuten\)/)).toBeNull();
  });

  it('ohne maxTime keine Uhrzeit, sondern der Hinweis, dass das Ende unbekannt ist', async () => {
    await blockedReview({ maxTime: undefined });
    expect(screen.getByTestId('batch-ambiguous-countdown').textContent).toMatch(/Ende der Gültigkeit nicht bekannt/);
    expect(screen.queryByTestId('batch-ambiguous-clear-at')).toBeNull();
  });

  it('Status jetzt pruefen vor Ablauf: bleibt gesperrt; nach Ablauf (expired): erneut senden moeglich', async () => {
    const { a } = await blockedReview();
    checkNow();
    await waitFor(() => expect(screen.getByText(/Noch nicht eindeutig/)).toBeInTheDocument());
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.queryByText(/Horizon war nicht erreichbar/)).toBeNull();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('ambiguous');
    expect(screen.queryByRole('button', { name: 'Erneut senden' })).toBeNull();

    // Netz hat einen Ledger nach maxTime plus Puffer geschlossen, Transaktion nicht da.
    const entry = readSentEntry('PUBLIC', fpOf(a, DEST_A));
    hoisted.ledgerClosedAt.value = isoAt(entry.maxTime + 65);
    checkNow();
    await waitFor(() => expect(screen.getByTestId('batch-resolved-not-sent')).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.getByText(/alte Transaktion ist nicht mehr gültig/)).toBeInTheDocument();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'notApplied', pin: true });
    expect(screen.getByRole('checkbox')).not.toBeDisabled();
    expect(screen.getByRole('checkbox').checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Erneut senden' }));
    expect(screen.getByRole('checkbox').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('success: als gesendet anzeigen, nicht vorgewaehlt; failed: als nicht gesendet', async () => {
    const { a } = await blockedReview();
    hoisted.txLookupMock.mockImplementation(async (hash) => ({ hash, successful: true }));
    checkNow();
    await waitFor(() => expect(screen.getByText(/nachträglich bestätigt/)).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('success');
    expect(screen.getByText(/Mit gleichen Daten bereits gesendet/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox').checked).toBe(false);
    expect(screen.queryByRole('button', { name: 'Erneut senden' })).toBeNull();
  });

  it('failed (im Ledger fehlgeschlagen) gilt als nicht gesendet', async () => {
    const { a } = await blockedReview();
    hoisted.txLookupMock.mockImplementation(async (hash) => ({ hash, successful: false }));
    checkNow();
    await waitFor(() => expect(screen.getByTestId('batch-resolved-not-sent')).toBeInTheDocument());
    // Sequence von der fehlgeschlagenen Transaktion verbraucht: kein Pin
    const e = readSentEntry('PUBLIC', fpOf(a, DEST_A));
    expect(e.status).toBe('notApplied');
    expect(e.pin).toBeUndefined();
  });

  it('unknown (Horizon nicht erreichbar): Hinweis statt still gesperrt', async () => {
    const { a } = await blockedReview();
    hoisted.txLookupMock.mockImplementation(netError);
    checkNow();
    await waitFor(() => expect(screen.getByText(/Horizon war nicht erreichbar/)).toBeInTheDocument());
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A)).status).toBe('ambiguous');
    expect(screen.queryByText(/Noch nicht eindeutig/)).toBeNull();
  });

  it('prueft im Ergebnis nach Ablauf einmal automatisch und zeigt dann Erneut senden', async () => {
    startDeterministicClock(['setTimeout', 'clearTimeout']);
    try {
      const a = rowA();
      let maxTime;
      hoisted.submitMock.mockImplementationOnce(async (_s, tx) => {
        maxTime = Number(tx.timeBounds.maxTime);
        throw new AmbiguousSubmitResultError(hashOf(tx), new TypeError('Failed to fetch'));
      });
      saveBatchRows('PUBLIC', [a]);
      renderDialog();
      await checkAndWait(1);
      fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
      await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
      expect(screen.getByTestId('batch-ambiguous-clear-at').textContent).toContain(clearTimeOf(maxTime));
      hoisted.ledgerClosedAt.value = isoAt(maxTime + 65);
      const lookupsBefore = hoisted.txLookupMock.mock.calls.length;

      // Gegenprobe: vor Ablauf keine Abfrage
      await act(async () => { await vi.advanceTimersByTimeAsync(200 * 1000); });
      expect(hoisted.txLookupMock.mock.calls.length).toBe(lookupsBefore);

      await act(async () => { await vi.advanceTimersByTimeAsync(60 * 1000); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      await waitFor(() => expect(screen.getByTestId('batch-resolved-not-sent')).toBeInTheDocument());
      expect(screen.getByText(/Nicht gesendet \(laut Horizon nicht im Ledger/)).toBeInTheDocument();
      expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'notApplied', pin: true, seq: '101', source: SENDER.publicKey() });
      const lookupsAfter = hoisted.txLookupMock.mock.calls.length;
      expect(lookupsAfter).toBe(lookupsBefore + 2); // Abfrage plus Wiederholung, nur einmal
      await act(async () => { await vi.advanceTimersByTimeAsync(600 * 1000); });
      expect(hoisted.txLookupMock.mock.calls.length).toBe(lookupsAfter);

      // Erneut senden fuehrt zur neuen Pruefung, die Zahlung ist wieder bereit
      fireEvent.click(screen.getByRole('button', { name: 'Erneut senden' }));
      await waitFor(() => expect(screen.getByText('Bereit')).toBeInTheDocument());
      expect(screen.getByRole('checkbox').checked).toBe(true);
    } finally {
      restoreClock();
    }
  });
});

describe('BatchPaymentPanel: Countdown und Diagnose bei unklarem Status', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  const isoAt = (sec) => new Date(sec * 1000).toISOString();
  const countdownSeconds = () => {
    const m = screen.getByTestId('batch-ambiguous-countdown').textContent.match(/in (\d\d):(\d\d)/);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  // Zeitpunkt der automatischen Pruefung: maxTime + 60 s Puffer + 10 s Marge
  const dueOf = (maxTime) => (maxTime + 60) * 1000 + 10 * 1000;
  const fake = () => startDeterministicClock(['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']);
  // Nur fuer die Tests mit echten Timern (Details kopieren): unter Last braucht der Lauf
  // mehr als die Standard-Sekunde von waitFor (Flake 13.11.).
  const WAIT = { timeout: 8000 };

  it('zaehlt herunter, stimmt nach Neuladen und prueft nach Ablauf automatisch', async () => {
    fake();
    try {
      const a = rowA();
      const maxTime = nowSec() + 100;
      writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'e'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime, seq: '101', source: SENDER.publicKey() });
      hoisted.ledgerClosedAt.value = isoAt(nowSec());
      saveBatchRows('PUBLIC', [a]);
      const first = renderDialog();
      fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
      await waitFor(() => expect(screen.getByTestId('batch-ambiguous-countdown')).toBeInTheDocument());
      const box = screen.getByTestId('batch-ambiguous-countdown');
      expect(box.textContent).toMatch(/^Status unklar\. SKM prüft automatisch erneut in \d\d:\d\d\. Vorher nicht erneut senden, auch nicht als Einzelzahlung\.$/);
      expect(box.className).toContain('bg-amber-50');
      expect(box.className).not.toMatch(/bg-red/);
      const expected0 = Math.ceil((dueOf(maxTime) - Date.now()) / 1000);
      expect(Math.abs(countdownSeconds() - expected0)).toBeLessThanOrEqual(1);
      expect(screen.getByTestId('batch-ambiguous-clear-at').textContent).toContain('Eindeutig ab ca.');

      await act(async () => { await vi.advanceTimersByTimeAsync(30 * 1000); });
      const after30 = countdownSeconds();
      expect(Math.abs(after30 - (expected0 - 30))).toBeLessThanOrEqual(1);

      // Neuladen: Countdown haengt an maxTime, beginnt also nicht von vorn.
      first.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(30 * 1000); });
      renderDialog();
      fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
      await waitFor(() => expect(screen.getByTestId('batch-ambiguous-countdown')).toBeInTheDocument());
      const afterReload = countdownSeconds();
      expect(Math.abs(afterReload - (expected0 - 60))).toBeLessThanOrEqual(1);
      expect(afterReload).toBeLessThan(expected0 - 50); // Gegenprobe: kein Neustart bei vollem Wert

      // Vor Ablauf keine automatische Abfrage
      const lookupsBefore = hoisted.txLookupMock.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync((afterReload - 5) * 1000); });
      expect(hoisted.txLookupMock.mock.calls.length).toBe(lookupsBefore);

      // Nach Ablauf: "Wird geprueft ...", dann Ergebnis (abgelaufen -> nicht gesendet)
      hoisted.ledgerClosedAt.value = isoAt(maxTime + 65);
      await act(async () => { await vi.advanceTimersByTimeAsync(6 * 1000); });
      await waitFor(() => expect(screen.getByTestId('batch-ambiguous-countdown').textContent).toBe('Status unklar. Wird geprüft …'));
      expect(hoisted.txLookupMock.mock.calls.length).toBe(lookupsBefore + 1);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      await waitFor(() => expect(screen.getByTestId('batch-resolved-not-sent')).toBeInTheDocument());
      expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'notApplied', pin: true });
    } finally {
      restoreClock();
    }
  });

  it('zeigt nach Ablauf das Ergebnis der Pruefung im Kasten (Horizon nicht erreichbar)', async () => {
    fake();
    try {
      const a = rowA();
      const maxTime = nowSec() + 5;
      writeSentEntry('PUBLIC', fpOf(a, DEST_A), { hash: 'e'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime });
      hoisted.ledgerClosedAt.value = isoAt(nowSec());
      saveBatchRows('PUBLIC', [a]);
      renderDialog();
      fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
      await waitFor(() => expect(screen.getByTestId('batch-ambiguous-countdown').textContent).toMatch(/erneut in/));
      hoisted.txLookupMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
      await act(async () => { await vi.advanceTimersByTimeAsync(80 * 1000); });
      await waitFor(() => expect(screen.getByTestId('batch-ambiguous-countdown').textContent).toMatch(/Horizon war nicht erreichbar/));
      expect(screen.getByRole('checkbox')).toBeDisabled();
    } finally {
      restoreClock();
    }
  });

  it('Details kopieren enthaelt die Diagnosefelder, aber keinen XDR und keine Secrets', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const planted = 'A'.repeat(80); // wie ein XDR-Stueck in einer Fehlermeldung
    let submittedXdr = '';
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => {
      submittedXdr = tx.toXDR();
      countRequest();
      throw new AmbiguousSubmitResultError(hashOf(tx), new TypeError('Failed to fetch'), {
        request: {
          method: 'POST', url: 'https://horizon.stellar.org/transactions', at: '2026-11-06T09:28:41.123Z', durationMs: 1234,
          error: { name: 'TypeError', message: `Failed to fetch ${planted} ${SENDER.secret()}`, status: null, statusText: '', readable: false },
          online: true, visibility: 'visible',
        },
        lookups: [
          { at: '2026-11-06T09:28:41.200Z', result: 'notFound', status: 404 },
          { at: '2026-11-06T09:28:42.700Z', result: 'network', name: 'TypeError', message: 'Failed to fetch' },
          { at: '2026-11-06T09:28:44.200Z', result: 'status', status: 503 },
        ],
      });
    });
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument(), WAIT);
    fireEvent.click(screen.getByRole('button', { name: 'Details kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled(), WAIT);
    const text = writeText.mock.calls[0][0];
    expect(text).toContain('Diagnose');
    expect(text).toContain('Request: POST https://horizon.stellar.org/transactions');
    expect(text).toContain('Zeitpunkt: 2026-11-06T09:28:41.123Z, Dauer: 1234 ms');
    expect(text).toContain('Fehler: TypeError:');
    expect(text).toContain('keine lesbare Antwort');
    expect(text).toContain('navigator.onLine: true, visibilityState: visible');
    const runCount = Number(text.match(/Horizon-Requests im Lauf: (\d+) \(seit Öffnen des Dialogs: (\d+)\)/)?.[1]);
    const totalCount = Number(text.match(/seit Öffnen des Dialogs: (\d+)/)?.[1]);
    expect(runCount).toBe(2); // loadAccount + Submit der ersten Zahlung
    expect(totalCount).toBeGreaterThan(runCount); // plus Laden und Pruefen der Liste
    expect(text).toContain('Abfragen des Hashes danach: 3');
    expect(text).toMatch(/1\. 2026-11-06T09:28:41\.200Z 404 \(nicht gefunden\)/);
    expect(text).toMatch(/2\. 2026-11-06T09:28:42\.700Z Netzfehler \(TypeError: Failed to fetch\)/);
    expect(text).toMatch(/3\. 2026-11-06T09:28:44\.200Z HTTP 503/);
    expect(text).toContain('Eindeutig ab ca.');
    // keine Secrets, kein XDR (weder der gesendete noch ein Stueck in der Meldung)
    expect(submittedXdr.length).toBeGreaterThan(50);
    expect(text).not.toContain(submittedXdr);
    expect(text).not.toContain(planted);
    expect(text).not.toContain(SENDER.secret());
  });

  it('Gegenprobe: ohne unklaren Status keine Diagnose in den Details', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'), WAIT);
    fireEvent.click(screen.getByRole('button', { name: 'Details kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled(), WAIT);
    expect(writeText.mock.calls[0][0]).not.toContain('Diagnose');
  });
});

describe('BatchPaymentPanel: Sequence beim erneuten Senden (F1)', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  const OLD = 'e'.repeat(64);
  const pinned = (o = {}) => ({
    hash: OLD, at: Date.now() - 600000, status: 'notApplied', maxTime: nowSec() - 300, seq: '105', source: SENDER.publicKey(), pin: true, ...o,
  });
  const badSeq = () => { const e = new Error('bad'); e.response = { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } }; return e; };
  // Ein Pin wird nur genutzt, wenn die Konto-Sequence genau Pin - 1 ist (F7, gleiche Bedingung
  // wie beim Vergeben des Pins). Das Konto steht in diesen Tests daher auf 104.
  beforeEach(() => {
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
  });

  it('Erneut senden nutzt genau die gepinnte Sequence (Konto-Sequence = Pin - 1)', async () => {
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.sequence).toBe('105');
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'success', seq: '105', hash: hashOf(tx) });
  });

  it('F7: Konto-Sequence weit unter dem Pin (z.B. Testnet-Reset): nicht senden, strenger Pfad', async () => {
    // Frueher wurde hier mit Sequence 105 gesendet und vom Netz mit tx_bad_seq abgelehnt.
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '100'); });
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/passt nicht mehr zum Konto/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash: OLD, seq: '105' });
  });

  it('Gegenprobe: ohne Pin (Sequence war verbraucht) normale Sequence', async () => {
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '100'); });
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned({ pin: false }));
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock.mock.calls[0][1].sequence).toBe('101');
  });

  it('vermerkt Sequence, Quellkonto und frueheren Hash im unklaren Eintrag', async () => {
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => { throw new AmbiguousSubmitResultError(hashOf(tx), new Error('t')); });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', seq: '105', source: SENDER.publicKey(), prev: [OLD] });
  });

  it('sendet die Zahlung mit Pin vor anderen Zahlungen desselben Kontos', async () => {
    const a = rowA(); const b = rowB();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    saveBatchRows('PUBLIC', [b, a]); // in der Liste steht a hinten
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('2 von 2'));
    const calls = hoisted.submitMock.mock.calls.map(([, tx]) => [memoOf(tx), tx.sequence]);
    expect(calls[0]).toEqual(['a', '105']);
    expect(calls[1][0]).toBe('b');
  });

  it('Sequence inzwischen erreicht: nicht senden, fruehere Transaktion wieder als unklar fuehren', async () => {
    const a = rowA();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); const acc = account(id); return Object.assign(acc, { sequenceNumber: () => '105' }); });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/Sequence der früheren Transaktion ist inzwischen verbraucht/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash: OLD, seq: '105' });
  });

  it('tx_bad_seq: keine zweite Sendung, moeglicherweise gesendet, Hash gesucht, Hinweis, Rest gestoppt', async () => {
    const a = rowA(); const b = rowB();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    hoisted.submitMock.mockImplementationOnce(async () => { throw badSeq(); });
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument(), { timeout: 8000 });
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/Möglicherweise gesendet/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Sequence der früheren Transaktion abgelehnt/)).toBeInTheDocument();
    expect(hoisted.txLookupMock).toHaveBeenCalledWith(OLD);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash: OLD, seq: '105' });
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut senden' })).toBeNull();
  }, 15000);

  it('AH-7: Anhalten waehrend der tx_bad_seq-Klaerung: Klaerung schreibt zu Ende, Rest bleibt wegen unklar gestoppt', async () => {
    const a = rowA(); const b = rowB();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    hoisted.submitMock.mockImplementationOnce(async () => { throw badSeq(); });
    let releaseLookup;
    const origLookup = hoisted.txLookupMock.getMockImplementation();
    hoisted.txLookupMock.mockImplementation((hash) => new Promise((resolve, reject) => {
      releaseLookup = () => Promise.resolve().then(() => origLookup(hash)).then(resolve, reject);
    }));
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(releaseLookup).toBeTypeOf('function'), { timeout: 8000 });
    fireEvent.click(screen.getByTestId('batch-stop'));
    hoisted.txLookupMock.mockImplementation(origLookup);
    await act(async () => { releaseLookup(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument(), { timeout: 8000 });
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'ambiguous', hash: OLD });
    expect(readSentEntry('PUBLIC', fpOf(b, DEST_B))).toBeNull();
    expect(screen.getByText(new RegExp(i18n.t('batchPayment:errors.stoppedAmbiguous')))).toBeInTheDocument();
  }, 15000);

  it('Gegenprobe tx_bad_seq: fruehere Transaktion gefunden -> gesendet mit deren Hash, Lauf geht weiter', async () => {
    const a = rowA(); const b = rowB();
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), pinned());
    hoisted.submitMock.mockImplementationOnce(async () => { throw badSeq(); });
    hoisted.txLookupMock.mockImplementation(async (hash) => {
      if (hash === OLD) return { hash, successful: true };
      const e = new Error('nf'); e.response = { status: 404 }; throw e;
    });
    saveBatchRows('PUBLIC', [a, b]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('2 von 2'));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(2); // a einmal (abgelehnt), b normal
    expect(screen.getByText(/mit der früheren Transaktion bereits gesendet/)).toBeInTheDocument();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'success', hash: OLD });
  });

  it('Gegenprobe: tx_bad_seq ohne Pin bleibt ein eindeutiger Fehler (Eintrag zurueckgesetzt)', async () => {
    const a = rowA();
    hoisted.submitMock.mockImplementationOnce(async () => { throw badSeq(); });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/Fehlgeschlagen: tx_bad_seq/)).toBeInTheDocument());
    expect(screen.queryByText(/Möglicherweise gesendet/)).toBeNull();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toBeNull();
  });
});

describe('BatchPaymentPanel: fehlender Protokolleintrag (F2)', () => {
  const isoAt = (sec) => new Date(sec * 1000).toISOString();
  const checkNow = () => fireEvent.click(screen.getByRole('button', { name: 'Status jetzt prüfen' }));
  const match = (o = {}) => ({
    type: 'payment', from: SENDER.publicKey(), to: DEST_A, asset_type: 'native', amount: '5.0000000', transaction_successful: true,
    created_at: new Date(Date.now() - 60000).toISOString(), transaction_hash: 'd'.repeat(64),
    transaction_attr: { memo_type: 'text', memo: 'a' }, ...o,
  });

  // Lauf mit unklarem Ergebnis, danach verschwindet der Eintrag (z.B. Website-Daten geloescht).
  async function ambiguousThenLost() {
    const a = rowA();
    let maxTime;
    hoisted.submitMock.mockImplementationOnce(async (_s, tx) => {
      maxTime = Number(tx.timeBounds.maxTime);
      throw new AmbiguousSubmitResultError(hashOf(tx), new TypeError('Failed to fetch'));
    });
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    writeSentEntry('PUBLIC', fpOf(a, DEST_A), null);
    checkNow();
    await waitFor(() => expect(screen.getByTestId('batch-log-missing')).toBeInTheDocument());
    return { a, maxTime };
  }

  it('Ergebnis: kein laut Horizon, kein Erneut senden, Hinweis auf die Suche', async () => {
    await ambiguousThenLost();
    expect(screen.getByText('Status unklar – Eintrag im Sende-Protokoll fehlt')).toBeInTheDocument();
    expect(screen.getByTestId('batch-log-missing').textContent).toMatch(/sucht SKM bei Horizon nach dieser Zahlung/);
    expect(screen.queryByText(/laut Horizon/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erneut senden' })).toBeNull();
    expect(screen.queryByTestId('batch-resolved-not-sent')).toBeNull();
    expect(hoisted.paymentsMock).not.toHaveBeenCalled(); // die Suche laeuft erst vor dem Senden
  });

  it('Horizon findet die Zahlung: wie bereits gesendet, nicht vorgewaehlt, nur bewusst waehlbar', async () => {
    const { a, maxTime } = await ambiguousThenLost();
    hoisted.ledgerClosedAt.value = isoAt(maxTime + 65);
    hoisted.paymentsMock.mockResolvedValue({ records: [match()] });
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/bereits gesendet/)).toBeInTheDocument());
    expect(hoisted.paymentsMock).toHaveBeenCalledTimes(1);
    const cb = screen.getByRole('checkbox');
    expect(cb.checked).toBe(false);
    expect(cb).not.toBeDisabled();
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'success', hash: 'd'.repeat(64) });
  });

  it('Gegenprobe: andere Zahlung (anderer Betrag) gefunden -> normale Zahlung, mit Pin der frueheren Sequence', async () => {
    const { a, maxTime } = await ambiguousThenLost();
    hoisted.ledgerClosedAt.value = isoAt(maxTime + 65);
    hoisted.paymentsMock.mockResolvedValue({ records: [match({ amount: '6' })] });
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText('Bereit')).toBeInTheDocument());
    expect(screen.getByRole('checkbox').checked).toBe(true);
    expect(readSentEntry('PUBLIC', fpOf(a, DEST_A))).toMatchObject({ status: 'notApplied', pin: true, seq: '101' });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(2);
    expect(hoisted.submitMock.mock.calls[1][1].sequence).toBe('101');
  });

  it('Horizon nicht erreichbar: Hinweis, nicht senden', async () => {
    const { maxTime } = await ambiguousThenLost();
    hoisted.ledgerClosedAt.value = isoAt(maxTime + 65);
    hoisted.paymentsMock.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/Horizon konnte nicht nach dieser Zahlung/)).toBeInTheDocument());
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: '0 Zahlungen senden' })).toBeDisabled();
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('Gegenprobe: fruehere Transaktion laut Netz noch gueltig -> gesperrt, keine Suche', async () => {
    const { maxTime } = await ambiguousThenLost();
    hoisted.ledgerClosedAt.value = isoAt(maxTime - 10);
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByText(/kann laut Netz noch ankommen/)).toBeInTheDocument());
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(hoisted.paymentsMock).not.toHaveBeenCalled();
  });

  it('Gegenprobe: ohne verschwundenen Eintrag keine Suche bei Horizon', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    expect(hoisted.paymentsMock).not.toHaveBeenCalled();
  });
});

describe('BatchPaymentPanel: unlesbarer Eintrag und Details kopieren (F4, F6)', () => {
  it('F4: unlesbarer Eintrag bleibt stehen und sperrt die Zahlung als unklar', async () => {
    const a = rowA();
    const key = sentEntryKey('PUBLIC', fpOf(a, DEST_A));
    window.localStorage.setItem(key, '{kaputt');
    saveBatchRows('PUBLIC', [a]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByTestId('batch-ambiguous-unreadable')).toBeInTheDocument());
    expect(screen.getByText(/Gesperrt: Der Status/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(window.localStorage.getItem(key)).toBe('{kaputt');
    expect(hoisted.txLookupMock).not.toHaveBeenCalled();
    // Gegenprobe: ohne Eintrag ist dieselbe Zahlung bereit
    window.localStorage.removeItem(key);
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));
    await checkAndWait(1);
  });

  it('F6: Meldung wird vor Details kopieren bereinigt (kein Secret, kein langes Base64)', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const planted = 'B'.repeat(80);
    hoisted.submitMock.mockImplementationOnce(async () => { throw new Error(`boom ${planted} ${SENDER.secret()}`); });
    hoisted.submitMock.mockImplementationOnce(async () => {
      const e = new Error('bad'); e.response = { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } }; throw e;
    });
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Details kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = writeText.mock.calls[0][0];
    expect(text).not.toContain(planted);
    expect(text).not.toContain(SENDER.secret());
    // Gegenprobe: normale Meldungen bleiben lesbar
    expect(text).toContain('tx_failed / op_underfunded');
  });
});

// Gemeinsame Sperre mit "Zahlung senden": Ein unklarer Eintrag einer Einzelzahlung sperrt
// jede Zahlung desselben Senders in der Sammelzahlung (utils/submitGuard/accountSendGuard.js).
describe('BatchPaymentPanel: Sperre durch unklare Einzelzahlung', () => {
  const pendingSingle = () => ({
    hash: 'e'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 170,
    seq: '101', source: SENDER.publicKey(), origin: 'payment', cause: { kind: 'network', status: null },
  });

  it('sperrt die Zeilen dieses Senders schon beim Pruefen, andere Sender bleiben bereit', async () => {
    const { writeAccountEntry, resetAccountSendGuardMemory } = await import('../../../utils/submitGuard/accountSendGuard.js');
    resetAccountSendGuardMemory();
    writeAccountEntry('PUBLIC', SENDER.publicKey(), pendingSingle());
    saveBatchRows('PUBLIC', [rowA(), createEmptyRow({ source: SENDER2.publicKey(), dest: DEST_B, amount: '1', memoVal: 'x' })]);
    renderDialog();
    await checkAndWait(1);
    expect(screen.getByText(/Einzelzahlung \(Zahlung senden\) mit unklarem Status/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock.mock.calls.map(([, tx]) => tx.source)).toEqual([SENDER2.publicKey()]);
  });

  it('Einzelzahlung wird nach dem Pruefen unklar (anderer Tab): Zeile wird beim Senden uebersprungen', async () => {
    const { writeAccountEntry, resetAccountSendGuardMemory } = await import('../../../utils/submitGuard/accountSendGuard.js');
    resetAccountSendGuardMemory();
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    writeAccountEntry('PUBLIC', SENDER.publicKey(), pendingSingle());
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/Einzelzahlung \(Zahlung senden\) mit unklarem Status/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });
});

// Nachbesserung review_zahlung_unklar_sonnet.md: Pin und Sperre gelten fuer das Konto, in
// beiden Sendewegen; unlesbare Eintraege sperren alle Konten im Netz.
describe('BatchPaymentPanel: Pin und Sperre pro Konto (F1, F2)', () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  const singlePin = (o = {}) => ({
    hash: 'e'.repeat(64), at: Date.now() - 600000, status: 'notApplied', maxTime: nowSec() - 300, seq: '105',
    source: SENDER.publicKey(), origin: 'payment', pin: true, ...o,
  });
  async function guard() {
    const mod = await import('../../../utils/submitGuard/accountSendGuard.js');
    mod.resetAccountSendGuardMemory();
    return mod;
  }
  // Arbeitsspeicher des Moduls (bekannte unklare Eintraege) wie nach einem Neuladen leeren.
  beforeEach(async () => { await guard(); });

  it('Pin aus Zahlung senden: die Sammelzahlung nutzt genau diese Sequence, danach ist der Pin erledigt', async () => {
    const { writeAccountEntry, readAccountEntry } = await guard();
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
    writeAccountEntry('PUBLIC', SENDER.publicKey(), singlePin());
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock.mock.calls[0][1].sequence).toBe('105');
    expect(readAccountEntry('PUBLIC', SENDER.publicKey())).toMatchObject({ status: 'notApplied' });
    expect(readAccountEntry('PUBLIC', SENDER.publicKey()).pin).toBeUndefined();
  });

  it('Pin aus Zahlung senden passt nicht (Konto weiter): nicht senden, Eintrag wieder unklar, Konto gesperrt', async () => {
    const { writeAccountEntry, readAccountEntry } = await guard();
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '105'); });
    writeAccountEntry('PUBLIC', SENDER.publicKey(), singlePin());
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    renderDialog();
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', SENDER.publicKey())).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
    expect(screen.getByText(/Sequence der früheren Transaktion ist inzwischen verbraucht/)).toBeInTheDocument();
    expect(screen.getByText(/Einzelzahlung \(Zahlung senden\) mit unklarem Status/)).toBeInTheDocument();
  });

  it('N5: direkte 400 fuer eine im Ledger fehlgeschlagene Transaktion gibt den Pin frei', async () => {
    const { writeAccountEntry, readAccountEntry } = await guard();
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
    writeAccountEntry('PUBLIC', SENDER.publicKey(), singlePin());
    let sentHash = '';
    hoisted.submitMock.mockImplementation(async (_s, tx) => {
      sentHash = hashOf(tx);
      const e = new Error('bad'); e.response = { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } }; throw e;
    });
    hoisted.txLookupMock.mockImplementation(async (hash) => {
      if (hash === sentHash) return { hash, successful: false };
      const e = new Error('nf'); e.response = { status: 404 }; throw e;
    });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock.mock.calls[0][1].sequence).toBe('105');
    expect(readAccountEntry('PUBLIC', SENDER.publicKey()).pin).toBeUndefined();
  });

  it('PN-1: direkte 400, aber erfolgreich im Ledger: gesendet, nicht fehlgeschlagen', async () => {
    const { writeAccountEntry, readAccountEntry } = await guard();
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
    writeAccountEntry('PUBLIC', SENDER.publicKey(), singlePin());
    let sentHash = '';
    hoisted.submitMock.mockImplementation(async (_s, tx) => {
      sentHash = hashOf(tx);
      const e = new Error('bad'); e.response = { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } }; throw e;
    });
    hoisted.txLookupMock.mockImplementation(async (hash) => {
      if (hash === sentHash) return { hash, successful: true };
      const e = new Error('nf'); e.response = { status: 404 }; throw e;
    });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(readSentEntry('PUBLIC', fpOf(rowA(), DEST_A))).toMatchObject({ status: 'success', hash: sentHash });
    expect(readAccountEntry('PUBLIC', SENDER.publicKey()).pin).toBeUndefined();
  });

  it('N5 Gegenprobe: direkte 400, Hash nicht im Ledger: Pin bleibt', async () => {
    const { writeAccountEntry, readAccountEntry } = await guard();
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
    writeAccountEntry('PUBLIC', SENDER.publicKey(), singlePin());
    hoisted.submitMock.mockImplementation(async () => {
      const e = new Error('bad'); e.response = { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } }; throw e;
    });
    hoisted.txLookupMock.mockImplementation(async () => { const e = new Error('nf'); e.response = { status: 404 }; throw e; });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    // Drei Abfragen im Abstand von 1,5 s (PN-4), dann bleibt der Pin.
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument(), { timeout: 8000 });
    expect(readAccountEntry('PUBLIC', SENDER.publicKey())).toMatchObject({ pin: true });
  });

  it('Pin einer anderen Zahlung desselben Senders (Sammelzahlung) gilt auch fuer diese Zeile', async () => {
    hoisted.loadAccountMock.mockImplementation(async (id) => { countRequest(); return account(id, '104'); });
    const other = rowA({ dest: DEST_B, amount: '9', memoVal: 'x' });
    writeSentEntry('PUBLIC', fpOf(other, DEST_B), singlePin({ origin: undefined }));
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock.mock.calls[0][1].sequence).toBe('105');
    expect(readSentEntry('PUBLIC', fpOf(other, DEST_B)).pin).toBeUndefined();
  });

  it('unklar sperrt das Konto: andere unklare Zahlung desselben Senders sperrt alle seine Zeilen, andere Sender nicht', async () => {
    const other = rowA({ dest: DEST_B, amount: '9', memoVal: 'x' });
    writeSentEntry('PUBLIC', fpOf(other, DEST_B), {
      hash: 'd'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime: nowSec() + 170, seq: '101', source: SENDER.publicKey(),
    });
    hoisted.ledgerClosedAt.value = new Date(nowSec() * 1000).toISOString();
    saveBatchRows('PUBLIC', [rowA(), createEmptyRow({ source: SENDER2.publicKey(), dest: DEST_B, amount: '1', memoVal: 'y' })]);
    renderDialog();
    await checkAndWait(1);
    expect(screen.getByText(/andere Zahlung mit unklarem Status offen/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary').textContent).toContain('1 von 1'));
    expect(hoisted.submitMock.mock.calls.map(([, tx]) => tx.source)).toEqual([SENDER2.publicKey()]);
  });

  it('andere Zahlung desselben Senders wird beim Senden unklar (anderer Tab): Zeile uebersprungen', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    const other = rowA({ dest: DEST_B, amount: '9', memoVal: 'x' });
    writeSentEntry('PUBLIC', fpOf(other, DEST_B), {
      hash: 'd'.repeat(64), at: Date.now(), status: 'ambiguous', maxTime: nowSec() + 170, seq: '101', source: SENDER.publicKey(),
    });
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByText(/andere Zahlung mit unklarem Status offen/)).toBeInTheDocument());
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('unlesbarer Eintrag ohne Quellkonto sperrt alle Zeilen im Netz, Hinweis mit Ausweg ueber Horizon', async () => {
    await guard();
    const brokenKey = `skm_batch_sent_v1:PUBLIC:${'f'.repeat(64)}`;
    window.localStorage.setItem(brokenKey, JSON.stringify({ hash: 'c'.repeat(64), status: 'kaputt' }));
    saveBatchRows('PUBLIC', [rowA(), createEmptyRow({ source: SENDER2.publicKey(), dest: DEST_B, amount: '1', memoVal: 'y' })]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByTestId('batch-unreadable-banner')).toBeInTheDocument());
    expect(screen.getAllByText(/unlesbar und lässt sich keinem Konto zuordnen/)).toHaveLength(2);
    expect(screen.queryByText('Bereit')).toBeNull();
    // Lesbarer Hash im Ledger: Sperre frei, Liste neu geprueft
    hoisted.txLookupMock.mockImplementation(async (hash) => {
      if (hash === 'c'.repeat(64)) return { hash, successful: true };
      const e = new Error('nf'); e.response = { status: 404 }; throw e;
    });
    fireEvent.click(screen.getByTestId('batch-unreadable-check'));
    await waitFor(() => expect(screen.getAllByText('Bereit')).toHaveLength(2));
    expect(window.localStorage.getItem(brokenKey)).toBeNull();
    expect(screen.getByTestId('batch-unreadable-banner').textContent).toMatch(/im Kontoverlauf prüfen/);
  });

  it('unlesbarer Eintrag in einem anderen Netz sperrt nicht', async () => {
    window.localStorage.setItem(`skm_batch_sent_v1:TESTNET:${'f'.repeat(64)}`, '{kaputt');
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await checkAndWait(1);
    expect(screen.queryByTestId('batch-unreadable-banner')).toBeNull();
  });
});

// N4 (Buendel 4a): Abbruch der Pruefung. Die Klaerung unklarer Eintraege laeuft seriell, bis ca.
// 32 s je Eintrag; ein Abbruch durch die Nutzerin beendet sie, ohne etwas freizugeben.
describe('BatchPaymentPanel: Pruefung abbrechen (N4)', () => {
  it('Abbrechen mitten in der Klaerung: zurueck zur Liste, Eintrag bleibt unklar und gesperrt', async () => {
    const { resetAccountSendGuardMemory } = await import('../../../utils/submitGuard/accountSendGuard.js');
    resetAccountSendGuardMemory();
    const maxTime = Math.floor(Date.now() / 1000) - 1000;
    // Anderer unklarer Eintrag desselben Senders; seine Sequence liegt weit unter der des Kontos
    // (100): strenger Pfad mit 30 s Wartezeit zwischen zwei Abfragen.
    const other = { hash: 'd'.repeat(64), at: Date.now() - 2000 * 1000, status: 'ambiguous', maxTime, seq: '50', source: SENDER.publicKey() };
    writeSentEntry('PUBLIC', 'andere-zahlung', other);
    hoisted.ledgerClosedAt.value = new Date((maxTime + 65) * 1000).toISOString();
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    const cancel = await screen.findByTestId('batch-check-cancel');
    // Etwas warten, damit die Klaerung in der 30-s-Wartezeit steckt.
    await new Promise((r) => setTimeout(r, 200));
    const started = Date.now();
    fireEvent.click(cancel);
    await screen.findByText(/Prüfung abgebrochen/);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(screen.getByRole('button', { name: 'Prüfen' })).toBeEnabled();
    expect(screen.queryByTestId('batch-check-cancel')).toBeNull();
    // Nichts freigegeben, nichts veraendert: der Eintrag steht weiter als unklar im Protokoll.
    expect(readSentEntry('PUBLIC', 'andere-zahlung')).toMatchObject({ status: 'ambiguous', hash: other.hash });
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });
});

describe('BatchPaymentPanel: CSV-Import', () => {
  const upload = async (text) => {
    const input = screen.getByTestId('batch-csv-input');
    const file = new File([text], 'liste.csv', { type: 'text/csv' });
    await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    return screen.findByTestId('batch-csv-preview');
  };
  const stored = () => JSON.parse(window.localStorage.getItem(BATCH_PAYMENT_STORAGE_KEY)).networks.PUBLIC;

  it('Vorschau mit Fehlerliste, Anhaengen behaelt die bestehende Liste, nichts gesendet', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await upload(`Sender;Empfänger;Betrag;Memo\n${SENDER2.publicKey()};${DEST_B};2,5;csv\nkaputt;${DEST_B};1;\n`);
    expect(screen.getByTestId('batch-csv-summary')).toHaveTextContent('1 Zeilen übernehmbar, 1 mit Fehler');
    expect(screen.getByTestId('batch-csv-errors')).toHaveTextContent('Zeile 3:');
    fireEvent.click(screen.getByTestId('batch-csv-append'));
    await waitFor(() => expect(stored()).toHaveLength(2));
    expect(stored().map((r) => r.dest)).toEqual([DEST_A, DEST_B]);
    // Das Betragsfeld meldet den Importwert 2,5 kanonisch als 2.5 nach oben (Review AI-8)
    expect(stored()[1]).toMatchObject({ source: SENDER2.publicKey(), amount: '2.5', memoType: 'text', memoVal: 'csv' });
    expect(screen.queryByTestId('batch-csv-preview')).toBeNull();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('Ersetzen tauscht die Liste aus; Abbrechen aendert nichts', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await upload(`Sender,Empfänger,Betrag\n${SENDER2.publicKey()},${DEST_B},1\n`);
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(stored().map((r) => r.dest)).toEqual([DEST_A]);
    await upload(`Sender,Empfänger,Betrag\n${SENDER2.publicKey()},${DEST_B},1\n`);
    fireEvent.click(screen.getByTestId('batch-csv-replace'));
    await waitFor(() => expect(stored().map((r) => r.dest)).toEqual([DEST_B]));
  });

  it('CI-11: Hinweis auf doppelte Zeilen (Liste und Datei); CI-10: abgeschnittene Dateizeile benannt', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    const lines = [`Sender;Empfänger;Betrag;Memo`, `${SENDER.publicKey()};${DEST_A};5;a`];
    for (let i = 0; i < 50; i += 1) lines.push(`${SENDER2.publicKey()};${DEST_B};${i + 1};m${i}`);
    await upload(`${lines.join('\n')}\n`);
    expect(screen.getByTestId('batch-csv-duplicates')).toHaveTextContent('1 Zeilen haben dieselben Angaben');
    // 51 gueltige Zeilen, 1 in der Liste: anhaengen passt 49 (ab Dateizeile 51), ersetzen 50 (ab Dateizeile 52)
    expect(screen.getByTestId('batch-csv-cap')).toHaveTextContent('ab Dateizeile 51');
    expect(screen.getByTestId('batch-csv-cap')).toHaveTextContent('Beim Ersetzen wird ab Dateizeile 52');
  });

  it('CI-9: waehrend Pruefen sind Anhaengen und Ersetzen gesperrt', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await upload(`Sender;Empfänger;Betrag\n${SENDER2.publicKey()};${DEST_B};1\n`);
    const orig = hoisted.loadAccountMock.getMockImplementation();
    let release;
    hoisted.loadAccountMock.mockImplementation((id) => new Promise((resolve) => { release = () => resolve(orig(id)); }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(screen.getByTestId('batch-csv-append')).toBeDisabled());
    expect(screen.getByTestId('batch-csv-replace')).toBeDisabled();
    fireEvent.click(screen.getByTestId('batch-csv-append'));
    expect(stored().map((r) => r.dest)).toEqual([DEST_A]);
    hoisted.loadAccountMock.mockImplementation(orig);
    await act(async () => { release?.(); await new Promise((r) => setTimeout(r, 0)); });
  });

  it('Dateifehler: keine Knoepfe zum Uebernehmen', async () => {
    renderDialog();
    await upload('Sender;Betrag\nx;1\n');
    expect(screen.getByTestId('batch-csv-file-error')).toHaveTextContent('Empfänger');
    expect(screen.queryByTestId('batch-csv-append')).toBeNull();
    expect(screen.queryByTestId('batch-csv-replace')).toBeNull();
  });
});

describe('BatchPaymentPanel: Kontostand unter dem Sender-Feld (03.12.)', () => {
  it('XLM-Zeile: Guthaben und verfuegbar nach Reserve', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    // 1000 XLM, Reserve 2 x 0,5 = 1 XLM, verfuegbar 999
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Guthaben 1.000 XLM, verfügbar 999 XLM/));
  });

  it('Token-Zeile: Token-Guthaben, ohne Trustline eigener Text, XLM verfuegbar darunter', async () => {
    const issuer = Keypair.random().publicKey();
    hoisted.loadAccountMock.mockImplementation(async (id) => Object.assign(account(id), {
      subentry_count: 1,
      balances: [{ asset_type: 'native', balance: '10.5', selling_liabilities: '0.5' }, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '42.25' }],
    }));
    saveBatchRows('PUBLIC', [rowA({ assetKey: `USDC:${issuer}` }), rowB({ assetKey: `EURC:${issuer}` })]);
    renderDialog();
    await waitFor(() => expect(screen.getAllByTestId('batch-source-balance')[0].textContent).toMatch(/Guthaben 42,25 USDC/));
    const [first, second] = screen.getAllByTestId('batch-source-balance');
    // 10,5 - 0,5 (Verkaufsauftraege) - 1,5 (Reserve mit einer Trustline) = 8,5
    expect(first.textContent).toMatch(/Guthaben 10,5 XLM, verfügbar 8,5 XLM/);
    expect(second.textContent).toMatch(/Keine Trustline für EURC/);
  });

  it('Konto nicht gefunden und nicht ladbar: Text statt Zahl; Aktualisieren laedt neu', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => { const e = new Error('nf'); e.response = { status: 404 }; throw e; });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/nicht gefunden/));
    hoisted.loadAccountMock.mockImplementation(async () => { throw new Error('down'); });
    fireEvent.click(screen.getByTestId('batch-balance-refresh'));
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/nicht ladbar/));
    hoisted.loadAccountMock.mockImplementation(async (id) => account(id));
    fireEvent.click(screen.getByTestId('batch-balance-refresh'));
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Guthaben 1.000 XLM/));
  });

  it('nach dem Lauf und Zurueck zur Liste: Kontostand neu geladen', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Guthaben 1.000 XLM/));
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    hoisted.loadAccountMock.mockImplementation(async (id) => Object.assign(account(id), { balances: [{ asset_type: 'native', balance: '994.99999' }] }));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('batchPayment:actions.backToList') }));
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Guthaben 994,99999 XLM/));
  });

  it('ungueltige Sender-Adresse: keine Anzeige', () => {
    saveBatchRows('PUBLIC', [rowA({ source: 'GBAD' })]);
    renderDialog();
    expect(screen.queryByTestId('batch-source-balance')).toBeNull();
  });
});

describe('BatchPaymentPage: Netzwechsel waehrend des Sendens (03.12.)', () => {
  it('Lauf stoppt wie im Dialog, Ergebnis bleibt, Knopf oeffnet danach die Liste des neuen Netzes', async () => {
    const { default: BatchPaymentPage } = await import('../../../pages/BatchPaymentPage.jsx');
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    render(<I18nextProvider i18n={i18n}><BatchPaymentPage /></I18nextProvider>);
    await checkAndWait(2);
    // Pruefen setzt keinen Waechter (AB-9), Senden schon
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(hasNavigationGuard()).toBe(true);
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' })); });
    expect(screen.getByTestId('batch-network-stopped')).toBeInTheDocument();
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    // Statt Zurueck zur Liste (altes Netz) nur der Knopf fuer das aktuelle Netz (Review SZ-3)
    expect(screen.queryByRole('button', { name: i18n.t('batchPayment:actions.backToList') })).toBeNull();
    expect(screen.getByTestId('batch-open-new-network').textContent).toMatch(/Testnet/);
    fireEvent.click(screen.getByTestId('batch-open-new-network'));
    expect(screen.getByText('Netz: Testnet')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-summary')).toBeNull();
    expect(screen.getByTestId('batch-network-notice')).toBeInTheDocument();
  });

  it('Pruefen setzt als Seite keinen Navigationswaechter (AB-9)', async () => {
    const { default: BatchPaymentPage } = await import('../../../pages/BatchPaymentPage.jsx');
    saveBatchRows('PUBLIC', [rowA()]);
    render(<I18nextProvider i18n={i18n}><BatchPaymentPage /></I18nextProvider>);
    let releaseLoad;
    hoisted.loadAccountMock.mockImplementationOnce((id) => new Promise((resolve) => { releaseLoad = () => resolve(account(id)); }));
    fireEvent.click(screen.getByRole('button', { name: 'Prüfen' }));
    await waitFor(() => expect(releaseLoad).toBeTypeOf('function'));
    expect(hasNavigationGuard()).toBe(false);
    await act(async () => { releaseLoad(); });
  });
});

describe('BatchPaymentPage: Netzstopp mit Rueckwechsel und Zugaenglichkeit (Review SZ-3, SZ-10)', () => {
  it('Rueckwechsel vor dem Klick: Knopf bleibt, oeffnet die Liste des aktuellen Netzes frisch, ein neuer Lauf sendet', async () => {
    const { default: BatchPaymentPage } = await import('../../../pages/BatchPaymentPage.jsx');
    let release;
    hoisted.submitMock.mockImplementationOnce((_s, tx) => new Promise((resolve) => { release = () => resolve({ hash: hashOf(tx) }); }));
    saveBatchRows('PUBLIC', [rowA(), rowB()]);
    render(<I18nextProvider i18n={i18n}><BatchPaymentPage /></I18nextProvider>);
    await checkAndWait(2);
    fireEvent.click(screen.getByRole('button', { name: '2 Zahlungen senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' })); });
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(screen.getByTestId('batch-summary')).toBeInTheDocument());
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' })); });
    const open = screen.getByTestId('batch-open-new-network');
    expect(open.textContent).toMatch(/Mainnet/);
    fireEvent.click(open);
    expect(screen.queryByTestId('batch-network-stopped')).toBeNull();
    expect(screen.getByText('Netz: Mainnet')).toBeInTheDocument();
    // Fokus auf der Ueberschrift (SZ-10)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: i18n.t('batchPayment:title') }));
    // Neuer Lauf wird nicht mehr als Netzwechsel gestoppt (zweite Zeile ist noch offen)
    await checkAndWait(1);
    fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(2));
  });
});

describe('BatchPaymentPanel: Kontostand, Review SZ-4, SZ-5, SZ-7, SZ-10', () => {
  it('Aussteller als Sender: kein Keine Trustline', async () => {
    saveBatchRows('PUBLIC', [rowA({ assetKey: `USDC:${SENDER.publicKey()}` })]);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Aussteller von USDC/));
    expect(screen.getByTestId('batch-source-balance').textContent).not.toMatch(/Keine Trustline/);
  });

  it('Token mit offenen Orders: Guthaben und verfuegbar wie die Pruefung', async () => {
    const issuer = Keypair.random().publicKey();
    hoisted.loadAccountMock.mockImplementation(async (id) => Object.assign(account(id), {
      subentry_count: 1,
      balances: [{ asset_type: 'native', balance: '100' }, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '100', selling_liabilities: '60' }],
    }));
    saveBatchRows('PUBLIC', [rowA({ assetKey: `USDC:${issuer}` })]);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/Guthaben 100 USDC, verfügbar 40 USDC/));
  });

  it('404 wird beim Tippen nicht erneut abgefragt, nur ueber Aktualisieren', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => { const e = new Error('nf'); e.response = { status: 404 }; throw e; });
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    await waitFor(() => expect(screen.getByTestId('batch-source-balance').textContent).toMatch(/nicht gefunden/));
    const calls = hoisted.loadAccountMock.mock.calls.length;
    fireEvent.change(screen.getAllByLabelText(/Betrag/)[0], { target: { value: '7' } });
    fireEvent.change(screen.getAllByLabelText(/Betrag/)[0], { target: { value: '8' } });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.loadAccountMock.mock.calls.length).toBe(calls);
    fireEvent.click(screen.getByTestId('batch-balance-refresh'));
    await waitFor(() => expect(hoisted.loadAccountMock.mock.calls.length).toBe(calls + 1));
  });

  it('Kontostand ist mit dem Sender-Feld verbunden (aria-describedby)', async () => {
    saveBatchRows('PUBLIC', [rowA()]);
    renderDialog();
    const balance = await screen.findByTestId('batch-source-balance');
    const field = screen.getByLabelText(i18n.t('batchPayment:fields.source'));
    expect(field.getAttribute('aria-describedby')).toContain(balance.id);
  });
});

it.each([true, false])('prüft das typisierte Federation-Memo vor dem Batch-Versand (%s)', async (mismatch) => {
  const memo = mismatch ? '42' : ' Ä42 ';
  vi.mocked(resolveOrValidateAccount).mockResolvedValueOnce({ accountId: DEST_A, memoType: mismatch ? 'id' : 'text', memo });
  const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
  try {
    saveBatchRows('PUBLIC', [rowA({ dest: 'friend*example.com', memoType: 'text', memoVal: memo })]);
    renderDialog();
    await checkAndWait(mismatch ? 0 : 1);
    if (mismatch) {
      await screen.findByText(/Federation-Server erwartet/);
      expect(screen.getByRole('button', { name: '0 Zahlungen senden' })).toBeDisabled();
      expect(sign).not.toHaveBeenCalled();
      expect(hoisted.submitMock).not.toHaveBeenCalled();
    } else {
      expect(document.body.textContent).toContain(memo.replace(/^ | $/g, '\u27e8U+0020\u27e9') + ' (Text)');
      fireEvent.click(screen.getByRole('button', { name: '1 Zahlung senden' }));
      await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledOnce());
      const [, tx] = hoisted.submitMock.mock.calls[0];
      const decoded = TransactionBuilder.fromXDR(tx.toXDR(), tx.networkPassphrase);
      expect(decoded.memo.type).toBe('text');
      expect(Buffer.from(decoded.memo.value)).toEqual(Buffer.from(memo));
    }
  } finally {
    sign.mockRestore();
  }
});
