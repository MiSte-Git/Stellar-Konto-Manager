import React from 'react';
import { Buffer } from 'buffer';
import { act, cleanup, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, AccountRequiresMemoError, Keypair, MuxedAccount, Networks, Operation, TransactionBuilder, NotFoundError } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import SendPaymentPage from '../SendPaymentPage.jsx';
import { clearSentPaymentsForTests, clearSendPaymentDraft, readSendPaymentDraft } from '../../utils/sendPaymentDraft.js';
import { SESSION_LOCKED_EVENT, clearAllSessionSecrets, hasSessionSecrets } from '../../utils/sessionSecrets.js';
import { hasNavigationGuard } from '../../utils/navigationGuard.js';

// Covers three fixes to the federation-memo-autofill flow (fix 1):
// - K1: a recipient change must not leave a stale auto-filled memo behind, and must
//   never clobber a memo the user has taken manual control of.
// - G1: a same-tick (or later) user keystroke must survive a slow-returning federation
//   lookup - the autofill uses a functional memoVal update specifically for this.
// - M1+M2: sending must be gated behind a confirmation dialog when the current memo
//   doesn't match what the federation server expects, resolved fresh at send time.

// Review SGB-7: Beide Server antworten beim Merge mit dem ganzen Job (ID und Hash). Die Testantwort ergaenzt beides aus
// dem zuvor angelegten Job, damit die gepruefte Annahme greift.
const hashOfXdr = (xdr, network = 'public') => Buffer.from(TransactionBuilder.fromXDR(xdr, network === 'testnet' ? Networks.TESTNET : Networks.PUBLIC).hash()).toString('hex');
const mergedJobFields = (url, created) => {
  const id = (String(url).match(/jobs\/([^/]+)\/merge-signed-xdr/) || [])[1] || '';
  const index = Number(id.replace(/^job-/, '')) - 1;
  const body = created[index] || created[created.length - 1];
  return body ? { id, txHash: hashOfXdr(body.txXdr, body.network) } : { id };
};
// Review SGC-8, SGC-9: Beide Server antworten bei der Anlage mit dem ganzen Job (Status, Hash, gueltiges Token).
// Serverform: Node 43 Zeichen base64url (Review SGD-19). Review SGF-14: kanonische Kodierung von 32 Testbytes (Node
// base64url ohne Padding, Buffer.alloc(32, 9)); PHP-Form 64 Hex-Zeichen (bin2hex von 32 Bytes).
const TEST_JOB_TOKEN_NODE = 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk';
const TEST_JOB_TOKEN_PHP = '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b';
let TEST_JOB_TOKEN = TEST_JOB_TOKEN_NODE;
// Review SGE-18: Erfolg traegt den Hash des Jobs (beide Server melden ihn gleich). Platzhalter in Merge-Antworten.
const JOB_TX_HASH = '__job_tx_hash__';
const withJobHash = (body) => (body?.submittedResult?.hash === JOB_TX_HASH
  ? { ...body, submittedResult: { ...body.submittedResult, hash: body.txHash } }
  : body);
const createdJobFields = (init = {}) => {
  let body = null;
  try { body = JSON.parse(init.body); } catch { body = null; }
  return {
    status: 'pending_signatures',
    accessToken: TEST_JOB_TOKEN,
    ...(body?.txXdr ? { txHash: hashOfXdr(body.txXdr, body.network) } : {}),
  };
};

const SENDER = {
  secret: 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y',
  publicKey: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
};
const COSIGNER = Keypair.random();
// Echtes 2-von-2-Multisig: kein einzelner Signer erreicht die Payment-Schwelle (med 2),
// nur dann bietet die Seite den Multisig-Ablauf (Job/lokal/XDR) an.
function makeTwoOfTwo(acct) {
  acct.thresholds = { low_threshold: 0, med_threshold: 2, high_threshold: 2 };
  acct.signers = [
    { key: acct.account_id, weight: 1, type: 'ed25519_public_key' },
    { key: COSIGNER.publicKey(), weight: 1, type: 'ed25519_public_key' },
  ];
  return acct;
}
const DEST_PK = Keypair.random().publicKey();
// Review SGE-18: gueltiges, aber fremdes XDR (andere Transaktion), das eine Antwort nie einschleusen darf.
const FOREIGN_XDR = () => new TransactionBuilder(new Account(Keypair.random().publicKey(), '999'), { fee: '100', networkPassphrase: Networks.PUBLIC })
  .addOperation(Operation.bumpSequence({ bumpTo: '1000' }))
  .setTimeout(600)
  .build()
  .toXDR();
// Review SGE-15: Antwort der Anlage, deren Inhalt sich nicht als JSON lesen laesst (204 ohne Inhalt, kaputtes JSON).
const BAD_JSON = Symbol('bad-json');
const ISSUER_PK = Keypair.random().publicKey();
const ASSET_CODE = 'FOO';
const ASSET_KEY = `${ASSET_CODE}:${ISSUER_PK}`;
const FED_WITH_MEMO = 'friend*example.com';
const FED_NO_MEMO = 'nomemo*example.com';
const FED_UNMAPPABLE = 'weird*example.com';
// A real muxed address (base G-account DEST_PK, id 42) - Operation.payment() builds a real
// XDR operation from this string, so it must decode successfully, not just look M...-shaped.
const MUXED_DEST = new MuxedAccount(new Account(DEST_PK, '0'), '42').accountId();
const MUXED_ID = '42';

// Mutable boxes so individual tests can steer the mocked lookups without re-declaring
// the whole vi.mock factory (hoisted above this file's other declarations by Vitest).
// Review SGF-14: Der Ergebnisdialog zeigt das XDR eines Jobs nicht an. Die Huelle merkt sich die Props (behaltenes XDR)
// und rendert den echten Dialog unveraendert.
vi.mock('../../components/multisig/MultisigResultDialog.jsx', async (importOriginal) => {
  const actual = await importOriginal();
  const { createElement } = await import('react');
  return { ...actual, default: (props) => { hoisted.resultDialogProps = props; return createElement(actual.default, props); } };
});

const hoisted = vi.hoisted(() => ({
  resultDialogProps: null,
  loadAccountMock: vi.fn(),
  resolveOrValidateAccountMock: vi.fn(),
  reverseFederationLookupMock: vi.fn(),
  getSessionSecretMock: vi.fn(),
  submitTransactionSafelyMock: vi.fn(),
  serverNetworkMock: vi.fn(),
  feeStatsHook: { fn: null },
  reserveStroops: { value: 5000000 },
  rememberImpl: { fn: null },
}));

vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const sdk = await import('@stellar/stellar-sdk');
  const fakeServer = () => ({
    loadAccount: hoisted.loadAccountMock,
    // Echte Pruefung des SDK (Ziel jeder payment-Operation), gegen die gemockten Konten.
    checkMemoRequired: (tx) => sdk.Horizon.Server.prototype.checkMemoRequired.call({ loadAccount: hoisted.loadAccountMock }, tx),
    feeStats: vi.fn(async () => { hoisted.feeStatsHook.fn?.(); return { fee_charged: { mode: '100' } }; }),
    offers: () => ({ forAccount: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) }),
    ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [{ base_reserve_in_stroops: hoisted.reserveStroops.value }] }) }) }) }),
  });
  return {
    ...(await importOriginal()),
    getHorizonServer: fakeServer,
    // Merkt, fuer welches Netz die Seite ihren Server erzeugt (N2).
    getHorizonServerForNetwork: (network) => { hoisted.serverNetworkMock(network); return fakeServer(); },
    resolveOrValidateAccount: hoisted.resolveOrValidateAccountMock,
    reverseFederationLookup: hoisted.reverseFederationLookupMock,
  };
});

vi.mock('../../utils/sessionSecrets.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    getSessionSecret: hoisted.getSessionSecretMock,
    // Standard: echtes Verhalten; einzelne Tests koennen es verzoegern (N4).
    rememberSessionSecrets: (...args) => (hoisted.rememberImpl.fn ? hoisted.rememberImpl.fn(...args) : orig.rememberSessionSecrets(...args)),
  };
});

vi.mock('../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: hoisted.submitTransactionSafelyMock,
}));

// Builds a real stellar-sdk Account (so TransactionBuilder can use it) plus the
// Horizon fields the page reads (signers/thresholds/balances/...). extraBalances lets
// trustline tests add a credit_alphanum4 line; flags lets them set the issuer's
// AUTH_REQUIRED bit.
function makeFundedAccount(publicKey, { sequence = '100', extraBalances = [], flags = {} } = {}) {
  const account = new Account(publicKey, sequence);
  return Object.assign(account, {
    account_id: publicKey,
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    signers: [{ key: publicKey, weight: 1, type: 'ed25519_public_key' }],
    balances: [{ asset_type: 'native', balance: '10000.0000000' }, ...extraBalances],
    flags,
    // Horizon liefert data_attr immer (das SDK liest es in checkMemoRequired ohne Pruefung).
    data_attr: {},
    subentry_count: 1,
  });
}

function renderPage() {
  return render(
    <I18nextProvider i18n={i18n}>
      <SendPaymentPage publicKey={SENDER.publicKey} />
    </I18nextProvider>
  );
}

// The page renders <label>Text</label> immediately followed by the actual input/select
// (wrapped in a HistoryInput/plain element) - querying via the label's parent avoids
// depending on internal component structure or needing testids.
function inputAfterLabel(labelText) {
  const label = screen.getByText(labelText, { selector: 'label' });
  return label.parentElement.querySelector('input');
}
function selectAfterLabel(labelText) {
  const label = screen.getByText(labelText, { selector: 'label' });
  return label.parentElement.querySelector('select');
}

const destInput = () => screen.getByPlaceholderText('G... oder user*domain');
const memoInput = () => inputAfterLabel('Memo');
const memoTypeSelect = () => selectAfterLabel('Memo Typ');
const amountInput = () => inputAfterLabel('Betrag');
const assetSelect = () => selectAfterLabel('Asset');
const FEDERATION_HINT_TEXT = 'Memo vom Federation-Server übernommen – kann bei Bedarf angepasst werden.';

// The sender always carries a FOO trustline so the asset <select> lists it as an option -
// harmless for the XLM-only K1/G1/M1+M2 tests above, needed for the trustline tests below.
const SENDER_FOO_BALANCE = { asset_type: 'credit_alphanum4', asset_code: ASSET_CODE, asset_issuer: ISSUER_PK, balance: '500.0000000', limit: '1000.0000000', is_authorized: true };

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.rememberImpl.fn = null;
  hoisted.feeStatsHook.fn = null;
  hoisted.reserveStroops.value = 5000000;
  window.localStorage.clear();
  // Gemerkte Secret Keys liegen im sessionStorage und ueberlebten sonst den Test, der sie gemerkt hat (Vorbelegung im
  // naechsten Test, moegliche Ursache fuer Wackler je nach Reihenfolge).
  clearAllSessionSecrets();
  clearSendPaymentDraft();
  clearSentPaymentsForTests();
  hoisted.loadAccountMock.mockImplementation(async (pk) => (
    pk === SENDER.publicKey
      ? makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] })
      : makeFundedAccount(pk)
  ));
  hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
    if (input === FED_WITH_MEMO) {
      return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '999', memoType: 'id' };
    }
    if (input === FED_UNMAPPABLE) {
      return { accountId: DEST_PK, muxedAddress: null, address: input, memo: 'x', memoType: 'unknown' };
    }
    if (input === FED_NO_MEMO) {
      return { accountId: DEST_PK, muxedAddress: null, address: input };
    }
    return { accountId: input, muxedAddress: null, address: input };
  });
  hoisted.reverseFederationLookupMock.mockResolvedValue(null);
  hoisted.getSessionSecretMock.mockResolvedValue(SENDER.secret);
  hoisted.submitTransactionSafelyMock.mockResolvedValue({ hash: 'deadbeefcafe' });
});

// F-4 (Review Fable): Ein ins Memo- oder Empfaengerfeld eingefuegter Secret Key landet weder in der
// gespeicherten Historie noch in der Vorschlagsliste (pushHistory legt den Wert vorher in den State).
describe('Eingabe-Historie ohne Secret Key (F-4)', () => {
  const SECRET = Keypair.random().secret();
  const suggestionTexts = () => Array.from(document.querySelectorAll('div.absolute button')).map((b) => b.textContent);

  it('Memo: Secret Key wird beim Verlassen nicht gespeichert und nicht vorgeschlagen, ein normales Memo schon', async () => {
    window.localStorage.removeItem('stm.hist.memos');
    renderPage();
    fireEvent.change(memoInput(), { target: { value: 'Miete Mai' } });
    fireEvent.blur(memoInput());
    fireEvent.change(memoInput(), { target: { value: SECRET.match(/.{1,4}/g).join(' ') } });
    fireEvent.blur(memoInput());
    expect(JSON.parse(window.localStorage.getItem('stm.hist.memos') || '[]')).toEqual(['Miete Mai']);
    fireEvent.change(memoInput(), { target: { value: '' } });
    fireEvent.focus(memoInput());
    await waitFor(() => expect(suggestionTexts()).toContain('Miete Mai'));
    expect(suggestionTexts().some((t) => t.replace(/\s/g, '').includes(SECRET.slice(0, 20)))).toBe(false);
  });

  it('Empfaenger: Secret Key wird beim Verlassen nicht gespeichert', async () => {
    window.localStorage.removeItem('stm.hist.recipients');
    renderPage();
    fireEvent.change(destInput(), { target: { value: SECRET } });
    fireEvent.blur(destInput());
    expect(window.localStorage.getItem('stm.hist.recipients') || '[]').not.toContain(SECRET);
  });
});

describe('Betragsfeld mit Tausendertrennern (27.11.)', () => {
  it('zeigt Trenner, speichert roh, Verlauf zeigt formatiert; mehrdeutiges Einfuegen aendert nichts', async () => {
    const AMOUNT_HISTORY_KEY = 'stm.hist.amounts';
    window.localStorage.removeItem(AMOUNT_HISTORY_KEY);
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '12.345,5' } });
    expect(amountInput().value).toBe('12.345,5');
    fireEvent.blur(amountInput());
    expect(JSON.parse(window.localStorage.getItem(AMOUNT_HISTORY_KEY) || '[]')).toEqual(['12345.5']);
    fireEvent.change(amountInput(), { target: { value: '1.000' } });
    expect(amountInput().value).toBe('12.345,5');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('Nicht eindeutig');
    fireEvent.change(amountInput(), { target: { value: '' } });
    fireEvent.focus(amountInput());
    await waitFor(() => expect(Array.from(document.querySelectorAll('div.absolute button')).map((b) => b.textContent)).toContain('12.345,5'));
  });
});

describe('Gesendeter Betrag wird nie nach Nachkommastellen-Einstellung gerundet (Review AI-5)', () => {
  afterEach(() => window.localStorage.removeItem('stm.decimalsMode'));

  async function openReview(value) {
    renderPage();
    fireEvent.change(amountInput(), { target: { value } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    return screen.findByTestId('send-review-dialog');
  }

  it('Einstellung 2 Stellen: Pruefdialog zeigt den vollen Betrag', async () => {
    window.localStorage.setItem('stm.decimalsMode', '2');
    const dialog = await openReview('1,2345678');
    expect(dialog.textContent).toMatch(/1,2345678/);
    expect(dialog.textContent).not.toMatch(/1,23 XLM/);
  });

  it('Erfolgsansicht zeigt den gesendeten Betrag mit Tausendertrennern, nicht roh (Sichtpruefung 27.11.)', async () => {
    hoisted.submitTransactionSafelyMock.mockResolvedValueOnce({ hash: 'abc123' });
    await openReview('1234,5');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(screen.getByTestId('send-success-network')).toBeInTheDocument());
    expect(document.body.textContent).toMatch(/1\.234,5 XLM/);
    expect(document.body.textContent).not.toMatch(/1234\.5 XLM/);
  });

  it('Gegenprobe: Reserve-Anzeige folgt weiter der Einstellung', async () => {
    window.localStorage.setItem('stm.decimalsMode', '2');
    renderPage();
    await waitFor(() => expect(document.body.textContent).toMatch(/1,50 XLM sind vom Stellar Netzwerk reserviert/));
  });
});

describe('Reserve-Hinweis (Buendel 2)', () => {
  it('Schliessen-X ist beschriftet und schliesst den Hinweis', async () => {
    renderPage();
    const open = await screen.findByRole('button', { name: i18n.t('common:payment.send.reserved') });
    fireEvent.click(open);
    const close = screen.getByTestId('reserve-info-close');
    expect(close).toHaveAccessibleName('Schließen');
    expect(close).toHaveAttribute('type', 'button');
    fireEvent.click(close);
    expect(screen.queryByTestId('reserve-info-close')).toBeNull();
  });
  it('XLM-Saldo des Empfaengers mit Tausendertrennern statt roh', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await waitFor(() => expect(document.body.textContent).toMatch(/XLM:\s*10\.000(?!\.0000000)/));
    expect(document.body.textContent).not.toMatch(/10000\.0000000/);
  });
});

describe('federation memo autofill on recipient change (K1)', () => {
  it('autofills the memo from a federation lookup when the field is empty', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe('999'));
    // memoType/the hint are synced by a follow-up effect once memoVal itself has
    // committed, so they can land a render after the value already updated.
    await waitFor(() => expect(memoTypeSelect().value).toBe('id'));
    await waitFor(() => expect(screen.getByText(FEDERATION_HINT_TEXT)).toBeInTheDocument());
  });

  it('clears a previously auto-filled memo when the new destination has none', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe('999'));

    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe(''));
    // federationMemoApplied is synced by a follow-up effect once memoVal itself has
    // committed, so its removal can land a render after the value already cleared.
    await waitFor(() => expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument());
  });

  it('does not overwrite a manually edited memo when the recipient changes', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe('999'));

    fireEvent.change(memoInput(), { target: { value: 'my own note' } });
    expect(memoInput().value).toBe('my own note');

    // A different federation address resolves with its own memo, but the field is now
    // user-controlled and must be left alone.
    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    await waitFor(() => expect(hoisted.resolveOrValidateAccountMock).toHaveBeenCalledWith(FED_NO_MEMO));
    expect(memoInput().value).toBe('my own note');
    expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument();
  });

  // Renders the page next to a probe that commits together with the autofill. The probe's layout
  // effect runs inside that commit, so onCommit acts while the page's passive sync effect is
  // guaranteed to be pending. Returns once everything has settled.
  async function runDuringAutofillCommit(onCommit) {
    let resolveLookup;
    hoisted.resolveOrValidateAccountMock.mockImplementation((input) => {
      if (input === FED_WITH_MEMO) {
        return new Promise((resolve) => { resolveLookup = resolve; });
      }
      return Promise.resolve({ accountId: input, muxedAddress: null, address: input });
    });

    let commitWithAutofill;
    function AutofillCommitProbe() {
      const [armed, setArmed] = React.useState(false);
      commitWithAutofill = () => setArmed(true);
      React.useLayoutEffect(() => {
        if (armed) onCommit();
      }, [armed]);
      return null;
    }

    render(
      <I18nextProvider i18n={i18n}>
        <SendPaymentPage publicKey={SENDER.publicKey} />
        <AutofillCommitProbe />
      </I18nextProvider>
    );
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(resolveLookup).toBeDefined());

    // Inside act React only queues its work, so both updates end up in one commit.
    await act(async () => {
      resolveLookup({ accountId: DEST_PK, muxedAddress: null, address: FED_WITH_MEMO, memo: '999', memoType: 'id' });
      await new Promise((r) => setTimeout(r, 0));
      commitWithAutofill();
    });
  }

  it('keeps a manual memo typed after the autofill committed but before its sync effect ran', async () => {
    let memoWhenTyped = null;
    await runDuringAutofillCommit(() => {
      memoWhenTyped = memoInput().value;
      fireEvent.change(memoInput(), { target: { value: 'typed-before-sync' } });
    });

    expect(memoWhenTyped).toBe('999');
    expect(memoInput().value).toBe('typed-before-sync');
    expect(memoTypeSelect().value).toBe('text');
    expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument();
  });

  it('keeps a manual memo type picked after the autofill committed but before its sync effect ran', async () => {
    let memoWhenPicked = null;
    await runDuringAutofillCommit(() => {
      memoWhenPicked = memoInput().value;
      fireEvent.change(memoTypeSelect(), { target: { value: 'hash' } });
    });

    expect(memoWhenPicked).toBe('999');
    expect(memoTypeSelect().value).toBe('hash');
    expect(memoInput().value).toBe('999');
    expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument();
  });

  it('leaves a manually picked memo type and the memo alone on a later lookup', async () => {
    const FED_OTHER_MEMO = 'other*example.com';
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === FED_WITH_MEMO) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '999', memoType: 'id' };
      if (input === FED_OTHER_MEMO) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '777', memoType: 'id' };
      return { accountId: DEST_PK, muxedAddress: null, address: input };
    });
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    expect(await screen.findByText(FEDERATION_HINT_TEXT)).toBeInTheDocument();
    expect(memoTypeSelect().value).toBe('id');

    fireEvent.change(memoTypeSelect(), { target: { value: 'text' } });
    expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument();

    for (const dest of [FED_OTHER_MEMO, FED_NO_MEMO]) {
      fireEvent.change(destInput(), { target: { value: dest } });
      await waitFor(() => expect(hoisted.resolveOrValidateAccountMock).toHaveBeenCalledWith(dest));
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(memoTypeSelect().value).toBe('text');
      expect(memoInput().value).toBe('999');
      expect(screen.queryByText(FEDERATION_HINT_TEXT)).not.toBeInTheDocument();
    }
  });
});

