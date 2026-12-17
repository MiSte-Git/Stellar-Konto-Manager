// Review SGF-13: Wirkungen je Rolle im Job-Detail mit echter Kryptografie. Anders als MultisigJobDetail.test.jsx ist der
// Challenge-Helfer (signMultisigJobChallenge) hier echt; simuliert wird nur der Transport (Challenge, Token, Ablehnen,
// Merge, Job laden). Die Challenge ist eine kanonische 32-Byte-Nonce (ADR 0004). Gezaehlt wird jede Signatur an
// Keypair.prototype.sign und nach Inhalt getrennt: skm:token:, skm:decline: oder Transaktionshash. Dazu Einloesungen,
// Ablehnungs-POSTs, Merges und echte Schreibvorgaenge in stm.session.secrets.*. Je Rolle (Signieren, Oeffnen,
// Ablehnen) mit und ohne Merken und mit Sperre waehrend des Wartens auf die Challenge. Gegenprobe: ein zusaetzlicher
// Signieraufruf im Helfer (hoisted.doubleSign) wird gezaehlt. Die sieben Tests aus SGE-16 sind hierher umgezogen.
import React from 'react';
import { Buffer } from 'buffer';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import MultisigJobDetail from '../MultisigJobDetail.jsx';
import { txHashHex } from '../../utils/stellar/txHash.js';

const SIGNER_A = {
  secret: 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y',
  publicKey: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
};
const SIGNER_B = {
  secret: 'SBFKGXZFIZJ5U2RZTPBZ3EUCKQQGT5APKWAHGTQCJQSLD4CXIIHOVYVO',
  publicKey: 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM',
};
const SOURCE = Keypair.random().publicKey();
// Kanonische Base64-Kodierung von 32 Testbytes (ADR 0004: decodeChallengeNonce verlangt genau 32 Byte).
const NONCE = Buffer.alloc(32, 7).toString('base64');
// Zugriffstokens aus 32 Testbytes in der Form der Server: Node Base64url (43 Zeichen), PHP Hex (64 Zeichen).
const TOKEN_NODE = Buffer.alloc(32, 9).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const TOKEN_PHP = Buffer.alloc(32, 11).toString('hex');

const hoisted = vi.hoisted(() => ({
  getJobMock: vi.fn(),
  mergeMock: vi.fn(),
  sessionSecretMock: vi.fn(),
  rememberedMock: vi.fn(),
  rememberMock: vi.fn(),
  loadAccountMock: vi.fn(),
  rootMock: vi.fn(),
  challengeMock: vi.fn(),
  tokenMock: vi.fn(),
  declineMock: vi.fn(),
  doubleSign: false,
}));

vi.mock('../../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getPendingMultisigJob: hoisted.getJobMock,
  mergeSignedXdr: hoisted.mergeMock,
  getMultisigJobChallenge: hoisted.challengeMock,
  getMultisigJobAccessToken: hoisted.tokenMock,
  declineMultisigJob: hoisted.declineMock,
}));

// Nur fuer die Gegenprobe: signChallengeMessage signiert auf Wunsch ein zweites Mal (wie ein Fehler im Helfer).
vi.mock('../../utils/signers/keyMaterial.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    signChallengeMessage: (keypair, bytes) => {
      if (hoisted.doubleSign) actual.signChallengeMessage(keypair, bytes);
      return actual.signChallengeMessage(keypair, bytes);
    },
  };
});

vi.mock('../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecret: hoisted.sessionSecretMock,
  getRememberedSecretsFor: hoisted.rememberedMock,
  rememberAfterSuccess: hoisted.rememberMock,
}));

vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({ loadAccount: hoisted.loadAccountMock, root: hoisted.rootMock }),
}));

// Feste Job-Transaktion (einmal gebaut, jeder Aufruf eine frische Kopie derselben Transaktion).
const JOB_XDR = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }))
  .setTimeout(86400)
  .build()
  .toXDR();
const jobTx = () => TransactionBuilder.fromXDR(JOB_XDR, Networks.TESTNET);
const JOB_HASH = txHashHex(jobTx());
const JOB_HASH_BYTES = Buffer.from(JOB_HASH, 'hex');

