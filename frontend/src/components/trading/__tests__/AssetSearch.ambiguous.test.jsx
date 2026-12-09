import React from 'react';
import { act, render, screen, within, waitFor, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import AssetSearch from '../AssetSearch.jsx';
import { clearAllSessionSecrets, hasSessionSecrets } from '../../../utils/sessionSecrets.js';
import { readAccountEntry, resetAccountSendGuardMemory, writeAccountEntry } from '../../../utils/submitGuard/accountSendGuard.js';
import { txHashHex } from '../../../utils/stellar/txHash.js';
import { readSentEntry, writeSentEntry } from '../../../utils/batchPayment/batchPaymentStore.js';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

// Same well-known testnet-style keypairs used in tradingTransactions.test.js, so a
// human scanning both files recognizes the same fixture accounts.
const ACCOUNT = {
  secret: 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y',
  publicKey: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
};
const ISSUER_PK = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const ASSET_CODE = 'FOO';

// Mutable boxes so individual tests can steer the fake Horizon server's
// responses without re-declaring the whole vi.mock factory (which is hoisted
// above the rest of this file by Vitest, so it cannot close over plain `let`
// declarations placed below it - only over vi.hoisted() state).
const hoisted = vi.hoisted(() => ({
  loadAccountMock: vi.fn(),
  submitTransactionMock: vi.fn(),
  loadTrustlinesMock: vi.fn(),
  resolveOrValidateAccountMock: vi.fn(async (input) => ({ accountId: input, muxedAddress: null })),
  offersRecords: { value: [] },
  pathRecords: { value: [] },
  createJob: vi.fn(),
  pendingRemember: [],
}));

vi.mock('../../../utils/sessionSecrets.js', async (importOriginal) => {
  const actual = await importOriginal();
  // Das Merken laeuft nach dem Senden asynchron: mitzaehlen, damit die Tests es abwarten koennen.
  return { ...actual, rememberAfterSuccess: (...args) => { const p = actual.rememberAfterSuccess(...args); hoisted.pendingRemember.push(p); return p; } };
});

vi.mock('../../../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createMultisigJobFromXdr: (...args) => hoisted.createJob(...args),
}));

vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../test/horizonMock.js')).withNetworkServer({
  // SecretKeyModal also imports validateSecretKey from this module, so keep
  // every real export and only override the network-facing functions below.
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: hoisted.loadAccountMock,
    feeStats: vi.fn(async () => ({ fee_charged: { mode: '100' } })),
    submitTransaction: hoisted.submitTransactionMock,
    offers: () => ({
      forAccount: () => ({
        order: () => ({
          limit: () => ({
            call: async () => ({ records: hoisted.offersRecords.value }),
          }),
        }),
      }),
    }),
    orderbook: () => ({ call: async () => ({ bids: [], asks: [] }) }),
    liquidityPools: () => ({ forAssets: () => ({ call: async () => ({ records: [] }) }) }),
    strictSendPaths: () => ({ call: async () => ({ records: hoisted.pathRecords.value }) }),
    root: async () => ({ network_passphrase: Networks.PUBLIC }),
  }),
  loadTrustlines: hoisted.loadTrustlinesMock,
  resolveOrValidateAccount: hoisted.resolveOrValidateAccountMock,
}));

// Builds a real stellar-sdk Account (so TransactionBuilder can use it) and
// tacks on the Horizon fields (signers/thresholds/...) AssetSearch reads.
function makeFundedAccount(publicKey, sequence = '100') {
  const account = new Account(publicKey, sequence);
  return Object.assign(account, {
    account_id: publicKey,
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    signers: [{ key: publicKey, weight: 1, type: 'ed25519_public_key' }],
    balances: [{ asset_type: 'native', balance: '10000.0000000' }],
    flags: {},
    subentry_count: 1,
  });
}