describe('same-tick keystroke survives a slow federation lookup (G1)', () => {
  it('keeps a memo typed while the lookup is still pending', async () => {
    let resolveLookup;
    hoisted.resolveOrValidateAccountMock.mockImplementation((input) => {
      if (input === FED_WITH_MEMO) {
        return new Promise((resolve) => { resolveLookup = resolve; });
      }
      return Promise.resolve({ accountId: input, muxedAddress: null, address: input });
    });

    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    // Lookup is still pending here - the user types their own memo before it returns.
    fireEvent.change(memoInput(), { target: { value: 'typed-before-lookup' } });

    // The lookup starts after the typing pause (debounce), then returns.
    await waitFor(() => expect(hoisted.resolveOrValidateAccountMock).toHaveBeenCalled());
    resolveLookup({ accountId: DEST_PK, muxedAddress: null, address: FED_WITH_MEMO, memo: '999', memoType: 'id' });

    // Give the resolved promise's continuation a chance to run and (incorrectly, if the
    // bug were present) overwrite the field.
    await new Promise((r) => setTimeout(r, 0));
    expect(memoInput().value).toBe('typed-before-lookup');
  });
});

describe('federation memo mismatch confirmation before sending (M1+M2)', () => {
  async function fillFormWithMismatch() {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe('999'));
    // Deliberately diverge from the federation-expected memo.
    // Stays numeric so memoType 'id' (left over from the autofill) is still valid -
    // buildMemoObject would otherwise reject the memo before the mismatch check ever runs.
    fireEvent.change(memoInput(), { target: { value: '111' } });
    expect(memoInput().value).toBe('111');

    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    // Review dialog appears (cached secret -> straight past the SecretKeyModal).
    await screen.findByText('Transaktion bestätigen');
    // Eigener Text seit Review DC-5 (vorher "Bist du sicher?" aus common:option.confirm.action.text).
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
  }

  it('blocks the send and shows the mismatch dialog instead of submitting', async () => {
    await fillFormWithMismatch();
    await screen.findByText('Federation-Memo prüfen');
    expect(screen.getByText(/erwartet das Memo "Memo ID: 999"/)).toBeInTheDocument();
    expect(screen.getByText(/dein aktuelles Memo ist "Memo ID: 111"/)).toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('"Send anyway" resumes the original send despite the mismatch', async () => {
    await fillFormWithMismatch();
    await screen.findByText('Federation-Memo prüfen');
    fireEvent.click(screen.getByRole('button', { name: 'Trotzdem senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Federation-Memo prüfen')).not.toBeInTheDocument();
  });

  it('"Apply federation memo" fixes the field without auto-resubmitting', async () => {
    await fillFormWithMismatch();
    await screen.findByText('Federation-Memo prüfen');
    fireEvent.click(screen.getByRole('button', { name: 'Federation-Memo übernehmen' }));

    expect(screen.queryByText('Federation-Memo prüfen')).not.toBeInTheDocument();
    expect(memoInput().value).toBe('999');
    // Applying the fix must not silently resend with the just-changed state.
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    // Review DC-1: Auch der Pruefdialog mit dem alten Memo ist zu (Regel 3: Signer sehen, was sie signieren).
    expect(screen.queryByText('Transaktion bestätigen')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Jetzt senden' })).toBeNull();

    // Neues Senden mit neuer Pruefansicht: sie zeigt das uebernommene Memo, die Pruefung passt, gesendet wird.
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    expect(screen.getByTestId('send-review-dialog').textContent).toContain('999');
    expect(screen.getByTestId('send-review-dialog').textContent).not.toContain('111');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('B2a: Memo-Dialog mit Fokus auf Abbrechen; Escape schliesst nur ihn, ohne zu senden', async () => {
    await fillFormWithMismatch();
    await screen.findByText('Federation-Memo prüfen');
    const memoDialog = screen.getByTestId('send-memo-mismatch-dialog');
    // DialogShell setzt den Anfangsfokus im useEffect nach dem Rendern: unter Last erst nach findByText (Backlog, Regel).
    await waitFor(() => expect(memoDialog.contains(document.activeElement)).toBe(true));
    expect(document.activeElement.textContent).toBe('Abbrechen');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('send-memo-mismatch-dialog')).toBeNull();
    // Gegenprobe: der Pruefdialog darunter bleibt offen, nichts gesendet.
    expect(screen.getByTestId('send-review-dialog')).toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('offers only "Send anyway" when the federation memo could not be mapped automatically', async () => {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: FED_UNMAPPABLE } });
    await waitFor(() => expect(hoisted.resolveOrValidateAccountMock).toHaveBeenCalledWith(FED_UNMAPPABLE));
    // Unmappable memo types never autofill - field stays at its default.

    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));

    await screen.findByText('Federation-Memo prüfen');
    expect(screen.getByText(/nicht automatisch übernommen werden konnte/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Federation-Memo übernehmen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trotzdem senden' })).toBeInTheDocument();
  });
});

describe('recipient trustline preflight before sending (a5)', () => {
  const authorizedFooBalance = {
    asset_type: 'credit_alphanum4',
    asset_code: ASSET_CODE,
    asset_issuer: ISSUER_PK,
    balance: '0.0000000',
    limit: '1000.0000000',
    is_authorized: true,
  };
  const unauthorizedFooBalance = { ...authorizedFooBalance, is_authorized: false };

  async function selectAsset() {
    await waitFor(() => {
      const values = Array.from(assetSelect().options).map((o) => o.value);
      expect(values).toContain(ASSET_KEY);
    });
    fireEvent.change(assetSelect(), { target: { value: ASSET_KEY } });
  }

  async function fillAndConfirm({ withAsset = true, dest = DEST_PK } = {}) {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    if (withAsset) await selectAsset();
    fireEvent.change(destInput(), { target: { value: dest } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
  }

  it('blocks sending when the recipient has no trustline for the asset', async () => {
    await fillAndConfirm();
    await screen.findByText(/hat noch keine Trustline für FOO/);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('blocks sending when the trustline exists but the issuer has not authorized it', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [unauthorizedFooBalance] });
      if (pk === ISSUER_PK) return makeFundedAccount(pk, { flags: { auth_required: true } });
      return makeFundedAccount(pk);
    });
    await fillAndConfirm();
    await screen.findByText(/diese ist aber vom Emittenten noch nicht autorisiert/);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('lets an authorized trustline through', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [authorizedFooBalance] });
      return makeFundedAccount(pk);
    });
    await fillAndConfirm();
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('skips the check entirely for native XLM', async () => {
    await fillAndConfirm({ withAsset: false });
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('does not block on a not-yet-activated destination - the existing activation path handles it instead', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) {
        throw new NotFoundError('Not Found', { status: 404 });
      }
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await selectAsset();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    // The pre-existing non-XLM/unfunded-destination guard lives in runPreflight, which
    // already blocks before the review dialog even opens - so this new check never even
    // gets a chance to run for this destination, exactly as intended ("no new block").
    await screen.findByText('Zielkonto ist nicht aktiv. Bitte zuerst XLM zur Aktivierung senden oder Asset auf XLM wechseln.');
    expect(screen.queryByText('Transaktion bestätigen')).not.toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('does not hard-block when the check itself fails (Horizon unreachable)', async () => {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await selectAsset();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    // Review dialog opens normally - runPreflight's own destExists check for DEST_PK
    // succeeded here, using the still-default (always-funded) mock from beforeEach.
    await screen.findByText('Transaktion bestätigen');

    // Now arm a mock that fails exactly once for DEST_PK - the single loadAccount call
    // checkRecipientTrustlineStatus makes when "Bestätigen" is clicked below. Any later
    // DEST_PK call (buildPaymentTx's own destExists check) succeeds again, simulating a
    // transient Horizon hiccup rather than a genuinely missing/unauthorized trustline.
    let armedCalls = 0;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) {
        armedCalls += 1;
        if (armedCalls === 1) throw new Error('Network Error'); // no .response -> not a 404
        return makeFundedAccount(pk, { extraBalances: [authorizedFooBalance] });
      }
      return makeFundedAccount(pk);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('does not block a payment to the asset issuer itself (redemption/burn) (K1)', async () => {
    // The issuer holds no trustline on its own asset (protocol-valid) - the default mock
    // for ISSUER_PK below reflects that (no FOO balance), same as the no_trustline case
    // would otherwise trigger if the issuer weren't special-cased.
    await fillAndConfirm({ dest: ISSUER_PK });
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('blocks on an unauthorized trustline even when the issuer currently has no AUTH_REQUIRED flag (M2)', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [unauthorizedFooBalance] });
      // Issuer explicitly does NOT have AUTH_REQUIRED set. stellar-core still rejects the
      // payment based on the trustline's own is_authorized flag - gating on the issuer's
      // current flag (as the pre-M2 implementation did) would have wrongly let this through.
      return makeFundedAccount(pk, { flags: { auth_required: false } });
    });
    await fillAndConfirm();
    await screen.findByText(/diese ist aber vom Emittenten noch nicht autorisiert/);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('resets the review dialog\'s busy state after a hard block (G2)', async () => {
    await fillAndConfirm(); // default DEST_PK has no FOO trustline -> no_trustline block
    await screen.findByText(/hat noch keine Trustline für FOO/);
    // If reviewProcessing stayed stuck at true, the button would still read "Verarbeite..."
    // (and every button in the dialog, including Cancel, would stay disabled) - this query
    // only succeeds if the busy state was actually released.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Jetzt senden' })).not.toBeDisabled());
  });
});

describe('pre-submit checks also cover the collect-locally multisig path (M1)', () => {
  const unauthorizedFooBalance = {
    asset_type: 'credit_alphanum4',
    asset_code: ASSET_CODE,
    asset_issuer: ISSUER_PK,
    balance: '0.0000000',
    limit: '1000.0000000',
    is_authorized: false,
  };

  async function selectAsset() {
    await waitFor(() => {
      const values = Array.from(assetSelect().options).map((o) => o.value);
      expect(values).toContain(ASSET_KEY);
    });
    fireEvent.change(assetSelect(), { target: { value: ASSET_KEY } });
  }

  // Drives the account into the "collect all signatures locally" branch: pick the "local"
  // option in the multisig confirm modal, submit the secret key modal that follows, and stop
  // once the review dialog opens - this branch no longer submits directly (G-collectlocal-1),
  // it now goes through the exact same review step as the single-sig path. The account is a
  // real 2-of-2 (makeTwoOfTwo), so both secrets are entered locally.
  async function driveToCollectLocallyReview() {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await selectAsset();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });

    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Alle Signaturen lokal eingeben');
    fireEvent.click(screen.getByRole('radio', { name: /Alle Signaturen lokal eingeben/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));

    await screen.findByText('Geben Sie den Quell-Secret-Key (S-Key) ein');
    const modal = screen.getByTestId('secret-key-modal'); // seit B3 im Rahmen DialogShell
    const inputs = within(modal).getAllByPlaceholderText('z.B.');
    fireEvent.change(inputs[0], { target: { value: SENDER.secret } });
    if (inputs[1]) fireEvent.change(inputs[1], { target: { value: COSIGNER.secret() } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
  }

  beforeEach(() => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      return makeFundedAccount(pk);
    });
  });

  it('opens the review dialog instead of submitting immediately (G-collectlocal-1)', async () => {
    await driveToCollectLocallyReview();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('mehrere Signer, aber einer reicht fuer die Payment-Schwelle: kein Multisig-Ablauf, direkt zur Pruefung', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeTwoOfTwo(makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] }));
        acct.thresholds = { low_threshold: 0, med_threshold: 1, high_threshold: 2 };
        return acct;
      }
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await selectAsset();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    // Gemerkter Secret Key (Testvorgabe): wie beim Einzelkonto direkt zur Pruefung.
    await screen.findByText('Transaktion bestätigen');
    expect(screen.queryByText('Alle Signaturen lokal eingeben')).toBeNull();
  });

  it('confirming the review dialog triggers the actual send', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    await driveToCollectLocallyReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('trustline check (now run from the review dialog) blocks the send', async () => {
    // DEST_PK carries no FOO balance (default makeFundedAccount) -> no_trustline.
    await driveToCollectLocallyReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await screen.findByText(/hat noch keine Trustline für FOO/);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('memo mismatch dialog also gates this path, and "send anyway" resumes it', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === DEST_PK) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '42', memoType: 'id' };
      return { accountId: input, muxedAddress: null, address: input };
    });

    await driveToCollectLocallyReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await screen.findByText('Federation-Memo prüfen');
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Trotzdem senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('lets the payment through once trustline and memo both check out', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    await driveToCollectLocallyReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
  });

  it('remembers all collected S-Keys (master + signer) for the session after a successful send, and prefills them next time', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    await driveToCollectLocallyReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));

    // Gemerkt wird erst nach dem Erfolg und asynchron (rememberPendingKeys). Ohne Warten war der Test nur gruen, weil ein
    // frueherer Test seine Secrets im sessionStorage liegen liess (seit dem Aufraeumen in beforeEach nicht mehr).
    const { getSessionSecrets } = await import('../../utils/sessionSecrets.js');
    await waitFor(async () => {
      const stored = await getSessionSecrets(SENDER.publicKey);
      expect(stored[SENDER.publicKey]).toBe(SENDER.secret);
    });

    // Re-opening the secret modal for the same account should now prefill the remembered
    // secret rather than showing an empty input.
    hoisted.getSessionSecretMock.mockResolvedValue(null); // force the modal path, not straight-to-review
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Alle Signaturen lokal eingeben');
    fireEvent.click(screen.getByRole('radio', { name: /Alle Signaturen lokal eingeben/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await screen.findByText('Geben Sie den Quell-Secret-Key (S-Key) ein');
    const modal = screen.getByTestId('secret-key-modal'); // seit B3 im Rahmen DialogShell
    await waitFor(() => expect(within(modal).getAllByPlaceholderText('z.B.')[0].value).toBe(SENDER.secret));
  });
});

describe('pre-submit checks also cover the XDR export path (G3)', () => {
  const unauthorizedFooBalance = {
    asset_type: 'credit_alphanum4',
    asset_code: ASSET_CODE,
    asset_issuer: ISSUER_PK,
    balance: '0.0000000',
    limit: '1000.0000000',
    is_authorized: false,
  };

  async function selectAsset() {
    await waitFor(() => {
      const values = Array.from(assetSelect().options).map((o) => o.value);
      expect(values).toContain(ASSET_KEY);
    });
    fireEvent.change(assetSelect(), { target: { value: ASSET_KEY } });
  }

  beforeEach(() => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      return makeFundedAccount(pk);
    });
  });

  // Drives the account into the multisig confirm modal, picks "XDR exportieren" and clicks
  // through - exercising handleExportXdr via the same confirm-modal entry point a real user
  // would use, rather than calling the handler directly.
  async function driveToXdrExport() {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await selectAsset();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });

    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
  }

  it('blocks the export when the recipient has no trustline for the asset', async () => {
    // DEST_PK carries no FOO balance (default makeFundedAccount) -> no_trustline.
    await driveToXdrExport();
    await screen.findByText(/hat noch keine Trustline für FOO/);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it('blocks the export when the trustline exists but the issuer has not authorized it', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [unauthorizedFooBalance] });
      return makeFundedAccount(pk);
    });
    await driveToXdrExport();
    await screen.findByText(/diese ist aber vom Emittenten noch nicht autorisiert/);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it('a federation memo mismatch opens the confirmation dialog instead of exporting immediately', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === DEST_PK) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '42', memoType: 'id' };
      return { accountId: input, muxedAddress: null, address: input };
    });

    await driveToXdrExport();
    await screen.findByText('Federation-Memo prüfen');
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it('"Send anyway" after a memo mismatch triggers the export, not submitPayment', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === DEST_PK) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '42', memoType: 'id' };
      return { accountId: input, muxedAddress: null, address: input };
    });

    await driveToXdrExport();
    await screen.findByText('Federation-Memo prüfen');
    fireEvent.click(screen.getByRole('button', { name: 'Trotzdem senden' }));

    await screen.findByText('XDR vorbereitet (nicht gesendet)');
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('"Apply federation memo" updates the form without auto-exporting', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === DEST_PK) return { accountId: DEST_PK, muxedAddress: null, address: input, memo: '42', memoType: 'id' };
      return { accountId: input, muxedAddress: null, address: input };
    });

    await driveToXdrExport();
    await screen.findByText('Federation-Memo prüfen');
    fireEvent.click(screen.getByRole('button', { name: 'Federation-Memo übernehmen' }));

    expect(screen.queryByText('Federation-Memo prüfen')).not.toBeInTheDocument();
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    expect(memoInput().value).toBe('42');
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('lets the export through once trustline and memo both check out', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      if (pk === DEST_PK) return makeFundedAccount(pk, { extraBalances: [{ ...unauthorizedFooBalance, is_authorized: true }] });
      return makeFundedAccount(pk);
    });
    await driveToXdrExport();
    await screen.findByText('XDR vorbereitet (nicht gesendet)');
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });
});

