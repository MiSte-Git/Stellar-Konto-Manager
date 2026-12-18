import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair, Networks, NotFoundError, TransactionBuilder } from '@stellar/stellar-sdk';
import { AmbiguousSubmitResultError } from '../../../utils/stellar/submitTransactionSafely.js';
import i18n from '../../../i18n.js';
import { resetServerNetworkCalls, serverNetworkCalls } from '../../../test/horizonMock.js';
import ClaimableBalancesPanel from '../ClaimableBalancesPanel.jsx';
import { readAccountEntry, resetAccountSendGuardMemory, writeAccountEntry } from '../../../utils/submitGuard/accountSendGuard.js';
import { withSendLock } from '../../../utils/submitGuard/sendLock.js';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

const ME = {
  secret: 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y',
  publicKey: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
};
const ISSUER = Keypair.random().publicKey();
const SENDER = Keypair.random().publicKey();
const id = (n) => `00000000${String(n).padStart(64, '0')}`;

const hoisted = vi.hoisted(() => ({
  recordsMock: vi.fn(), cbLookupMock: vi.fn(), loadAccountMock: vi.fn(), submitMock: vi.fn(), rememberMock: vi.fn(async () => {}), txLookupMock: vi.fn(), ledgerMock: vi.fn(),
}));

vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    claimableBalances: () => ({
      claimant: () => ({ limit: () => ({ call: hoisted.recordsMock }) }),
      claimableBalance: (cbId) => ({ call: () => hoisted.cbLookupMock(cbId) }),
    }),
    loadAccount: hoisted.loadAccountMock,
    root: vi.fn(async () => ({ network_passphrase: 'Test SDF Network ; September 2015' })),
    feeStats: vi.fn(async () => ({ last_ledger_base_fee: '100', fee_charged: { mode: '100' } })),
    transactions: () => ({ transaction: (hash) => ({ call: () => hoisted.txLookupMock(hash) }) }),
    ledgers: () => ({ order: () => ({ limit: () => ({ call: () => hoisted.ledgerMock() }) }) }),
  }),
}));
vi.mock('../../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: hoisted.submitMock,
}));
// Kurzes Zeitlimit fuers Laden im Lock, damit der Test es abwarten kann (gross genug fuer die Mocks).
vi.mock('../../../utils/submitGuard/loadTimeout.js', async (importOriginal) => ({
  ...(await importOriginal()),
  LOAD_IN_LOCK_TIMEOUT_MS: 400,
}));
vi.mock('../../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecrets: vi.fn(async () => ({})),
  rememberAfterSuccess: hoisted.rememberMock,
}));

const COSIGNER = Keypair.random().publicKey();