function makeJob(overrides = {}) {
  return {
    id: 'job-1',
    txHash: JOB_HASH,
    accountId: SOURCE,
    network: 'testnet',
    status: 'pending_signatures',
    signers: [{ publicKey: SIGNER_A.publicKey, weight: 1 }, { publicKey: SIGNER_B.publicKey, weight: 1 }],
    requiredWeight: 2,
    collectedSigners: [],
    collectedWeight: 0,
    txXdr: JOB_XDR,
    ...overrides,
  };
}
// Merge wie die Server, gekuerzt: gueltige Signaturen von Signern des Jobs stehen danach in collectedSigners, newSigners
// wie beide Server (Schwelle 2 wird mit einer Signatur nicht erreicht, kein Senden). Bytes als Uint8Array dieses
// Kontexts (jsdom, wie xdrBytes in MultisigJobDetail.test.jsx).
const rawBytes = (field) => {
  const v = typeof field === 'function' ? field() : field;
  return Uint8Array.from(v?.value instanceof Uint8Array ? v.value : v);
};
const mergeAnswer = (req) => {
  const tx = TransactionBuilder.fromXDR(req.signedXdr, Networks.TESTNET);
  const hash = Uint8Array.from(tx.hash());
  const keys = [SIGNER_A, SIGNER_B].filter((s) => tx.signatures.some((sig) => Keypair.fromPublicKey(s.publicKey).verify(hash, rawBytes(sig.signature))))
    .map((s) => s.publicKey);
  return makeJob({ txXdr: req.signedXdr, txXdrCurrent: req.signedXdr, collectedSigners: keys.map((publicKey) => ({ publicKey, weight: 1 })), collectedWeight: keys.length, newSigners: keys });
};

// Signaturen nach Inhalt: Challenge-Zweck oder Transaktionshash.
let signSpy;
const signaturesOf = () => {
  const out = { token: 0, decline: 0, tx: 0, other: 0 };
  for (const [data] of signSpy.mock.calls) {
    const bytes = Buffer.from(data);
    if (bytes.subarray(0, 10).toString('utf8') === 'skm:token:' && bytes.length === 10 + 32) out.token += 1;
    else if (bytes.subarray(0, 12).toString('utf8') === 'skm:decline:' && bytes.length === 12 + 32) out.decline += 1;
    else if (bytes.equals(JOB_HASH_BYTES)) out.tx += 1;
    else out.other += 1;
  }
  return out;
};
let setItemSpy;
const mapWrites = () => setItemSpy.mock.calls.filter(([key]) => String(key).startsWith('stm.session.secrets.')).length;
const counts = () => ({
  ...signaturesOf(),
  redeem: hoisted.tokenMock.mock.calls.length,
  declinePost: hoisted.declineMock.mock.calls.length,
  merge: hoisted.mergeMock.mock.calls.length,
  writes: mapWrites(),
});
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const page = (props = {}) => (
  <I18nextProvider i18n={i18n}>
    <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} {...props} />
  </I18nextProvider>
);
const realRemember = async () => {
  const actual = await vi.importActual('../../utils/sessionSecrets.js');
  hoisted.rememberMock.mockImplementation((...args) => actual.rememberAfterSuccess(...args));
};
const lock = async () => {
  hoisted.sessionSecretMock.mockResolvedValue('');
  const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
  act(() => { clearAllSessionSecrets(); });
};
const hold = () => {
  let release;
  const promise = new Promise((r) => { release = r; });
  return { promise, release: (v) => release(v) };
};
const openWithKey = async ({ remember = true } = {}) => {
  await screen.findByTestId('job-unlock');
  fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
  if (!remember) fireEvent.click(within(screen.getByTestId('job-unlock')).getByRole('checkbox', { name: /In dieser Session merken/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
};
const declineWithKey = async ({ remember = true } = {}) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
  const dialog = await screen.findByTestId('job-decline');
  fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: 'Betrag stimmt nicht' } });
  fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
  if (!remember) fireEvent.click(within(dialog).getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
};
const signWithTypedKey = async ({ remember = true } = {}) => {
  fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
  await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
  if (!remember) fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
  const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
  fireEvent.click(buttons[buttons.length - 1]);
};

beforeEach(() => {
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  sessionStorage.clear();
  vi.clearAllMocks();
  hoisted.doubleSign = false;
  hoisted.getJobMock.mockImplementation(async () => makeJob());
  hoisted.mergeMock.mockImplementation(async (req) => mergeAnswer(req));
  hoisted.loadAccountMock.mockImplementation(async () => Object.assign(new Account(SOURCE, '100'), {
    account_id: SOURCE,
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
    signers: [{ key: SIGNER_A.publicKey, weight: 1, type: 'ed25519_public_key' }, { key: SIGNER_B.publicKey, weight: 1, type: 'ed25519_public_key' }],
  }));
  hoisted.rootMock.mockResolvedValue({ network_passphrase: Networks.TESTNET });
  hoisted.sessionSecretMock.mockResolvedValue('');
  hoisted.rememberedMock.mockResolvedValue([]);
  hoisted.rememberMock.mockResolvedValue(true);
  hoisted.challengeMock.mockResolvedValue({ challenge: NONCE });
  hoisted.tokenMock.mockResolvedValue(TOKEN_NODE);
  hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
  // jsdom: Bytes aus einem anderen Realm bestehen die Uint8Array-Pruefung der Signatur nicht (im Browser ein Realm).
  // Der Spy gibt sie als Uint8Array dieses Kontexts weiter; signiert wird unveraendert und echt.
  const realSign = Keypair.prototype.sign;
  signSpy = vi.spyOn(Keypair.prototype, 'sign').mockImplementation(function sign(data) { return realSign.call(this, Uint8Array.from(data)); });
  setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
});
afterEach(() => {
  signSpy.mockRestore();
  setItemSpy.mockRestore();
  sessionStorage.clear();
});