describe('muxedActivationCapture hint surfaces on every result path (G4)', () => {
  // Muxed destination whose base G-account is not yet funded - buildPaymentTx's
  // !destExists branch adds the extra 1-stroop payment operation to capture the muxed ID,
  // and returns meta.muxedActivationCapture = true regardless of which handler called it.
  function armUnfundedMuxedDestination() {
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === MUXED_DEST) return { accountId: DEST_PK, muxedAddress: MUXED_DEST, address: input };
      return { accountId: input, muxedAddress: null, address: input };
    });
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) {
        throw new NotFoundError('Not Found', { status: 404 });
      }
      return makeFundedAccount(pk);
    });
  }

  it('shows the hint on the "sent" result after a direct (non-multisig) send', async () => {
    armUnfundedMuxedDestination();
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '1' } });
    fireEvent.change(destInput(), { target: { value: MUXED_DEST } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    // Renders both in the standalone success card and inside the result dialog - either is
    // proof the hint made it through, so assert on presence rather than a single match.
    await waitFor(() => expect(screen.getAllByText(/Muxed-ID ebenfalls on-chain/).length).toBeGreaterThan(0));
  });

  it('does not show the hint on the "sent" result for a plain (non-muxed) activation', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) {
        throw new NotFoundError('Not Found', { status: 404 });
      }
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '1' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Das Zielkonto wurde aktiviert.')).toBeInTheDocument();
    expect(screen.queryByText(/Muxed-ID ebenfalls on-chain/)).not.toBeInTheDocument();
  });

  describe('via the multisig confirm modal (job + XDR export)', () => {
    beforeEach(() => {
      hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
        if (input === MUXED_DEST) return { accountId: DEST_PK, muxedAddress: MUXED_DEST, address: input };
        return { accountId: input, muxedAddress: null, address: input };
      });
      hoisted.loadAccountMock.mockImplementation(async (pk) => {
        if (pk === SENDER.publicKey) {
          const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
          makeTwoOfTwo(acct);
          return acct;
        }
        if (pk === DEST_PK) {
          throw new NotFoundError('Not Found', { status: 404 });
        }
        return makeFundedAccount(pk);
      });
    });

    async function driveToConfirmModal(radioName) {
      renderPage();
      // Unlike the other describe blocks above, this flow never touches the asset <select>
      // (native XLM), so nothing else forces a wait for the sender's accountInfo to load -
      // without it, "Senden" can fire before isMultisig (derived from accountInfo) flips
      // true, taking the single-sig review-dialog branch instead of opening this modal.
      await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
      fireEvent.change(amountInput(), { target: { value: '1' } });
      fireEvent.change(destInput(), { target: { value: MUXED_DEST } });
      fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
      await screen.findByText('XDR exportieren (nicht senden)');
      fireEvent.click(screen.getByRole('radio', { name: radioName }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
      fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    }

    it('XDR export result dialog shows the two-operations hint', async () => {
      await driveToConfirmModal(/XDR exportieren/);
      await screen.findByText('XDR vorbereitet (nicht gesendet)');
      expect(screen.getByText(/kostet entsprechend zwei Operationsgebühren/)).toBeInTheDocument();
    });

    it('F5: nach dem XDR-Export warnt das Formular mit eigenem Text', async () => {
      expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument();
      await driveToConfirmModal(/XDR exportieren/);
      await screen.findByText('XDR vorbereitet (nicht gesendet)');
      await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('schon als XDR exportiert'));
    });

    it('F5: nach dem Anlegen eines Jobs warnt das Formular mit eigenem Text, auch nach dem Sperren', async () => {
      const fetchMock = vi.fn(async (_u, init = {}) => ({
        ok: true,
        json: async () => ({ ...createdJobFields(init), id: 'job-123', txXdrCurrent: 'AAAAAA==' }),
      }));
      vi.stubGlobal('fetch', fetchMock);
      try {
        await driveToConfirmModal(/Multisig-Job erstellen/);
        await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
        await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('schon einen Multisig-Job angelegt'));
        act(() => { clearAllSessionSecrets(); });
        // Gleiche Zahlung als G plus Memo ID statt M-Adresse: derselbe Hinweis.
        fireEvent.change(destInput(), { target: { value: DEST_PK } });
        fireEvent.change(memoTypeSelect(), { target: { value: 'id' } });
        fireEvent.change(memoInput(), { target: { value: MUXED_ID } });
        await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('schon einen Multisig-Job angelegt'));
        // Gegenprobe: andere ID
        fireEvent.change(memoInput(), { target: { value: `${MUXED_ID}1` } });
        expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('F5R-5: Job, den das Backend beim Anlegen schon gesendet hat, gilt als gesendet', async () => {
      // Review SGD-9: gesendet gilt nur aus einer geprueften Anlage (lokaler Hash, bekannter Status).
      const fetchMock = vi.fn(async (_u, init = {}) => ({
        ok: true,
        json: async () => ({ ...createdJobFields(init), id: 'job-124', txXdrCurrent: 'AAAAAA==', status: 'submitted_success' }),
      }));
      vi.stubGlobal('fetch', fetchMock);
      try {
        await driveToConfirmModal(/Multisig-Job erstellen/);
        await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet'));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('multisig job result dialog shows the two-operations hint', async () => {
      const fetchMock = vi.fn(async (_u, init = {}) => ({
        ok: true,
        json: async () => ({ ...createdJobFields(init), id: 'job-123', txXdrCurrent: 'AAAAAA==' }),
      }));
      vi.stubGlobal('fetch', fetchMock);
      try {
        await driveToConfirmModal(/Multisig-Job erstellen/);
        await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
        expect(screen.getByText(/kostet entsprechend zwei Operationsgebühren/)).toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('SEP-29 memo_required preflight before sending (P1.1)', () => {
  const MEMO_REQUIRED_HINT = /Dieses Empfängerkonto verlangt ein Memo/;
  const MEMO_REQUIRED_ERROR = /Bitte das Memo eintragen/;

  function memoRequiredAccount(pk) {
    const acct = makeFundedAccount(pk);
    acct.data_attr = { 'config.memo_required': 'MQ==' };
    return acct;
  }

  beforeEach(() => {
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === MUXED_DEST) return { accountId: DEST_PK, muxedAddress: MUXED_DEST, address: input };
      return { accountId: input, muxedAddress: null, address: input };
    });
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) return memoRequiredAccount(pk);
      return makeFundedAccount(pk);
    });
  });

  async function fillAndConfirm({ dest = DEST_PK, memo = '' } = {}) {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: dest } });
    if (memo) fireEvent.change(memoInput(), { target: { value: memo } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
  }

  it('zeigt den Hinweis am Memo-Feld, solange kein Memo eingetragen ist', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await screen.findByText(MEMO_REQUIRED_HINT);
    fireEvent.change(memoInput(), { target: { value: 'kunde-123' } });
    await waitFor(() => expect(screen.queryByText(MEMO_REQUIRED_HINT)).not.toBeInTheDocument());
  });

  // Review SF-1: ein Text-Memo nur aus Leerraum gilt nicht als Memo (vor SKM-09 getrimmt, danach als Memo gesendet).
  it.each([' ', '  ', '\u00a0', '\t', '\u200b', '\u2800', '\u0085'])('Memo ohne sichtbares Zeichen (%j): Hinweis bleibt, nichts signiert und nichts gesendet', async (blank) => {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await screen.findByText(MEMO_REQUIRED_HINT);
    fireEvent.change(memoInput(), { target: { value: blank } });
    expect(screen.getByText(MEMO_REQUIRED_HINT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    expect((await screen.findAllByText(/Das Memo enthält kein sichtbares Zeichen/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Transaktion bestätigen')).not.toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('SFR-5: Memo-Verlauf speichert Text mit Leerraum am Rand genau, zeigt ihn unterscheidbar und loescht nur den genauen Wert', async () => {
    localStorage.setItem('stm.hist.memos', JSON.stringify(['A']));
    renderPage();
    fireEvent.change(memoInput(), { target: { value: ' A ' } });
    fireEvent.blur(memoInput());
    await waitFor(() => expect(JSON.parse(localStorage.getItem('stm.hist.memos'))).toEqual([' A ', 'A']));
    fireEvent.change(memoInput(), { target: { value: '\u200b' } });
    fireEvent.blur(memoInput());
    expect(JSON.parse(localStorage.getItem('stm.hist.memos'))).toEqual([' A ', 'A']);
    localStorage.removeItem('stm.hist.memos');
  });

  // Review SFY-9: Altbestand mit einzelnem Surrogat wird beim Lesen entfernt und kommt nach dem Loeschen eines
  // anderen Eintrags nicht zurueck.
  it('SFY-9: Loeschen eines Vorschlags bringt einen ungueltigen Altbestand nicht zurueck', async () => {
    localStorage.setItem('stm.hist.memos', JSON.stringify(['gut', '\ud800', ' rand ']));
    renderPage();
    // Beim Lesen bereinigt, Reihenfolge und Randzeichen der uebrigen bleiben.
    expect(JSON.parse(localStorage.getItem('stm.hist.memos'))).toEqual(['gut', ' rand ']);
    fireEvent.focus(memoInput());
    fireEvent.click(memoInput());
    const removeButtons = await screen.findAllByRole('button', { name: 'Aus Verlauf entfernen' });
    expect(removeButtons).toHaveLength(2);
    fireEvent.mouseDown(removeButtons[0]);
    await waitFor(() => expect(JSON.parse(localStorage.getItem('stm.hist.memos'))).toEqual([' rand ']));
    expect(screen.getAllByRole('button', { name: 'Aus Verlauf entfernen' })).toHaveLength(1);
    expect(screen.queryByText('\ud800')).toBeNull();
    localStorage.removeItem('stm.hist.memos');
  });

  it('Leerraum am Rand eines eingegebenen Memos: Hinweis am Feld, Anzeige als Code, gesendet genau wie eingegeben', async () => {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(memoInput(), { target: { value: ' kunde-123 ' } });
    await screen.findByText(/Leerzeichen am Rand oder unsichtbare Zeichen/);
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    const dialog = await screen.findByTestId('send-review-dialog');
    expect(dialog.textContent).toContain('\u27e8U+0020\u27e9kunde-123\u27e8U+0020\u27e9');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    const [, tx] = hoisted.submitTransactionSafelyMock.mock.calls[0];
    const decoded = TransactionBuilder.fromXDR(tx.toXDR(), tx.networkPassphrase);
    expect(Buffer.from(decoded.memo.value)).toEqual(Buffer.from(' kunde-123 '));
  });

  it('sperrt den Versand ohne Memo', async () => {
    await fillAndConfirm();
    await screen.findByText(MEMO_REQUIRED_ERROR);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('SFR-8: Zielkonto ohne data_attr sperrt ohne Memo als nicht pruefbar, nichts gesendet', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      const acct = makeFundedAccount(pk);
      delete acct.data_attr;
      return acct;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fillAndConfirm();
    warn.mockRestore();
    // Seit SFX-3 mit eigenem Text: Horizon hat geantwortet, die Kontodaten sind unvollstaendig.
    expect((await screen.findAllByText(/Memo-Pflicht \(SEP-29\) des Empfängers ließ sich nicht feststellen/)).length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('laesst den Versand mit Memo durch', async () => {
    await fillAndConfirm({ memo: 'kunde-123' });
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(MEMO_REQUIRED_ERROR)).not.toBeInTheDocument();
  });

  it('nimmt M-Adressen aus (SEP-29), kein Hinweis und keine Sperre', async () => {
    await fillAndConfirm({ dest: MUXED_DEST });
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(MEMO_REQUIRED_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(MEMO_REQUIRED_ERROR)).not.toBeInTheDocument();
  });

  it('sperrt fail-closed, wenn Horizon das Zielkonto nicht liefert: nichts gesendet, Meldung zum erneuten Versuch', async () => {
    let destLoads = 0;
    let armed = false;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      // Bis zum Bestaetigen gelingt das Laden (Vorpruefung); faellt Horizon schon dort aus, sperrt bereits
      // sie (destinationUnreachable, eigener Test). Hier geht es um den Memo-Pfad danach.
      if (!armed) return makeFundedAccount(pk);
      destLoads += 1;
      const err = new Error('Service Unavailable');
      err.response = { status: 503 };
      throw err;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    armed = true;
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    const msgs = await screen.findAllByText(/Nichts gesendet: Der Empfänger konnte nicht auf Memo-Pflicht/, {}, { timeout: 10000 });
    expect(msgs.length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    // Nur das Laden wurde wiederholt (Wartezeit), nie gesendet.
    expect(destLoads).toBeGreaterThan(1);
    expect(warn.mock.calls.some((c) => String(c[0]).includes('memo_required preflight'))).toBe(true);
    warn.mockRestore();
  }, 20000);

  it('sendet mit skipMemoRequiredCheck, weil SKM die Pruefung selbst macht', async () => {
    await fillAndConfirm({ memo: 'kunde-123' });
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(hoisted.submitTransactionSafelyMock.mock.calls[0][2]).toEqual({ skipMemoRequiredCheck: true });
  });

  it('zeigt den SEP-29-Text auch fuer den echten Fehler des SDK (AccountRequiresMemoError)', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => (
      pk === SENDER.publicKey ? makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] }) : makeFundedAccount(pk)
    ));
    hoisted.submitTransactionSafelyMock.mockRejectedValueOnce(new AccountRequiresMemoError('account requires memo', DEST_PK, 0));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await fillAndConfirm();
    await waitFor(() => expect(screen.getAllByText(MEMO_REQUIRED_ERROR).length).toBeGreaterThan(0));
    errSpy.mockRestore();
  });

  it('M3: Federation-Aufloesung scheitert in der Vorpruefung, gelingt beim Bauen, Ziel verlangt Memo, kein Memo: nichts gesendet', async () => {
    const FED = 'kunde*boerse.example';
    let armed = false;
    let building = false;
    // feeStats wird nur beim Bauen der Transaktion gerufen: ab da loest die Federation auf.
    hoisted.feeStatsHook.fn = () => { building = true; };
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === FED) {
        // Formularpruefung (vor "Jetzt senden") gelingt, die Vorpruefungen des Sendens scheitern, das Bauen gelingt.
        if (armed && !building) throw new Error('error.noFederationId');
        return { accountId: DEST_PK, muxedAddress: null, address: input };
      }
      return { accountId: input, muxedAddress: null, address: input };
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: FED } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    armed = true;
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(building).toBe(true));
    await waitFor(() => expect(screen.getAllByText(MEMO_REQUIRED_ERROR).length).toBeGreaterThan(0));
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    // Kein Eintrag: nichts wurde gesendet oder vorgemerkt.
    const { readAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    expect(readAccountEntry('PUBLIC', SENDER.publicKey)).toBeNull();
    errSpy.mockRestore();
  });

  it('M3: Laden des Ziels gelingt beim Bauen, scheitert danach in der Pruefung der gebauten Transaktion: PreSubmitCheckError, nichts gesendet, kein Eintrag', async () => {
    let building = false;
    let destLoadsWhileBuilding = 0;
    hoisted.feeStatsHook.fn = () => { building = true; };
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (building && pk === DEST_PK) {
        destLoadsWhileBuilding += 1;
        // Erster Aufruf: buildPaymentTx (Konto existiert). Alle weiteren: checkMemoRequired.
        if (destLoadsWhileBuilding > 1) throw Object.assign(new Error('Service Unavailable'), { response: { status: 503 } });
      }
      return makeFundedAccount(pk);
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await fillAndConfirm();
    const msgs = await screen.findAllByText(/Nichts gesendet: Der Empfänger konnte nicht auf Memo-Pflicht/, {}, { timeout: 10000 });
    expect(msgs.length).toBeGreaterThan(0);
    // Nur das Laden wurde wiederholt (1 Laden beim Bauen + 3 Versuche), gesendet wurde nie.
    expect(destLoadsWhileBuilding).toBe(4);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    const { readAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    expect(readAccountEntry('PUBLIC', SENDER.publicKey)).toBeNull();
    errSpy.mockRestore();
  }, 20000);

  it('N11: 404 des Ziels mit anderem Body (kein "status", z. B. Proxy) gilt als nicht aktiviert und blockiert die Aktivierung nicht', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) throw new NotFoundError('Not Found', '<html>proxy 404</html>');
      return makeFundedAccount(pk);
    });
    await fillAndConfirm();
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Nichts gesendet: Der Empfänger konnte nicht auf Memo-Pflicht/)).not.toBeInTheDocument();
  });

  it('N11: ein Fehler, der nur wie ein 404 aussieht (kein NotFoundError), ist nicht pruefbar: nichts gesendet', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) throw Object.assign(new Error('Not Found'), { response: { status: 404 } });
      return makeFundedAccount(pk);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fillAndConfirm();
    const msgs = await screen.findAllByText(/Nichts gesendet: Der Empfänger konnte nicht auf Memo-Pflicht/, {}, { timeout: 10000 });
    expect(msgs.length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    warn.mockRestore();
  }, 20000);

  it('sperrt auch den XDR-Export ohne Memo', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) {
        const acct = makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
        makeTwoOfTwo(acct);
        return acct;
      }
      return memoRequiredAccount(pk);
    });
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await screen.findByText(MEMO_REQUIRED_ERROR);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });
});

// Review SFR-1: Job und XDR-Export pruefen die Memo-Pflicht an der fertigen Transaktion, nicht nur in der
// Vorpruefung, und sind an das gepruefte Ziel gebunden.
describe('SFR-1: Memo-Pflicht und Ziel fuer Job und XDR-Export an der gebauten Transaktion', () => {
  const MEMO_REQUIRED_ERROR = /Bitte das Memo eintragen/;
  // armed: ab dem Klick auf Weiter. Die Aenderung (Memo-Pflicht bzw. anderes Ziel) tritt erst ein, wenn der
  // Bau das Senderkonto laedt, also nach allen Vorpruefungen.
  let armed;
  let atBuild;
  let requireMemo;
  let buildTarget;
  beforeEach(() => {
    armed = false;
    atBuild = null;
    requireMemo = false;
    buildTarget = null;
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      const id = buildTarget || input;
      return { accountId: id, muxedAddress: null, address: id };
    });
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) {
        makeTwoOfTwo(acct);
        if (armed && atBuild) atBuild();
      } else if (requireMemo) acct.data_attr = { 'config.memo_required': 'MQ==' };
      return acct;
    });
  });
  afterEach(async () => {
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    vi.unstubAllGlobals();
  });

  async function openChoice(xdr) {
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    if (xdr) fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
  }

  it.each([['XDR-Export', true], ['Job', false]])('%s: Memo-Pflicht erst beim Bau, nichts exportiert oder angelegt', async (_name, xdr) => {
    const fetchMock = vi.fn(async (_u, init = {}) => ({ ok: true, json: async () => ({ ...createdJobFields(init), id: 'job-1', requiredWeight: 2 }) }));
    vi.stubGlobal('fetch', fetchMock);
    await openChoice(xdr);
    atBuild = () => { requireMemo = true; };
    armed = true;
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect((await screen.findAllByText(MEMO_REQUIRED_ERROR)).length).toBeGreaterThan(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('multisig/jobs'))).toHaveLength(0);
  });

  it.each([['XDR-Export', true], ['Job', false]])('%s: anderes Ziel beim Bau als in der Pruefung, nichts exportiert oder angelegt', async (_name, xdr) => {
    const fetchMock = vi.fn(async (_u, init = {}) => ({ ok: true, json: async () => ({ ...createdJobFields(init), id: 'job-1', requiredWeight: 2 }) }));
    vi.stubGlobal('fetch', fetchMock);
    await openChoice(xdr);
    const other = Keypair.random().publicKey();
    atBuild = () => { buildTarget = other; };
    armed = true;
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect((await screen.findAllByText(/Die Zahlung hat sich seit der Prüfung geändert/)).length).toBeGreaterThan(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('multisig/jobs'))).toHaveLength(0);
  });

  it('Gegenprobe: ohne Aenderung wird der XDR exportiert', async () => {
    await openChoice(true);
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByText('XDR vorbereitet (nicht gesendet)')).toBeInTheDocument();
  });
});

describe('Buendel 4b (M2): Job und XDR-Export bauen nicht bei offenem Pin', () => {
  // Der Eintrag wuerde sonst das Senden in allen folgenden Tests sperren.
  afterEach(async () => {
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
  });

  it('sperrt den XDR-Export bei einem Pin, dessen Sequence nicht mehr passt: Hinweis, kein XDR, Eintrag wieder unklar', async () => {
    const { readAccountEntry, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
      return acct;
    });
    writeAccountEntry('PUBLIC', SENDER.publicKey, {
      hash: 'c'.repeat(64), at: Date.now(), status: 'notApplied', pin: true, maxTime: 2000, seq: '999999999', source: SENDER.publicKey, origin: 'payment',
    });
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    const msgs = await screen.findAllByText(/Nicht erstellt: Die Sequence einer früheren, nicht ausgeführten Transaktion/);
    expect(msgs.length).toBeGreaterThan(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    expect(readAccountEntry('PUBLIC', SENDER.publicKey)).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
  });
});

describe('Buendel 4b-Fix (N9): Job-Weg wie der XDR-Weg', () => {
  afterEach(async () => {
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    vi.unstubAllGlobals();
  });

  async function openJobChoice() {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
      return acct;
    });
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    // Standard-Auswahl ist der Job.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
  }

  it('Sperre durch Pin: Hinweistext statt Rohschluessel, kein alert, kein Job, Eintrag wieder unklar, Statuskasten sichtbar', async () => {
    const { readAccountEntry, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    writeAccountEntry('PUBLIC', SENDER.publicKey, {
      hash: 'c'.repeat(64), at: Date.now(), status: 'notApplied', pin: true, maxTime: 2000, seq: '999999999', source: SENDER.publicKey, origin: 'payment',
    });
    await openJobChoice();
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    const msgs = await screen.findAllByText(/Nicht erstellt: Die Sequence einer früheren, nicht ausgeführten Transaktion/);
    expect(msgs.length).toBeGreaterThan(0);
    expect(screen.queryByText(/sendBlocked:/)).not.toBeInTheDocument();
    expect(alertSpy.mock.calls.some((c) => String(c[0]).includes('sendBlocked'))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', SENDER.publicKey)).toMatchObject({ status: 'ambiguous', recheck: 'pinConsumed' });
    // Statuskasten ohne weiteren Anstoss aktualisiert: der Sendeschutz meldet die Sperre.
    await screen.findByText(/Eine frühere Transaktion dieses Kontos war laut Horizon nicht ausgeführt/);
    alertSpy.mockRestore();
  });

  it('Erfolg: ohne Sperre wird der Job angelegt (POST an multisig/jobs) und der Ergebnisdialog gezeigt', async () => {
    const fetchMock = vi.fn(async (_u, init = {}) => ({ ok: true, json: async () => ({ ...createdJobFields(init), id: 'job-1', requiredWeight: 2 }) }));
    vi.stubGlobal('fetch', fetchMock);
    await openJobChoice();
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toContain('multisig/jobs');
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });
});

describe('reverse federation lookup display (P1.2)', () => {
  it('shows the name neutrally as a claim of the home_domain federation server', async () => {
    hoisted.reverseFederationLookupMock.mockResolvedValue({ stellarAddress: 'dest*example.com', domain: 'example.com' });
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    const line = await screen.findByTestId('reverse-federation');
    expect(line.textContent).toContain('Name laut Federation-Server von example.com:');
    expect(line.textContent).toContain('dest*example.com');
    expect(line.textContent).not.toMatch(/verifiziert|bestätigt|geprüft/i);
    expect(hoisted.reverseFederationLookupMock).toHaveBeenCalledWith(DEST_PK, expect.any(String));
    // Not presented as the recipient's federation address.
    expect(screen.queryByText('Keine Föderationsadresse definiert')).not.toBeInTheDocument();
  });

  it('looks up the base account for a muxed recipient', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: MUXED_DEST } });
    await waitFor(() => expect(hoisted.reverseFederationLookupMock).toHaveBeenCalledWith(DEST_PK, expect.any(String)));
  });

  it('shows nothing extra when the lookup finds nothing', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await waitFor(() => expect(hoisted.reverseFederationLookupMock).toHaveBeenCalled());
    expect(screen.queryByTestId('reverse-federation')).not.toBeInTheDocument();
    expect(screen.getByText('Keine Föderationsadresse definiert')).toBeInTheDocument();
  });

  it('does not run a reverse lookup for a typed federation address', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    await screen.findByText(FED_NO_MEMO, { selector: 'span' });
    expect(hoisted.reverseFederationLookupMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('reverse-federation')).not.toBeInTheDocument();
  });

  it('renders the claimed name isolated in a bdi element', async () => {
    hoisted.reverseFederationLookupMock.mockResolvedValue({ stellarAddress: 'dest*example.com', domain: 'example.com' });
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    const line = await screen.findByTestId('reverse-federation');
    expect(line.querySelector('bdi')?.textContent).toBe('dest*example.com');
  });

  it('resolves a typed federation address only after a typing pause', async () => {
    renderPage();
    fireEvent.change(destInput(), { target: { value: 'nomemo*example.co' } });
    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    await waitFor(() => expect(hoisted.resolveOrValidateAccountMock).toHaveBeenCalledWith(FED_NO_MEMO));
    expect(hoisted.resolveOrValidateAccountMock).not.toHaveBeenCalledWith('nomemo*example.co');
  });

  it('drops a previous reverse result when the recipient changes', async () => {
    hoisted.reverseFederationLookupMock.mockResolvedValueOnce({ stellarAddress: 'dest*example.com', domain: 'example.com' });
    renderPage();
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await screen.findByTestId('reverse-federation');
    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    await waitFor(() => expect(screen.queryByTestId('reverse-federation')).not.toBeInTheDocument());
  });
});