function makeAccount({ multisig = false } = {}) {
  return Object.assign(new Account(ME.publicKey, '100'), {
    account_id: ME.publicKey,
    thresholds: multisig
      ? { low_threshold: 2, med_threshold: 2, high_threshold: 2 }
      : { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    signers: multisig
      ? [{ key: ME.publicKey, weight: 1, type: 'ed25519_public_key' }, { key: COSIGNER, weight: 1, type: 'ed25519_public_key' }]
      : [{ key: ME.publicKey, weight: 1, type: 'ed25519_public_key' }],
    balances: [
      { asset_type: 'native', balance: '100.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'FOO', asset_issuer: ISSUER, balance: '0' },
    ],
  });
}

const RECORDS = [
  { id: id(1), asset: 'native', amount: '10.0000000', sponsor: SENDER, claimants: [{ destination: ME.publicKey, predicate: { unconditional: true } }] },
  { id: id(2), asset: `FOO:${ISSUER}`, amount: '2.0000000', sponsor: SENDER, claimants: [{ destination: ME.publicKey, predicate: { unconditional: true } }] },
  { id: id(3), asset: `BAR:${ISSUER}`, amount: '3.0000000', sponsor: SENDER, claimants: [{ destination: ME.publicKey, predicate: { unconditional: true } }] },
  { id: id(4), asset: 'native', amount: '4.0000000', sponsor: SENDER, claimants: [{ destination: ME.publicKey, predicate: { abs_before_epoch: '1000' } }] },
];

function renderPanel(props = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ClaimableBalancesPanel
        publicKey={ME.publicKey}
        account={makeAccount()}
        network="TESTNET"
        available={50}
        fmt={(v) => String(v)}
        locale="de-CH"
        {...props}
      />
    </I18nextProvider>
  );
}

const itemById = (n) => screen.getAllByTestId('claimable-item').find((li) => li.getAttribute('data-claimable-id') === id(n));

async function claim(n) {
  fireEvent.click(within(itemById(n)).getByRole('button', { name: 'Einlösen' }));
  await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: ME.secret } });
  const buttons = screen.getAllByRole('button', { name: /^(senden|submit)$/i });
  fireEvent.click(buttons[buttons.length - 1]);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  // Wie in der App: gespeichertes globales Netz = Netz des Panels (Pruefung vor dem Signieren).
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  hoisted.recordsMock.mockResolvedValue({ records: RECORDS });
  hoisted.cbLookupMock.mockImplementation(async (cbId) => ({ id: cbId }));
  hoisted.loadAccountMock.mockImplementation(async () => makeAccount());
  hoisted.submitMock.mockResolvedValue({ hash: 'claimhash' });
  hoisted.txLookupMock.mockImplementation(async () => { throw Object.assign(new Error('nf'), { response: { status: 404 } }); });
  hoisted.ledgerMock.mockImplementation(async () => ({ records: [{ closed_at: new Date().toISOString(), base_reserve_in_stroops: 5000000 }] }));
});