describe('SGF-13: Wirkungen je Rolle mit echtem Challenge-Helfer', () => {
  it('Kontrolle: Nonce und Tokens in Serverform', () => {
    expect(Buffer.from(NONCE, 'base64')).toHaveLength(32);
    expect(TOKEN_NODE).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(TOKEN_PHP).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([['Node', () => TOKEN_NODE], ['PHP', () => TOKEN_PHP]].flatMap(([form, tok]) => [[form, true, 1, tok], [form, false, 0, tok]]))(
    'Signieren mit eingegebenem Key, Token %s, Merken %s: 1 Transaktionssignatur, 1 Merge, keine Challenge, %i Schreibvorgang',
    async (_form, remember, writes, tok) => {
      await realRemember();
      render(page({ accessToken: tok() }));
      await signWithTypedKey({ remember });
      await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
      await settle(60);
      expect(counts()).toEqual({ token: 0, decline: 0, tx: 1, other: 0, redeem: 0, declinePost: 0, merge: 1, writes });
      expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe(tok());
    },
  );

  it.each([[true, 1], [false, 0]])('Oeffnen mit Key, Merken %s: 1 Token-Signatur, 1 Einloesung, keine Transaktionssignatur, %i Schreibvorgang', async (remember, writes) => {
    await realRemember();
    render(page());
    await openWithKey({ remember });
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await settle(60);
    expect(counts()).toEqual({ token: 1, decline: 0, tx: 0, other: 0, redeem: 1, declinePost: 0, merge: 0, writes });
  });

  it.each([[true, 1], [false, 0]])('Ablehnen mit eingegebenem Key, Merken %s: 1 Ablehnungs-Signatur, 1 POST, kein Merge, %i Schreibvorgang', async (remember, writes) => {
    await realRemember();
    render(page({ accessToken: TOKEN_NODE }));
    await declineWithKey({ remember });
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
    await settle(60);
    expect(counts()).toEqual({ token: 0, decline: 1, tx: 0, other: 0, redeem: 0, declinePost: 1, merge: 0, writes });
  });

  it('Sperre waehrend der Challenge beim Oeffnen: keine Signatur, keine Einloesung, nichts geschrieben', async () => {
    await realRemember();
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    render(page());
    await openWithKey({ remember: true });
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
    await lock();
    await act(async () => { challenge.release({ challenge: NONCE }); await new Promise((r) => setTimeout(r, 40)); });
    expect(counts()).toEqual({ token: 0, decline: 0, tx: 0, other: 0, redeem: 0, declinePost: 0, merge: 0, writes: 0 });
  });

  it('Sperre waehrend der Challenge beim Ablehnen: keine Signatur, kein POST, nichts geschrieben', async () => {
    await realRemember();
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    render(page({ accessToken: TOKEN_NODE }));
    await declineWithKey({ remember: true });
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
    await lock();
    await act(async () => { challenge.release({ challenge: NONCE }); await new Promise((r) => setTimeout(r, 40)); });
    expect(counts()).toEqual({ token: 0, decline: 0, tx: 0, other: 0, redeem: 0, declinePost: 0, merge: 0, writes: 0 });
  });

  it('Sperre waehrend der Challenge beim Signieren (neues Token nach Sperre): keine Signatur, kein Merge, nichts geschrieben', async () => {
    await realRemember();
    render(page());
    await openWithKey({ remember: false });
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await lock();
    await settle();
    const before = counts();
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_A.secret } });
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(hoisted.challengeMock.mock.calls.length).toBeGreaterThan(1));
    await lock();
    await act(async () => { challenge.release({ challenge: NONCE }); await new Promise((r) => setTimeout(r, 40)); });
    expect(counts()).toEqual(before);
  });

  it('Gegenprobe: ein zusaetzlicher Signieraufruf im Helfer wird gezaehlt (der Test der Rolle Oeffnen schluege fehl)', async () => {
    hoisted.doubleSign = true;
    render(page());
    await openWithKey({ remember: false });
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await settle(60);
    expect(counts().token).toBe(2);
  });
});