describe('QR-Scan und SEP-7 beim Senden (P2.1)', () => {
  async function openScanAndPaste(text) {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'QR-Code scannen' }));
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('Oder Link bzw. Adresse einfügen'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));
  }

  it('fuellt Empfaenger, Betrag, Asset und Memo aus einer Zahlungsanfrage', async () => {
    await openScanAndPaste(`web+stellar:pay?destination=${DEST_PK}&amount=7.5&asset_code=${ASSET_CODE}&asset_issuer=${ISSUER_PK}&memo=4711&memo_type=MEMO_ID&msg=Danke&origin_domain=shop.example`);
    await waitFor(() => expect(destInput().value).toBe(DEST_PK));
    expect(amountInput().value).toMatch(/^7[.,]5$/);
    await waitFor(() => expect(assetSelect().value).toBe(ASSET_KEY));
    await waitFor(() => expect(memoInput().value).toBe('4711'));
    expect(memoTypeSelect().value).toBe('id');
    const info = screen.getByTestId('qr-info');
    expect(info).toHaveTextContent('Nachricht der Anfrage: Danke');
    expect(info).toHaveTextContent('shop.example an. Das hat SKM nicht geprüft.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('uebernimmt eine reine Adresse', async () => {
    await openScanAndPaste(DEST_PK);
    await waitFor(() => expect(destInput().value).toBe(DEST_PK));
  });

  it('lehnt web+stellar:tx und ein falsches Netzwerk ab', async () => {
    await openScanAndPaste('web+stellar:tx?xdr=AAAA');
    expect(await screen.findByText(/web\+stellar:tx\). Das unterstützt SKM/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Oder Link bzw. Adresse einfügen'), { target: { value: `web+stellar:pay?destination=${DEST_PK}&network_passphrase=${encodeURIComponent('Test SDF Network ; September 2015')}` } });
    fireEvent.click(screen.getByRole('button', { name: 'Übernehmen' }));
    expect(await screen.findByText(/für ein anderes Netzwerk/)).toBeInTheDocument();
    expect(destInput().value).toBe('');
  });

  it('warnt, wenn fuer das verlangte Asset keine Trustline besteht', async () => {
    await openScanAndPaste(`web+stellar:pay?destination=${DEST_PK}&amount=1&asset_code=OTHER&asset_issuer=${ISSUER_PK}`);
    await waitFor(() => expect(screen.getByTestId('qr-info')).toHaveTextContent('verlangt OTHER, dafür hast du keine Trustline'));
    expect(assetSelect().value).toBe('XLM');
  });
});


describe('form draft survives an account switch', () => {
  const OTHER_SENDER = Keypair.random().publicKey();
  const renderFor = (publicKey, initial) => render(
    <I18nextProvider i18n={i18n}>
      <SendPaymentPage publicKey={publicKey} initial={initial} />
    </I18nextProvider>
  );

  it('keeps recipient, amount and memo when the page is remounted for another account', async () => {
    const first = renderFor(SENDER.publicKey);
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '12' } });
    fireEvent.change(memoInput(), { target: { value: 'Runde 7' } });
    first.unmount();

    // Kontowechsel: Seite wird mit dem neuen Konto frisch eingehaengt.
    renderFor(OTHER_SENDER);
    expect(destInput().value).toBe(DEST_PK);
    expect(amountInput().value).toBe('12');
    expect(memoInput().value).toBe('Runde 7');
  });

  it('does not let the same initial prefill overwrite edits after remount', async () => {
    const initial = { recipient: DEST_PK, amount: 5, memoText: 'Spende' };
    const first = renderFor(SENDER.publicKey, initial);
    await waitFor(() => expect(amountInput().value).toBe('5'));
    fireEvent.change(amountInput(), { target: { value: '8' } });
    first.unmount();

    renderFor(OTHER_SENDER, initial);
    await new Promise((r) => setTimeout(r, 0));
    expect(amountInput().value).toBe('8');
  });

  it('N5: an initial with a secret in memoText keeps the draft across the account switch and never stores the secret', async () => {
    const SECRET_TEXT = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';
    const initial = { recipient: DEST_PK, amount: 5, memoText: `x ${SECRET_TEXT}` };
    const first = renderFor(SENDER.publicKey, initial);
    await waitFor(() => expect(amountInput().value).toBe('5'));
    fireEvent.change(amountInput(), { target: { value: '8' } });
    first.unmount();

    renderFor(OTHER_SENDER, initial);
    await new Promise((r) => setTimeout(r, 0));
    // Entwurf bleibt (Betrag), initial wird nicht erneut angewendet, das Secret steht nicht wieder im Feld.
    expect(amountInput().value).toBe('8');
    expect(memoInput().value).toBe('');
    expect(JSON.stringify(readSendPaymentDraft('PUBLIC'))).not.toContain(SECRET_TEXT);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(SECRET_TEXT);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(SECRET_TEXT);
  });

  it('does not restore the draft in another network', async () => {
    const first = renderFor(SENDER.publicKey);
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '12' } });
    first.unmount();

    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    renderFor(OTHER_SENDER);
    expect(destInput().value).toBe('');
    expect(amountInput().value).toBe('');
  });

  it('clears the inputs when the network changes while the page is mounted', async () => {
    renderFor(SENDER.publicKey);
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '12' } });
    // Ein echter Wechsel schreibt zuerst den Speicher, dann das Ereignis (Review SFX-10: der Speicher zaehlt).
    act(() => {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
    });
    await waitFor(() => expect(amountInput().value).toBe(''));
    expect(destInput().value).toBe('');
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });

  it('does not restore the draft after the session was locked', async () => {
    const first = renderFor(SENDER.publicKey);
    fireEvent.change(amountInput(), { target: { value: '12' } });
    act(() => { clearAllSessionSecrets(); });
    // Weitere Eingaben dieser Instanz landen nicht mehr im Entwurf.
    fireEvent.change(amountInput(), { target: { value: '13' } });
    first.unmount();

    renderFor(OTHER_SENDER);
    expect(amountInput().value).toBe('');
  });

  it('warns after a successful send when the same payment is about to go out from the same account again', async () => {
    const first = renderFor(SENDER.publicKey);
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(memoInput(), { target: { value: 'Runde 7' } });
    expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet'));
    first.unmount();

    // Anderes Konto: Eingaben bleiben, kein Hinweis.
    const second = renderFor(OTHER_SENDER);
    expect(amountInput().value).toBe('10');
    expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument();
    second.unmount();

    // Zurueck zum ersten Konto: Hinweis wieder da, bei geaendertem Betrag weg.
    renderFor(SENDER.publicKey);
    expect(screen.getByTestId('send-sent-before')).toBeInTheDocument();
    fireEvent.change(amountInput(), { target: { value: '11' } });
    expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument();
  });

  it('F5 L1: nach dem Sperren bleibt der Hinweis im stehenden Formular, auch bei 10.0 statt 10', async () => {
    renderFor(SENDER.publicKey);
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet'));
    act(() => { clearAllSessionSecrets(); });
    expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet');
    fireEvent.change(amountInput(), { target: { value: '10.0' } });
    expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet');
  });

  it('F5 L2: an Federation-Namen gesendet, danach G-Adresse desselben Kontos: derselbe Hinweis', async () => {
    renderFor(SENDER.publicKey);
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toBeInTheDocument());
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet'));
    // Gegenprobe: anderes Konto
    fireEvent.change(destInput(), { target: { value: OTHER_SENDER } });
    await waitFor(() => expect(screen.queryByTestId('send-sent-before')).not.toBeInTheDocument());
  });

  it('applies a new initial prefill over an older draft', async () => {
    const first = renderFor(SENDER.publicKey);
    fireEvent.change(amountInput(), { target: { value: '3' } });
    first.unmount();

    renderFor(SENDER.publicKey, { recipient: DEST_PK, amount: 5, memoText: 'Spende' });
    await waitFor(() => expect(amountInput().value).toBe('5'));
    expect(destInput().value).toBe(DEST_PK);
  });
});

describe('Netzwechsel bei offener Seite', () => {
  const OTHER_SENDER = Keypair.random().publicKey();
  const renderFor = (publicKey) => render(
    <I18nextProvider i18n={i18n}>
      <SendPaymentPage publicKey={publicKey} />
    </I18nextProvider>
  );
  const fillForm = () => {
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '12' } });
    fireEvent.change(memoInput(), { target: { value: 'Runde 7' } });
  };
  const switchTo = async (net) => {
    window.localStorage.setItem('SKM_NETWORK', net);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: net })); });
  };
  const openReview = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
  };

  it('leert das Formular, schliesst die offene Pruefung und zeigt einen Hinweis', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderFor(SENDER.publicKey);
    fillForm();
    await openReview();

    await switchTo('TESTNET');
    expect(screen.queryByText('Transaktion bestätigen')).toBeNull();
    expect(destInput().value).toBe('');
    expect(amountInput().value).toBe('');
    expect(memoInput().value).toBe('');
    expect(screen.getByTestId('send-network-notice').textContent).toBe(i18n.t('common:payment.send.networkChanged.reset'));
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();

    // Neue Eingabe blendet den Hinweis aus
    fireEvent.change(amountInput(), { target: { value: '1' } });
    expect(screen.queryByTestId('send-network-notice')).toBeNull();
  });

  it('laedt den Entwurf des alten Netzes beim Zurueckwechseln nicht wieder (ein Entwurf, vom neuen Netz ueberschrieben)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    const view = renderFor(SENDER.publicKey);
    fillForm();
    await switchTo('TESTNET');
    await switchTo('PUBLIC');
    expect(destInput().value).toBe('');
    view.unmount();
    renderFor(SENDER.publicKey);
    expect(destInput().value).toBe('');
    expect(amountInput().value).toBe('');
  });

  it('bricht vor dem Signieren ab, wenn das Netz zwischen Bestaetigen und Signieren wechselt', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderFor(SENDER.publicKey);
    fillForm();
    await openReview();
    // Wechsel in einem anderen Tab, waehrend der Bau der Transaktion das Ziel laedt:
    // localStorage ist schon neu, das Event ist hier noch nicht angekommen.
    const base = hoisted.loadAccountMock.getMockImplementation();
    let switched = false;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === DEST_PK && !switched) { switched = true; window.localStorage.setItem('SKM_NETWORK', 'TESTNET'); }
      return base(pk);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(switched).toBe(true));
    expect((await screen.findAllByText(new RegExp(i18n.t('common:payment.send.networkChanged.aborted')))).length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('bricht ab, wenn das gespeicherte Netz schon beim Bestaetigen ein anderes ist', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderFor(SENDER.publicKey);
    fillForm();
    await openReview();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    expect((await screen.findAllByText(new RegExp(i18n.t('common:payment.send.networkChanged.aborted')))).length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('Kontowechsel bei offener Seite leert das Formular weiterhin nicht', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    const view = renderFor(SENDER.publicKey);
    fillForm();
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <SendPaymentPage publicKey={OTHER_SENDER} />
      </I18nextProvider>
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(destInput().value).toBe(DEST_PK);
    expect(amountInput().value).toBe('12');
    expect(memoInput().value).toBe('Runde 7');
    expect(screen.queryByTestId('send-network-notice')).toBeNull();
  });

  it('Sammelzahlung: nur noch ein Link, der den eigenen Menuepunkt oeffnet (03.12.)', () => {
    renderFor(SENDER.publicKey);
    expect(screen.queryByTestId('batch-payment-dialog')).toBeNull();
    const seen = [];
    const onOpen = (e) => seen.push(e.detail);
    window.addEventListener('stm:openMenu', onOpen);
    try {
      fireEvent.click(screen.getByTestId('send-batch-link'));
    } finally {
      window.removeEventListener('stm:openMenu', onOpen);
    }
    expect(seen).toEqual(['batchPayment']);
  });

  it('laufendes Senden wird nicht abgebrochen, das Ergebnis gehoert zum alten Netz', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    let release;
    hoisted.submitTransactionSafelyMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ hash: 'abc123' }); }));
    renderFor(SENDER.publicKey);
    fillForm();
    await openReview();
    fireEvent.click(screen.getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    // Buendel 5 Teil A (Review N4): Navigationswaechter waehrend des Sendens
    expect(hasNavigationGuard()).toBe(true);

    await switchTo('TESTNET');
    expect(destInput().value).toBe('');
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });

    await waitFor(() => expect(screen.getByTestId('send-success-network').textContent).toContain('Mainnet'));
    expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1);
    expect(hasNavigationGuard()).toBe(false);
    // Formular bleibt leer, das Ergebnis fuellt es nicht wieder
    expect(destInput().value).toBe('');
  });
});


// Review Netzwechsel N1: Die Key-Abfrage signiert einen bestehenden Job nur, wenn sie fuer
// genau diesen Job aus dem Ergebnisdialog geoeffnet wurde.
describe('Multisig-Job: Jetzt signieren und Netzwechsel (N1)', () => {
  let jobCounter;
  let createCalls;
  let mergeCalls;
  let createGate;
  let mergeGate;
  // R-2: Antwort von Merge und Anlegen je Test einstellbar.
  let mergeReply;
  let createExtra;

  beforeEach(() => {
    jobCounter = 0;
    createCalls = [];
    mergeCalls = [];
    createGate = null;
    mergeGate = null;
    mergeReply = { ok: true, body: { status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] } };
    createExtra = {};
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    hoisted.loadAccountMock.mockImplementation(async (pk) => (
      pk === SENDER.publicKey ? makeTwoOfTwo(makeFundedAccount(pk)) : makeFundedAccount(pk)
    ));
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/merge-signed-xdr')) {
        mergeCalls.push(u);
        if (mergeGate) await mergeGate;
        return { ok: mergeReply.ok, status: mergeReply.ok ? 200 : (mergeReply.status || 409), json: async () => (mergeReply.ok ? withJobHash({ ...mergedJobFields(u, createCalls), ...mergeReply.body }) : mergeReply.body) };
      }
      if (u.includes('multisig/jobs') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        createCalls.push(body);
        if (createGate) await createGate;
        jobCounter += 1;
        return {
          ok: true,
          json: async () => ({ id: `job-${jobCounter}`, txXdrCurrent: body.txXdr, ...createdJobFields(init), collectedSigners: [], ...createExtra }),
        };
      }
      return { ok: false, json: async () => ({}) };
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const switchTo = async (net) => {
    window.localStorage.setItem('SKM_NETWORK', net);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: net })); });
  };
  const fillAndChooseJob = async () => {
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
  };
  const enterSecretAndSubmit = async () => {
    await screen.findByText('Geben Sie den Quell-Secret-Key (S-Key) ein');
    const modal = screen.getByTestId('secret-key-modal'); // seit B3 im Rahmen DialogShell
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
  };
  const createFirstJobAndOpenSignNow = async () => {
    renderPage();
    await fillAndChooseJob();
    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    expect(createCalls).toHaveLength(1);
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText('Geben Sie den Quell-Secret-Key (S-Key) ein');
  };

  it('Jetzt signieren, Netzwechsel, neue Zahlung mit Job-Weg: neuer Job, alter Job nicht signiert', async () => {
    await createFirstJobAndOpenSignNow();
    await switchTo('TESTNET');
    expect(screen.queryByText('Geben Sie den Quell-Secret-Key (S-Key) ein')).toBeNull();

    // Im neuen Netz kein gemerkter Key: der Job-Weg legt den Job ohne lokale Signatur an.
    hoisted.getSessionSecretMock.mockResolvedValue('');
    await fillAndChooseJob();

    await waitFor(() => expect(createCalls).toHaveLength(2));
    expect(createCalls[1].network).toBe('testnet');
    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    expect(mergeCalls).toHaveLength(0);
  });

  it('ohne Netzwechsel: Jetzt signieren, Abbrechen, neue Zahlung mit Job-Weg legt einen neuen Job an', async () => {
    await createFirstJobAndOpenSignNow();
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByText('Geben Sie den Quell-Secret-Key (S-Key) ein')).toBeNull();

    hoisted.getSessionSecretMock.mockResolvedValue('');
    await fillAndChooseJob();

    await waitFor(() => expect(createCalls).toHaveLength(2));
    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    expect(mergeCalls).toHaveLength(0);
  });

  it('Jetzt signieren ist gesperrt, wenn der Job zu einem anderen Netz gehoert', async () => {
    let release;
    createGate = new Promise((r) => { release = r; });
    renderPage();
    await fillAndChooseJob();
    await waitFor(() => expect(createCalls).toHaveLength(1));
    // Wechsel, waehrend das Backend den Job anlegt; der Job existiert danach im alten Netz.
    await switchTo('TESTNET');
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });

    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    expect(screen.getByTestId('multisig-result-sign-notice').textContent)
      .toBe(i18n.t('common:payment.send.networkChanged.jobOtherNetwork'));
    expect(mergeCalls).toHaveLength(0);
  });

  // R-2: Erreicht der Merge die Schwelle, sendet das Backend. Der Dialog zeigt dann den Status aus der
  // Antwort, nie "noch nicht gesendet" und keinen Knopf "Jetzt signieren".
  const NOT_SENT = 'Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.';
  const signedBoth = [{ publicKey: SENDER.publicKey, weight: 1 }, { publicKey: 'G' + 'B'.repeat(55), weight: 1 }];
  const signNowWithReply = async (body) => {
    mergeReply = { ok: true, body: { collectedSigners: signedBoth, requiredWeight: 2, ...body } };
    await createFirstJobAndOpenSignNow();
    await enterSecretAndSubmit();
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
  };

  it('R-2: Merge mit submit_unclear zeigt den Hinweis aus dem Job-Detail, nicht noch nicht gesendet', async () => {
    await signNowWithReply({ status: 'submit_unclear', submittedResult: { error: 'Timeout', detail: { message: 'Timeout', extras: {} } } });
    const box = await screen.findByTestId('multisig-result-submit-unclear');
    expect(box).toHaveTextContent(i18n.t('multisig:detail.submitUnclear.title'));
    expect(box).toHaveTextContent(i18n.t('multisig:detail.submitUnclear.reason', { reason: 'Timeout' }));
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('R-2: Merge mit submitted_success zeigt gesendet mit Hash', async () => {
    await signNowWithReply({ status: 'submitted_success', submittedResult: { hash: JOB_TX_HASH, ledger: 7 } });
    expect(await screen.findByTestId('multisig-result-submitted')).toHaveTextContent(i18n.t('multisig:job.statusHelp.submitted_success'));
    // Angezeigt wird der Hash des Jobs, also der Transaktion (lokal bekannt, von beiden Servern gleich geliefert).
    expect(screen.getByText(hashOfXdr(createCalls[0].txXdr))).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('R-2: Merge mit submitted_failed zeigt den Fehler mit Grund', async () => {
    await signNowWithReply({ status: 'submitted_failed', submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: {} } } });
    expect(await screen.findByTestId('multisig-result-submit-failed'))
      .toHaveTextContent(i18n.t('multisig:detail.submitFailed', { reason: 'Transaction Failed' }));
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('R-2: Merge 409 submit_unclear ergibt den uebersetzten Hinweis statt des Codes', async () => {
    mergeReply = { ok: false, body: { ok: false, error: 'submit_unclear' } };
    await createFirstJobAndOpenSignNow();
    await enterSecretAndSubmit();
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
    expect(await screen.findByText(i18n.t('multisig:detail.access.submitUnclear'))).toBeInTheDocument();
    expect(screen.queryByText('submit_unclear')).toBeNull();
  });

  // Review SGH-6: 502 signers_unavailable (Kontodaten nicht verwertbar, auch unbekannte Sequence, SGG-1): Alert und
  // Seite mit dem uebersetzten Text statt des Codes, Ausgang bleibt offen (Stand des Jobs nachgeladen, kein Jetzt signieren).
  it('SGH-6: Merge 502 signers_unavailable ergibt den uebersetzten Text, Ausgang offen', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      mergeReply = { ok: false, status: 502, body: { ok: false, error: 'signers_unavailable' } };
      await createFirstJobAndOpenSignNow();
      await enterSecretAndSubmit();
      await waitFor(() => expect(mergeCalls).toHaveLength(1));
      const text = i18n.t('multisig:errors.signersUnavailable');
      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(text));
      expect(alertSpy.mock.calls.some((c) => String(c[0]).includes('signers_unavailable'))).toBe(false);
      expect(screen.queryByText('signers_unavailable')).toBeNull();
      expect(screen.queryByText(NOT_SENT)).toBeNull();
      expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('R-2: Anlegen, bei dem das Backend sofort sendet (submit_unclear), zeigt den Hinweis', async () => {
    createExtra = { status: 'submit_unclear', submittedResult: { error: 'submit_timeout', detail: { message: 'submit_timeout', extras: {} } } };
    renderPage();
    await fillAndChooseJob();
    expect(await screen.findByTestId('multisig-result-submit-unclear')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('Jetzt signieren im selben Netz signiert weiterhin den angezeigten Job', async () => {
    await createFirstJobAndOpenSignNow();
    await enterSecretAndSubmit();
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
    expect(mergeCalls[0]).toContain('/job-1/');
    expect(createCalls).toHaveLength(1);
  });

  // Review DF-2: Abbrechen in der Key-Abfrage stoppt den Ablauf. Erreichbar ist hier "Jetzt signieren" (Merge):
  // Nach der Freigabe kann abgebrochen werden; die Signatur ist dann schon beim Backend und wird angezeigt,
  // die Keys werden nicht gemerkt.
  it('DF-2: Abbrechen nach der Freigabe, waehrend die Signatur uebertragen wird: Ergebnis sichtbar, nichts gemerkt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await createFirstJobAndOpenSignNow();
      sessionStorage.clear();
      let release;
      mergeGate = new Promise((r) => { release = r; });
      await enterSecretAndSubmit();
      await waitFor(() => expect(mergeCalls).toHaveLength(1));
      const modal = screen.getByTestId('secret-key-modal');
      expect(within(modal).getByRole('button', { name: 'Abbrechen' })).toHaveAttribute('aria-disabled', 'true');
      await act(async () => { vi.advanceTimersByTime(60000); });
      expect(within(modal).getByTestId('secret-key-stalled')).toBeInTheDocument();
      fireEvent.click(within(modal).getByRole('button', { name: 'Abbrechen' }));
      expect(screen.queryByTestId('secret-key-modal')).toBeNull();
      await act(async () => { release(); await Promise.resolve(); });
      await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
      const { getSessionSecrets } = await import('../../utils/sessionSecrets.js');
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(await getSessionSecrets(SENDER.publicKey)).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('DF-2 Gegenprobe: ohne Abbrechen wird nach angenommener Signatur gemerkt', async () => {
    await createFirstJobAndOpenSignNow();
    sessionStorage.clear();
    await enterSecretAndSubmit();
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
    const { getSessionSecrets } = await import('../../utils/sessionSecrets.js');
    await waitFor(async () => expect(Object.keys(await getSessionSecrets(SENDER.publicKey))).toHaveLength(1));
  });
});

// Review Netzwechsel N2: Der Server der Seite wird mit dem Formularnetz erzeugt, nicht
// ueber den Default-Pfad, der das Netz aus localStorage liest.
describe('Horizon-Server mit explizitem Netz (N2)', () => {
  it('erzeugt den Server mit dem Netz der Seite; ein Ereignis mit abweichendem Detail aendert es nicht (SFX-10)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    renderPage();
    expect(hoisted.serverNetworkMock).toHaveBeenLastCalledWith('TESTNET');
    // Review SFX-10: Ereignis meldet PUBLIC, gespeichert ist TESTNET. Massgeblich ist der Speicher, Seite und Server
    // bleiben bei TESTNET (vorher folgte die Seite dem Detail, und assertFormNetwork brach dann jedes Senden ab).
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' })); });
    expect(hoisted.serverNetworkMock).toHaveBeenLastCalledWith('TESTNET');
    // Echter Wechsel: Speicher und Ereignis, dann gilt PUBLIC.
    await act(async () => {
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    });
    expect(hoisted.serverNetworkMock).toHaveBeenLastCalledWith('PUBLIC');
  });
});

// Review Netzwechsel N4: Ablaeufe, die nach einem Netzwechsel aus einem await zurueckkommen,
// oeffnen keinen Pruefdialog mehr.
describe('spaete Ablaeufe nach dem Netzwechsel (N4)', () => {
  const switchTo = async (net) => {
    window.localStorage.setItem('SKM_NETWORK', net);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: net })); });
  };
  const fill = () => {
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '4' } });
  };

  beforeEach(() => { window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); });

  it('Senden-Klick: Key wird erst nach dem Wechsel gelesen, kein Pruefdialog', async () => {
    let releaseSecret;
    hoisted.getSessionSecretMock.mockImplementation(() => new Promise((r) => { releaseSecret = () => r(SENDER.secret); }));
    renderPage();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(releaseSecret).toBeTypeOf('function'));
    await switchTo('TESTNET');
    await act(async () => { releaseSecret(); await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByText('Transaktion bestätigen')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Jetzt senden' })).toBeNull();
  });

  it('Key-Abfrage: merkt nicht schon beim Bestaetigen; Netzwechsel danach: nichts gesendet, nichts gemerkt (Review M-6)', async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    clearAllSessionSecrets();
    renderPage();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Geben Sie den Quell-Secret-Key (S-Key) ein');
    const modal = screen.getByTestId('secret-key-modal'); // seit B3 im Rahmen DialogShell
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    const { getSessionSecrets } = await import('../../utils/sessionSecrets.js');
    // Vorher wurde hier schon gemerkt; jetzt erst nach erfolgreichem Senden.
    expect(await getSessionSecrets(SENDER.publicKey)).toEqual({});

    await switchTo('TESTNET');
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(await getSessionSecrets(SENDER.publicKey)).toEqual({});
  });
});