describe('ClaimableBalancesPanel (P1.5)', () => {
  it('zeigt XLM und Assets mit Trustline, Assets ohne Trustline eingeklappt', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(screen.getAllByTestId('claimable-item')).toHaveLength(3);
    expect(screen.queryByText('BAR')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('claimable-notrust-toggle'));
    expect(await screen.findByText('BAR')).toBeInTheDocument();
    expect(screen.getByText(/Für diese Assets besteht keine Trustline/)).toBeInTheDocument();
    expect(screen.queryByText(/Betrugsversuche/)).not.toBeInTheDocument();
  });

  it('markiert XLM-Kleinstbetraege und weist auf ungefragte Zusendung hin', async () => {
    hoisted.recordsMock.mockResolvedValue({
      records: [
        ...RECORDS,
        { id: id(5), asset: 'native', amount: '0.0000001', sponsor: SENDER, claimants: [{ destination: ME.publicKey, predicate: { unconditional: true } }] },
      ],
    });
    renderPanel();
    await screen.findByText('Claimable Balances');
    await waitFor(() => expect(itemById(5)).toBeTruthy());
    expect(within(itemById(5)).getByTestId('activity-dust')).toBeInTheDocument();
    expect(within(itemById(1)).queryByTestId('activity-dust')).toBeNull();
    expect(screen.getByTestId('claimable-unsolicited')).toHaveTextContent(/ungefragt/);
  });

  it('nicht einloesbare Eintraege haben einen gesperrten Knopf', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(within(itemById(4)).getByRole('button', { name: 'Einlösen' })).toBeDisabled();
  });

  it('schon eingeloest (404 beim Nachladen): nichts gesendet, Hinweis (Reste Sendeschutz)', async () => {
    hoisted.cbLookupMock.mockImplementation(async () => { throw new NotFoundError('Not Found', { status: 404 }); });
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await screen.findByText(/Diese Claimable Balance gibt es nicht mehr/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(hoisted.cbLookupMock).toHaveBeenCalledWith(id(1));
  });

  it('Gegenprobe: Nachladen scheitert ohne 404 (Netz): es wird wie bisher gesendet', async () => {
    hoisted.cbLookupMock.mockImplementation(async () => { throw new Error('Network Error'); });
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
  });

  it('loest XLM mit genau einer claimClaimableBalance-Operation ein', async () => {
    const onClaimed = vi.fn();
    renderPanel({ onClaimed });
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.operations.map((o) => o.type)).toEqual(['claimClaimableBalance']);
    expect(tx.operations[0].balanceId).toBe(id(1));
    expect(tx.signatures).toHaveLength(1);
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    expect(onClaimed).toHaveBeenCalled();
  });

  it('Server mit dem Netz des Panels; Wechsel in einem anderen Tab beim Laden des Kontos: nichts signiert', async () => {
    resetServerNetworkCalls();
    renderPanel();
    await screen.findByText('Claimable Balances');
    hoisted.loadAccountMock.mockImplementation(async () => {
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      return makeAccount();
    });
    await claim(1);
    await screen.findByText(i18n.t('createAccount:networkChanged.funderAborted'));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(serverNetworkCalls.length).toBeGreaterThan(0);
    expect(serverNetworkCalls.every((n) => n === 'TESTNET')).toBe(true);
  });

  it('legt beim Einloesen ohne Trustline die Trustline in derselben Transaktion an', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    fireEvent.click(screen.getByTestId('claimable-notrust-toggle'));
    await screen.findByText('BAR');
    await claim(3);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.operations.map((o) => o.type)).toEqual(['changeTrust', 'claimClaimableBalance']);
  });

  it('verhindert das Einloesen ohne Trustline, wenn die Reserve nicht reicht', async () => {
    renderPanel({ available: 0.2 });
    await screen.findByText('Claimable Balances');
    fireEvent.click(screen.getByTestId('claimable-notrust-toggle'));
    await screen.findByText('BAR');
    fireEvent.click(within(itemById(3)).getByRole('button', { name: 'Einlösen' }));
    await screen.findByText(/werden 0.5 XLM Reserve benötigt/);
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it('blendet Eintraege aus und merkt sich das pro Konto und Netzwerk', async () => {
    const view = renderPanel();
    await screen.findByText('Claimable Balances');
    fireEvent.click(within(itemById(1)).getByRole('button', { name: 'Ausblenden' }));
    expect(screen.getAllByTestId('claimable-item')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Ausgeblendete anzeigen (1)' })).toBeInTheDocument();
    view.unmount();
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(screen.getAllByTestId('claimable-item')).toHaveLength(2);
  });

  it('zeigt den Abschnitt auch ohne Claimable Balances, mit Anzahl 0', async () => {
    hoisted.recordsMock.mockResolvedValue({ records: [] });
    renderPanel();
    await waitFor(() => expect(hoisted.recordsMock).toHaveBeenCalled());
    const section = await screen.findByTestId('wallet-home-claimable');
    expect(within(section).getByText('0')).toBeInTheDocument();
    expect(screen.getByTestId('claimable-empty')).toHaveTextContent('Keine Claimable Balances vorhanden.');
    expect(screen.queryByRole('button', { name: /Batch-Convert/ })).not.toBeInTheDocument();
  });

  it('Multisig-Konto mit low=1: ein Signer reicht fuers Einloesen, deshalb kein Job-Button', async () => {
    const lowOne = makeAccount({ multisig: true });
    lowOne.thresholds = { low_threshold: 1, med_threshold: 2, high_threshold: 2 };
    renderPanel({ account: lowOne });
    await screen.findByText('Claimable Balances');
    expect(within(itemById(1)).queryByRole('button', { name: 'Als Multisig-Job vorbereiten' })).toBeNull();
    expect(within(itemById(1)).getByRole('button', { name: 'Einlösen' })).toBeInTheDocument();
  });

  it('bietet bei Einzelsignatur-Konten keinen Job an', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(screen.queryByRole('button', { name: 'Als Multisig-Job vorbereiten' })).not.toBeInTheDocument();
  });

  describe('Multisig-Konto', () => {
    let fetchMock;
    beforeEach(() => {
      hoisted.loadAccountMock.mockImplementation(async () => makeAccount({ multisig: true }));
      fetchMock = vi.fn(async (_url, opts) => ({
        ok: true,
        json: async () => ({ id: 'job-9', txHash: 'jobhash', txXdrCurrent: JSON.parse(opts.body).txXdr }),
      }));
      vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('legt einen Job mit unsignierter Claim-Transaktion, Schnell-Gebuehr und langer Gueltigkeit an', async () => {
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      fireEvent.click(within(itemById(1)).getByRole('button', { name: 'Als Multisig-Job vorbereiten' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const [url, opts] = fetchMock.mock.calls[0];
      expect(String(url)).toContain('multisig/jobs');
      const body = JSON.parse(opts.body);
      expect(body).toMatchObject({ network: 'testnet', accountId: ME.publicKey });
      // Buendel 2, Punkt 4: der Client schickt kein createdBy mehr (`local` sagte nichts aus)
      expect(body).not.toHaveProperty('createdBy');
      const tx = TransactionBuilder.fromXDR(body.txXdr, Networks.TESTNET);
      expect(tx.operations.map((o) => o.type)).toEqual(['claimClaimableBalance']);
      expect(tx.signatures).toHaveLength(0);
      expect(Number(tx.fee)).toBeGreaterThanOrEqual(1000);
      expect(Number(tx.timeBounds.maxTime) - Math.floor(Date.now() / 1000)).toBeGreaterThan(3600);
      await screen.findByText('Transaktion für Multisig vorbereitet');
      expect(screen.getByText('job-9')).toBeInTheDocument();
      expect(hoisted.submitMock).not.toHaveBeenCalled();
    });

    it('verweist bei zu wenig lokalem Gewicht auf den Job-Weg', async () => {
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      await claim(1);
      await screen.findByText(/Bereite stattdessen einen Multisig-Job vor/);
      expect(hoisted.submitMock).not.toHaveBeenCalled();
    });
  });

  it('sperrt Eintraege mit nicht freigegebener Trustline und nennt den Grund', async () => {
    const acct = makeAccount();
    acct.balances[1] = { ...acct.balances[1], is_authorized: false };
    hoisted.loadAccountMock.mockImplementation(async () => acct);
    renderPanel({ account: acct });
    await screen.findByText('Claimable Balances');
    expect(within(itemById(2)).getByRole('button', { name: 'Einlösen' })).toBeDisabled();
    expect(within(itemById(2)).getByText(/nicht freigegeben/)).toBeInTheDocument();
  });

  it('merkt Secrets erst nach erfolgreichem Einloesen', async () => {
    hoisted.submitMock.mockRejectedValueOnce(Object.assign(new Error('http 400'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed' } } } } }));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    await screen.findAllByText(/Einlösen fehlgeschlagen/);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('schliesst nach unklarem Ergebnis den Dialog und laedt neu statt erneut zu senden', async () => {
    hoisted.submitMock.mockRejectedValueOnce(new AmbiguousSubmitResultError('amb-hash', new Error('timeout')));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onClaimed = vi.fn();
    renderPanel({ onClaimed });
    await screen.findByText('Claimable Balances');
    await claim(1);
    await screen.findByText(/Ergebnis ist unklar.*amb-hash/);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(onClaimed).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});


// ---- Buendel 4c: Sendeschutz fuers Einloesen ----------------------------------------------------

const nowSec = () => Math.floor(Date.now() / 1000);
const guardEntry = (o = {}) => ({
  hash: 'a'.repeat(64), at: Date.now() - 5000, status: 'ambiguous', maxTime: nowSec() + 170, seq: '101', source: ME.publicKey,
  origin: 'payment', cause: { kind: 'network', status: null }, summary: { action: 'Etwas' }, ...o,
});
const claimButton = (n) => within(itemById(n)).getByRole('button', { name: 'Einlösen' });

describe('Sendeschutz (Buendel 4c): Claimable Balances einloesen', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('der Eintrag steht vor dem Submit im Speicher (unklar, Herkunft claimable), danach Erfolg', async () => {
    let during = null;
    hoisted.submitMock.mockImplementationOnce(async () => { during = readAccountEntry('TESTNET', ME.publicKey); return { hash: 'claimhash' }; });
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    expect(during).toMatchObject({ status: 'ambiguous', origin: 'claimable', source: ME.publicKey });
    expect(during.summary.action).toContain('10.0000000');
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'success', hash: during.hash });
  });

  it('unklarer Ausgang: Eintrag bleibt, Kasten sichtbar, alle Einloesen-Knoepfe gesperrt, kein Neuversuch', async () => {
    hoisted.submitMock.mockRejectedValueOnce(new AmbiguousSubmitResultError('amb-hash', new TypeError('Failed to fetch')));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await screen.findByText(/Ergebnis ist unklar.*amb-hash/);
    expect(await screen.findByTestId('send-ambiguous')).toBeInTheDocument();
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'ambiguous', origin: 'claimable' });
    expect(claimButton(1)).toBeDisabled();
    expect(claimButton(2)).toBeDisabled();
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it('offenes Ergebnis nach Neuladen: der Kasten ist sofort da und sperrt das Einloesen', async () => {
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'claimable' }));
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(screen.getByTestId('send-ambiguous')).toBeInTheDocument();
    expect(claimButton(1)).toBeDisabled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('Freigabe nur mit Horizon-Beleg: ohne Beleg gesperrt, mit gefundener Transaktion frei', async () => {
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'claimable' }));
    renderPanel();
    await screen.findByText('Claimable Balances');
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(hoisted.txLookupMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('send-ambiguous-check')).not.toBeDisabled());
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'ambiguous' });
    expect(claimButton(1)).toBeDisabled();

    hoisted.txLookupMock.mockImplementation(async (hash) => ({ hash, successful: true }));
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(screen.queryByTestId('send-ambiguous')).toBeNull());
    expect(screen.getByTestId('send-ambiguous-resolved').dataset.kind).toBe('applied');
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'success' });
    expect(claimButton(1)).not.toBeDisabled();
  });

  it('Sperre durch einen anderen Sendeweg (Zahlung senden) sperrt das Einloesen', async () => {
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment' }));
    renderPanel();
    await screen.findByText('Claimable Balances');
    expect(claimButton(1)).toBeDisabled();
  });

  it('Eintrag erscheint nach dem Oeffnen der Signatur-Abfrage (anderer Tab): nichts gesendet', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    fireEvent.click(claimButton(1));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment' }));
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: ME.secret } });
    const buttons = screen.getAllByRole('button', { name: /^(senden|submit)$/i });
    fireEvent.click(buttons[buttons.length - 1]);
    await screen.findByText(/Nicht gesendet: Von diesem Konto ist eine Transaktion mit unklarem Status offen/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(await screen.findByTestId('send-ambiguous')).toBeInTheDocument();
  });

  it('Doppelklick auf Senden: genau ein Submit', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    hoisted.submitMock.mockImplementation(async () => { await gate; return { hash: 'claimhash' }; });
    renderPanel();
    await screen.findByText('Claimable Balances');
    fireEvent.click(claimButton(1));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: ME.secret } });
    const buttons = screen.getAllByRole('button', { name: /^(senden|submit)$/i });
    const send = buttons[buttons.length - 1];
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    // Buendel 5 Teil A: Navigationswaechter waehrend des Einloesens
    expect(hasNavigationGuard()).toBe(true);
    release();
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    // Testfix: der Waechter endet im finally nach dem Ergebnis, unter Last erst nach dem naechsten Render.
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
    await new Promise((r) => setTimeout(r, 1500));
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('offener Pin mit passender Sequence: gesendet wird mit genau der gepinnten Sequence', async () => {
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment', status: 'notApplied', pin: true, seq: '101', maxTime: nowSec() - 300 }));
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(hoisted.submitMock.mock.calls[0][1].sequence).toBe('101');
  });

  describe('Job (Multisig-Konto) baut nur ohne Sperre und mit dem Pin', () => {
    let fetchMock;
    beforeEach(() => {
      hoisted.loadAccountMock.mockImplementation(async () => makeAccount({ multisig: true }));
      fetchMock = vi.fn(async (_url, opts) => ({ ok: true, json: async () => ({ id: 'job-9', txHash: 'jobhash', txXdrCurrent: JSON.parse(opts.body).txXdr }) }));
      vi.stubGlobal('fetch', fetchMock);
    });
    const jobButton = (n) => within(itemById(n)).getByRole('button', { name: 'Als Multisig-Job vorbereiten' });

    it('unklarer Eintrag: Job-Knopf gesperrt', async () => {
      writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'convert' }));
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      expect(jobButton(1)).toBeDisabled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('Eintrag erscheint nach dem Rendern (anderer Tab): kein Job, Hinweistext', async () => {
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment' }));
      fireEvent.click(jobButton(1));
      await screen.findByText(/Nicht erstellt: Von diesem Konto ist eine Transaktion mit unklarem Status offen/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('Pin, der nicht mehr passt: kein Job, Eintrag wieder unklar', async () => {
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment', status: 'notApplied', pin: true, seq: '999', maxTime: nowSec() - 300 }));
      fireEvent.click(jobButton(1));
      await screen.findByText(/Nicht erstellt: Die Sequence einer früheren, nicht ausgeführten Transaktion/);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
    });

    it('passender Pin: der Job nutzt genau die gepinnte Sequence', async () => {
      writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment', status: 'notApplied', pin: true, seq: '101', maxTime: nowSec() - 300 }));
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      fireEvent.click(jobButton(1));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const tx = TransactionBuilder.fromXDR(JSON.parse(fetchMock.mock.calls[0][1].body).txXdr, Networks.TESTNET);
      expect(tx.sequence).toBe('101');
    });
  });
});