const ASSET_SEARCH_RESULT = { assetCode: ASSET_CODE, assetIssuer: ISSUER_PK };
const PRESENT_TRUSTLINE = {
  assetCode: ASSET_CODE,
  assetIssuer: ISSUER_PK,
  assetBalance: '1000.0000000',
  limit: '1000000.0000000',
  isAuthorized: true,
  isAuthorizedToMaintainLiabilities: true,
};

function mockFetch() {
  return vi.fn(async (url) => {
    const u = String(url);
    if (u.includes('trade/assets/search')) {
      return { ok: true, json: async () => ({ items: [ASSET_SEARCH_RESULT] }) };
    }
    if (u.includes('trade/assets/facts')) {
      return {
        ok: true,
        json: async () => ({
          issuerAccount: { home_domain: '', flags: {} },
          toml: { status: 'notChecked', currencies: [], matches: [] },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  });
}

// Seit 28.11. eingeklappt bzw. ohne Knopf Preis pruefen (Entschlackung Token-Dialog).
function openLimitSection() {
  const section = screen.getByTestId('limit-orders').closest('section');
  const toggle = within(section).getAllByRole('button')[0];
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return section;
}

function waitForSwapQuote(swapSection) {
  return within(swapSection).findByTestId('swap-quote-amount', {}, { timeout: 3000 });
}

function renderPage() {
  return render(
    <I18nextProvider i18n={i18n}>
      <AssetSearch />
    </I18nextProvider>
  );
}

// Searches for the fixture asset and selects it via the "Details" action,
// then waits for the trustline lookup (mocked via loadTrustlinesMock) to settle
// into the given badge text ("Trustline vorhanden" by default). Note the same
// text can also appear as the (disabled) row action label once selected, so we
// assert on "at least one" rather than a single unique match.
// Seit Teil C (13.11.) startet die Seite mit Konto im Modus Im Konto: fuer die Suche umschalten.
function switchToBlockchain() {
  const toggle = screen.queryByRole('button', { name: 'Auf der Blockchain' });
  if (toggle && toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle);
}

async function searchAndSelectAsset(expectedTrustlineLabel = 'Trustline vorhanden') {
  switchToBlockchain();
  fireEvent.change(screen.getByPlaceholderText('USDC, G…, USDC:G… oder example.com'), {
    target: { value: ASSET_CODE },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Suchen' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }));
  await waitFor(() => {
    expect(screen.getAllByText(expectedTrustlineLabel).length).toBeGreaterThan(0);
  });
}

function typeSecret(value) {
  const input = document.querySelector('input[type="password"]');
  fireEvent.change(input, { target: { value } });
  return input;
}

function submitSecretModal() {
  fireEvent.click(screen.getByRole('button', { name: /senden|submit/i }));
}

beforeEach(() => {
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', mockFetch());
  window.localStorage.clear();
  window.localStorage.setItem('SKM_LAST_ACCOUNT', ACCOUNT.publicKey);

  hoisted.loadAccountMock.mockReset().mockImplementation(async () => makeFundedAccount(ACCOUNT.publicKey));
  hoisted.submitTransactionMock.mockReset().mockImplementation(async tx => ({ hash: txHashHex(tx) }));
  hoisted.loadTrustlinesMock.mockReset().mockImplementation(async () => [PRESENT_TRUSTLINE]);
  hoisted.resolveOrValidateAccountMock.mockClear();
  hoisted.offersRecords.value = [];
  hoisted.pathRecords.value = [{ destination_amount: '100.0000000', path: [], source_asset_type: 'native' }];
});

afterEach(async () => {
  // Offenes Merken abwarten (erst Makrotask, dann die Promises), erst dann leeren: sonst taucht der
  // Key im naechsten Test auf.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.allSettled(hoisted.pendingRemember.splice(0));
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});


const H = (c) => c.repeat(64);

async function openLimitOrder() {
  renderPage();
  await searchAndSelectAsset();
  const limitSection = openLimitSection();
  const [amountInput, priceInput] = within(limitSection).getAllByRole('textbox');
  fireEvent.change(amountInput, { target: { value: '50' } });
  fireEvent.change(priceInput, { target: { value: '0.75' } });
  return limitSection;
}

async function sendLimitOrder(limitSection) {
  fireEvent.click(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Weiter zur Signatur' }));
  typeSecret(ACCOUNT.secret);
  submitSecretModal();
}

describe('AssetSearch - unklarer Sendestatus (Sendeschutz wie Zahlung senden)', () => {
  // Wie ein Neuladen der Seite: der Arbeitsspeicher des Sendeschutzes (bekannte unklare Eintraege).
  beforeEach(() => { resetAccountSendGuardMemory(); });

  it.each(['fremder Hash', '503 mit leerem Operationscode'])('SKM-03/20: %s erhält Kontosperre und Sequence-Pin', async (cause) => {
    if (cause === 'fremder Hash') {
      hoisted.submitTransactionMock.mockResolvedValue({ hash: H('a') });
    } else {
      hoisted.submitTransactionMock.mockRejectedValue(Object.assign(new Error('503'), {
        response: { status: 503, data: { extras: { result_codes: { operations: [' '] } } } },
      }));
    }
    writeSentEntry('PUBLIC', 'fpPin', {
      hash: H('d'), at: Date.now(), status: 'notApplied', pin: true, maxTime: 2000, seq: '101', source: ACCOUNT.publicKey,
    });
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByTestId('send-ambiguous', {}, { timeout: 20000 });
    resetAccountSendGuardMemory();
    const [[submitted]] = hoisted.submitTransactionMock.mock.calls;
    expect(readAccountEntry('PUBLIC', ACCOUNT.publicKey)).toMatchObject({ status: 'ambiguous', hash: txHashHex(submitted) });
    expect(readSentEntry('PUBLIC', 'fpPin')).toMatchObject({ pin: true, seq: '101' });
    expect(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' })).toBeDisabled();
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);
  }, 40000);

  it('unklar: Eintrag vor dem Submit, Kasten mit Hash, Aktionen gesperrt, kein Knopf zum Freigeben', async () => {
    hoisted.submitTransactionMock.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);

    // Die Nachfrage bei Horizon (8 Versuche im Abstand von 1,5 s) laeuft vor dem Ergebnis "unklar".
    const panel = await screen.findByTestId('send-ambiguous', {}, { timeout: 20000 });
    const stored = readAccountEntry('PUBLIC', ACCOUNT.publicKey);
    expect(stored).toMatchObject({ status: 'ambiguous', origin: 'trade', source: ACCOUNT.publicKey });
    expect(stored.cause).toMatchObject({ kind: 'network' });
    expect(within(panel).getByTestId('send-ambiguous-hash')).toHaveTextContent(stored.hash);
    expect(within(panel).getByText(/Aktion: Limit-Order/)).toBeInTheDocument();
    // Die Aktionen sind gesperrt; der alte Knopf "Status geprueft - Aktionen wieder freigeben" gibt es nicht mehr.
    expect(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' })).toBeDisabled();
    expect(screen.queryByText(/Aktionen wieder freigeben/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Status geprüft/ })).not.toBeInTheDocument();
    // Freigabe nur ueber Horizon ("Status jetzt pruefen"), nie manuell.
    expect(within(panel).getByTestId('send-ambiguous-check')).toBeInTheDocument();
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);
  }, 40000);

  it('unklarer Ausgang: der Key wird trotz Haken Merken nicht gemerkt', async () => {
    hoisted.submitTransactionMock.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByTestId('send-ambiguous', {}, { timeout: 20000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(hasSessionSecrets(ACCOUNT.publicKey)).toBe(false);
  }, 40000);

  it('unklarer Eintrag aus "Zahlung senden" sperrt das Trading fuer dieses Konto', async () => {
    writeAccountEntry('PUBLIC', ACCOUNT.publicKey, {
      hash: H('a'), at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 3600, seq: '101', source: ACCOUNT.publicKey,
      origin: 'payment', cause: { kind: 'timeout', status: null },
    });
    const limitSection = await openLimitOrder();
    expect(await screen.findByTestId('send-ambiguous')).toBeInTheDocument();
    expect(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' })).toBeDisabled();
    expect(hoisted.submitTransactionMock).not.toHaveBeenCalled();
  });

  it('unklarer Eintrag der Sammelzahlung mit diesem Konto sperrt das Trading', async () => {
    writeSentEntry('PUBLIC', 'fp1', {
      hash: H('b'), at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 3600, seq: '7', source: ACCOUNT.publicKey,
    });
    const limitSection = await openLimitOrder();
    expect(await screen.findByTestId('send-ambiguous')).toBeInTheDocument();
    expect(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' })).toBeDisabled();
    expect(hoisted.submitTransactionMock).not.toHaveBeenCalled();
  });

  it('Swap ist bei unklarem Eintrag ebenfalls gesperrt', async () => {
    writeAccountEntry('PUBLIC', ACCOUNT.publicKey, {
      hash: H('a'), at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 3600, seq: '101', source: ACCOUNT.publicKey, origin: 'trade',
    });
    renderPage();
    await searchAndSelectAsset();
    const swapSection = screen.getByTestId('swap-section');
    const [amountInput] = within(swapSection).getAllByRole('textbox');
    fireEvent.change(amountInput, { target: { value: '20' } });
    await waitForSwapQuote(swapSection);
    await within(swapSection).findByText(/^100 FOO$/);
    expect(within(swapSection).getByRole('button', { name: 'Swap ausführen' })).toBeDisabled();
    expect(hoisted.submitTransactionMock).not.toHaveBeenCalled();
  });

  it('Pin passt nicht mehr zur Konto-Sequence: nicht gesendet, fruehere Transaktion wieder unklar', async () => {
    writeAccountEntry('PUBLIC', ACCOUNT.publicKey, {
      hash: H('c'), at: Date.now(), status: 'notApplied', pin: true, maxTime: 2000, seq: '105', source: ACCOUNT.publicKey, origin: 'payment',
    });
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await waitFor(() => {
      expect(readAccountEntry('PUBLIC', ACCOUNT.publicKey)).toMatchObject({ status: 'ambiguous', hash: H('c'), recheck: 'pinConsumed' });
    });
    expect(hoisted.submitTransactionMock).not.toHaveBeenCalled();
  });

  it('Erfolg: Eintrag success mit Herkunft trade, keine Sperre danach', async () => {
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/Limit-Order wurde platziert/);
    expect(readAccountEntry('PUBLIC', ACCOUNT.publicKey)).toMatchObject({ status: 'success', origin: 'trade' });
    expect(screen.queryByTestId('send-ambiguous')).not.toBeInTheDocument();
    // N13: Schluessel der Aktion steht im Eintrag (Typ, Paar, Betrag, Preis)
    const key = JSON.parse(readAccountEntry('PUBLIC', ACCOUNT.publicKey).actionKey);
    expect(key[0]).toBe('offer');
    expect(key.length).toBe(6);
  });

  it('N13R-4: dieselbe Order seit der Bestaetigung anderswo gesendet: Hinweis, Dialog offen, erneuter Klick sendet', async () => {
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/Limit-Order wurde platziert/);
    const first = readAccountEntry('PUBLIC', ACCOUNT.publicKey);
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);

    // Gemerkten Key vergessen (Schloss), damit der Key-Dialog wieder erscheint wie im zweiten Tab.
    act(() => { clearAllSessionSecrets(); });
    // Die Token-Ansicht ist nach dem Erfolg neu aufgebaut: Abschnitt neu holen.
    const section = await waitFor(() => openLimitSection());
    const [amountInput, priceInput] = within(section).getAllByRole('textbox');
    fireEvent.change(amountInput, { target: { value: '50.0' } });
    fireEvent.change(priceInput, { target: { value: '0.75' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Limit-Order platzieren' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Weiter zur Signatur' }));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    // Nach der Bestaetigung sendet ein anderer Tab dieselbe Order (neuer Hash, gleicher Schluessel).
    writeAccountEntry('PUBLIC', ACCOUNT.publicKey, { ...first, hash: 'b'.repeat(64), at: Date.now() });
    typeSecret(ACCOUNT.secret);
    submitSecretModal();
    expect(await screen.findAllByText(/Seit deiner Bestätigung wurde dieselbe Aktion/)).not.toHaveLength(0);
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);

    submitSecretModal();
    await waitFor(() => expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(2));
  });

  it('eindeutig abgelehnt (op_underfunded): kein Eintrag, keine Sperre', async () => {
    hoisted.submitTransactionMock.mockReset().mockRejectedValue(Object.assign(new Error('tx_failed: op_underfunded'), {
      response: { status: 400, data: { extras: { result_codes: { operations: ['op_underfunded'] } } } },
    }));
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/op_underfunded/);
    expect(readAccountEntry('PUBLIC', ACCOUNT.publicKey)).toBeNull();
    expect(screen.queryByTestId('send-ambiguous')).not.toBeInTheDocument();
  });
  it('der Eintrag steht VOR dem Submit im Speicher (Reihenfolge), als unklar mit Herkunft trade', async () => {
    let atSubmit = null;
    hoisted.submitTransactionMock.mockReset().mockImplementation(async (tx) => {
      atSubmit = { entry: readAccountEntry('PUBLIC', ACCOUNT.publicKey), hash: txHashHex(tx) };
      return { hash: txHashHex(tx) };
    });
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/Limit-Order wurde platziert/);
    expect(atSubmit.entry).toMatchObject({ status: 'ambiguous', origin: 'trade', hash: atSubmit.hash, source: ACCOUNT.publicKey });
    expect(atSubmit.entry.summary.action).toMatch(/Limit-Order/);
  });

  it('passender Pin (Konto-Sequence = Pin - 1): gesendet mit genau der Pin-Sequence, Pin danach erledigt', async () => {
    // Konto-Sequence 100: die naechste freie ist 101. Der Pin der Sammelzahlung verlangt genau 101.
    writeSentEntry('PUBLIC', 'fpPin', {
      hash: H('d'), at: Date.now(), status: 'notApplied', pin: true, maxTime: 2000, seq: '101', source: ACCOUNT.publicKey,
    });
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/Limit-Order wurde platziert/);
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);
    expect(hoisted.submitTransactionMock.mock.calls[0][0].sequence).toBe('101');
    expect(readSentEntry('PUBLIC', 'fpPin')).toMatchObject({ status: 'notApplied' });
    expect(readSentEntry('PUBLIC', 'fpPin').pin).toBeFalsy();
    expect(readAccountEntry('PUBLIC', ACCOUNT.publicKey)).toMatchObject({ status: 'success' });
  });

  it('B2c: Token-Ansicht ist waehrend des Sendens nicht schliessbar (X, Escape), danach wieder (Gegenprobe vorher frei)', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    hoisted.submitTransactionMock.mockReset().mockImplementation(async tx => { await gate; return { hash: txHashHex(tx) }; });
    const limitSection = await openLimitOrder();
    const dialog = screen.getByTestId('trading-asset-dialog');
    const x = within(dialog).getAllByTestId('dialog-x')[0];
    expect(x).not.toHaveAttribute('aria-disabled');
    expect(hasNavigationGuard()).toBe(false);
    await sendLimitOrder(limitSection);
    await waitFor(() => expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1));
    expect(x).toHaveAttribute('aria-disabled', 'true');
    // Buendel 5 Teil A: Navigationswaechter waehrend des Sendens
    expect(hasNavigationGuard()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('trading-asset-dialog')).toBeInTheDocument();
    await act(async () => { release(); });
    await screen.findByText(/Limit-Order wurde platziert/);
    expect(x).not.toHaveAttribute('aria-disabled');
    expect(hasNavigationGuard()).toBe(false);
  });

  // Review DF-1: Abbrechen im Key-Dialog beendet das Warten am Sende-Lock; danach wird nichts gesendet.
  it('DF-1: Key-Dialog wartet am Sende-Lock, Abbrechen: nichts gesendet, keine Meldung, nichts gemerkt', async () => {
    const LOCK_KEY = 'skm_batch_send_lock_v1:skm-batch-send-PUBLIC';
    window.localStorage.setItem(LOCK_KEY, JSON.stringify({ owner: 'tab-a', at: Date.now() }));
    try {
      const limitSection = await openLimitOrder();
      await sendLimitOrder(limitSection);
      const modal = screen.getByTestId('secret-key-modal');
      await within(modal).findByTestId('send-lock-waiting');
      const cancel = within(modal).getByRole('button', { name: 'Abbrechen' });
      expect(cancel).not.toHaveAttribute('aria-disabled');
      fireEvent.click(cancel);
      expect(screen.queryByTestId('secret-key-modal')).toBeNull();
      // Lock frei: ein noch wartender Ablauf wuerde jetzt senden (Abfrage alle 500 ms).
      window.localStorage.removeItem(LOCK_KEY);
      await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
      expect(hoisted.submitTransactionMock).not.toHaveBeenCalled();
      expect(screen.queryByText(/Warten abgebrochen/)).toBeNull();
      expect(hasSessionSecrets(ACCOUNT.publicKey)).toBe(false);
    } finally {
      window.localStorage.removeItem(LOCK_KEY);
    }
  });

  it('DF-1: Token-Ansicht beim Warten am Lock schliessbar (Gegenprobe waehrend des Submits gesperrt: Test B2c)', async () => {
    const LOCK_KEY = 'skm_batch_send_lock_v1:skm-batch-send-PUBLIC';
    window.localStorage.setItem(LOCK_KEY, JSON.stringify({ owner: 'tab-a', at: Date.now() }));
    try {
      const limitSection = await openLimitOrder();
      await sendLimitOrder(limitSection);
      await within(screen.getByTestId('secret-key-modal')).findByTestId('send-lock-waiting');
      const dialog = screen.getByTestId('trading-asset-dialog');
      expect(within(dialog).getAllByTestId('dialog-x')[0]).not.toHaveAttribute('aria-disabled');
    } finally {
      window.localStorage.removeItem(LOCK_KEY);
    }
  });

  it('Doppelklick auf "Senden" im Signatur-Dialog (zweiter Aufruf vor dem Neuzeichnen): genau ein Submit', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    hoisted.submitTransactionMock.mockReset().mockImplementation(async tx => { await gate; return { hash: txHashHex(tx) }; });
    const limitSection = await openLimitOrder();
    fireEvent.click(within(limitSection).getByRole('button', { name: 'Limit-Order platzieren' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Weiter zur Signatur' }));
    typeSecret(ACCOUNT.secret);
    const sendBtn = screen.getByRole('button', { name: /senden|submit/i });
    // Beide Klicks in einem Durchgang: die Oberflaeche (isProcessing) ist dazwischen nicht neu gezeichnet.
    act(() => {
      fireEvent.click(sendBtn);
      fireEvent.click(sendBtn);
    });
    await waitFor(() => expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1));
    release();
    await screen.findByText(/Limit-Order wurde platziert/);
    // Ein zweiter, am Lock wartender Aufruf (localStorage-Lock: Abfrage alle 500 ms plus 100 ms
    // Settle) haette nach dem ersten Senden noch einmal gesendet: deutlich laenger warten als ein
    // voller Abfragezyklus, damit das Fehlen des Schutzes sicher auffaellt.
    await act(async () => { await new Promise((r) => setTimeout(r, 2000)); });
    expect(hoisted.submitTransactionMock).toHaveBeenCalledTimes(1);
  });

  it('Trading sendet mit skipMemoRequiredCheck (kein fremdes Ziel, keine Nachladen-Anfrage vor dem POST)', async () => {
    const limitSection = await openLimitOrder();
    await sendLimitOrder(limitSection);
    await screen.findByText(/Limit-Order wurde platziert/);
    expect(hoisted.submitTransactionMock.mock.calls[0][1]).toEqual({ skipMemoRequiredCheck: true });
  });
});