describe('gemerkter Key ist unlesbar (Review-Punkt 5, c2)', () => {
  it('zeigt die eigene Meldung fuer einen ungueltigen Secret Key, nicht die des SDK, und sendet nichts', async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('SKAPUTT');
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    expect((await screen.findAllByText(i18n.t('errors:submitTransaction.failed.multisig.invalidSecret'), { exact: false })).length).toBeGreaterThan(0);
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });
});

describe('Ziel nicht ladbar: nicht als "nicht aktiviert" werten (Reste Sendeschutz)', () => {
  const unreachable = () => i18n.t('errors:submitTransaction.failed.destinationUnreachable');

  it('Netzfehler beim Laden des Ziels: Meldung, kein createAccount, nichts gesendet', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) throw new Error('Network Error');
      return makeFundedAccount(pk);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    expect((await screen.findAllByText(unreachable(), { exact: false })).length).toBeGreaterThan(0);
    expect(screen.queryByText('Transaktion bestätigen')).not.toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('Gegenprobe: echter 404 fuehrt weiter zum Aktivierungsweg (keine Meldung "nicht erreichbar")', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] });
      if (pk === DEST_PK) throw new NotFoundError('Not Found', { status: 404 });
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(DEST_PK));
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByText(unreachable(), { exact: false })).toBeNull();
  });
});

describe('Review AB-1: Job und XDR-Export ohne Secret sind geschuetzt', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function openChoice() {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
      return acct;
    });
    const view = renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    return view;
  }

  function hangingJobFetch() {
    let resolve;
    let jobInit = {};
    const fetchMock = vi.fn((url, init = {}) => {
      if (String(url).includes('multisig/jobs')) {
        jobInit = init;
        return new Promise((r) => { resolve = r; });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    return {
      fetchMock,
      jobCalls: () => fetchMock.mock.calls.filter((c) => String(c[0]).includes('multisig/jobs')),
      finish: () => resolve({ ok: true, json: async () => ({ ...createdJobFields(jobInit), id: 'job-1', requiredWeight: 2 }) }),
    };
  }

  it('Schutz waehrend des Job-POST, danach frei; Doppelklick legt nur einen Job an', async () => {
    const job = hangingJobFetch();
    await openChoice();
    const weiter = screen.getByRole('button', { name: 'Weiter' });
    fireEvent.click(weiter);
    fireEvent.click(weiter);
    await waitFor(() => expect(job.jobCalls()).toHaveLength(1));
    expect(hasNavigationGuard()).toBe(true);
    expect(screen.getByRole('button', { name: 'Weiter' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await act(async () => { job.finish(); });
    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    expect(job.jobCalls()).toHaveLength(1);
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
  });

  it('Seite verlassen waehrend des Baus: kein Job-POST mehr', async () => {
    const job = hangingJobFetch();
    let releaseBuild;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
      return acct;
    });
    const view = await openChoice();
    // Der Bau laedt das Quellkonto neu; diesen Aufruf anhalten.
    const held = [];
    let released = false;
    releaseBuild = () => { released = true; held.splice(0).forEach((fn) => fn()); };
    hoisted.loadAccountMock.mockImplementation((pk) => new Promise((r) => {
      const done = () => {
        const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
        if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
        r(acct);
      };
      if (released) done(); else held.push(done);
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(hasNavigationGuard()).toBe(true));
    view.unmount();
    expect(hasNavigationGuard()).toBe(false);
    await act(async () => { releaseBuild?.(); await new Promise((r) => setTimeout(r, 20)); });
    expect(job.jobCalls()).toHaveLength(0);
  });

  it('XDR-Export: Schutz waehrend des Baus, danach frei', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    await openChoice();
    let releaseBuild;
    const held = [];
    let released = false;
    releaseBuild = () => { released = true; held.splice(0).forEach((fn) => fn()); };
    hoisted.loadAccountMock.mockImplementation((pk) => new Promise((r) => {
      const done = () => {
        const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
        if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
        r(acct);
      };
      if (released) done(); else held.push(done);
    }));
    fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(hasNavigationGuard()).toBe(true));
    await act(async () => { releaseBuild?.(); });
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
  });
});

// XLM-Lookalikes (05.12., lokal/analysen/xlm-lookalike-bestandsaufnahme.md): Ein Token namens XLM steht in der Auswahl
// mit Herausgeber und Abzeichen-Text, natives XLM daneben ausdruecklich nativ; Hinweis unter der Auswahl und im
// Pruefdialog. Natives XLM wird an der Identitaet erkannt, nie am Namen.
describe('XLM-Lookalike in Zahlung senden', () => {
  const FAKE_KEY = `XLM:${ISSUER_PK}`;
  const fakeLabel = `XLM:${ISSUER_PK.slice(0, 8)}...${ISSUER_PK.slice(-8)}`;
  const FAKE_BALANCE = { asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: ISSUER_PK, balance: '50.0000000', limit: '1000.0000000', is_authorized: true };

  beforeEach(() => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => (
      pk === SENDER.publicKey
        ? makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE, FAKE_BALANCE] })
        : makeFundedAccount(pk)
    ));
  });

  it('Auswahl trennt natives XLM und das Token, Hinweis erscheint nur beim Token', async () => {
    renderPage();
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(FAKE_KEY));
    const texts = Object.fromEntries(Array.from(assetSelect().options).map((o) => [o.value, o.textContent]));
    expect(texts.XLM).toBe('XLM (nativ)');
    expect(texts[FAKE_KEY]).toBe(`${fakeLabel} – Token, kein natives XLM`);
    expect(texts[ASSET_KEY]).toBe(ASSET_CODE);
    expect(screen.queryByTestId('native-lookalike-notice')).toBeNull();
    fireEvent.change(assetSelect(), { target: { value: FAKE_KEY } });
    expect(screen.getByTestId('native-lookalike-notice')).toHaveTextContent('Natives XLM von Stellar hat keinen Herausgeber.');
  });

  it('Pruefdialog zeigt das Token mit Herausgeber, Abzeichen und Hinweis', async () => {
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(FAKE_KEY));
    fireEvent.change(assetSelect(), { target: { value: FAKE_KEY } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Transaktion bestätigen');
    const dialogText = document.body.textContent;
    expect(dialogText).toContain(`10 ${fakeLabel}`);
    expect(screen.getAllByTestId('activity-fake-native').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('native-lookalike-notice').length).toBeGreaterThan(0);
  });

  it('NL-8: der Hinweis ist mit der Auswahl verbunden (aria-describedby)', async () => {
    renderPage();
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(FAKE_KEY));
    expect(assetSelect()).not.toHaveAttribute('aria-describedby');
    fireEvent.change(assetSelect(), { target: { value: FAKE_KEY } });
    const notice = screen.getByTestId('native-lookalike-notice');
    expect(assetSelect().getAttribute('aria-describedby')).toBe(notice.id);
  });

  it('NL-1: Multisig-Konto, die Auswahl Job/lokal/XDR zeigt das Token mit Herausgeber, Abzeichen und Hinweis', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeTwoOfTwo(makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE, FAKE_BALANCE] }));
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(FAKE_KEY));
    fireEvent.change(assetSelect(), { target: { value: FAKE_KEY } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Alle Signaturen lokal eingeben');
    expect(document.body.textContent).toContain(`10 ${fakeLabel}`);
    // Unter der Auswahl und im Dialog je ein Hinweis
    expect(screen.getAllByTestId('native-lookalike-notice').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByTestId('activity-fake-native').length).toBeGreaterThan(0);
  });

  it('NL-1 Gegenprobe: Multisig-Konto mit nativem XLM ohne Hinweis', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (pk === SENDER.publicKey) return makeTwoOfTwo(makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE, FAKE_BALANCE] }));
      return makeFundedAccount(pk);
    });
    renderPage();
    fireEvent.change(amountInput(), { target: { value: '10' } });
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(FAKE_KEY));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('Alle Signaturen lokal eingeben');
    expect(screen.queryByTestId('native-lookalike-notice')).toBeNull();
    expect(document.body.textContent).toContain('10 XLM');
  });

  it('Gegenprobe: ohne Lookalike heisst natives XLM schlicht XLM, kein Hinweis', async () => {
    hoisted.loadAccountMock.mockImplementation(async (pk) => (
      pk === SENDER.publicKey ? makeFundedAccount(pk, { extraBalances: [SENDER_FOO_BALANCE] }) : makeFundedAccount(pk)
    ));
    renderPage();
    await waitFor(() => expect(Array.from(assetSelect().options).map((o) => o.value)).toContain(ASSET_KEY));
    expect(assetSelect().options[0].textContent).toBe('XLM');
    expect(screen.queryByTestId('native-lookalike-notice')).toBeNull();
  });
});

describe('Bestätigter Zahlungsauftrag (SKM-07 und SKM-08)', () => {
  async function openPaymentReview(destination) {
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: destination } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    return screen.findByRole('button', { name: 'Jetzt senden' });
  }

  it.each(['Federation-Ziel', 'Aktivierungsstatus'])('verlangt bei geändertem %s eine neue Freigabe', async (changed) => {
    renderPage();
    const destination = changed === 'Federation-Ziel' ? FED_NO_MEMO : DEST_PK;
    const confirm = await openPaymentReview(destination);
    if (changed === 'Federation-Ziel') {
      const other = Keypair.random().publicKey();
      hoisted.resolveOrValidateAccountMock.mockResolvedValue({ accountId: other, muxedAddress: null });
    } else {
      hoisted.loadAccountMock.mockImplementation(async (pk) => {
        if (pk === DEST_PK) throw new NotFoundError('Not Found', { status: 404 });
        return makeFundedAccount(pk);
      });
    }
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    try {
      fireEvent.click(confirm);
      await screen.findByText(/Die Zahlung hat sich seit der Prüfung geändert/);
      expect(sign).not.toHaveBeenCalled();
      expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Jetzt senden' })).not.toBeInTheDocument();
      fireEvent.click(await openPaymentReview(destination));
      await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
      expect(sign).toHaveBeenCalledTimes(1);
    } finally {
      sign.mockRestore();
    }
  });

  it('verwirft bei Sitzungssperre die offene Freigabe und verlangt erneut einen Key', async () => {
    renderPage();
    const oldConfirm = await openPaymentReview(DEST_PK);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 2000);
      act(() => {
        window.dispatchEvent(new Event('keydown'));
        vi.advanceTimersByTime(15 * 60 * 1000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(oldConfirm).not.toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    hoisted.getSessionSecretMock.mockResolvedValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).toBeInTheDocument());
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });
  // Review SF-3: die zweite Linie hinter dem Sperr-Listener. Ein vorher registrierter Listener unterdrueckt das
  // Sperr-Ereignis fuer die Seite, die Epoche steigt trotzdem; dann muessen die Epochen-Pruefungen allein greifen.
  function suppressLockListener() {
    const stop = (e) => e.stopImmediatePropagation();
    window.addEventListener(SESSION_LOCKED_EVENT, stop);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, stop);
  }

  it('SF-3: Sperre ohne Listener bei offenem Pruefdialog, Jetzt senden signiert nicht und fragt Horizon nicht', async () => {
    const restore = suppressLockListener();
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    try {
      renderPage();
      const confirm = await openPaymentReview(DEST_PK);
      act(() => { clearAllSessionSecrets(); });
      expect(confirm).toBeInTheDocument();
      const loadsBefore = hoisted.loadAccountMock.mock.calls.length;
      fireEvent.click(confirm);
      await new Promise((r) => setTimeout(r, 50));
      expect(hoisted.loadAccountMock.mock.calls.length).toBe(loadsBefore);
      expect(sign).not.toHaveBeenCalled();
      expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    } finally {
      sign.mockRestore();
      restore();
    }
  });

  it('SF-3: Sperre ohne Listener waehrend der Bau auf Horizon wartet, keine Signatur und kein Submit', async () => {
    const restore = suppressLockListener();
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    try {
      renderPage();
      const confirm = await openPaymentReview(DEST_PK);
      const original = hoisted.loadAccountMock.getMockImplementation();
      let release;
      const gate = new Promise((r) => { release = r; });
      let waiting = 0;
      hoisted.loadAccountMock.mockImplementation(async (pk) => { waiting += 1; await gate; return original(pk); });
      fireEvent.click(confirm);
      await waitFor(() => expect(waiting).toBeGreaterThan(0));
      act(() => { clearAllSessionSecrets(); });
      await act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); });
      await new Promise((r) => setTimeout(r, 50));
      expect(sign).not.toHaveBeenCalled();
      expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
    } finally {
      sign.mockRestore();
      restore();
    }
  });

  it('zeigt nach der Sperre weiterhin das Ergebnis eines bereits gestarteten Submits', async () => {
    let resolveSubmit;
    hoisted.submitTransactionSafelyMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSubmit = resolve;
    }));
    renderPage();
    fireEvent.click(await openPaymentReview(DEST_PK));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    act(() => { clearAllSessionSecrets(); });
    await act(async () => { resolveSubmit({ hash: 'skm08-submit-result' }); });
    expect(await screen.findByTestId('send-success-network')).toBeInTheDocument();
    expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1);
  });

});

describe('Zahlungsfreigabe SKM-09 bis SKM-11', () => {
  it('verknüpft die sichtbaren Beschriftungen mit den Eingabefeldern', () => {
    renderPage();
    for (const [role, name] of [['combobox', 'Asset'], ['combobox', 'Memo Typ'], ['textbox', 'Memo']]) {
      const field = screen.getByRole(role, { name });
      const label = screen.getByText(name, { selector: 'label' });
      expect(label.control).toBe(field);
      const clicked = vi.fn();
      field.addEventListener('click', clicked);
      fireEvent.click(label);
      expect(clicked).toHaveBeenCalledOnce();
    }
  });

  it.each([
    ['9999999999,0000001', false, '9.999.999.999,0000001', '9999999999.0000001'],
    ['1000000000,0000001', true, '1.000.000.000,0000001', '1000000000.0000001'],
    ['12,34', false, '12,34', '12.3400000'],
    ['0,9999999', true, '1', '1.0000000'],
    ['1', true, '1', '1.0000000'],
    ['1,0000001', true, '1,0000001', '1.0000001'],
    ['0,0000001', true, '0,0000002', '0.0000002', 1],
  ])('zeigt und baut den exakten Betrag %s', async (input, activation, display, exact, reserveStroops = 5000000) => {
    hoisted.reserveStroops.value = reserveStroops;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      if (activation && pk === DEST_PK) throw new NotFoundError('Not Found', { status: 404 });
      const account = makeFundedAccount(pk);
      account.balances[0].balance = '20000000000.0000000';
      return account;
    });
    renderPage();
    if (reserveStroops === 1) {
      await waitFor(() => expect(document.body.textContent).toContain('0,0000002 XLM sind'));
    }
    fireEvent.change(amountInput(), { target: { value: input } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    const dialog = await screen.findByTestId('send-review-dialog');
    const shown = within(dialog).getByText('Betrag:').nextElementSibling.textContent.trim();
    expect(shown.endsWith(display + ' XLM')).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt senden' }));
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledOnce());
    const [, tx] = hoisted.submitTransactionSafelyMock.mock.calls[0];
    const [op] = TransactionBuilder.fromXDR(tx.toXDR(), tx.networkPassphrase).operations;
    expect(activation ? op.startingBalance : op.amount).toBe(exact);
  });

  it.each([true, false])('prüft Typ und Textbytes vor der Signatur (Abweichung %s)', async (mismatch) => {
    const memo = mismatch ? '42' : ' Ä42 ';
    hoisted.resolveOrValidateAccountMock.mockResolvedValue({ accountId: DEST_PK, memoType: mismatch ? 'id' : 'text', memo });
    renderPage();
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe(memo));
    if (mismatch) fireEvent.change(memoTypeSelect(), { target: { value: 'text' } });
    fireEvent.change(amountInput(), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    const dialog = await screen.findByTestId('send-review-dialog');
    // Rand-Leerzeichen erscheinen im Pruefdialog als ␠ (Review SF-1), gesendet wird bytegenau.
    expect(dialog.textContent).toContain('Text ' + memo.replace(/^ | $/g, '\u27e8U+0020\u27e9'));
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    try {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt senden' }));
      if (mismatch) {
        await screen.findByTestId('send-memo-mismatch-dialog');
        expect(sign).not.toHaveBeenCalled();
        expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledOnce());
        const [, tx] = hoisted.submitTransactionSafelyMock.mock.calls[0];
        const decoded = TransactionBuilder.fromXDR(tx.toXDR(), tx.networkPassphrase);
        expect(decoded.memo.type).toBe('text');
        expect(Buffer.from(decoded.memo.value)).toEqual(Buffer.from(memo));
      }
    } finally { sign.mockRestore(); }
  });
});