// ---- Buendel 4c-Fix: Warten am Sende-Lock (M4), Pin, zwei Laeufe nacheinander -------------------

// Ein anderer Tab haelt den Sende-Lock des Netzes, bis release() aufgerufen wird.
async function holdSendLock(network = 'TESTNET') {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let held;
  const started = new Promise((resolve) => { held = resolve; });
  const done = withSendLock(network, async () => { held(); await gate; });
  await started;
  return async () => { release(); await done; };
}
const typeSecretAndSend = async () => {
  await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: ME.secret } });
  const buttons = screen.getAllByRole('button', { name: /^(senden|submit)$/i });
  fireEvent.click(buttons[buttons.length - 1]);
};

describe('Buendel 4c-Fix: Warten am Sende-Lock (M4)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('Einloesen wartet auf einen anderen Tab: Hinweis im Dialog; "Abbrechen" beendet das Warten, danach wird nie gesendet', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    const release = await holdSendLock();
    fireEvent.click(claimButton(1));
    await typeSecretAndSend();
    const waiting = await screen.findByTestId('send-lock-waiting');
    expect(waiting).toHaveTextContent(/Wartet auf einen anderen Sendevorgang/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();

    // Abbrechen im Secret-Key-Dialog
    const cancel = screen.getAllByRole('button', { name: 'Abbrechen' });
    fireEvent.click(cancel[cancel.length - 1]);
    await screen.findByText('Warten abgebrochen. Nicht gesendet.');
    expect(screen.queryByTestId('send-lock-waiting')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();

    // Der andere Tab ist fertig: Es wird nichts nachgeholt.
    await release();
    await new Promise((r) => setTimeout(r, 1500));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(hoisted.loadAccountMock).not.toHaveBeenCalled();
    expect(readAccountEntry('TESTNET', ME.publicKey)).toBeNull();
    // Das Konto ist nicht gesperrt: ein neuer Versuch ist moeglich.
    expect(claimButton(1)).not.toBeDisabled();
    fireEvent.click(claimButton(1));
    await typeSecretAndSend();
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('ohne Abbrechen wird nach dem Warten gesendet (der Hinweis verschwindet, sobald der Lock frei ist)', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    const release = await holdSendLock();
    fireEvent.click(claimButton(1));
    await typeSecretAndSend();
    await screen.findByTestId('send-lock-waiting');
    await release();
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    expect(screen.queryByTestId('send-lock-waiting')).toBeNull();
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  describe('Job (Multisig-Konto)', () => {
    let fetchMock;
    beforeEach(() => {
      hoisted.loadAccountMock.mockImplementation(async () => makeAccount({ multisig: true }));
      fetchMock = vi.fn(async (_url, opts) => ({ ok: true, json: async () => ({ id: 'job-7', txHash: 'h', txXdrCurrent: JSON.parse(opts.body).txXdr }) }));
      vi.stubGlobal('fetch', fetchMock);
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('wartet auf den Lock: Hinweis mit "Warten abbrechen"; nach dem Abbrechen entsteht nie ein Job', async () => {
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      const release = await holdSendLock();
      fireEvent.click(within(itemById(1)).getByRole('button', { name: 'Als Multisig-Job vorbereiten' }));
      const waiting = await screen.findByTestId('send-lock-waiting');
      expect(waiting).toHaveTextContent(/Wartet auf einen anderen Sendevorgang/);
      fireEvent.click(screen.getByTestId('send-lock-waiting-cancel'));
      await screen.findByText(/Warten abgebrochen\. Nicht erstellt\./);
      await release();
      await new Promise((r) => setTimeout(r, 1500));
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe('Buendel 4c-Fix: Zeitlimit fuers Laden im Lock', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('Horizon antwortet beim Laden nicht: nach dem Limit nichts gesendet, kein Eintrag, der Lock ist frei und ein neuer Versuch klappt', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    hoisted.loadAccountMock.mockImplementationOnce(() => new Promise(() => {}));
    await claim(1);
    await screen.findByText(/Nichts gesendet: Horizon hat beim Laden nicht rechtzeitig geantwortet/, undefined, { timeout: 3000 });
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readAccountEntry('TESTNET', ME.publicKey)).toBeNull();
    expect(claimButton(1)).not.toBeDisabled();
    await claim(1);
    await screen.findByText(/eingelöst\. Transaktion claimhash/);
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });
});

describe('Buendel 4c-Fix: Pin passt nicht mehr (direktes Einloesen) und zwei Laeufe nacheinander', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('Pin, der nicht mehr zur Konto-Sequence passt: nichts gesendet, fruehere Transaktion wieder unklar, Kasten sichtbar', async () => {
    // Konto-Sequence ist 100, der Pin gehoert zu 999 (nicht 101): verbraucht bzw. Konto darunter.
    writeAccountEntry('TESTNET', ME.publicKey, guardEntry({ origin: 'payment', status: 'notApplied', pin: true, seq: '999', maxTime: nowSec() - 300 }));
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await screen.findByText(/Nicht gesendet: Die Sequence einer früheren, nicht ausgeführten Transaktion/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
    expect(readAccountEntry('TESTNET', ME.publicKey).pin).toBeFalsy();
    expect(await screen.findByTestId('send-ambiguous')).toBeInTheDocument();
    expect(claimButton(1)).toBeDisabled();
  });

  it('Lauf 1 unklar -> Lauf 2 gesperrt -> Beleg -> Lauf 3 sendet: Zustand wirkt von Lauf zu Lauf, ohne Loeschen der skm_*-Schluessel', async () => {
    hoisted.submitMock.mockRejectedValueOnce(new AmbiguousSubmitResultError('amb-hash', new TypeError('Failed to fetch')));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPanel();
    await screen.findByText('Claimable Balances');

    // Lauf 1: unklar. Eintrag bleibt.
    await claim(1);
    await screen.findByText(/Ergebnis ist unklar.*amb-hash/);
    const first = readAccountEntry('TESTNET', ME.publicKey);
    expect(first).toMatchObject({ status: 'ambiguous', origin: 'claimable' });
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);

    // Lauf 2: gesperrt, es gibt nicht einmal einen Knopf zum Senden; direkt aufgerufen blockt guardedSubmit.
    expect(claimButton(1)).toBeDisabled();
    expect(claimButton(2)).toBeDisabled();
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
    expect(readAccountEntry('TESTNET', ME.publicKey)).toEqual(first);

    // Ohne Beleg von Horizon bleibt es gesperrt, mit Beleg wird frei.
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(hoisted.txLookupMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('send-ambiguous-check')).not.toBeDisabled());
    expect(claimButton(2)).toBeDisabled();
    hoisted.txLookupMock.mockImplementation(async (hash) => ({ hash, successful: true }));
    fireEvent.click(screen.getByTestId('send-ambiguous-check'));
    await waitFor(() => expect(screen.queryByTestId('send-ambiguous')).toBeNull());
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'success', hash: first.hash });

    // Lauf 3: sendet genau einmal, der Eintrag gehoert jetzt zur neuen Transaktion.
    let during = null;
    hoisted.submitMock.mockImplementationOnce(async () => { during = readAccountEntry('TESTNET', ME.publicKey); return { hash: 'second' }; });
    expect(claimButton(2)).not.toBeDisabled();
    await claim(2);
    await screen.findByText(/eingelöst\. Transaktion second/);
    expect(hoisted.submitMock).toHaveBeenCalledTimes(2);
    expect(during).toMatchObject({ status: 'ambiguous', origin: 'claimable' });
    expect(during.hash).not.toBe(first.hash);
    expect(readAccountEntry('TESTNET', ME.publicKey)).toMatchObject({ status: 'success', hash: during.hash });
    errSpy.mockRestore();
  });
});



// Der Sendeschutz speichert einen unklaren Ausgang pro Konto: kein Zustand zwischen den Tests.
beforeEach(() => {
  Object.keys(window.localStorage).filter((k) => k.startsWith('skm_')).forEach((k) => window.localStorage.removeItem(k));
  resetAccountSendGuardMemory();
});

// Review AB-5/AB-6/AB-9: ausgehaengt nichts merken, kein Job; Waechter im Job-Weg
describe('ClaimableBalancesPanel: Aushaengen mitten im Ablauf', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('Einloesen: ausgehaengt waehrend des Sendens wird nichts gemerkt', async () => {
    let finish;
    hoisted.submitMock.mockImplementation(() => new Promise((r) => { finish = r; }));
    const view = renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    view.unmount();
    finish({ hash: 'claimhash' });
    await new Promise((r) => setTimeout(r, 30));
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('Einloesen Gegenprobe: Panel bleibt stehen, dann wird gemerkt', async () => {
    renderPanel();
    await screen.findByText('Claimable Balances');
    await claim(1);
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
  });

  describe('Job', () => {
    beforeEach(() => {
      hoisted.loadAccountMock.mockImplementation(async () => makeAccount({ multisig: true }));
    });

    it('Waechter waehrend des Anlegens, danach frei', async () => {
      let finish;
      const fetchMock = vi.fn(() => new Promise((r) => { finish = r; }));
      vi.stubGlobal('fetch', fetchMock);
      renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      fireEvent.click(within(itemById(1)).getByRole('button', { name: 'Als Multisig-Job vorbereiten' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(hasNavigationGuard()).toBe(true);
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      finish({ ok: true, json: async () => ({ id: 'job-9', txHash: 'jobhash', txXdrCurrent: body.txXdr }) });
      await screen.findByText('Transaktion für Multisig vorbereitet');
      // Testfix: der Waechter endet im finally nach dem Ergebnis, unter Last erst nach dem naechsten Render.
      await waitFor(() => expect(hasNavigationGuard()).toBe(false));
    });

    it('ausgehaengt waehrend des Bauens: kein Job angelegt', async () => {
      const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-9' }) }));
      vi.stubGlobal('fetch', fetchMock);
      const view = renderPanel({ account: makeAccount({ multisig: true }) });
      await screen.findByText('Claimable Balances');
      const held = [];
      hoisted.loadAccountMock.mockImplementation(() => new Promise((r) => { held.push(() => r(makeAccount({ multisig: true }))); }));
      fireEvent.click(within(itemById(1)).getByRole('button', { name: 'Als Multisig-Job vorbereiten' }));
      await waitFor(() => expect(held.length).toBeGreaterThan(0));
      view.unmount();
      held.splice(0).forEach((fn) => fn());
      await new Promise((r) => setTimeout(r, 30));
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