it('verlangt nach geändertem Federation-Memo beim XDR-Bau eine neue Freigabe', async () => {
  renderPage();
  fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
  await waitFor(() => expect(memoInput().value).toBe('999'));
  fireEvent.change(amountInput(), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
  const confirm = await screen.findByRole('button', { name: 'Jetzt senden' });
  hoisted.feeStatsHook.fn = () => hoisted.resolveOrValidateAccountMock.mockResolvedValue({
    accountId: DEST_PK, memo: '999', memoType: 'text',
  });
  const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
  try {
    fireEvent.click(confirm);
    await screen.findByText(/Die Zahlung hat sich seit der Prüfung geändert/);
    expect(sign).not.toHaveBeenCalled();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  } finally { sign.mockRestore(); }
});

it('übernimmt beim Empfängerwechsel auch einen neuen Memo-Typ bei gleichem Wert', async () => {
  hoisted.resolveOrValidateAccountMock.mockImplementation(async (dest) => ({
    accountId: DEST_PK, memo: '42', memoType: dest === FED_WITH_MEMO ? 'id' : 'text',
  }));
  renderPage();
  fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
  await waitFor(() => expect(memoTypeSelect().value).toBe('id'));
  fireEvent.change(destInput(), { target: { value: FED_NO_MEMO } });
  await waitFor(() => expect(memoTypeSelect().value).toBe('text'));
  expect(memoInput().value).toBe('42');
});

// Review SFX-1, SFX-2, SFX-7 (14.12.2026): Die Multisig-Auswahl zeigt das Ziel, fuer das gebaut und signiert wird, und
// bricht ab, wenn es nicht das im Formular angezeigte ist (Variante a). Abbrechen, Netzwechsel und Sperre beenden den
// laufenden Ablauf vor Signatur, POST und Export. Fehler beim Bau stehen am Formular, nicht hinter der Auswahl.
describe('SFX Gruppe 1: Multisig-Auswahl', () => {
  const FED_SWITCH = 'wechsel*example.com';
  const TARGET_A = Keypair.random().publicKey();
  const TARGET_B = Keypair.random().publicKey();
  const CHANGED = /Das Ziel hat sich geändert, seit es im Formular angezeigt wurde/;
  let fedTarget;
  let holdBuild;
  let held;

  beforeEach(() => {
    fedTarget = TARGET_A;
    holdBuild = false;
    held = [];
    hoisted.resolveOrValidateAccountMock.mockImplementation(async (input) => {
      if (input === FED_SWITCH) return { accountId: fedTarget, muxedAddress: null, address: fedTarget };
      return { accountId: input, muxedAddress: null, address: input };
    });
    hoisted.loadAccountMock.mockImplementation((pk) => new Promise((resolve) => {
      const done = () => {
        const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
        if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
        resolve(acct);
      };
      // Nur der Bau (Quellkonto nach Weiter) wird angehalten.
      if (holdBuild && pk === SENDER.publicKey) held.push(done); else done();
    }));
  });
  afterEach(async () => {
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    writeAccountEntry('TESTNET', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    vi.unstubAllGlobals();
  });

  function jobFetch() {
    const fetchMock = vi.fn(async (_u, init = {}) => ({ ok: true, json: async () => ({ ...createdJobFields(init), id: 'job-1', requiredWeight: 2 }) }));
    vi.stubGlobal('fetch', fetchMock);
    return () => fetchMock.mock.calls.filter(([u]) => String(u).includes('multisig/jobs'));
  }

  async function openChoice({ destination = DEST_PK, xdr = false } = {}) {
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: destination } });
    if (destination === FED_SWITCH) {
      // Formular zeigt das aufgeloeste Konto A.
      await waitFor(() => expect(screen.getByText(TARGET_A)).toBeInTheDocument(), { timeout: 3000 });
    }
    return async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
      await screen.findByText('XDR exportieren (nicht senden)');
      if (xdr) fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
      return screen.getByTestId('multisig-signing-options');
    };
  }

  it.each([['Job', false], ['XDR-Export', true]])('SFX-1 %s: Federation liefert ab Senden B, Auswahl zeigt B, Weiter bricht ab', async (_n, xdr) => {
    const jobCalls = jobFetch();
    const send = await openChoice({ destination: FED_SWITCH, xdr });
    fedTarget = TARGET_B;
    const dialog = await send();
    // Vor dem Klick sichtbar: das Ziel, fuer das signiert wuerde, samt Federation-Name.
    expect(within(dialog).getByTestId('multisig-selection-recipient')).toHaveTextContent(TARGET_B);
    expect(within(dialog).getByText(FED_SWITCH)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    const alert = await screen.findByTestId('send-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(CHANGED);
    expect(screen.queryByTestId('multisig-signing-options')).not.toBeInTheDocument();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(jobCalls()).toHaveLength(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    // Das Formular loest neu auf und zeigt jetzt B.
    await waitFor(() => expect(screen.getByText(TARGET_B)).toBeInTheDocument(), { timeout: 3000 });
  });

  it('SFX-1 Gegenprobe: unveraendertes Federation-Ziel, Job mit genau diesem Ziel und einer gueltigen Signatur', async () => {
    const jobCalls = jobFetch();
    const send = await openChoice({ destination: FED_SWITCH });
    const dialog = await send();
    expect(within(dialog).getByTestId('multisig-selection-recipient')).toHaveTextContent(TARGET_A);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(jobCalls()).toHaveLength(1));
    const body = JSON.parse(jobCalls()[0][1].body);
    const tx = TransactionBuilder.fromXDR(body.txXdr, Networks.PUBLIC);
    expect(tx.operations[0].destination).toBe(TARGET_A);
    expect(tx.signatures).toHaveLength(1);
    expect(Keypair.fromPublicKey(SENDER.publicKey).verify(tx.hash(), tx.signatures[0].signature)).toBe(true);
  });

  it('SFX-1: G-Eingabe, Auswahl zeigt genau dieses Ziel', async () => {
    jobFetch();
    const send = await openChoice();
    const dialog = await send();
    expect(within(dialog).getByTestId('multisig-selection-recipient')).toHaveTextContent(DEST_PK);
  });

  it.each([['Job', false], ['XDR-Export', true]])('SFX-2 %s: Abbrechen waehrend des Baus, danach keine Signatur, kein POST, kein Export', async (_n, xdr) => {
    const jobCalls = jobFetch();
    const send = await openChoice({ xdr });
    const dialog = await send();
    holdBuild = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByTestId('multisig-signing-options')).not.toBeInTheDocument();
    await act(async () => { held.splice(0).forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 30)); });
    expect(jobCalls()).toHaveLength(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
  });

  it('SFX-2 Job: Escape waehrend des Baus bricht ebenso ab', async () => {
    const jobCalls = jobFetch();
    const send = await openChoice();
    const dialog = await send();
    holdBuild = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('multisig-signing-options')).not.toBeInTheDocument());
    await act(async () => { held.splice(0).forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 30)); });
    expect(jobCalls()).toHaveLength(0);
  });

  it.each([['Job', false], ['XDR-Export', true]])('SFX-2 %s: Netzwechsel hin und zurueck waehrend des Baus, danach keine Signatur, kein POST, kein Export', async (_n, xdr) => {
    const jobCalls = jobFetch();
    const send = await openChoice({ xdr });
    const dialog = await send();
    holdBuild = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await act(async () => {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    });
    await act(async () => { held.splice(0).forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 30)); });
    expect(jobCalls()).toHaveLength(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it.each([['Job', false], ['XDR-Export', true]])('SFX-2 Gegenprobe %s: ohne Abbruch nach angehaltenem Bau angelegt bzw. exportiert', async (_n, xdr) => {
    const jobCalls = jobFetch();
    const send = await openChoice({ xdr });
    const dialog = await send();
    holdBuild = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await act(async () => { held.splice(0).forEach((fn) => fn()); });
    if (xdr) expect(await screen.findByText('XDR vorbereitet (nicht gesendet)')).toBeInTheDocument();
    else await waitFor(() => expect(jobCalls()).toHaveLength(1));
  });

  it.each([['in der Vorpruefung', false], ['erst beim Bau', true]])('SFX-7: Memo-Pflicht %s, Fehler als Alert am Formular, Auswahl geschlossen', async (_n, atBuild) => {
    const jobCalls = jobFetch();
    const send = await openChoice();
    const dialog = await send();
    let requireMemo = !atBuild;
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) {
        makeTwoOfTwo(acct);
        // Der Bau laedt das Quellkonto nach allen Vorpruefungen.
        requireMemo = true;
      } else if (requireMemo) acct.data_attr = { 'config.memo_required': 'MQ==' };
      return acct;
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    const alert = await screen.findByTestId('send-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(/Bitte das Memo eintragen/);
    expect(screen.queryByTestId('multisig-signing-options')).not.toBeInTheDocument();
    expect(jobCalls()).toHaveLength(0);
  });
});

describe('SFX-2: Trotzdem senden nach dem Memo-Dialog im Job-Weg', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function openMismatch() {
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
      return acct;
    });
    let resolveJob;
    let jobInit = {};
    const fetchMock = vi.fn((url, init = {}) => (String(url).includes('multisig/jobs')
      ? new Promise((r) => { jobInit = init; resolveJob = r; })
      : Promise.resolve({ ok: true, json: async () => ({}) })));
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: FED_WITH_MEMO } });
    await waitFor(() => expect(memoInput().value).toBe('999'), { timeout: 3000 });
    fireEvent.change(memoInput(), { target: { value: '111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    await screen.findByText('Federation-Memo prüfen');
    return {
      jobCalls: () => fetchMock.mock.calls.filter(([u]) => String(u).includes('multisig/jobs')),
      finish: () => resolveJob?.({ ok: true, json: async () => ({ ...createdJobFields(jobInit), id: 'job-1', requiredWeight: 2 }) }),
    };
  }

  it('Fortsetzung laeuft mit Ablaufsperre und Navigationswaechter', async () => {
    const job = await openMismatch();
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Trotzdem senden' }));
    await waitFor(() => expect(job.jobCalls()).toHaveLength(1));
    expect(hasNavigationGuard()).toBe(true);
    await act(async () => { job.finish(); });
    await waitFor(() => expect(hasNavigationGuard()).toBe(false));
  });

  // Bestand (schon vor SFX-2 so, keine Gegenprobe): Der Netzwechsel verwirft Memo-Dialog und Fortsetzung.
  it('Netzwechsel bei offenem Memo-Dialog: keine Fortsetzung, kein Job', async () => {
    const job = await openMismatch();
    await act(async () => {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    });
    const anyway = screen.queryByRole('button', { name: 'Trotzdem senden' });
    if (anyway) fireEvent.click(anyway);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(job.jobCalls()).toHaveLength(0);
  });
});

// Review SFX-3: Nur der letzte GET (Pruefung der gebauten Transaktion) liefert beschaedigte Kontodaten. Das SDK liess
// das durch; jetzt entsteht nichts, mit eigenem Text statt "Horizon antwortete nicht". Ebenso in der Vorpruefung.
describe('SFX-3: beschaedigte Kontodaten des Ziels', () => {
  const UNKNOWN = /unvollständige oder beschädigte Kontodaten/;
  let buildPhase;
  let destData;
  beforeEach(() => {
    buildPhase = false;
    destData = {};
    hoisted.loadAccountMock.mockImplementation(async (pk) => {
      const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
      if (pk === SENDER.publicKey) {
        makeTwoOfTwo(acct);
        if (buildPhase) destData = [];
      } else acct.data_attr = destData;
      return acct;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  async function openExport() {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
  }

  it('nur der letzte GET liefert data_attr als Array: kein XDR, eigener Text', async () => {
    await openExport();
    buildPhase = true;
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByTestId('send-error')).toHaveTextContent(UNKNOWN);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it('Vorpruefung mit beschaedigtem Eintrag (!!): kein XDR, eigener Text', async () => {
    destData = { 'config.memo_required': '!!' };
    await openExport();
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByTestId('send-error')).toHaveTextContent(UNKNOWN);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
  });

  it('Gegenprobe: gueltiger anderer Wert (MA==) wird exportiert', async () => {
    destData = { 'config.memo_required': 'MA==' };
    await openExport();
    fireEvent.click(screen.getByRole('button', { name: 'Weiter' }));
    expect(await screen.findByText('XDR vorbereitet (nicht gesendet)')).toBeInTheDocument();
  });
});

// Review SFY-1, SFY-7 (14.12.2026): Wechsel in einem anderen Tab hin und zurueck kommt als zwei storage-Ereignisse mit
// gleichem Endstand an; er bricht Job und Export trotzdem ab. Ein abgebrochener Ablauf stellt danach keine weiteren
// Anfragen mehr.
describe('SFY Gruppe 2: Zahlung senden', () => {
  let holdBuild;
  let held;
  let destLoads;
  beforeEach(() => {
    holdBuild = false;
    held = [];
    destLoads = 0;
    hoisted.loadAccountMock.mockImplementation((pk) => new Promise((resolve) => {
      const done = () => {
        const acct = makeFundedAccount(pk, pk === SENDER.publicKey ? { extraBalances: [SENDER_FOO_BALANCE] } : {});
        if (pk === SENDER.publicKey) makeTwoOfTwo(acct);
        resolve(acct);
      };
      if (pk !== SENDER.publicKey) destLoads += 1;
      if (holdBuild && pk === SENDER.publicKey) held.push(done); else done();
    }));
  });
  afterEach(async () => {
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    vi.unstubAllGlobals();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });
  const jobFetch = () => {
    const fetchMock = vi.fn(async (_u, init = {}) => ({ ok: true, json: async () => ({ ...createdJobFields(init), id: 'job-1', requiredWeight: 2 }) }));
    vi.stubGlobal('fetch', fetchMock);
    return () => fetchMock.mock.calls.filter(([u]) => String(u).includes('multisig/jobs'));
  };
  async function startHeldBuild(xdr) {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    await screen.findByText('XDR exportieren (nicht senden)');
    if (xdr) fireEvent.click(screen.getByRole('radio', { name: /XDR exportieren/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    const dialog = screen.getByTestId('multisig-signing-options');
    holdBuild = true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    return dialog;
  }
  const otherTabSwitchAndBack = () => act(() => {
    // Speicher steht schon wieder auf PUBLIC; beide Ereignisse kommen erst jetzt an.
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });

  it.each([['Job', false], ['XDR-Export', true]])('SFY-1 %s: Wechsel im anderen Tab hin und zurueck waehrend des Baus: nichts signiert, gesendet oder exportiert', async (_n, xdr) => {
    const jobCalls = jobFetch();
    await startHeldBuild(xdr);
    otherTabSwitchAndBack();
    await act(async () => { held.splice(0).forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 30)); });
    expect(jobCalls()).toHaveLength(0);
    expect(screen.queryByText('XDR vorbereitet (nicht gesendet)')).not.toBeInTheDocument();
    expect(screen.getByText(/Abgebrochen: Das Netz wurde gewechselt/)).toBeInTheDocument();
  });

  it('SFY-1 Gegenprobe: storage-Ereignis eines anderen Schluessels bricht nicht ab', async () => {
    const jobCalls = jobFetch();
    await startHeldBuild(false);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_XLM_PRICE', oldValue: '1', newValue: '2' })); });
    await act(async () => { held.splice(0).forEach((fn) => fn()); });
    await waitFor(() => expect(jobCalls()).toHaveLength(1));
  });

  it('SFY-1: ohne offene Bestaetigung kein Hinweis bei einem Wechsel im anderen Tab', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    otherTabSwitchAndBack();
    expect(screen.queryByText(/Abgebrochen: Das Netz wurde gewechselt/)).toBeNull();
  });

  it('SFY-7: nach Escape waehrend des Baus keine weiteren Anfragen zum Ziel', async () => {
    const jobCalls = jobFetch();
    const dialog = await startHeldBuild(false);
    const before = destLoads;
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await act(async () => { held.splice(0).forEach((fn) => fn()); await new Promise((r) => setTimeout(r, 30)); });
    expect(destLoads).toBe(before);
    expect(jobCalls()).toHaveLength(0);
  });
});

describe('SFZ Gruppe 2: Zahlung senden', () => {
  let createCalls;
  let mergeCalls;
  let holdDest;
  let heldDest;
  let destLoads;
  beforeEach(() => {
    createCalls = [];
    mergeCalls = [];
    holdDest = null;
    heldDest = [];
    destLoads = 0;
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    hoisted.loadAccountMock.mockImplementation((pk) => {
      if (pk === SENDER.publicKey) return Promise.resolve(makeTwoOfTwo(makeFundedAccount(pk)));
      destLoads += 1;
      const stack = String(new Error().stack || '');
      if (holdDest && holdDest(stack)) {
        return new Promise((resolve, reject) => { heldDest.push({ resolve: () => resolve(makeFundedAccount(pk)), reject }); });
      }
      return Promise.resolve(makeFundedAccount(pk));
    });
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/merge-signed-xdr')) {
        mergeCalls.push(u);
        return { ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] }) };
      }
      if (u.includes('multisig/jobs') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        createCalls.push(body);
        return { ok: true, json: async () => ({ id: `job-${createCalls.length}`, txXdrCurrent: body.txXdr, ...createdJobFields(init), collectedSigners: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });
  const chooseJob = async () => {
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    return screen.getByTestId('multisig-signing-options');
  };
  const otherTabSwitchAndBack = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });
  const SECRET_TITLE = 'Geben Sie den Quell-Secret-Key (S-Key) ein';
  const openSignNowWithTypedKey = async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    const dialog = await chooseJob();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.');
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText(SECRET_TITLE);
    const modal = screen.getByTestId('secret-key-modal');
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    return modal;
  };
  // Signaturen mit dem Key des Senders (lokale Signatur im Builder).
  const senderSignatures = () => {
    const spy = vi.spyOn(Keypair.prototype, 'sign');
    return () => spy.mock.instances.filter((kp) => kp.publicKey() === SENDER.publicKey).length;
  };

  it('SFZ-4: Wechsel im anderen Tab hin und zurueck bei gefuelltem Key-Dialog: Dialog zu, Ergebnis bleibt, kein Merge', async () => {
    await openSignNowWithTypedKey();
    otherTabSwitchAndBack();
    expect(screen.queryByText(SECRET_TITLE)).toBeNull();
    expect(await screen.findByText('Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.')).toBeInTheDocument();
    expect(mergeCalls).toHaveLength(0);
    // Erneut starten: frische, leere Eingabe.
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText(SECRET_TITLE);
    expect(within(screen.getByTestId('secret-key-modal')).getAllByPlaceholderText('z.B.')[0].value).toBe('');
  });

  it('SFZ-4 Gegenprobe: storage-Ereignis eines anderen Schluessels laesst den Dialog offen, Senden fuehrt zum Merge', async () => {
    const modal = await openSignNowWithTypedKey();
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_XLM_PRICE', oldValue: '1', newValue: '2' })); });
    expect(screen.getByText(SECRET_TITLE)).toBeInTheDocument();
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
  });

  it.each([
    ['Escape', (dialog) => fireEvent.keyDown(dialog, { key: 'Escape' })],
    ['Wechsel im anderen Tab hin und zurueck', () => otherTabSwitchAndBack()],
  ])('SFZ-13: %s waehrend der finalen Memo-Pruefung: keine Signatur, kein Job', async (_n, abort) => {
    const dialog = await chooseJob();
    const signs = senderSignatures();
    holdDest = (stack) => stack.includes('verifyMemoRequired');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(heldDest.length).toBe(1));
    abort(dialog);
    await act(async () => { heldDest.splice(0).forEach((h) => h.resolve()); await new Promise((r) => setTimeout(r, 30)); });
    expect(signs()).toBe(0);
    expect(createCalls).toHaveLength(0);
  });

  it('SFZ-13 Gegenprobe: ohne Abbruch genau eine Signatur und ein Job', async () => {
    const dialog = await chooseJob();
    const signs = senderSignatures();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(createCalls).toHaveLength(1));
    expect(signs()).toBe(1);
  });

  it('SFZ-8: Zeitlimit des Jobbaus waehrend der finalen Memo-Pruefung: auch die spaete Antwort ergibt keine Signatur', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const dialog = await chooseJob();
    const signs = senderSignatures();
    holdDest = (stack) => stack.includes('verifyMemoRequired');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(heldDest.length).toBe(1));
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
    await act(async () => { heldDest.splice(0).forEach((h) => h.resolve()); await vi.advanceTimersByTimeAsync(50); });
    expect(signs()).toBe(0);
    expect(createCalls).toHaveLength(0);
  });

  it('SFZ-9: Escape waehrend des Zielabrufs der Vorpruefung, danach voruebergehender Fehler: keine Wiederholung', async () => {
    const dialog = await chooseJob();
    holdDest = () => true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(heldDest.length).toBe(1));
    const before = destLoads;
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await act(async () => {
      heldDest.splice(0).forEach((h) => h.reject(Object.assign(new Error('Service Unavailable'), { response: { status: 503 } })));
      await new Promise((r) => setTimeout(r, 1300));
    });
    expect(destLoads).toBe(before);
    expect(createCalls).toHaveLength(0);
  });
});

describe('SGA Gruppe 2: Zahlung senden', () => {
  let createCalls;
  let mergeCalls;
  let mergeImpl;
  let jobGetImpl;
  let holdDest;
  let heldDest;
  let destLoads;
  beforeEach(() => {
    createCalls = [];
    mergeCalls = [];
    mergeImpl = null;
    jobGetImpl = null;
    holdDest = null;
    heldDest = [];
    destLoads = 0;
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    hoisted.loadAccountMock.mockImplementation((pk) => {
      if (pk === SENDER.publicKey) return Promise.resolve(makeTwoOfTwo(makeFundedAccount(pk)));
      destLoads += 1;
      const stack = String(new Error().stack || '');
      if (holdDest && holdDest(stack)) {
        return new Promise((resolve, reject) => { heldDest.push({ resolve: () => resolve(makeFundedAccount(pk)), reject }); });
      }
      return Promise.resolve(makeFundedAccount(pk));
    });
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/merge-signed-xdr')) {
        mergeCalls.push(u);
        if (mergeImpl) return mergeImpl(u);
        return { ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] }) };
      }
      if (u.includes('multisig/jobs') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        createCalls.push(body);
        return { ok: true, json: async () => ({ id: `job-${createCalls.length}`, txXdrCurrent: body.txXdr, ...createdJobFields(init), collectedSigners: [] }) };
      }
      if (/multisig\/jobs\/job-1$/.test(u) && jobGetImpl) return jobGetImpl();
      return { ok: false, json: async () => ({}) };
    }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });
  const NOT_SENT = 'Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.';
  const SECRET_TITLE = 'Geben Sie den Quell-Secret-Key (S-Key) ein';
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const chooseJob = async () => {
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    return screen.getByTestId('multisig-signing-options');
  };
  const otherTabSwitchAndBack = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });
  const jobHash = () => Buffer.from(TransactionBuilder.fromXDR(createCalls[0].txXdr, Networks.PUBLIC).hash()).toString('hex');
  // Job anlegen, Jetzt signieren im Ergebnisdialog, Key eintippen, Senden: Merge laeuft.
  const startSignNowMerge = async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    const dialog = await chooseJob();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await screen.findByText(NOT_SENT);
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText(SECRET_TITLE);
    const modal = screen.getByTestId('secret-key-modal');
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
  };
  const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const expectOutcomeNotNotSent = () => {
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    expect(screen.queryByText(SECRET_TITLE)).toBeNull();
  };
  const conflict = { ok: false, status: 409, json: async () => ({ error: 'submit_unclear' }) };

  it('SGA-2: Wechsel hin und zurueck waehrend des Merge, Antwort 409 unklar: offener Ausgang, danach Stand aus dem Job', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    otherTabSwitchAndBack();
    expect(await screen.findByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expectOutcomeNotNotSent();
    jobGetImpl = async () => ({ ok: true, status: 200, json: async () => ({ id: 'job-1', status: 'submit_unclear', txHash: jobHash(), collectedSigners: [] }) });
    await act(async () => { merge.release(conflict); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull());
    expectOutcomeNotNotSent();
  });

  it('SGA-2: Wechsel waehrend des Merge, 409 und Job nicht ladbar: Ausgang bleibt offen, kein Jetzt signieren', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    otherTabSwitchAndBack();
    await act(async () => { merge.release(conflict); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expectOutcomeNotNotSent();
  });

  it('SGA-2: Wechsel waehrend des Merge, 409 bereits gesendet: Stand mit fremdem Hash wird nicht uebernommen', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    otherTabSwitchAndBack();
    jobGetImpl = async () => ({ ok: true, status: 200, json: async () => ({ id: 'job-1', status: 'pending_signatures', txHash: 'f'.repeat(64) }) });
    await act(async () => { merge.release({ ok: false, status: 409, json: async () => ({ error: 'submitted_success' }) }); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expectOutcomeNotNotSent();
  });

  it('SGA-2: Verbindung verloren beim Merge (ohne Wechsel): offener Ausgang statt noch nicht gesendet', async () => {
    mergeImpl = () => Promise.reject(new TypeError('Failed to fetch'));
    await startSignNowMerge();
    await settle();
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expectOutcomeNotNotSent();
  });

  it('SGA-2 Gegenprobe: Wechsel waehrend des Merge, Erfolg: Dialog mit Stand aus der Antwort, kein offener Ausgang', async () => {
    const merge = hold();
    let mergeUrl = '';
    mergeImpl = (u) => { mergeUrl = u; return merge.promise; };
    await startSignNowMerge();
    otherTabSwitchAndBack();
    await act(async () => {
      merge.release({ ok: true, status: 200, json: async () => ({ ...mergedJobFields(mergeUrl, createCalls), status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] }) });
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull());
    expect(screen.getByText(NOT_SENT)).toBeInTheDocument();
  });

  it('SGA-2 Gegenprobe: 400 ohne Wechsel bleibt eine Fehlermeldung in der Key-Abfrage', async () => {
    mergeImpl = async () => ({ ok: false, status: 400, json: async () => ({ error: 'account_mismatch' }) });
    await startSignNowMerge();
    await settle();
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
  });

  // Review SGA-7: Merken nach dem Merge mit echter Verschluesselung; das Verschluesseln wird angehalten.
  const holdEncrypt = () => {
    const orig = crypto.subtle.encrypt.bind(crypto.subtle);
    const gate = hold();
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => { await gate.promise; return orig(...args); });
    return { gate, spy };
  };

  it.each([
    ['Wechsel im anderen Tab hin und zurueck', () => otherTabSwitchAndBack()],
    ['Seite verlassen', () => cleanup()],
  ])('SGA-7: %s waehrend des Merkens nach dem Merge: nichts gemerkt', async (_n, change) => {
    const { gate, spy } = holdEncrypt();
    await startSignNowMerge();
    await waitFor(() => expect(spy).toHaveBeenCalled());
    change();
    await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  it('SGA-7 Gegenprobe: ohne Aenderung ist der Key nach dem Merge gemerkt', async () => {
    const { gate, spy } = holdEncrypt();
    await startSignNowMerge();
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(hasSessionSecrets(SENDER.publicKey)).toBe(true));
  });

  it('SGA-11: Zeitlimit der Memo-Vorpruefung, danach voruebergehender Fehler: kein weiterer Zielabruf', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const dialog = await chooseJob();
    holdDest = () => true;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiter' }));
    await waitFor(() => expect(heldDest.length).toBe(1));
    const before = destLoads;
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
    await act(async () => {
      heldDest.splice(0).forEach((h) => h.reject(Object.assign(new Error('Service Unavailable'), { response: { status: 503 } })));
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(destLoads).toBe(before);
    expect(createCalls).toHaveLength(0);
  });
});

describe('SGA-12: Direktversand nach Verlassen der Seite', () => {
  async function openPaymentReview() {
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    return screen.findByRole('button', { name: 'Jetzt senden' });
  }
  afterEach(() => { vi.restoreAllMocks(); });

  it('Verlassen waehrend der finalen Memo-Pruefung: keine lokale Signatur, kein Senden', async () => {
    renderPage();
    const confirm = await openPaymentReview();
    const held = [];
    hoisted.loadAccountMock.mockImplementation((pk) => {
      if (pk === DEST_PK && String(new Error().stack || '').includes('verifyMemoRequired')) {
        return new Promise((resolve) => { held.push(() => resolve(makeFundedAccount(pk))); });
      }
      return Promise.resolve(makeFundedAccount(pk));
    });
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    fireEvent.click(confirm);
    await waitFor(() => expect(held.length).toBe(1));
    cleanup();
    await act(async () => { held.splice(0).forEach((r) => r()); await new Promise((r) => setTimeout(r, 50)); });
    expect(sign).not.toHaveBeenCalled();
    expect(hoisted.submitTransactionSafelyMock).not.toHaveBeenCalled();
  });

  it('Gegenprobe: ohne Verlassen eine Signatur und ein Senden', async () => {
    renderPage();
    const confirm = await openPaymentReview();
    const sign = vi.spyOn(Keypair.prototype, 'signDecorated');
    fireEvent.click(confirm);
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    expect(sign).toHaveBeenCalledTimes(1);
  });
});

describe('SGB Gruppe 3: Merge-Ausgang in Zahlung senden', () => {
  let createCalls;
  let mergeCalls;
  let mergeImpl;
  let jobGetImpl;
  let createPatch;
  let createGate;
  beforeEach(() => {
    createGate = null;
    createCalls = [];
    mergeCalls = [];
    mergeImpl = null;
    jobGetImpl = null;
    createPatch = (b) => b;
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    hoisted.loadAccountMock.mockImplementation((pk) => Promise.resolve(pk === SENDER.publicKey ? makeTwoOfTwo(makeFundedAccount(pk)) : makeFundedAccount(pk)));
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/merge-signed-xdr')) {
        mergeCalls.push(u);
        if (mergeImpl) return mergeImpl(u);
        return { ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] }) };
      }
      if (u.includes('multisig/jobs') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        createCalls.push(body);
        if (createGate) await createGate;
        return { ok: true, json: async () => {
          const out = createPatch({ id: `job-${createCalls.length}`, txXdrCurrent: body.txXdr, ...createdJobFields(init), collectedSigners: [] });
          if (out === BAD_JSON) throw new SyntaxError('Unexpected end of JSON input');
          return out;
        } };
      }
      if (/multisig\/jobs\/job-1$/.test(u) && jobGetImpl) return jobGetImpl();
      return { ok: false, json: async () => ({}) };
    }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    const { resetAccountSendGuardMemory, writeAccountEntry } = await import('../../utils/submitGuard/accountSendGuard.js');
    writeAccountEntry('PUBLIC', SENDER.publicKey, null);
    resetAccountSendGuardMemory();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });
  const NOT_SENT = 'Multisig-Job wurde erstellt. Die Transaktion wurde noch nicht gesendet.';
  const SECRET_TITLE = 'Geben Sie den Quell-Secret-Key (S-Key) ein';
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const otherTabSwitchAndBack = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });
  const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const job1 = () => ({ id: 'job-1', txHash: hashOfXdr(createCalls[0].txXdr) });
  const jobGet = (body) => { jobGetImpl = async () => ({ ok: true, status: 200, json: async () => body }); };
  const createJobResult = async ({ waitForDialog = true } = {}) => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    const view = renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(within(screen.getByTestId('multisig-signing-options')).getByRole('button', { name: 'Weiter' }));
    if (waitForDialog) await screen.findByTestId('multisig-result-dialog');
    await waitFor(() => expect(createCalls).toHaveLength(1));
    return view;
  };
  const startSignNowMerge = async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.change(amountInput(), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Multisig-Job erstellen/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Weiter' })).not.toBeDisabled());
    fireEvent.click(within(screen.getByTestId('multisig-signing-options')).getByRole('button', { name: 'Weiter' }));
    await screen.findByText(NOT_SENT);
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText(SECRET_TITLE);
    const modal = screen.getByTestId('secret-key-modal');
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await waitFor(() => expect(mergeCalls).toHaveLength(1));
  };
  const expectOpen = () => {
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  };
  const conflict = { ok: false, status: 409, json: async () => ({ ok: false, error: 'submit_unclear' }) };

  // Review SGB-7: nur ein klaerender Stand mit passender ID und lokalem Hash hebt den offenen Ausgang auf.
  it.each([
    ['ohne ID', () => ({ txHash: job1().txHash, status: 'pending_signatures' })],
    ['offen ohne eigene Signatur', () => ({ ...job1(), status: 'pending_signatures', collectedSigners: [] })],
    ['leerer Status', () => ({ ...job1(), status: '' })],
    ['fremder Hash', () => ({ id: 'job-1', txHash: 'f'.repeat(64), status: 'submitted_success' })],
    ['unklar mit ausstehender Pruefung', () => ({ ...job1(), status: 'submit_unclear', ledgerCheckPending: true })],
    // Review SGD-4: nach submit_unclear widerlegt ein offener Stand den Versand nicht, auch mit eigener Signatur.
    ['offen mit eigener Signatur', () => ({ ...job1(), status: 'pending_signatures', collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] })],
  ])('SGB-7: 409, nachgeladener Stand %s: Ausgang bleibt offen', async (_n, body) => {
    mergeImpl = async () => { jobGet(body()); return conflict; };
    await startSignNowMerge();
    await settle();
    expectOpen();
  });

  it.each([
    // Review SGC-2: nach ausdruecklichem submit_unclear nur als belastbare Klaerung mit resolvedAt.
    // Review SGF-14: wie beide Server mit beiden Zeitfeldern.
    ['abgelaufen und geklaert', () => ({ ...job1(), status: 'expired', resolvedAt: '2026-12-15T10:00:00.000Z', ledgerCheckedAt: '2026-12-15T10:00:00.000Z' })],
    ['unklar gesendet', () => ({ ...job1(), status: 'submit_unclear' })],
  ])('SGB-7: 409, nachgeladener Stand %s: geklaert, kein Jetzt signieren', async (_n, body) => {
    mergeImpl = async () => { jobGet(body()); return conflict; };
    await startSignNowMerge();
    await waitFor(() => expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull());
    const signNow = screen.queryByTestId('multisig-result-sign-now');
    if (signNow) expect(signNow).toBeDisabled();
  });

  // Review SGB-8: Fehler nach moeglichem Senden und unbrauchbare Erfolgsantworten.
  it.each([
    ['500 nach dem Senden', async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'multisig.jobs.save_failed_after_submit' }) })],
    ['200 mit kaputtem JSON', async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })],
    ['200 mit fremder ID', async () => ({ ok: true, status: 200, json: async () => ({ ...job1(), id: 'job-9', status: 'pending_signatures' }) })],
    ['502 Gateway', async () => ({ ok: false, status: 502, json: async () => ({}) })],
  ])('SGB-8: %s: offener Ausgang, nichts gemerkt', async (_n, reply) => {
    sessionStorage.clear();
    mergeImpl = reply;
    await startSignNowMerge();
    await settle();
    expectOpen();
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  it('SGB-8 Gegenprobe: gepruefte Erfolgsantwort zeigt den Stand und merkt', async () => {
    sessionStorage.clear();
    await startSignNowMerge();
    await waitFor(() => expect(hasSessionSecrets(SENDER.publicKey)).toBe(true));
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
    expect(screen.getByText(NOT_SENT)).toBeInTheDocument();
  });

  // Review SGB-9: Zurueck nach der Zeitfreigabe und Sperre waehrend des POST.
  it('SGB-9: Zurueck nach der Zeitfreigabe: offener Ausgang statt alter Stand, spaeter 409 bleibt offen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    await act(async () => { vi.advanceTimersByTime(61000); });
    fireEvent.click(screen.getByTestId('secret-key-back'));
    expectOpen();
    await act(async () => { merge.release(conflict); await Promise.resolve(); await vi.advanceTimersByTimeAsync(50); });
    expectOpen();
  });

  it('SGB-9: Sperre waehrend des POST, danach 409: offener Ausgang', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    act(() => { clearAllSessionSecrets(); });
    await act(async () => { merge.release(conflict); await new Promise((r) => setTimeout(r, 30)); });
    expectOpen();
  });

  // Review SGB-10.
  it('SGB-10: dauerhafter Netzwechsel waehrend des Merge: der offene Ausgang bleibt sichtbar', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    await act(async () => {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
    });
    await settle();
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    await act(async () => { merge.release(conflict); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
  });

  it('SGB-10: Wechsel nach der Erfolgsantwort ersetzt den bekannten Stand nicht', async () => {
    const orig = crypto.subtle.encrypt.bind(crypto.subtle);
    const gate = hold();
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => { await gate.promise; return orig(...args); });
    mergeImpl = async (u) => ({ ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'submitted_success', submittedResult: { hash: mergedJobFields(u, createCalls).txHash, ledger: 7 }, collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] }) });
    await startSignNowMerge();
    await waitFor(() => expect(spy).toHaveBeenCalled());
    otherTabSwitchAndBack();
    await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId('multisig-result-submitted')).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  it('SGB-10: geschlossener offener Dialog oeffnet sich durch eine spaete Antwort nicht wieder', async () => {
    const merge = hold();
    mergeImpl = () => merge.promise;
    await startSignNowMerge();
    otherTabSwitchAndBack();
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    const closers = screen.getAllByRole('button', { name: 'Schließen' });
    fireEvent.click(closers[closers.length - 1]);
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
    await act(async () => { merge.release(conflict); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
  });

  // ---- SGC Gruppe H2a ----
  const OWN = [{ publicKey: SENDER.publicKey, weight: 1 }];
  const mergeReply = (body) => { mergeImpl = async (u) => ({ ok: true, status: 200, json: async () => withJobHash({ ...mergedJobFields(u, createCalls), ...body }) }); };

  // Review SGC-2: Endzustand nach einem Sendeversuch (beide Server: tx_too_late -> expired, tx_bad_seq -> obsolete_seq).
  it.each([
    ['obsolete_seq', 'tx_bad_seq', true],
    ['expired', 'tx_too_late', false],
  ])('SGC-2: Merge 200 mit %s nach Sendeversuch: Sendeversuch abgelehnt mit Grund, nie noch nicht gesendet', async (status, reason, seqHint) => {
    // F-3-Form beider Server: Fehlertext und result_codes (Review SGD-11, SGD-19).
    mergeReply({ status, submittedResult: { error: reason, detail: { message: reason, extras: { result_codes: { transaction: reason } } } }, collectedSigners: OWN });
    await startSignNowMerge();
    const box = await screen.findByTestId('multisig-result-attempt-rejected');
    expect(box).toHaveTextContent(i18n.t(`multisig:confirm.result.job.attemptRejected.${status}`));
    expect(box).toHaveTextContent(i18n.t('multisig:confirm.result.job.attemptReason', { reason }));
    expect(!!screen.queryByTestId('multisig-result-seq-check')).toBe(seqHint);
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByText(i18n.t('multisig:prepare.notSentHint'))).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    await settle();
    expect(mergeCalls).toHaveLength(1);
  });

  it.each([
    ['abgelaufen ohne resolvedAt', () => ({ ...job1(), status: 'expired' })],
    ['Sequence verbraucht ohne resolvedAt', () => ({ ...job1(), status: 'obsolete_seq', submittedResult: { error: 'tx_bad_seq' } })],
    ['abgelehnt', () => ({ ...job1(), status: 'rejected' })],
    ['abgelehnt mit resolvedAt', () => ({ ...job1(), status: 'rejected', resolvedAt: '2026-12-15T10:00:00.000Z' })],
    ['Sequence verbraucht mit unlesbarem resolvedAt', () => ({ ...job1(), status: 'obsolete_seq', resolvedAt: '0' })],
  ])('SGC-2: 409 submit_unclear, nachgeladen %s: Ausgang bleibt offen', async (_n, body) => {
    mergeImpl = async () => { jobGet(body()); return conflict; };
    await startSignNowMerge();
    await settle();
    expectOpen();
    expect(mergeCalls).toHaveLength(1);
  });

  it('SGC-2: 409 submit_unclear, belastbar geklaert obsolete_seq: Endzustand mit ADR-0014-Hinweis', async () => {
    mergeImpl = async () => { jobGet({ ...job1(), status: 'obsolete_seq', resolvedAt: '2026-12-15T10:00:00+00:00', ledgerCheckedAt: '2026-12-15T10:00:00+00:00' }); return conflict; };
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-ended')).toHaveTextContent(i18n.t('multisig:job.statusHelp.obsolete_seq'));
    expect(screen.getByTestId('multisig-result-seq-check')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('SGC-2: 409 ohne submit_unclear (vor dem Senden abgelaufen), nachgeladen expired: Endzustand, nie noch nicht gesendet', async () => {
    mergeImpl = async () => { jobGet({ ...job1(), status: 'expired' }); return { ok: false, status: 409, json: async () => ({ ok: false, error: 'expired' }) }; };
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-ended')).toHaveTextContent(i18n.t('multisig:job.statusHelp.expired'));
    expect(screen.queryByTestId('multisig-result-attempt-rejected')).toBeNull();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  // Review SGC-7: 200 ohne den eigenen Signer: keine Erfolgsaussage, nichts gemerkt.
  it.each([
    ['leere Liste', []],
    ['nur ein anderer Signer', [{ publicKey: 'G' + 'B'.repeat(55), weight: 1 }]],
    ['Liste fehlt', undefined],
  ])('SGC-7: Merge 200 mit %s: Signatur nicht uebernommen, nichts gemerkt', async (_n, signers) => {
    sessionStorage.clear();
    mergeReply({ status: 'pending_signatures', ...(signers ? { collectedSigners: signers } : {}) });
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-signature-not-accepted')).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:confirm.result.job.noNewSignature'))).toBeNull();
    await settle();
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  it('SGC-7: Versandstatus bleibt sichtbar, auch wenn der eigene Signer fehlt', async () => {
    sessionStorage.clear();
    mergeReply({ status: 'submitted_success', submittedResult: { hash: JOB_TX_HASH, ledger: 7 }, collectedSigners: [] });
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-submitted')).toBeInTheDocument();
    expect(screen.getByTestId('multisig-result-signature-not-accepted')).toBeInTheDocument();
    await settle();
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  // Review SGC-8: ohne gueltiges Token aus der Anlage kein Jetzt signieren, keine Signatur, kein Merge.
  it.each([
    ['kurz', (b) => ({ ...b, accessToken: 'tok' })],
    ['fehlend', (b) => { const c = { ...b }; delete c.accessToken; return c; }],
    ['kein Text', (b) => ({ ...b, accessToken: { v: TEST_JOB_TOKEN } })],
  ])('SGC-8: Anlage mit Token %s: kein Jetzt signieren, Hinweis auf Zum Job', async (_n, patch) => {
    createPatch = patch;
    await createJobResult();
    expect(screen.getByText(NOT_SENT)).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    expect(screen.getByTestId('multisig-result-access-missing')).toBeInTheDocument();
    expect(mergeCalls).toHaveLength(0);
  });

  it('SGC-8 Gegenprobe: gueltiges Token aus der Anlage: Jetzt signieren angeboten', async () => {
    await createJobResult();
    expect(screen.getByTestId('multisig-result-sign-now')).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-result-access-missing')).toBeNull();
  });

  // Review SGC-9: ungepruefte oder unvollstaendig gepruefte Antworten geben nichts frei.
  it.each([
    ['ohne Status', (b) => { const c = { ...b }; delete c.status; return c; }],
    ['unbekannter Status', (b) => ({ ...b, status: 'weird' })],
    ['fremder Hash', (b) => ({ ...b, txHash: 'f'.repeat(64) })],
    ['ok false', (b) => ({ ...b, ok: false })],
    ['widerspruechliche IDs', (b) => ({ ...b, jobId: 'job-9' })],
  ])('SGC-9: Anlage %s: offener Ausgang, kein noch nicht gesendet, kein Jetzt signieren', async (_n, patch) => {
    createPatch = patch;
    await createJobResult();
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it.each([
    ['liveCheckIncomplete null', { liveCheckIncomplete: null }],
    ['liveCheckIncomplete true', { liveCheckIncomplete: true }],
    ['ledgerCheckPending "false"', { ledgerCheckPending: 'false' }],
  ])('SGC-9: Anlage mit %s: Pruefhinweis statt noch nicht gesendet, kein Jetzt signieren', async (_n, extra) => {
    createPatch = (b) => ({ ...b, ...extra });
    await createJobResult();
    expect(screen.getByTestId('multisig-result-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
  });

  it('SGC-9: Merge 200 mit liveCheckIncomplete null: kein Jetzt signieren, nichts gemerkt', async () => {
    sessionStorage.clear();
    mergeReply({ status: 'pending_signatures', collectedSigners: OWN, liveCheckIncomplete: null });
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    await settle();
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  // Review SGC-10: Zurueck im offenen Ergebnis beendet den Dialog wie Schliessen.
  it.each([
    ['409', () => conflict],
    ['200', (u) => ({ ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'pending_signatures', collectedSigners: OWN }) })],
    ['Transportfehler', () => { throw new TypeError('Failed to fetch'); }],
  ])('SGC-10: Zurueck im offenen Ergebnis, spaete %s: Dialog kommt nicht wieder, Auswahl bleibt', async (_n, reply) => {
    const merge = hold();
    mergeImpl = (u) => merge.promise.then(() => reply(u));
    await startSignNowMerge();
    otherTabSwitchAndBack();
    expect(screen.getByTestId('multisig-result-outcome-open')).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('multisig-result-dialog')).getByRole('button', { name: 'Zurück' }));
    expect(screen.queryByTestId('multisig-result-dialog')).toBeNull();
    await act(async () => { merge.release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.queryByTestId('multisig-result-dialog')).toBeNull();
    expect(screen.getByTestId('multisig-signing-options')).toBeInTheDocument();
    expect(mergeCalls).toHaveLength(1);
  });

  // Review SGC-21: gemeinsame Netzepoche vom Bestaetigen bis zum Schreibvorgang. Erwartet 0/0/0/1 Schreibvorgaenge.
  it.each([
    ['falsches Ereignisdetail bei unveraendertem Speicher', () => act(() => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' })); }), false],
    ['Wechsel im anderen Tab hin und zurueck', () => otherTabSwitchAndBack(), false],
    ['Sperre', () => act(() => { clearAllSessionSecrets(); }), false],
    ['ohne Aenderung', () => Promise.resolve(), true],
  ])('SGC-21: %s waehrend des Merge', async (_n, during, expected) => {
    sessionStorage.clear();
    // Review SGD-18: tatsaechliche Schreibvorgaenge in die verschluesselte Map zaehlen, nicht nur den Endzustand.
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const mapWrites = () => setItem.mock.calls.filter(([key]) => String(key).startsWith('stm.session.secrets.')).length;
    const merge = hold();
    mergeImpl = (u) => merge.promise.then(() => ({ ok: true, status: 200, json: async () => ({ ...mergedJobFields(u, createCalls), status: 'pending_signatures', collectedSigners: OWN }) }));
    await startSignNowMerge();
    await during();
    await act(async () => { merge.release(); await new Promise((r) => setTimeout(r, 30)); });
    await settle(50);
    expect(mergeCalls).toHaveLength(1);
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(expected);
    expect(mapWrites()).toBe(expected ? 1 : 0);
    setItem.mockRestore();
  });

  // ---- SGD Gruppe J3 ----
  // Review SGD-9: verworfene Anlageantwort setzt keinen Versandvermerk und liefert weder Hash noch XDR.
  it.each([
    // Review SGE-18: je Fall ein Wert geaendert, dazu ein fremdes XDR, das nie uebernommen werden darf.
    ['ok false mit gesendet', (b) => ({ ...b, ok: false, status: 'submitted_success', txXdrCurrent: FOREIGN_XDR() })],
    ['fremder Hash mit gesendet', (b) => ({ ...b, txHash: 'f'.repeat(64), status: 'submitted_success', txXdrCurrent: FOREIGN_XDR() })],
  ])('SGD-9: Anlage %s: offener Anlageausgang, kein Vermerk gesendet, lokaler Hash', async (_n, patch) => {
    createPatch = patch;
    await createJobResult();
    expect(screen.getByTestId('multisig-result-outcome-open')).toHaveTextContent(i18n.t('multisig:confirm.result.job.outcomeOpenCreate'));
    expect(screen.getByText(hashOfXdr(createCalls[0].txXdr))).toBeInTheDocument();
    expect(screen.queryByText('f'.repeat(64))).toBeNull();
    // Review SGF-14: behalten wird das lokal gebaute XDR, nicht das fremde aus der verworfenen Antwort.
    expect(hoisted.resultDialogProps.xdr).toBe(createCalls[0].txXdr);
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toBeInTheDocument());
    expect(screen.getByTestId('send-sent-before')).not.toHaveTextContent('bereits gesendet');
  });

  it('SGD-9 Gegenprobe: gepruefte Anlage mit gesendet setzt den Vermerk', async () => {
    createPatch = (b) => ({ ...b, status: 'submitted_success', submittedResult: { hash: b.txHash, ledger: 7 } });
    await createJobResult();
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent('bereits gesendet'));
  });

  // Review SGE-15: 2xx ohne eindeutige Job-ID: der Job kann angelegt sein. Offener Anlageausgang mit lokalem Hash,
  // Verweis auf die Jobliste, kein Zum Job, kein Jetzt signieren, kein Fehler create_failed, Vermerk als Job.
  it.each([
    ['leeres Objekt', () => ({})],
    ['204 ohne Inhalt', () => BAD_JSON],
    ['null', () => null],
    ['ID kein Text', (b) => ({ ...b, id: 7 })],
    ['leere ID', (b) => ({ ...b, id: '  ' })],
    ['widerspruechliche IDs', (b) => ({ ...b, jobId: 'job-9' })],
  ])('SGE-15: Anlage mit %s: offener Ausgang ohne Job-ID, lokaler Hash, kein Zum Job', async (_n, patch) => {
    createPatch = patch;
    await createJobResult();
    expect(screen.getByTestId('multisig-result-outcome-open')).toHaveTextContent(i18n.t('multisig:confirm.result.job.outcomeOpenCreateNoId'));
    expect(screen.getByText(hashOfXdr(createCalls[0].txXdr))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') })).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
    expect(screen.queryByText(/create_failed|Fehler beim Senden/)).toBeNull();
    expect(screen.queryByText('job-9')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toBeInTheDocument());
    expect(screen.getByTestId('send-sent-before')).not.toHaveTextContent('bereits gesendet');
    expect(createCalls).toHaveLength(1);
    expect(mergeCalls).toHaveLength(0);
  });

  // Review SGF-14: beide Tokenformen der Server fuehren zu Zum Job und Jetzt signieren, Hash und XDR lokal.
  it.each([['Node', TEST_JOB_TOKEN_NODE], ['PHP', TEST_JOB_TOKEN_PHP]])('SGF-14: Anlage mit Token in %s-Form: Zum Job, Jetzt signieren, lokaler Hash', async (_n, token) => {
    TEST_JOB_TOKEN = token;
    try {
      await createJobResult();
      expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') })).toBeInTheDocument();
      expect(screen.getByTestId('multisig-result-sign-now')).toBeInTheDocument();
      expect(screen.getByText(hashOfXdr(createCalls[0].txXdr))).toBeInTheDocument();
      expect(hoisted.resultDialogProps.accessMissing).toBe(false);
      expect(hoisted.resultDialogProps.xdr).toBe(createCalls[0].txXdr);
    } finally {
      TEST_JOB_TOKEN = TEST_JOB_TOKEN_NODE;
    }
  });

  // Review SGG-3: Das Token im Ergebnisdialog gilt nur in Sperr-Epoche und Konto der Anlage. Nach Sperre, Kontowechsel
  // oder verspaeteter Antwort bleibt der Dialog (Job-ID, Hash), Zum Job uebergibt aber kein Token und Jetzt signieren
  // entfaellt (Anmeldung im Detail). Beide Tokenformen; Gegenprobe ohne Wechsel uebergibt das Token.
  const openJobButton = () => screen.queryByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') });
  const clickOpenJob = async () => {
    const { takeMultisigJobToken } = await import('../../components/multisig/multisigNavigation.js');
    fireEvent.click(openJobButton());
    return takeMultisigJobToken('job-1');
  };
  it.each([
    ['Node', 'Sperre', TEST_JOB_TOKEN_NODE],
    ['PHP', 'Sperre', TEST_JOB_TOKEN_PHP],
    ['Node', 'Kontowechsel', TEST_JOB_TOKEN_NODE],
    ['PHP', 'Kontowechsel', TEST_JOB_TOKEN_PHP],
    ['Node', 'ohne Wechsel', TEST_JOB_TOKEN_NODE],
    ['PHP', 'ohne Wechsel', TEST_JOB_TOKEN_PHP],
  ])('SGG-3: Anlage mit Token in %s-Form, danach %s: Token in Zum Job nur ohne Wechsel', async (_n, change, token) => {
    TEST_JOB_TOKEN = token;
    try {
      const view = await createJobResult();
      expect(hoisted.resultDialogProps.accessMissing).toBe(false);
      if (change === 'Sperre') act(() => { clearAllSessionSecrets(); });
      if (change === 'Kontowechsel') {
        view.rerender(<I18nextProvider i18n={i18n}><SendPaymentPage publicKey={DEST_PK} /></I18nextProvider>);
      }
      await settle();
      const expectToken = change === 'ohne Wechsel';
      expect(screen.getByTestId('multisig-result-dialog')).toBeInTheDocument();
      expect(screen.getByText(hashOfXdr(createCalls[0].txXdr))).toBeInTheDocument();
      expect(hoisted.resultDialogProps.accessMissing).toBe(!expectToken);
      expect(!!screen.queryByTestId('multisig-result-sign-now')).toBe(expectToken);
      expect(await clickOpenJob()).toBe(expectToken ? token : null);
      expect(mergeCalls).toHaveLength(0);
    } finally {
      TEST_JOB_TOKEN = TEST_JOB_TOKEN_NODE;
    }
  });

  it.each([['Node', TEST_JOB_TOKEN_NODE], ['PHP', TEST_JOB_TOKEN_PHP]])('SGG-3: Antwort der Anlage nach einer Sperre (%s): Dialog ohne Token', async (_n, token) => {
    TEST_JOB_TOKEN = token;
    const gate = hold();
    createGate = gate.promise;
    try {
      await createJobResult({ waitForDialog: false });
      act(() => { clearAllSessionSecrets(); });
      await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 30)); });
      await screen.findByTestId('multisig-result-dialog');
      expect(hoisted.resultDialogProps.accessMissing).toBe(true);
      expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
      expect(await clickOpenJob()).toBeNull();
      expect(mergeCalls).toHaveLength(0);
    } finally {
      TEST_JOB_TOKEN = TEST_JOB_TOKEN_NODE;
    }
  });

  it('SGE-15 Gegenprobe: gueltige Anlage zeigt Zum Job und Jetzt signieren', async () => {
    await createJobResult();
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') })).toBeInTheDocument();
    expect(screen.getByTestId('multisig-result-sign-now')).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-result-outcome-open')).toBeNull();
  });

  // Review SGF-10, SGF-11: Anlage ohne eindeutige oder ohne unveraendert verwendbare Job-ID. Kein Zugangshinweis (es gibt
  // kein Zum Job), keine gewoehnlichen naechsten Schritte, Fortschritt und Signerlisten nur als lokal berechnet, Vermerk
  // im Formular als moeglicherweise angelegt. Ein POST, kein Merge, nichts gemerkt.
  const SECRET_ID = Keypair.random().secret();
  it.each([
    ['leeres Objekt', () => ({})],
    ['204 ohne Inhalt', () => BAD_JSON],
    ['null', () => null],
    ['ID kein Text', (b) => ({ ...b, id: 7 })],
    ['leere ID', (b) => ({ ...b, id: '  ' })],
    ['widerspruechliche IDs', (b) => ({ ...b, jobId: 'job-9' })],
    ['ID mit Leerzeichen am Rand', (b) => ({ ...b, id: ' job-1 ' })],
    ['ID mit Schraegstrich', (b) => ({ ...b, id: 'job/1' })],
    ['ID mit Punkt', (b) => ({ ...b, id: 'job.1' })],
    ['ID mit Steuerzeichen', (b) => ({ ...b, id: 'job-1\u0007' })],
    ['ID mit 65 Zeichen', (b) => ({ ...b, id: 'a'.repeat(65) })],
    ['ID als Secret Key', (b) => ({ ...b, id: SECRET_ID })],
  ])('SGF-10/11: Anlage mit %s: keine Aufforderung zu Zum Job, Fortschritt lokal, Vermerk moeglicherweise', async (_n, patch) => {
    sessionStorage.clear();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const mapWrites = () => setItem.mock.calls.filter(([key]) => String(key).startsWith('stm.session.secrets.')).length;
    createPatch = patch;
    await createJobResult();
    expect(screen.getByTestId('multisig-result-outcome-open')).toHaveTextContent(i18n.t('multisig:confirm.result.job.outcomeOpenCreateNoId'));
    expect(screen.queryByTestId('multisig-result-access-missing')).toBeNull();
    expect(screen.queryByText(/Signiere über/)).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('multisig:confirm.result.job.infoButton') })).toBeNull();
    expect(screen.queryByText(/Es wird nichts direkt gesendet/)).toBeNull();
    expect(screen.queryByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') })).toBeNull();
    expect(screen.queryByTestId('multisig-result-sign-now')).toBeNull();
    if (screen.queryByTestId('multisig-result-progress')) expect(screen.getByTestId('multisig-result-local')).toBeInTheDocument();
    expect(screen.getAllByText(i18n.t('multisig:confirm.result.job.localHint')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toBeInTheDocument());
    expect(screen.getByTestId('send-sent-before')).toHaveTextContent(/möglicherweise/);
    expect(screen.getByTestId('send-sent-before')).not.toHaveTextContent(/schon einen Multisig-Job angelegt/);
    expect(createCalls).toHaveLength(1);
    expect(mergeCalls).toHaveLength(0);
    expect(mapWrites()).toBe(0);
    setItem.mockRestore();
  });

  it.each([
    ['Node (UUID)', '3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b37'],
    ['Node (Rueckfall)', 'lq8x2k-9f3a1b2c'],
    ['PHP (24 Hex)', '0123456789abcdef01234567'],
  ])('SGF-10/11 Gegenprobe: gueltige ID %s: Zum Job, Jetzt signieren, Zugangsweg normal, Vermerk ohne moeglicherweise', async (_n, id) => {
    createPatch = (b) => ({ ...b, id });
    await createJobResult();
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.result.job.openJob') })).toBeInTheDocument();
    expect(screen.getByTestId('multisig-result-sign-now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.result.job.infoButton') })).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-result-local')).toBeNull();
    expect(screen.getByText(id)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('send-sent-before')).toHaveTextContent(/schon einen Multisig-Job angelegt/));
  });

  // Review SGF-12: Gesammelte Signer der Anlageantwort zaehlen nur ueber publicKey. Ein Alias fuehrt den Absender nicht
  // unter Bereits signiert und sperrt Jetzt signieren nicht.
  it.each([
    ['nur key', () => [{ key: SENDER.publicKey, weight: 1 }]],
    ['nur public_key', () => [{ public_key: SENDER.publicKey, weight: 1 }]],
    ['widerspruechliche Felder', () => [{ publicKey: Keypair.random().publicKey(), key: SENDER.publicKey, weight: 1 }]],
  ])('SGF-12: Anlage mit Alias (%s): nicht als signiert, Jetzt signieren bleibt', async (_n, collected) => {
    createPatch = (b) => ({ ...b, collectedSigners: collected() });
    await createJobResult();
    const signed = screen.queryByTestId('multisig-result-signed');
    if (signed) expect(signed).not.toHaveTextContent(SENDER.publicKey.slice(0, 6));
    expect(screen.getByTestId('multisig-result-sign-now')).not.toBeDisabled();
  });

  it('SGF-12 Gegenprobe: publicKey belegt die Signatur des Absenders', async () => {
    createPatch = (b) => ({ ...b, collectedSigners: [{ publicKey: SENDER.publicKey, weight: 1 }] });
    await createJobResult();
    expect(screen.getByTestId('multisig-result-signed')).toHaveTextContent(SENDER.publicKey.slice(0, 6));
  });

  // Review SGE-18: Eine sonst gueltige Anlage mit fremdem XDR wird nicht signiert (Pruefung gegen den lokalen Hash).
  it('SGE-18: gueltige Anlage mit fremdem XDR: Jetzt signieren signiert nichts und merged nicht', async () => {
    createPatch = (b) => ({ ...b, txXdrCurrent: FOREIGN_XDR() });
    const signSpy = vi.spyOn(Keypair.prototype, 'sign');
    await createJobResult();
    const before = signSpy.mock.calls.length;
    fireEvent.click(screen.getByTestId('multisig-result-sign-now'));
    await screen.findByText(SECRET_TITLE);
    const modal = screen.getByTestId('secret-key-modal');
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    await settle(50);
    expect(mergeCalls).toHaveLength(0);
    expect(signSpy.mock.calls.length).toBe(before);
    signSpy.mockRestore();
  });

  // Review SGD-10: spaete Fehler eines verlassenen Vorgangs erzeugen keine Seitenmeldung und keinen Alert.
  it.each([
    ['409', () => conflict],
    ['403', () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'forbidden' }) })],
    ['Transportfehler', () => { throw new TypeError('Failed to fetch'); }],
  ])('SGD-10: Zurueck im offenen Ergebnis, spaeter %s: keine Seitenmeldung, kein Alert', async (_n, reply) => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const merge = hold();
    mergeImpl = (u) => merge.promise.then(() => reply(u));
    await startSignNowMerge();
    otherTabSwitchAndBack();
    fireEvent.click(within(screen.getByTestId('multisig-result-dialog')).getByRole('button', { name: 'Zurück' }));
    alertSpy.mockClear();
    await act(async () => { merge.release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(i18n.t('multisig:detail.access.submitUnclear'))).toBeNull();
    expect(screen.queryByTestId('multisig-result-dialog')).toBeNull();
  });

  // Review SGD-11: "Sendeversuch abgelehnt" nur bei belegtem tx_too_late bzw. tx_bad_seq.
  it('SGD-11: Merge 200 mit expired und frueherem Timeout: Endzustand mit frueherem Versuch, nicht zu spaet', async () => {
    mergeReply({ status: 'expired', submittedResult: { error: 'submit_timeout', detail: { message: 'timeout', extras: {} } }, collectedSigners: OWN });
    await startSignNowMerge();
    const box = await screen.findByTestId('multisig-result-ended');
    expect(box).toHaveTextContent(i18n.t('multisig:job.statusHelp.expired'));
    expect(box).toHaveTextContent(i18n.t('multisig:confirm.result.job.earlierAttemptReason', { reason: 'submit_timeout' }));
    expect(screen.queryByTestId('multisig-result-attempt-rejected')).toBeNull();
    expect(screen.queryByText(NOT_SENT)).toBeNull();
  });

  it('SGD-11: 409, geklaert expired mit gespeichertem Timeout (PHP-Zeitstempel): kein zu spaet', async () => {
    mergeImpl = async () => {
      jobGet({ ...job1(), status: 'expired', resolvedAt: '2026-12-16T10:00:00+00:00', ledgerCheckedAt: '2026-12-16T10:00:00+00:00', submittedResult: { error: 'submit_timeout', detail: { message: 'submit_timeout', extras: {} } } });
      return conflict;
    };
    await startSignNowMerge();
    const box = await screen.findByTestId('multisig-result-ended');
    expect(box).toHaveTextContent(i18n.t('multisig:confirm.result.job.earlierAttemptReason', { reason: 'submit_timeout' }));
    expect(screen.queryByTestId('multisig-result-attempt-rejected')).toBeNull();
  });

  it('SGD-11 Gegenprobe: altes Node-Format mit result_codes unter error.extras gilt als belegter Versuch', async () => {
    mergeReply({ status: 'obsolete_seq', submittedResult: { error: { title: 'tx_bad_seq', extras: { result_codes: { transaction: 'tx_bad_seq' } } } }, collectedSigners: OWN });
    await startSignNowMerge();
    expect(await screen.findByTestId('multisig-result-attempt-rejected')).toHaveTextContent(i18n.t('multisig:confirm.result.job.attemptRejected.obsolete_seq'));
  });
});

describe('SGB-11: Merken nach dem Direktversand', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const sendWithTypedKey = async () => {
    hoisted.getSessionSecretMock.mockResolvedValue('');
    sessionStorage.clear();
    renderPage();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SENDER.publicKey));
    fireEvent.change(amountInput(), { target: { value: '10' } });
    fireEvent.change(destInput(), { target: { value: DEST_PK } });
    fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
    const modal = await screen.findByTestId('secret-key-modal');
    fireEvent.change(within(modal).getAllByPlaceholderText('z.B.')[0], { target: { value: SENDER.secret } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Senden' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Jetzt senden' }));
  };

  it('Wechsel hin und zurueck waehrend des Merkens: nichts gemerkt, Senden bleibt', async () => {
    const orig = crypto.subtle.encrypt.bind(crypto.subtle);
    const gate = hold();
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => { await gate.promise; return orig(...args); });
    await sendWithTypedKey();
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
    });
    await act(async () => { gate.release(); await new Promise((r) => setTimeout(r, 30)); });
    expect(hasSessionSecrets(SENDER.publicKey)).toBe(false);
  });

  it('Gegenprobe: ohne Wechsel ist der Key nach dem Senden gemerkt', async () => {
    await sendWithTypedKey();
    await waitFor(() => expect(hoisted.submitTransactionSafelyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hasSessionSecrets(SENDER.publicKey)).toBe(true));
  });
});
