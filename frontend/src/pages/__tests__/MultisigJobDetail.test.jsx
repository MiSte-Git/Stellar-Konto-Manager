import React from 'react';
import { Buffer } from 'buffer';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Asset, Keypair, LiquidityPoolAsset, LiquidityPoolFeeV18, Memo, MuxedAccount, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import MultisigJobDetail from '../MultisigJobDetail.jsx';
import { txHashHex } from '../../utils/stellar/txHash.js';
import { poolIdFor } from '../../utils/stellar/liquidityPools.js';
import { baseAccountOf } from '../../utils/stellar/addressType.js';
import { resetServerNetworkCalls, serverNetworkCalls } from '../../test/horizonMock.js';

// P2.3: Multisig-Job per bumpSequence widerrufen.
const SIGNER_A = {
  secret: 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y',
  publicKey: 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F',
};
const SIGNER_B = {
  secret: 'SBFKGXZFIZJ5U2RZTPBZ3EUCKQQGT5APKWAHGTQCJQSLD4CXIIHOVYVO',
  publicKey: 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM',
};
const SOURCE = Keypair.random().publicKey();
// Fremdes Quellkonto einer Operation, das nicht das aktuelle Konto (SIGNER_A) ist.
const OTHER_SOURCE = Keypair.random().publicKey();

const hoisted = vi.hoisted(() => ({
  serverSubmits: 0,
  challengePurposes: [],
  getJobMock: vi.fn(),
  mergeMock: vi.fn(),
  sessionSecretMock: vi.fn(),
  rememberedMock: vi.fn(),
  rememberMock: vi.fn(),
  loadAccountMock: vi.fn(),
  submitMock: vi.fn(),
  rootMock: vi.fn(),
  poolMock: vi.fn(),
  challengeMock: vi.fn(),
  tokenMock: vi.fn(),
  declineMock: vi.fn(),
  // Review SGA-13: Gebuehrenabfrage beim Widerruf, im Test anhaltbar.
  feeMock: vi.fn(async () => ({ last_ledger_base_fee: '100', fee_charged: { mode: '100', p95: '100' } })),
}));

vi.mock('../../utils/multisigApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getPendingMultisigJob: hoisted.getJobMock,
  mergeSignedXdr: hoisted.mergeMock,
  getMultisigJobChallenge: hoisted.challengeMock,
  getMultisigJobAccessToken: hoisted.tokenMock,
  // Review SGE-16: Zweck jeder Challenge-Signatur zaehlen (getrennt von Transaktionssignaturen und POSTs).
  signMultisigJobChallenge: (_secret, _challenge, purpose) => { hoisted.challengePurposes.push(purpose); return `signature:${purpose}`; },
  declineMultisigJob: hoisted.declineMock,
}));

vi.mock('../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecret: hoisted.sessionSecretMock,
  getRememberedSecretsFor: hoisted.rememberedMock,
  rememberAfterSuccess: hoisted.rememberMock,
}));

vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: hoisted.loadAccountMock,
    root: hoisted.rootMock,
    feeStats: (...args) => hoisted.feeMock(...args),
    liquidityPools: () => ({ liquidityPoolId: (id) => ({ call: () => hoisted.poolMock(id) }) }),
  }),
}));

vi.mock('../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: hoisted.submitMock,
}));

// Job-Transaktion mit Sequence 101 (Konto stand bei Erstellung auf 100).
// Review SGD-19: Je Sequence XDR, Hash und Zeitfenster einmal je Testdatei; jeder Aufruf liefert ein frisches Objekt
// derselben Transaktion (Signieren veraendert nur die Kopie). Sonst ergibt ein Sekundenwechsel zwischen GET und Merge
// einen anderen Hash fuer denselben Job.
const jobTxXdr = new Map();
function jobTx(sequenceBefore = '100') {
  if (!jobTxXdr.has(sequenceBefore)) {
    jobTxXdr.set(sequenceBefore, new TransactionBuilder(new Account(SOURCE, sequenceBefore), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }))
      .setTimeout(86400)
      .build()
      .toXDR());
  }
  return TransactionBuilder.fromXDR(jobTxXdr.get(sequenceBefore), Networks.TESTNET);
}

// Review SGD-19, SGE-17: Merge wie beide Server (server.js mergeSignedXdr, api/multisig.php): Signaturen des eingereichten
// XDR zaehlen nur, wenn sie zu einem Signer des Jobs gehoeren und gegen den Hash der Transaktion gueltig sind (nicht
// schon wegen des Hinweises). Sie werden mit dem gespeicherten XDR zusammengefuehrt; collectedSigners, Gewicht und
// txXdrCurrent folgen daraus. Erreicht das Gewicht die Schwelle, sendet der Server (serverSubmits); das Ergebnis des
// Sendens gibt der Test vor (submitted, Standard submitted_success).
const SIGNER_KEYPAIRS = () => [SIGNER_A, SIGNER_B].map((s) => Keypair.fromSecret(s.secret));
// Im SDK sind hint und signature Objekte mit value (Uint8Array), aeltere Versionen hatten Funktionen. verify braucht
// unter jsdom ein rohes Uint8Array (ein Buffer aus dem Polyfill ergibt false).
function xdrBytes(field) {
  const v = typeof field === 'function' ? field() : field;
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (v?.value instanceof Uint8Array) return new Uint8Array(v.value);
  return new Uint8Array(Buffer.from(String(v?.toJSON ? v.toJSON() : ''), 'hex'));
}
function validSignerKeys(tx, signers) {
  const hash = tx.hash();
  const keys = [];
  for (const sig of tx.signatures || []) {
    for (const kp of SIGNER_KEYPAIRS()) {
      if (!signers.some((sg) => sg.publicKey === kp.publicKey() && Number(sg.weight || 0) > 0)) continue;
      if (Buffer.from(xdrBytes(sig.hint)).equals(Buffer.from(kp.signatureHint())) && kp.verify(hash, xdrBytes(sig.signature))) {
        if (!keys.includes(kp.publicKey())) keys.push(kp.publicKey());
      }
    }
  }
  return keys;
}
function serverMerge(req, stored = makeJob(), { submitted = { status: 'submitted_success' } } = {}) {
  const base = TransactionBuilder.fromXDR(stored.txXdrCurrent || stored.txXdr, Networks.TESTNET);
  let incoming;
  try {
    incoming = TransactionBuilder.fromXDR(req?.signedXdr, Networks.TESTNET);
  } catch {
    throw Object.assign(new Error('invalid_xdr'), { status: 400 });
  }
  if (!Buffer.from(incoming.hash()).equals(Buffer.from(base.hash()))) {
    throw Object.assign(new Error('mismatched_hash'), { status: 400 });
  }
  const signers = stored.signers || [];
  const have = validSignerKeys(base, signers);
  // Review SGF-7: wie beide Server: neu ist, was vor diesem Merge im gespeicherten XDR nicht zaehlte.
  const before = [...have];
  for (const sig of incoming.signatures || []) {
    const one = TransactionBuilder.fromXDR(incoming.toXDR(), Networks.TESTNET);
    one.signatures.splice(0, one.signatures.length, sig);
    const key = validSignerKeys(one, signers)[0];
    if (key && !have.includes(key)) {
      base.signatures.push(sig);
      have.push(key);
    }
  }
  const collectedSigners = have.map((pk) => ({ publicKey: pk, weight: Number(signers.find((sg) => sg.publicKey === pk)?.weight || 0) }));
  const collectedWeight = collectedSigners.reduce((acc, sg) => acc + sg.weight, 0);
  const mergedXdr = base.toXDR();
  const newSigners = have.filter((pk) => !before.includes(pk));
  const merged = { ...stored, txXdr: mergedXdr, txXdrCurrent: mergedXdr, collectedSigners, collectedWeight, newSigners };
  if (Number(stored.requiredWeight || 0) > 0 && collectedWeight >= Number(stored.requiredWeight)) {
    // Review SGF-14, SGG-13: ADR 0013 wie foreignOpSourcesOf in beiden Servern: Tx-Quelle und op.source als Basiskonto
    // (M-Adresse zaehlt als ihr G-Konto, unlesbar bleibt der Rohwert und gilt als fremd), Vergleich mit dem Basiskonto
    // des Jobs; mit fremder Quelle nie senden, der Job bleibt ready_to_submit.
    const own = baseAccountOf(String(stored.accountId || ''));
    const foreignOpSources = [];
    for (const raw of [base.source, ...base.operations.map((op) => op.source)]) {
      if (!raw) continue;
      const acc = baseAccountOf(String(raw)) || String(raw);
      if (acc !== own && !foreignOpSources.includes(acc)) foreignOpSources.push(acc);
    }
    if (foreignOpSources.length > 0) return { ...merged, status: 'ready_to_submit', foreignOpSources };
    hoisted.serverSubmits += 1;
    const out = { ...merged, status: 'ready_to_submit', ...submitted };
    // Review SGF-14: Erfolg wie beide Server mit F-3-Ergebnis (Hash und Ledger), sofern der Test keins vorgibt.
    if (out.status === 'submitted_success' && !Object.prototype.hasOwnProperty.call(submitted, 'submittedResult')) {
      out.submittedResult = { hash: Buffer.from(base.hash()).toString('hex'), ledger: 1 };
    }
    return out;
  }
  return { ...merged, status: 'pending_signatures' };
}
// XDR der Job-Transaktion mit gueltigen Signaturen dieser Signer. Einmal je Kombination berechnet (beim ersten Aufruf
// ausserhalb der Tests, siehe unten), damit Spies auf Keypair.prototype.sign nur die Signaturen der Ansicht zaehlen.
const signedXdrCache = new Map();
function signedXdrOf(signerList) {
  const key = signerList.map((sg) => sg.publicKey).join(',');
  if (!signedXdrCache.has(key)) {
    const tx = jobTx('100');
    for (const sg of signerList) tx.sign(Keypair.fromSecret(sg.secret));
    signedXdrCache.set(key, tx.toXDR());
  }
  return signedXdrCache.get(key);
}
// Gespeicherter Job mit gueltigen Signaturen dieser Signer im XDR (gemeinsame Ausgangslage fuer 2-von-2).
function signedJob(signerList, overrides = {}) {
  const signed = signedXdrOf(signerList);
  const collectedSigners = signerList.map((sg) => ({ publicKey: sg.publicKey, weight: 1 }));
  return makeJob({ txXdr: signed, txXdrCurrent: signed, collectedSigners, collectedWeight: collectedSigners.length, ...overrides });
}

function makeJob(overrides = {}) {
  const tx = jobTx('100');
  return {
    txHash: txHashHex(tx),
    id: 'job-1',
    accountId: SOURCE,
    network: 'testnet',
    status: 'pending_signatures',
    signers: [{ publicKey: SIGNER_A.publicKey, weight: 1 }, { publicKey: SIGNER_B.publicKey, weight: 1 }],
    requiredWeight: 2,
    collectedWeight: 0,
    txXdr: tx.toXDR(),
    ...overrides,
  };
}

// Vorberechnet beim Laden der Datei (vor allen Spies).
[[SIGNER_B], [SIGNER_A], [SIGNER_B, SIGNER_A]].forEach(signedXdrOf);

function horizonAccount(sequence = '100', lowThreshold = 1) {
  const acct = new Account(SOURCE, sequence);
  return Object.assign(acct, {
    account_id: SOURCE,
    thresholds: { low_threshold: lowThreshold, med_threshold: 2, high_threshold: 2 },
    signers: [
      { key: SOURCE, weight: 0, type: 'ed25519_public_key' },
      { key: SIGNER_A.publicKey, weight: 1, type: 'ed25519_public_key' },
      { key: SIGNER_B.publicKey, weight: 1, type: 'ed25519_public_key' },
    ],
  });
}

function renderPage(extra = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} {...extra} />
    </I18nextProvider>
  );
}

async function openSecretModal(extra) {
  const view = renderPage(extra);
  fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
  const confirm = await screen.findByRole('alertdialog');
  fireEvent.click(within(confirm).getByRole('button', { name: 'Weiter zum Signieren' }));
  await waitFor(() => expect(document.querySelectorAll('input[type="password"]').length).toBeGreaterThan(0));
  return view;
}

function typeSecrets(...secrets) {
  const inputs = Array.from(document.querySelectorAll('input[type="password"]'));
  secrets.forEach((sec, i) => fireEvent.change(inputs[i], { target: { value: sec } }));
}

function submitSecretModal() {
  const buttons = screen.getAllByRole('button', { name: /^(senden|submit)$/i });
  fireEvent.click(buttons[buttons.length - 1]);
}

beforeEach(() => {
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  vi.clearAllMocks();
  hoisted.serverSubmits = 0;
  hoisted.challengePurposes.length = 0;
  hoisted.getJobMock.mockImplementation(async () => makeJob());
  hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('100'));
  hoisted.submitMock.mockResolvedValue({ hash: 'revokehash' });
  hoisted.rootMock.mockResolvedValue({ network_passphrase: Networks.TESTNET });
  hoisted.sessionSecretMock.mockResolvedValue('');
  hoisted.rememberedMock.mockResolvedValue([]);
  hoisted.rememberMock.mockResolvedValue(true);
  // Review SGC-7: Wie die Server nimmt der Merge den Signer der Anfrage in collectedSigners auf.
  hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req));
});

describe('Multisig-Job widerrufen (P2.3)', () => {
  it('zeigt vor dem Signieren Konto, Sequence und die Nebenwirkung', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(new RegExp(`Sequenz wird auf 101 gesetzt`))).toBeInTheDocument();
    expect(within(confirm).getByText(new RegExp(SOURCE))).toBeInTheDocument();
    expect(within(confirm).getByText(/ebenfalls ungültig/)).toBeInTheDocument();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('sendet eine signierte bumpSequence-Transaktion auf die Job-Sequence', async () => {
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.source).toBe(SOURCE);
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0].type).toBe('bumpSequence');
    expect(tx.operations[0].bumpTo).toBe('101');
    expect(tx.signatures).toHaveLength(1);
    await screen.findByText(/Job widerrufen\. Transaktion revokehash/);
    expect(screen.queryByRole('button', { name: 'Job widerrufen' })).not.toBeInTheDocument();
  });

  it('Sequence und Widerruf nutzen das Netz des Jobs, auch wenn das globale Netz ein anderes ist', async () => {
    resetServerNetworkCalls();
    // Job im Testnet, global ist Mainnet gewaehlt.
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    try {
      await openSecretModal();
      typeSecrets(SIGNER_A.secret);
      submitSecretModal();
      await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
      // startRevoke (Sequence) und executeRevoke (Widerruf): beide mit dem Netz des Jobs
      expect(serverNetworkCalls).toEqual(['testnet', 'testnet']);
      const tx = hoisted.submitMock.mock.calls[0][1];
      expect(tx.networkPassphrase).toBe(Networks.TESTNET);
      expect(tx.operations[0].type).toBe('bumpSequence');
    } finally {
      window.localStorage.removeItem('SKM_NETWORK');
    }
  });

  it('sendet nicht, wenn die Signer den Low-Threshold nicht erreichen', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('100', 2));
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await screen.findByText(/nicht das nötige Gewicht 2/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('meldet einen bereits ungueltigen Job, ohne etwas zu senden', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('101'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    await screen.findByText(/bereits ungültig/);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('verweigert den Widerruf bei manipulierter Job-Sequence nahe dem Hoechstwert', async () => {
    const evil = jobTx('9223372036854775805');
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: evil.toXDR(), txHash: txHashHex(evil) }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    await screen.findByText(/passt nicht zur aktuellen Sequenz des Kontos/);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('bietet keinen Widerruf fuer Jobs in einem Endzustand an', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'obsolete_seq' }));
    renderPage();
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    await screen.findByText(/Status: Veraltete Sequence/);
    expect(screen.queryByRole('button', { name: 'Job widerrufen' })).not.toBeInTheDocument();
  });

  it('bietet den Widerruf auch fuer abgelehnte Jobs an und sendet bumpSequence', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'rejected', collectedWeight: 1, declinedSigners: [{ publicKey: SIGNER_B.publicKey }] }));
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.operations[0].type).toBe('bumpSequence');
    expect(tx.operations[0].bumpTo).toBe('101');
  });

  it.each([
    ['expired', {}],
    ['submitted_success', {}],
    ['submitted_failed', {}],
    ['rejected', { ledgerCheckPending: true }],
  ])('Gegenprobe: kein Widerruf bei %s %j', async (status, extra) => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...makeJob({ status }), ...extra }));
    renderPage();
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    await screen.findByText(/^Status:/);
    expect(screen.queryByRole('button', { name: 'Job widerrufen' })).not.toBeInTheDocument();
  });

  it('Review M-3: abgelehnt mit abgelaufener maxTime: kein Widerruf, Hinweis statt Knopf', async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: past } })
      .addOperation(Operation.payment({ destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }))
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'rejected', txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    expect(await screen.findByTestId('revoke-not-needed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Job widerrufen' })).not.toBeInTheDocument();
  });

  it('Review M-3: abgelehnt und vom Backend schon geklaert (ledgerCheckedAt): kein Widerruf', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'rejected', ledgerCheckedAt: '2026-11-17T10:00:00Z' }));
    renderPage();
    expect(await screen.findByTestId('revoke-not-needed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Job widerrufen' })).not.toBeInTheDocument();
  });

  it('Gegenprobe M-3: abgelehnt, gueltig, nicht geklaert: Widerruf ohne Hinweis', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'rejected' }));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Job widerrufen' })).toBeInTheDocument();
    expect(screen.queryByTestId('revoke-not-needed')).toBeNull();
  });

  it('Review M-1: Sperre waehrend des Widerrufs: nicht gemerkt (Epoche vom Bestaetigen)', async () => {
    let release;
    hoisted.submitMock.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ hash: 'revokehash' }); }));
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(release).toBeTypeOf('function'));
    const { getLockEpoch } = await import('../../utils/sessionSecrets.js');
    const epochAtConfirm = getLockEpoch();
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    release();
    await screen.findByText(/revokehash/);
    // Seit SFY-2 prueft der Ablaufwaechter die Sperre schon vor dem Aufruf: es wird gar nicht erst gemerkt.
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    expect(getLockEpoch()).toBe(epochAtConfirm + 1);
  });

  it('zaehlt denselben Key nur einmal (kein doppeltes Gewicht)', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('100', 2));
    await openSecretModal();
    await waitFor(() => expect(document.querySelectorAll('input[type="password"]').length).toBeGreaterThanOrEqual(2));
    typeSecrets(SIGNER_A.secret, SIGNER_A.secret);
    submitSecretModal();
    await screen.findByText(/nicht das nötige Gewicht 2/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('sendet mit zwei verschiedenen Signern bei Low-Threshold 2', async () => {
    hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('100', 2));
    await openSecretModal();
    await waitFor(() => expect(document.querySelectorAll('input[type="password"]').length).toBeGreaterThanOrEqual(2));
    typeSecrets(SIGNER_A.secret, SIGNER_B.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(hoisted.submitMock.mock.calls[0][1].signatures).toHaveLength(2);
  });

  it('sendet nichts, wenn Horizon zu einem anderen Netzwerk gehoert', async () => {
    hoisted.rootMock.mockResolvedValue({ network_passphrase: Networks.PUBLIC });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await screen.findByText(/gehört nicht zum Netzwerk dieses Jobs/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('B2c: meldet dem umgebenden Dialog, solange der Widerruf laeuft (onBusyChange), und danach wieder frei', async () => {
    let release;
    const onBusyChange = vi.fn();
    hoisted.submitMock.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ hash: 'revokehash' }); }));
    renderPage({ onBusyChange });
    // Laden der Anzeige zaehlt nicht als busy (erst die Vorbereitung des Widerrufs).
    const revokeBtn = await screen.findByRole('button', { name: 'Job widerrufen' });
    expect(onBusyChange.mock.calls.some(([v]) => v === true)).toBe(false);
    fireEvent.click(revokeBtn);
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Weiter zum Signieren' }));
    await waitFor(() => expect(document.querySelectorAll('input[type="password"]').length).toBeGreaterThan(0));
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => { release(); });
    await screen.findByText(/Job widerrufen\. Transaktion revokehash/);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('B2c: auch beim Signieren mit gemerktem Key und Zusammenfuehren meldet das Detail busy (Review DE-6)', async () => {
    let release;
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.mergeMock.mockImplementation((req) => new Promise((resolve) => { release = () => resolve(serverMerge(req)); }));
    const onBusyChange = vi.fn();
    renderPage({ onBusyChange });
    const signButton = (await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0];
    await waitFor(() => expect(signButton).not.toBeDisabled());
    fireEvent.click(signButton);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => { release(); });
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
  });

  it('sendet bei Doppelklick nur einmal', async () => {
    let release;
    hoisted.submitMock.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ hash: 'revokehash' }); }));
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    release();
    await screen.findByText(/Job widerrufen\. Transaktion revokehash/);
    expect(hoisted.submitMock).toHaveBeenCalledTimes(1);
  });

  it('bietet im Widerruf Merken an (standardmaessig an) und belegt gemerkte Keys vor', async () => {
    hoisted.rememberedMock.mockResolvedValue([SIGNER_A.secret]);
    await openSecretModal();
    expect(screen.getByRole('checkbox', { name: /Für diese Sitzung merken|Remember for this session/i })).toBeChecked();
    await waitFor(() => expect(document.querySelector('input[type="password"]').value).toBe(SIGNER_A.secret));
    // Gesucht wird im Netz des Jobs, nur unter den aktiven Signern des Kontos (schwerste zuerst).
    const [account, keys, network] = hoisted.rememberedMock.mock.calls.at(-1);
    expect(account).toBe(SOURCE);
    expect(keys).toEqual(expect.arrayContaining([SIGNER_A.publicKey, SIGNER_B.publicKey]));
    expect(keys).not.toContain(SOURCE);
    expect(network).toBe('testnet');
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    expect(hoisted.rememberMock.mock.calls[0][0]).toBe(SOURCE);
    expect(hoisted.rememberMock.mock.calls[0][1][0].keypair.publicKey()).toBe(SIGNER_A.publicKey);
    expect(hoisted.rememberMock.mock.calls[0][2]).toBe(true);
    expect(hoisted.rememberMock.mock.calls[0][3]).toBe('testnet');
  });

  it('merkt im Widerruf nichts, wenn der Haken entfernt ist oder das Senden scheitert', async () => {
    await openSecretModal();
    fireEvent.click(screen.getByRole('checkbox', { name: /Für diese Sitzung merken|Remember for this session/i }));
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    await screen.findByText(/Job widerrufen\. Transaktion revokehash/);
    // rememberAfterSuccess merkt bei remember=false nichts (Unit-Test in sessionSecrets.test.js).
    expect(hoisted.rememberMock.mock.calls.every((c) => c[2] === false)).toBe(true);
  });

  it('Review AB-5: haengt die Ansicht waehrend des Widerrufs aus, wird nichts gemerkt', async () => {
    let finish;
    hoisted.submitMock.mockImplementation(() => new Promise((r) => { finish = r; }));
    const view = await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { finish({ hash: 'revokehash' }); await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('Gegenprobe: Senden scheitert, Key wird trotz Haken nicht gemerkt', async () => {
    hoisted.submitMock.mockRejectedValue(new Error('boom'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    await screen.findByText(/boom|Widerruf fehlgeschlagen/i);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('sperrt den Widerruf bei unbekanntem Netzwerk oder falschem Hash', async () => {
    for (const [overrides, text] of [
      [{ network: 'futurenet' }, /Netzwerk dieses Jobs ist unbekannt, ein Widerruf/],
      [{ txHash: 'deadbeef' }, /Hash\. Ein Widerruf ist aus Sicherheitsgründen gesperrt/],
    ]) {
      hoisted.getJobMock.mockImplementation(async () => makeJob(overrides));
      const view = renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
      await screen.findByText(text);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      view.unmount();
    }
    expect(hoisted.loadAccountMock).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('verweigert den Widerruf schon bei Sequenzabstand 2', async () => {
    const tx = jobTx('101');
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    await screen.findByText(/passt nicht zur aktuellen Sequenz des Kontos/);
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('sperrt den Widerruf, wenn Hash oder Konto im Job fehlen', async () => {
    for (const overrides of [{ txHash: undefined }, { accountId: undefined }]) {
      hoisted.getJobMock.mockImplementation(async () => makeJob(overrides));
      const view = renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
      await screen.findByText(/fehlen Hash oder Konto\. Ein Widerruf/);
      view.unmount();
    }
    expect(hoisted.loadAccountMock).not.toHaveBeenCalled();
  });

  it('sperrt das Signieren bei unbekannten Operationen bis zur ausdruecklichen Bestaetigung', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'x', value: 'y' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    await screen.findByText(/nicht im Klartext anzeigen kann: manageData/);
    const signButton = screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
    expect(signButton).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /anderweitig geprüft/ }));
    expect(signButton).not.toBeDisabled();
  });

  it('#14: sperrt das Signieren bei accountMerge bis zur ausdruecklichen Bestaetigung', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.accountMerge({ destination: Keypair.random().publicKey() }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    await screen.findByTestId('job-account-merge');
    expect(screen.getAllByText(/gesamte XLM-Guthaben geht an das Zielkonto/).length).toBeGreaterThan(0);
    const signButton = screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
    expect(signButton).toBeDisabled();
    const confirm = screen.getByRole('checkbox', { name: /Zielkonto geprüft/ });
    fireEvent.click(confirm);
    expect(signButton).not.toBeDisabled();
    // Zuruecknehmen sperrt wieder.
    fireEvent.click(confirm);
    expect(signButton).toBeDisabled();
  });

  it('#14 Gegenprobe: ohne accountMerge keine Merge-Bestaetigung', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    expect(screen.queryByTestId('job-account-merge')).toBeNull();
  });

  it('zeigt die Operationen eines Batch-Convert-Jobs im Klartext', async () => {
    const spam = new Asset('SPAM', SIGNER_B.publicKey);
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.claimClaimableBalance({ balanceId: `00000000${'b'.repeat(64)}` }))
      .addOperation(Operation.pathPaymentStrictSend({ sendAsset: spam, sendAmount: '5', destination: SIGNER_A.publicKey, destAsset: Asset.native(), destMin: '1', path: [] }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    await screen.findByText(/^Claimable Balance einlösen/);
    const spamLabel = `SPAM (${SIGNER_B.publicKey.slice(0, 8)}…${SIGNER_B.publicKey.slice(-8)})`;
    expect(screen.getByText('Tausch')).toBeInTheDocument();
    expect(screen.getByText(`5,0 ${spamLabel}`)).toBeInTheDocument();
    expect(screen.getByText(SIGNER_A.publicKey)).toHaveClass('break-all');
    expect(screen.getByText(/Erlös an ein anderes Konto/)).toBeInTheDocument();
  });
});

describe('Pruefung der Job-Transaktion (K1, M1)', () => {
  const importBox = () => screen.getByPlaceholderText('Signiertes XDR');
  const signButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
  const importButton = () => screen.getByRole('button', { name: 'Signiertes XDR mergen' });

  async function expectLocked(block) {
    fireEvent.change(importBox(), { target: { value: 'AAAA' } });
    expect(signButton()).toBeDisabled();
    expect(importButton()).toBeDisabled();
    expect(screen.getByTestId('job-import-blocked')).toHaveTextContent('Prüfung oben nicht bestanden');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(block).toHaveAttribute('role', 'alert');
    // Die Knoepfe sind disabled, ein Klick loest in React keinen onClick aus: Entscheidend sind die
    // disabled-Pruefungen oben; die Guards in den Handlern selbst deckt der Test darunter nicht ab.
    fireEvent.click(signButton());
    fireEvent.click(importButton());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  }

  it('sperrt das Szenario K1: Job nennt Konto A, das XDR zahlt vom Konto des Opfers', async () => {
    const attackerAccount = Keypair.random().publicKey();
    const victimTx = new TransactionBuilder(new Account(SIGNER_A.publicKey, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '9000' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ accountId: attackerAccount, txXdr: victimTx.toXDR(), txHash: txHashHex(victimTx) }));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent('Quellkonto der Transaktion weicht vom Konto des Jobs ab');
    expect(block).toHaveTextContent(attackerAccount);
    expect(block).toHaveTextContent(SIGNER_A.publicKey);
    expect(screen.getByTestId('job-source')).toHaveTextContent(SIGNER_A.publicKey);
    expect(screen.getByTestId('job-source')).not.toHaveTextContent(attackerAccount);
    await expectLocked(block);
  });

  it('sperrt einen Fee-Bump (#15): eigener Hinweis, keine Bestaetigung, Signieren und Import gesperrt, Hinweis auf den Widerruf', async () => {
    const inner = jobTx();
    inner.sign(Keypair.fromSecret(SIGNER_A.secret));
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.fromSecret(SIGNER_B.secret), '2000', inner, Networks.TESTNET);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: bump.toXDR(), txHash: txHashHex(bump) }));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent('Diese Transaktion ist ein Fee-Bump');
    expect(block).toHaveTextContent('nicht vorgesehen');
    expect(block).toHaveTextContent('Der Widerruf bleibt möglich');
    await expectLocked(block);
  });

  function feeBumpJob(overrides = {}) {
    const inner = jobTx('100');
    inner.sign(Keypair.fromSecret(SIGNER_A.secret));
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.fromSecret(SIGNER_B.secret), '2000', inner, Networks.TESTNET);
    return makeJob({ txXdr: bump.toXDR(), txHash: txHashHex(bump), ...overrides });
  }

  it('M1: Fee-Bump-Altjob mit richtigem Hash: Widerruf laeuft durch (bumpSequence auf die innere Quelle)', async () => {
    hoisted.getJobMock.mockImplementation(async () => feeBumpJob());
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    const tx = hoisted.submitMock.mock.calls[0][1];
    expect(tx.source).toBe(SOURCE);
    expect(tx.operations[0].type).toBe('bumpSequence');
    expect(tx.operations[0].bumpTo).toBe('101');
    await screen.findByText(/Job widerrufen\. Transaktion revokehash/);
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('M1: Fee-Bump-Altjob mit falschem Hash: Widerruf gesperrt, nichts gebaut oder gesendet', async () => {
    hoisted.getJobMock.mockImplementation(async () => feeBumpJob({ txHash: 'a'.repeat(64) }));
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent('Fee-Bump');
    expect(block).toHaveTextContent('passt nicht zum gespeicherten Hash');
    expect(block).not.toHaveTextContent('Der Widerruf bleibt möglich');
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    await screen.findByText(/Ein Widerruf ist aus Sicherheitsgründen gesperrt/);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(hoisted.loadAccountMock).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('F4: Anzeige und Kopieren des XDR nutzen dasselbe Feld wie die Pruefung (jobTxXdr), nie txXdr', async () => {
    // Leeres txXdrCurrent: Geprueft und gezeigt wird txXdrOriginal. Ein anderes Feld txXdr darf weder im
    // Textfeld stehen noch kopiert werden.
    const good = jobTx('100');
    const other = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '9999' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({
      txXdrCurrent: '', txXdrOriginal: good.toXDR(), txXdr: other.toXDR(), txHash: txHashHex(good),
    }));
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();
    await screen.findByTestId('job-source');
    const box = screen.getAllByRole('textbox').find((el) => el.readOnly);
    expect(box.value).toBe(good.toXDR());
    expect(box.value).not.toBe(other.toXDR());
    expect(screen.queryByTestId('job-integrity-block')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.xdr.copy') }));
    expect(writeText).toHaveBeenCalledWith(good.toXDR());
  });

  it('entfernt bei Abweichung auch die Bestaetigung fuer fremde Quellkonten', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: SIGNER_A.publicKey }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ accountId: SIGNER_B.publicKey, txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    await screen.findByTestId('job-foreign-sources');
    await expectLocked(screen.getByTestId('job-integrity-block'));
  });

  it('laesst den Widerruf fuer das echte Konto zu, auch wenn der Job ein anderes nennt', async () => {
    const claimed = Keypair.random().publicKey();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ accountId: claimed }));
    renderPage();
    expect(await screen.findByTestId('job-integrity-block')).toHaveTextContent('Der Widerruf bleibt möglich');
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getAllByText(new RegExp(SOURCE))).toHaveLength(2);
    const notice = within(confirm).getByTestId('revoke-account-mismatch');
    expect(notice).toHaveTextContent(`Konto laut Job: ${claimed}`);
    expect(notice).toHaveTextContent(`wirkt auf ${SOURCE}`);
    expect(notice).toHaveTextContent('nächste Sequenz');
    expect(hoisted.loadAccountMock).toHaveBeenCalledWith(SOURCE);
  });

  it('sperrt bei Hash-Abweichung und zeigt beide Hashes', async () => {
    const realHash = txHashHex(jobTx('100'));
    const claimedHash = 'a'.repeat(64);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txHash: claimedHash }));
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent(claimedHash);
    expect(block).toHaveTextContent(realHash);
    expect(block).not.toHaveTextContent('Der Widerruf bleibt möglich');
    await expectLocked(block);
  });

  it('sperrt bei unbekanntem Netz und macht daraus nie still Mainnet', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ network: 'futurenet' }));
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent('Das Netzwerk dieses Jobs ist unbekannt: futurenet');
    expect(block).not.toHaveTextContent('Hash laut Job');
    await expectLocked(block);
  });

  it('sperrt Signieren und Import bei nicht dekodierbarem XDR (M1)', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: 'kein-xdr' }));
    renderPage();
    const block = await screen.findByTestId('job-integrity-block');
    expect(block).toHaveTextContent('konnte nicht dekodiert werden');
    expect(screen.getByTestId('job-source')).toHaveTextContent('nicht lesbar');
    await expectLocked(block);
  });

  it('zeigt bei Endzustaenden keinen Dekodier-Hinweis mehr', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: 'kein-xdr', status: 'submitted_success' }));
    renderPage();
    await screen.findByText(/Status: Gesendet/);
    expect(screen.queryByTestId('job-integrity-block')).not.toBeInTheDocument();
    expect(screen.queryByTestId('job-import-blocked')).not.toBeInTheDocument();
  });

  it('zeigt bei M-Adresse als Quelle Basiskonto und M-Adresse, Signieren bleibt moeglich', async () => {
    const muxed = new MuxedAccount(new Account(SOURCE, '100'), '7');
    const tx = new TransactionBuilder(muxed, { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) }));
    renderPage();
    expect(await screen.findByTestId('job-source')).toHaveTextContent(SOURCE);
    expect(screen.getByTestId('job-source-muxed')).toHaveTextContent(muxed.accountId());
    expect(screen.queryByTestId('job-integrity-block')).not.toBeInTheDocument();
    expect(signButton()).not.toBeDisabled();
  });

  it('Normalfall: keine rote Box, Signieren laeuft mit dem Token bis zum Merge', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-source')).toHaveTextContent(SOURCE);
    expect(screen.queryByTestId('job-integrity-block')).not.toBeInTheDocument();
    fireEvent.click(signButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    const call = hoisted.mergeMock.mock.calls[0][0];
    expect(call.accessToken).toBe('tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    expect(TransactionBuilder.fromXDR(call.signedXdr, Networks.TESTNET).signatures).toHaveLength(1);
  });

  it('uebersetzt die Backend-Ablehnung account_mismatch', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.mergeMock.mockRejectedValue(Object.assign(new Error('account_mismatch'), { status: 400 }));
    renderPage();
    await screen.findByTestId('job-source');
    fireEvent.click(signButton());
    await screen.findByText(/Die Signatur wurde nicht übernommen/);
  });
});

describe('Fremdes Quellkonto einer Operation', () => {
  const jobFor = (tx) => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) });
  const paymentTx = (opSource, txSource = SOURCE) => new TransactionBuilder(new Account(txSource, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: opSource }))
    .setTimeout(86400)
    .build();

  it('listet ein fremdes Konto wie die anderen Warnungen und markiert den Block', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    const warning = await screen.findByTestId('job-foreign-sources');
    expect(warning).toHaveAttribute('role', 'alert');
    expect(warning).toHaveClass('border-red-300');
    expect(warning).toHaveTextContent('hat ein anderes Quellkonto als die Transaktion');
    expect(warning).toHaveTextContent('die angezeigte Signaturanzahl berücksichtigt das nicht');
    expect(warning).toHaveTextContent(OTHER_SOURCE);
    const block = screen.getByTestId('operation-block');
    expect(block).toHaveTextContent(`Quellkonto${OTHER_SOURCE}`);
    expect(block).toHaveTextContent('Diese Operation wird von einem anderen Konto ausgeführt.');
  });

  it('ADR 0013: Hinweis, dass Gewicht und Signer fremder Konten nicht geprueft sind', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    const warning = await screen.findByTestId('job-foreign-sources');
    expect(warning).toHaveTextContent('Gewicht und Signer dieser Konten prüft SKM nicht.');
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
  });

  it('ADR 0013: ready_to_submit mit fremder Quelle: kein automatisches Senden, Hinweis auf XDR-Export', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [OTHER_SOURCE],
    }));
    renderPage();
    const notice = await screen.findByTestId('job-foreign-not-auto-submitted');
    expect(notice).toHaveTextContent('SKM sendet diesen Auftrag trotzdem nicht automatisch');
    expect(notice).toHaveTextContent(OTHER_SOURCE);
    expect(notice).toHaveTextContent('Wer den Auftrag angelegt hat, kann das XDR kopieren');
    expect(notice).not.toHaveTextContent('fehlende Signaturen der anderen Konten');
    expect(screen.getByText('Genug Signaturen für das Job-Konto. Wegen fremder Quellkonten sendet SKM nicht automatisch.')).toBeInTheDocument();
  });

  it('ADR 0013 Gegenprobe: ready_to_submit ohne fremde Quelle zeigt den normalen Hinweis', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...makeJob(), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [] }));
    renderPage();
    await screen.findByText('Es liegen genug Signaturen vor. Der Auftrag kann gesendet werden.');
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
  });

  it('FS-1: eigenes Konto als fremde Quelle: kein Exporthinweis, stattdessen Warnung', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(SIGNER_A.publicKey)), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [SIGNER_A.publicKey],
    }));
    renderPage();
    expect(await screen.findByTestId('job-foreign-own-account-warning')).toHaveTextContent('Signiere sie nirgends');
    expect(screen.getByTestId('job-own-account-source')).toBeInTheDocument();
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
  });

  it('FS-1: Integritaet verletzt: kein Exporthinweis', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), txHash: 'a'.repeat(64), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [OTHER_SOURCE],
    }));
    renderPage();
    await screen.findByTestId('job-integrity-block');
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
    expect(screen.queryByTestId('job-foreign-own-account-warning')).toBeNull();
  });

  it('FS-2: die Konten im Hinweis kommen aus dem XDR, nicht aus der Liste des Backends', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [SIGNER_B.publicKey],
    }));
    renderPage();
    const notice = await screen.findByTestId('job-foreign-not-auto-submitted');
    expect(notice).toHaveTextContent(OTHER_SOURCE);
    expect(notice).not.toHaveTextContent(SIGNER_B.publicKey);
  });

  it('FS-2: leere Liste vom Backend, fremde Quelle im XDR: Hinweis trotzdem', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [],
    }));
    renderPage();
    expect(await screen.findByTestId('job-foreign-not-auto-submitted')).toHaveTextContent(OTHER_SOURCE);
  });

  it('FS-5: offener Job mit fremder Quelle sagt schon vor dem Gewicht, dass SKM nicht automatisch sendet', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...jobFor(paymentTx(OTHER_SOURCE)), status: 'pending_signatures' }));
    renderPage();
    expect(await screen.findByTestId('job-foreign-no-auto-submit')).toHaveTextContent('SKM sendet diesen Auftrag nicht automatisch');
  });

  it.each(['submitted_success', 'submit_unclear'])('FS-5 Gegenprobe: bei %s kein Satz zum automatischen Senden', async (status) => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...jobFor(paymentTx(OTHER_SOURCE)), status }));
    renderPage();
    await screen.findByTestId('job-foreign-sources');
    expect(screen.queryByTestId('job-foreign-no-auto-submit')).toBeNull();
  });

  it('ADR 0014: extern gesendet und erfolgreich: Hinweis mit Ledger und Zeit, keine Hinweise zu fremder Quelle', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'submitted_success', collectedWeight: 2, foreignOpSources: [OTHER_SOURCE],
      submittedExternally: true, submittedAt: '2026-11-16T14:38:40Z', submittedResult: { hash: 'a'.repeat(64), ledger: 5763255 },
    }));
    renderPage();
    const notice = await screen.findByTestId('job-submitted-externally');
    expect(notice).toHaveTextContent('Im Ledger gefunden, nicht über diesen Job gesendet. Die Transaktion ist erfolgreich ausgeführt.');
    expect(notice).toHaveTextContent('Laut Horizon: Ledger 5763255, 2026-11-16T14:38:40Z');
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
    expect(screen.queryByTestId('job-foreign-no-auto-submit')).toBeNull();
    expect(screen.queryByText('Gewicht und Signer dieser Konten prüft SKM nicht. Die angezeigten Signaturen gelten nur für das Job-Konto.')).toBeNull();
    expect(screen.queryByText('Der Auftrag wurde gesendet.')).toBeNull();
  });

  it('ADR 0014: extern gesendet, im Ledger fehlgeschlagen: eigener Text, kein Sendefehler von SKM', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'submitted_failed', foreignOpSources: [OTHER_SOURCE],
      submittedExternally: true, submittedAt: '2026-11-16T14:40:00Z',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: {} } },
    }));
    renderPage();
    const notice = await screen.findByTestId('job-submitted-externally');
    expect(notice).toHaveTextContent('Im Ledger gefunden, nicht über diesen Job gesendet. Die Transaktion ist im Ledger fehlgeschlagen.');
    expect(notice).toHaveTextContent('Laut Horizon: Ledger -, 2026-11-16T14:40:00Z');
    expect(screen.queryByText(/Beim Senden ist ein Fehler aufgetreten/)).toBeNull();
    expect(screen.queryByTestId('job-foreign-no-auto-submit')).toBeNull();
  });

  // ES-8: Ohne gemerkten Key laedt das Detail den Job nicht (Token noetig) und klaert ihn deshalb auch nicht. Der Stand
  // kommt aus der Liste, die ohne Token klaert; dann nie "Lege den Auftrag bei Bedarf neu an".
  // Review SGE-1: Auch ohne Flag rät der Listenstand erst mit belegter Klaerung (ledgerCheckedAt) zur Neuanlage.
  const renderFromList = (entry) => render(
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken={null} currentPublicKey={SIGNER_A.publicKey} onBack={() => {}}
        listJob={entry} />
    </I18nextProvider>
  );
  const LIST_CREATED = '2026-12-14T09:00:00.000Z';
  const LIST_CHECKED = '2026-12-14T10:00:00.000Z';

  it.each(['obsolete_seq', 'expired'])('ES-8: %s aus der Liste ohne Key, noch nicht geklaert: Hinweis statt neu anlegen', async (status) => {
    hoisted.sessionSecretMock.mockResolvedValue(null);
    renderFromList({ id: 'job-1', status, ledgerCheckPending: true });
    const hint = await screen.findByTestId('job-ledger-check-pending');
    expect(hint).toHaveTextContent('SKM prüft noch über Horizon, ob genau diese Transaktion schon im Ledger steht');
    expect(hint).toHaveTextContent('Lege den Auftrag bis dahin nicht neu an');
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(hoisted.getJobMock).not.toHaveBeenCalled();
  });

  it.each([['obsolete_seq', 'multisig:detail.dead.ledgerCheckPending'], ['expired', 'multisig:detail.dead.expiredUnclarified']])(
    'SGE-1: %s aus der Liste ohne Key, Flag false, aber ohne ledgerCheckedAt: Hinweis statt Neuanlage',
    async (status, key) => {
      hoisted.sessionSecretMock.mockResolvedValue(null);
      renderFromList({ id: 'job-1', status, ledgerCheckPending: false, createdAt: LIST_CREATED });
      expect(await screen.findByTestId('job-ledger-check-pending')).toHaveTextContent(i18n.t(key));
      expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
      expect(hoisted.getJobMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['nacktes Z', { ledgerCheckedAt: '2026-12-14T10:00:00Z', createdAt: LIST_CREATED }],
    ['Marker vor der Anlage', { ledgerCheckedAt: '2026-12-14T08:00:00.000Z', createdAt: LIST_CREATED }],
    ['liveCheckIncomplete', { ledgerCheckedAt: LIST_CHECKED, createdAt: LIST_CREATED, liveCheckIncomplete: true }],
    ['createdAt null', { ledgerCheckedAt: LIST_CHECKED, createdAt: null }],
  ])('SGE-1, SGE-2: Listenstand obsolete_seq mit schwachem Beleg (%s): Hinweis statt Neuanlage', async (_n, extra) => {
    hoisted.sessionSecretMock.mockResolvedValue(null);
    renderFromList({ id: 'job-1', status: 'obsolete_seq', ledgerCheckPending: false, ...extra });
    expect(await screen.findByTestId('job-ledger-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
  });

  it.each([['Node', LIST_CHECKED, LIST_CREATED], ['PHP', '2026-12-14T10:00:00+00:00', '2026-12-14T09:00:00+00:00']])(
    'ES-8 Gegenprobe: obsolete_seq aus der Liste mit belegter Klaerung (%s): Text zum Neuanlegen',
    async (_n, ledgerCheckedAt, createdAt) => {
      hoisted.sessionSecretMock.mockResolvedValue(null);
      renderFromList({ id: 'job-1', status: 'obsolete_seq', ledgerCheckPending: false, ledgerCheckedAt, createdAt });
      expect(await screen.findByText(/Lege den Auftrag bei Bedarf neu an/)).toBeInTheDocument();
      expect(screen.queryByTestId('job-ledger-check-pending')).toBeNull();
    },
  );

  it.each([
    ['anderer Job', { id: 'job-2', status: 'expired', ledgerCheckedAt: LIST_CHECKED }],
    ['id und jobId widerspruechlich', { id: 'job-1', jobId: 'job-2', status: 'expired', ledgerCheckedAt: LIST_CHECKED }],
  ])('SGE-3: Listenstand fuer %s gilt hier nicht: kein Endzustandstext, Anmeldung', async (_n, entry) => {
    hoisted.sessionSecretMock.mockResolvedValue(null);
    renderFromList(entry);
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.queryByTestId('job-dead')).toBeNull();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
  });

  it('ES-8: geladener Job mit ledgerCheckPending (abgelehnt, Sequence verbraucht): Hinweis, kein Text zum Neuanlegen', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...makeJob(), status: 'rejected', ledgerCheckPending: true }));
    renderPage();
    expect(await screen.findByTestId('job-ledger-check-pending')).toHaveTextContent('Lege den Auftrag bis dahin nicht neu an');
  });

  it('ES-8: geladener Job obsolete_seq mit ledgerCheckPending: Hinweis in der roten Box statt neu anlegen', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...makeJob(), status: 'obsolete_seq', ledgerCheckPending: true }));
    renderPage();
    const dead = await screen.findByTestId('job-dead');
    expect(within(dead).getByTestId('job-ledger-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
  });

  it('ADR 0014 Gegenprobe: von SKM gesendet (ohne submittedExternally): kein Hinweis', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...makeJob(), status: 'submitted_success', collectedWeight: 2, submittedResult: { hash: 'a'.repeat(64), ledger: 7 },
    }));
    renderPage();
    await screen.findByText('Der Auftrag wurde gesendet.');
    expect(screen.queryByTestId('job-submitted-externally')).toBeNull();
  });

  it('FS-6: Ablehnen bei wartendem Job sagt, dass es den Status nicht aendert', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({
      ...jobFor(paymentTx(OTHER_SOURCE)), status: 'ready_to_submit', collectedWeight: 2, foreignOpSources: [OTHER_SOURCE],
    }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    expect(await screen.findByTestId('job-decline-foreign-hint')).toHaveTextContent('Ablehnen ändert den Status nicht');
  });

  it.each(['submitted_success', 'expired', 'rejected'])('ES-5: im Endzustand %s nur der Fakt zu fremder Quelle, keine Aufforderung', async (status) => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...jobFor(paymentTx(OTHER_SOURCE)), status, foreignOpSources: [OTHER_SOURCE] }));
    renderPage();
    const box = await screen.findByTestId('job-foreign-sources');
    expect(screen.getByTestId('job-foreign-sources-final')).toHaveTextContent('Mindestens eine Operation hat ein anderes Quellkonto als die Transaktion:');
    expect(box).toHaveTextContent(OTHER_SOURCE);
    expect(box).not.toHaveTextContent('bevor du signierst');
    expect(box).not.toHaveTextContent('prüft SKM nicht');
  });

  it('ES-5: eigenes Konto als Quelle im Endzustand: keine Sperr-Meldung', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...jobFor(paymentTx(SIGNER_A.publicKey)), status: 'submitted_success', foreignOpSources: [SIGNER_A.publicKey] }));
    renderPage();
    await screen.findByTestId('job-foreign-sources-final');
    expect(screen.queryByTestId('job-own-account-source')).toBeNull();
  });

  it('ES-5 Gegenprobe: offener Job zeigt die Warnung mit Aufforderung', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    expect(await screen.findByTestId('job-foreign-sources')).toHaveTextContent('bevor du signierst');
    expect(screen.queryByTestId('job-foreign-sources-final')).toBeNull();
  });

  it('zeigt bei op.source gleich Quellkonto weder Zeile noch Warnung', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(SOURCE)));
    renderPage();
    const block = await screen.findByTestId('operation-block');
    expect(block).not.toHaveTextContent('Quellkonto');
    expect(screen.queryByTestId('job-foreign-sources')).toBeNull();
  });

  const signButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
  const FOREIGN = /fremden Quellkonten geprüft/;
  const UNKNOWN = /anderweitig geprüft/;
  const REFRESH = 'Neu laden';
  const SIGNED_XDR = 'AAAA-signiert';
  const importInput = () => screen.getByPlaceholderText('Signiertes XDR');
  const importButton = () => screen.getByRole('button', { name: 'Signiertes XDR mergen' });

  it('sperrt das Signieren bis zur Bestaetigung und gibt es danach frei', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await screen.findByTestId('job-foreign-sources');
    expect(signButton()).toBeDisabled();
    fireEvent.click(signButton());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: FOREIGN }));
    expect(signButton()).toBeEnabled();
    fireEvent.click(signButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  });

  it('merkt einen beim Signieren eingetippten Key standardmaessig erst nach dem Merge', async () => {
    renderPage();
    fireEvent.click(await screen.findAllByRole('button', { name: 'Jetzt signieren' }).then((b) => b[0]));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    expect(screen.getByRole('checkbox', { name: /In dieser Session merken/ })).toBeChecked();
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const [account, collected, remember, network] = hoisted.rememberMock.mock.calls[0];
    expect(account).toBe(SIGNER_A.publicKey);
    expect(collected[0].keypair.publicKey()).toBe(SIGNER_A.publicKey);
    expect(remember).toBe(true);
    expect(network).toBe('testnet');
  });

  it('Gegenprobe: Merge scheitert, eingetippter Key wird nicht gemerkt', async () => {
    hoisted.mergeMock.mockRejectedValue(new Error('multisig.jobs.merge_failed'));
    renderPage();
    fireEvent.click(await screen.findAllByRole('button', { name: 'Jetzt signieren' }).then((b) => b[0]));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('sperrt die Secret-Eingabe wieder, wenn die Bestaetigung zurueckgenommen wird', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(signButton());
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    const promptButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[1];
    expect(promptButton()).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: FOREIGN }));
    expect(promptButton()).toBeDisabled();
    fireEvent.click(promptButton());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  // Review SF-2: storage-Ereignisse anderer Schluessel (Kurs-Cache, Sende-Lock, andere Tabs) lassen Eingabe und
  // Bestaetigungen stehen; nur ein echter Netzwechsel verwirft sie.
  it('SF-2: fremde storage-Ereignisse leeren Secret und Bestaetigung nicht, ein Netzwechsel schon', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(signButton());
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    act(() => {
      window.localStorage.setItem('SKM_XLM_PRICE_TEST', '1');
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_XLM_PRICE_TEST' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK' }));
      window.dispatchEvent(new Event('stm-network-changed'));
    });
    expect(document.querySelector('input[type="password"]').value).toBe(SIGNER_A.secret);
    expect(screen.getByRole('checkbox', { name: FOREIGN })).toBeChecked();
    try {
      act(() => {
        window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
        window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK' }));
      });
      await waitFor(() => expect(document.querySelector('input[type="password"]')).toBeNull());
      act(() => {
        window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
        window.dispatchEvent(new Event('stm-network-changed'));
      });
      expect(await screen.findByRole('checkbox', { name: FOREIGN })).not.toBeChecked();
      expect(hoisted.mergeMock).not.toHaveBeenCalled();
    } finally {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.localStorage.removeItem('SKM_XLM_PRICE_TEST');
    }
  });

  // Review SFR-2: Wechsel ins andere Netz und zurueck, waehrend der gemerkte Key gelesen wird: kein Merge, die
  // Bestaetigung dieses Klicks gilt nicht mehr. storage-Ereignisse wie im Browser (mit oldValue/newValue), erst nach
  // der Rueckkehr zugestellt.
  it('SFR-2: Netzwechsel mit Rueckkehr waehrend des Key-Lesens signiert nicht', async () => {
    let release;
    hoisted.sessionSecretMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(SIGNER_A.secret); }));
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(signButton());
    await waitFor(() => expect(release).toBeDefined());
    act(() => {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    });
    await act(async () => { release(); });
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: FOREIGN })).not.toBeChecked();
  });

  it('SFR-2: Wechsel im eigenen Tab und zurueck waehrend des Key-Lesens signiert nicht', async () => {
    let release;
    hoisted.sessionSecretMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(SIGNER_A.secret); }));
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(signButton());
    await waitFor(() => expect(release).toBeDefined());
    try {
      act(() => {
        window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
        window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
        window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
        window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
      });
      await act(async () => { release(); });
      expect(hoisted.mergeMock).not.toHaveBeenCalled();
    } finally {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    }
  });

  it('SFR-7: Meldung eines anderen Netzes, das nicht gespeichert ist, verwirft die Bestaetigung', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    act(() => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' })); });
    expect(screen.getByRole('checkbox', { name: FOREIGN })).not.toBeChecked();
  });

  // Review SFR-15: XDR-Import nur im Netz des Jobs; ein eingefuegtes XDR verfaellt beim Netzwechsel.
  it('SFR-15: XDR-Import ist bei anderem Netz gesperrt, eingefuegtes XDR wird beim Wechsel verworfen', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.change(importInput(), { target: { value: SIGNED_XDR } });
    expect(importButton()).toBeEnabled();
    try {
      act(() => {
        window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
        window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
      });
      expect(importInput().value).toBe('');
      fireEvent.change(importInput(), { target: { value: SIGNED_XDR } });
      expect(importButton()).toBeDisabled();
      fireEvent.click(importButton());
      expect(hoisted.mergeMock).not.toHaveBeenCalled();
    } finally {
      window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    }
  });

  it('sperrt auch den XDR-Import, mit Hinweis, und gibt ihn nach Bestaetigung frei', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(paymentTx(OTHER_SOURCE)));
    renderPage();
    await screen.findByTestId('job-foreign-sources');
    fireEvent.change(importInput(), { target: { value: SIGNED_XDR } });
    expect(importButton()).toBeDisabled();
    expect(screen.getByTestId('job-import-blocked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: FOREIGN }));
    expect(screen.queryByTestId('job-import-blocked')).toBeNull();
    fireEvent.click(importButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(hoisted.mergeMock.mock.calls[0][0].signedXdr).toBe(SIGNED_XDR);
  });

  it('sperrt den XDR-Import auch bei unbekannten Operationen', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'x', value: 'y' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => jobFor(tx));
    renderPage();
    await screen.findByRole('checkbox', { name: UNKNOWN });
    fireEvent.change(importInput(), { target: { value: SIGNED_XDR } });
    expect(importButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: UNKNOWN }));
    expect(importButton()).toBeEnabled();
  });

  it('bietet die Bestaetigung auch ohne eigenen Signer-Key an, sonst bliebe der Import gesperrt', async () => {
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(paymentTx(OTHER_SOURCE)), id }));
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SOURCE} onBack={() => {}} />
      </I18nextProvider>
    );
    await screen.findByRole('checkbox', { name: FOREIGN });
    expect(screen.queryByRole('button', { name: 'Jetzt signieren' })).toBeNull();
  });

  it('verlangt bei beiden Warnungen beide Bestaetigungen, keine deckt die andere ab', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'x', value: 'y', source: OTHER_SOURCE }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(tx), id }));
    renderPage();
    const foreign = await screen.findByRole('checkbox', { name: FOREIGN });
    const unknown = screen.getByRole('checkbox', { name: UNKNOWN });
    fireEvent.click(foreign);
    expect(signButton()).toBeDisabled();
    fireEvent.click(foreign);
    fireEvent.click(unknown);
    expect(signButton()).toBeDisabled();
    fireEvent.click(foreign);
    expect(signButton()).toBeEnabled();
  });

  it('setzt die Bestaetigung bei einem neuen Job zurueck', async () => {
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(paymentTx(OTHER_SOURCE)), id }));
    const page = (jobId) => (
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId={jobId} accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    const view = render(page('job-1'));
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    expect(signButton()).toBeEnabled();
    view.rerender(page('job-2'));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledWith('job-2', 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: FOREIGN })).not.toBeChecked());
    expect(signButton()).toBeDisabled();
  });

  it('verliert keine Bestaetigung, die im selben Commit wie der Job gesetzt wird', async () => {
    let resolveJob;
    hoisted.getJobMock.mockImplementation(() => new Promise((resolve) => { resolveJob = resolve; }));
    // Die Probe committet zusammen mit dem Job. Ihr Layout-Effekt laeuft in diesem Commit, der
    // Klick liegt also garantiert vor allen Passive-Effekten der Seite.
    let commitWithJob;
    function ClickDuringJobCommit() {
      const [armed, setArmed] = React.useState(false);
      commitWithJob = () => setArmed(true);
      React.useLayoutEffect(() => {
        if (armed) fireEvent.click(screen.getByRole('checkbox', { name: FOREIGN }));
      }, [armed]);
      return null;
    }
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
        <ClickDuringJobCommit />
      </I18nextProvider>
    );
    await waitFor(() => expect(resolveJob).toBeDefined());
    // Innerhalb von act reiht React nur ein, beide Updates landen in einem Commit.
    await act(async () => {
      resolveJob(jobFor(paymentTx(OTHER_SOURCE)));
      await new Promise((r) => setTimeout(r, 0));
      commitWithJob();
    });
    expect(screen.getByRole('checkbox', { name: FOREIGN })).toBeChecked();
    expect(signButton()).toBeEnabled();
  });

  // Review SGG-6: Ein neues XDR unter derselben Job-ID ersetzt den angenommenen Stand nicht mehr (der erste Hash bindet
  // den Kontext). Die Bestaetigung bleibt beim angezeigten, unveraenderten XDR; das neue XDR erreicht die Ansicht nicht.
  it('neues XDR im selben Job: Stand bleibt, Bestaetigung bleibt beim angezeigten XDR (SGG-6)', async () => {
    const first = paymentTx(OTHER_SOURCE);
    const second = new TransactionBuilder(new Account(SOURCE, '200'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: OTHER_SOURCE }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(first), id }));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    expect(signButton()).toBeEnabled();

    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(second), id }));
    fireEvent.click(screen.getByRole('button', { name: REFRESH }));
    expect(await screen.findByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: FOREIGN })).toBeChecked();
    expect(screen.getAllByText(txHashHex(first)).length).toBeGreaterThan(0);
    expect(screen.queryByText(txHashHex(second))).toBeNull();
    // Review SGH-8: der angezeigte Stand ist nicht mehr belegt: Signieren und Import gesperrt, bis ein Abruf wieder H1
    // liefert.
    expect(signButton()).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('Signiertes XDR'), { target: { value: 'AAAA-signiert' } });
    expect(screen.getByRole('button', { name: 'Signiertes XDR mergen' })).toBeDisabled();
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(first), id }));
    fireEvent.click(screen.getByRole('button', { name: REFRESH }));
    await waitFor(() => expect(signButton()).toBeEnabled());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('behaelt die Bestaetigung, wenn derselbe Job mit gleichem Hash neu geladen wird', async () => {
    const tx = paymentTx(OTHER_SOURCE);
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(tx), id }));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(screen.getByRole('button', { name: REFRESH }));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: REFRESH })).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: FOREIGN })).toBeChecked();
    expect(signButton()).toBeEnabled();
  });

  it('gilt fuer gleiches XDR in einem anderen Job nicht', async () => {
    const tx = paymentTx(OTHER_SOURCE);
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(tx), id }));
    const page = (jobId) => (
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId={jobId} accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    const view = render(page('job-1'));
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    view.rerender(page('job-2'));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledWith('job-2', 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: FOREIGN })).not.toBeChecked());
    expect(signButton()).toBeDisabled();
  });

  it('abgeschlossener Job: fragt nichts ab und bietet keinen Import signierter XDR mehr an', async () => {
    hoisted.getJobMock.mockImplementation(async () => ({ ...jobFor(paymentTx(OTHER_SOURCE)), status: 'expired' }));
    renderPage();
    await screen.findByTestId('job-foreign-sources');
    expect(screen.queryByRole('checkbox', { name: FOREIGN })).toBeNull();
    expect(screen.queryByText(i18n.t('multisig:detail.signedXdr.title'))).toBeNull();
    expect(screen.getByTestId('job-dead')).toBeInTheDocument();
  });

  it('Fee-Bump mit fremder op.source in der inneren Transaktion: gesperrt, die Bestaetigung gibt es nicht mehr (#15)', async () => {
    const inner = paymentTx(SIGNER_B.publicKey);
    inner.sign(Keypair.fromSecret(SIGNER_A.secret));
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.fromSecret(SIGNER_A.secret), '2000', inner, Networks.TESTNET);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: bump.toXDR(), txHash: txHashHex(bump) }));
    renderPage();
    expect(await screen.findByTestId('job-integrity-block')).toHaveTextContent('Fee-Bump');
    expect(screen.getByTestId('operation-block')).toHaveTextContent(`Quellkonto${SIGNER_B.publicKey}`);
    expect(signButton()).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: FOREIGN })).toBeNull();
  });

  it('Fee-Bump: wertet gegen die innere Transaktion und zeigt deren Operationen', async () => {
    const inner = paymentTx(SOURCE);
    inner.sign(Keypair.fromSecret(SIGNER_A.secret));
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.fromSecret(SIGNER_B.secret), '2000', inner, Networks.TESTNET);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: bump.toXDR(), txHash: txHashHex(bump) }));
    renderPage();
    const block = await screen.findByTestId('operation-block');
    expect(block).toHaveTextContent('Zahlung');
    expect(block).not.toHaveTextContent('Quellkonto');
    expect(screen.queryByTestId('job-foreign-sources')).toBeNull();
  });
});

describe('Liquidity-Pool-Jobs im Job-Detail (Stufe 2b)', () => {
  const lpIssuer = Keypair.random().publicKey();
  const usd = new Asset('USD', lpIssuer);
  const POOL_ID = poolIdFor(Asset.native(), usd);
  const poolRecord = (rA = '1000.0000000', rB = '100.0000000') => ({
    id: POOL_ID,
    fee_bp: 30,
    total_trustlines: '3',
    total_shares: '300.0000000',
    reserves: [{ asset: 'native', amount: rA }, { asset: `USD:${lpIssuer}`, amount: rB }],
  });
  const lpJob = (ops, overrides = {}) => {
    const builder = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET });
    ops.forEach((op) => builder.addOperation(op));
    const tx = builder.setTimeout(86400).build();
    return makeJob({ txHash: txHashHex(tx), txXdr: tx.toXDR(), ...overrides });
  };
  const depositOp = () => Operation.liquidityPoolDeposit({ liquidityPoolId: POOL_ID, maxAmountA: '10', maxAmountB: '1', minPrice: { n: 995, d: 100 }, maxPrice: { n: 1005, d: 100 } });
  const poolTrustOp = () => Operation.changeTrust({ asset: new LiquidityPoolAsset(Asset.native(), usd, LiquidityPoolFeeV18) });
  const withdrawOp = () => Operation.liquidityPoolWithdraw({ liquidityPoolId: POOL_ID, amount: '30', minAmountA: '99.5', minAmountB: '9.95' });
  const usdLabel = `USD (${lpIssuer.slice(0, 8)}…${lpIssuer.slice(-8)})`;

  it('loest die Pool-Assets aus der Pool-Trustline auf und zeigt den Kurs innerhalb der Grenzen', async () => {
    hoisted.getJobMock.mockImplementation(async () => lpJob([poolTrustOp(), depositOp()]));
    hoisted.poolMock.mockResolvedValue(poolRecord());
    renderPage();
    const title = await screen.findByText(new RegExp(`^Liquidität einzahlen in Pool XLM/USD \\(`));
    const block = title.closest('[data-testid="operation-block"]');
    expect(block).toHaveTextContent('Höchstbetrag Asset A10,0 XLM');
    expect(block).toHaveTextContent(`Höchstbetrag Asset B1,0 ${usdLabel}`);
    expect(block).toHaveTextContent(`Mindestpreis XLM/${usdLabel}9,95`);
    expect(block).toHaveTextContent(`Höchstpreis XLM/${usdLabel}10,05`);
    const state = screen.getByTestId('job-pool-state');
    await waitFor(() => expect(state).toHaveTextContent(`aktueller Kurs XLM/${usdLabel} 10. Bei diesem Stand liegt die Einzahlung innerhalb der Preisgrenzen`));
    expect(hoisted.poolMock).toHaveBeenCalledWith(POOL_ID);
  });

  it('laedt den Pool-Stand mit dem Netz des Jobs, auch wenn das globale Netz ein anderes ist (N2-4)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); // Job ist im Testnet
    try {
      resetServerNetworkCalls();
      hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()]));
      hoisted.poolMock.mockResolvedValue(poolRecord('900.0000000', '111.0000000'));
      renderPage();
      await screen.findByTestId('job-pool-state');
      await waitFor(() => expect(hoisted.poolMock).toHaveBeenCalledWith(POOL_ID));
      expect(serverNetworkCalls).toEqual(['testnet']);
    } finally {
      window.localStorage.removeItem('SKM_NETWORK');
    }
  });

  it('meldet neutral, wenn der aktuelle Kurs ausserhalb der Grenzen liegt', async () => {
    hoisted.getJobMock.mockImplementation(async () => lpJob([poolTrustOp(), depositOp()]));
    hoisted.poolMock.mockResolvedValue(poolRecord('1100.0000000', '90.0000000'));
    renderPage();
    const state = await screen.findByTestId('job-pool-state');
    await waitFor(() => expect(state).toHaveTextContent('Der aktuelle Kurs liegt außerhalb der Grenzen dieser Operation. Die Transaktion würde derzeit fehlschlagen.'));
  });

  it('nimmt ohne Pool-Trustline die Assets aus Horizon und vergleicht Withdraw-Betraege mit den Mindestbetraegen', async () => {
    hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()]));
    hoisted.poolMock.mockResolvedValue(poolRecord('900.0000000', '111.0000000'));
    renderPage();
    const title = await screen.findByText(new RegExp('^Liquidität abheben aus Pool XLM/USD'));
    const block = title.closest('[data-testid="operation-block"]');
    expect(block).toHaveTextContent('Mindestbetrag Asset A99,5 XLM');
    expect(block).toHaveTextContent(`Mindestbetrag Asset B9,95 ${usdLabel}`);
    await waitFor(() => expect(screen.getByTestId('job-pool-state')).toHaveTextContent(`aktuell zu erwarten 90,0 XLM und 11,1 ${usdLabel}. Die Mindestbeträge dieser Operation werden nicht erreicht.`));
  });

  it('faellt bei 404 oder falscher Pool-ID auf Asset A/B zurueck, ohne abzustuerzen', async () => {
    hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()]));
    hoisted.poolMock.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    const view = renderPage();
    const hint = await screen.findByText(/Pool-Assets konnten nicht geladen werden/);
    expect(hint.closest('[data-testid="operation-block"]')).toHaveTextContent('Mindestbetrag Asset A99,5 Asset A');
    expect(screen.getByTestId('job-pool-state')).toHaveTextContent('Der aktuelle Pool-Stand konnte nicht geladen werden.');
    view.unmount();

    // Horizon liefert unter der ID einen Pool mit anderen Assets (poolIdMismatch)
    hoisted.poolMock.mockResolvedValueOnce({ ...poolRecord(), reserves: [{ asset: 'native', amount: '1' }, { asset: `EUR:${lpIssuer}`, amount: '1' }] });
    renderPage();
    expect(await screen.findByText(/Pool-Assets konnten nicht geladen werden/)).toBeInTheDocument();
  });

  it('zeigt LP-Fehlercodes beim Job-Submit verstaendlich an (PHP- und Node-Form)', async () => {
    const codes = { transaction: 'tx_failed', operations: ['op_success', 'op_bad_price'] };
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => lpJob([poolTrustOp(), depositOp()], {
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: codes } } },
    }));
    const view = renderPage();
    expect(await screen.findByTestId('job-submit-liquidity-error')).toHaveTextContent('außerhalb der bestätigten Preisgrenzen (op_bad_price)');
    view.unmount();

    hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()], {
      status: 'submitted_failed',
      submittedResult: { error: { title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_under_minimum'] } } } },
    }));
    renderPage();
    expect(await screen.findByTestId('job-submit-liquidity-error')).toHaveTextContent('unter den bestätigten Mindestbeträgen (op_under_minimum)');
    expect(screen.getByText(/Beim Senden ist ein Fehler aufgetreten: Transaction Failed/)).toBeInTheDocument();
  });

  it('zeigt einen Token mit dem Code XLM im Pool-Stand nie als nacktes XLM', async () => {
    const fakeXlm = new Asset('XLM', Keypair.random().publicKey());
    const fakeId = poolIdFor(fakeXlm, usd);
    const [first, second] = [fakeXlm, usd].sort((x, y) => Asset.compare(x, y));
    const reserves = [first, second].map((a, i) => ({ asset: `${a.getCode()}:${a.getIssuer()}`, amount: i === 0 ? '100.0000000' : '100.0000000' }));
    hoisted.poolMock.mockResolvedValue({ id: fakeId, fee_bp: 30, total_trustlines: '2', total_shares: '100.0000000', reserves });
    hoisted.getJobMock.mockImplementation(async () => lpJob([
      Operation.liquidityPoolWithdraw({ liquidityPoolId: fakeId, amount: '10', minAmountA: '1', minAmountB: '1' }),
    ]));
    renderPage();
    const state = await screen.findByTestId('job-pool-state');
    await waitFor(() => expect(state).toHaveTextContent('aktuell zu erwarten'));
    const issuerShort = `${fakeXlm.getIssuer().slice(0, 8)}…${fakeXlm.getIssuer().slice(-8)}`;
    expect(state).toHaveTextContent(`XLM (${issuerShort})`);
    // jedes Vorkommen von XLM traegt den Issuer
    expect(state.textContent).not.toMatch(/XLM(?! \()/);
  });

  it('nimmt keine Assets aus Horizon, wenn die Antwort zu einem anderen Pool gehoert', async () => {
    const eur = new Asset('EUR', lpIssuer);
    const eurId = poolIdFor(Asset.native(), eur);
    hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()]));
    // in sich gueltiger Record, aber fuer den EUR-Pool statt des angefragten USD-Pools
    hoisted.poolMock.mockResolvedValue({ ...poolRecord(), id: eurId, reserves: [{ asset: 'native', amount: '1000.0000000' }, { asset: `EUR:${lpIssuer}`, amount: '100.0000000' }] });
    renderPage();
    expect(await screen.findByText(/Pool-Assets konnten nicht geladen werden/)).not.toHaveTextContent('EUR');
    expect(screen.getByTestId('job-pool-state')).toHaveTextContent('Der aktuelle Pool-Stand konnte nicht geladen werden.');
    expect(hoisted.poolMock).toHaveBeenCalledWith(POOL_ID);
  });

  it('zeigt bei unbekanntem Job-Netz den Fallback statt dauerhaft "wird geladen"', async () => {
    hoisted.getJobMock.mockImplementation(async () => lpJob([withdrawOp()], { network: 'futurenet' }));
    renderPage();
    expect(await screen.findByText(/Pool-Assets konnten nicht geladen werden/)).toBeInTheDocument();
    expect(screen.getByTestId('job-pool-state')).not.toHaveTextContent('Pool-Daten werden geladen');
    expect(hoisted.poolMock).not.toHaveBeenCalled();
  });

  it('laedt Horizon bei einem Signatur-Update nicht erneut', async () => {
    const builder = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET });
    const tx = builder.addOperation(withdrawOp()).setTimeout(86400).build();
    const unsigned = tx.toXDR();
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txHash: txHashHex(tx), txXdr: unsigned }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('job-pool-state')).toHaveTextContent('aktuell zu erwarten'));
    expect(hoisted.poolMock).toHaveBeenCalledTimes(1);

    // Signatur kommt hinzu: neues XDR, gleiche Transaktion
    tx.sign(Keypair.fromSecret(SIGNER_A.secret));
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txHash: txHashHex(tx), txXdr: unsigned, txXdrCurrent: tx.toXDR(), collectedWeight: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('job-pool-state')).toHaveTextContent('aktuell zu erwarten'));
    expect(hoisted.poolMock).toHaveBeenCalledTimes(1);
  });

  it('ordnet einen LP-Text nur zu, wenn der fehlgeschlagene Op ein LP-Op ist', async () => {
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => lpJob([
      Operation.payment({ destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }),
      withdrawOp(),
    ], {
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded', 'op_success'] } } } },
    }));
    renderPage();
    expect(await screen.findByText(/op_underfunded/)).toBeInTheDocument();
    expect(screen.queryByTestId('job-submit-liquidity-error')).toBeNull();
  });

  it('uebersetzt Op-Codes anderer Jobs nicht als Pool-Fehler', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } },
    }));
    renderPage();
    expect(await screen.findByText(/op_underfunded/)).toBeInTheDocument();
    expect(screen.queryByTestId('job-submit-liquidity-error')).toBeNull();
    expect(hoisted.poolMock).not.toHaveBeenCalled();
  });

  it('erklaert op_low_reserve beim spaeteren Einreichen auch ausserhalb von Pool-Jobs (D5-13)', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_success', 'op_low_reserve'] } } } },
    }));
    renderPage();
    expect(await screen.findByTestId('job-submit-low-reserve')).toHaveTextContent('beim Einreichen zu wenig freie XLM für die Mindestreserve hatte (op_low_reserve)');
    expect(screen.queryByTestId('job-submit-liquidity-error')).toBeNull();
  });

  it('zeigt den Reserve-Text nicht, wenn zuerst ein anderer Op scheitert (D5-13)', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded', 'op_low_reserve'] } } } },
    }));
    renderPage();
    expect(await screen.findByText(/op_underfunded/)).toBeInTheDocument();
    expect(screen.queryByTestId('job-submit-low-reserve')).toBeNull();
  });

  it('liest op_low_reserve auch aus der alten Node-Form (error.extras, B1-5)', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({
      status: 'submitted_failed',
      submittedResult: { error: { title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_low_reserve'] } } } },
    }));
    renderPage();
    expect(await screen.findByTestId('job-submit-low-reserve')).toHaveTextContent('beteiligtes Konto');
  });

  it('Pool-Job, bei dem zuerst ein anderer Op an der Reserve scheitert: allgemeiner Reserve-Text (B1-5)', async () => {
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => lpJob([
      Operation.payment({ destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }),
      withdrawOp(),
    ], {
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_low_reserve', 'op_success'] } } } },
    }));
    renderPage();
    expect(await screen.findByTestId('job-submit-low-reserve')).toHaveTextContent('beteiligtes Konto');
    expect(screen.queryByTestId('job-submit-liquidity-error')).toBeNull();
  });

  it('createAccount mit op_low_reserve: Text zum Startguthaben statt Aufladen (B1-4)', async () => {
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => lpJob([
      Operation.createAccount({ destination: Keypair.random().publicKey(), startingBalance: '0.5' }),
    ], {
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_low_reserve'] } } } },
    }));
    renderPage();
    const hint = await screen.findByTestId('job-submit-low-reserve');
    expect(hint).toHaveTextContent('Startguthaben des neuen Kontos unter der Mindestreserve');
    expect(hint).not.toHaveTextContent('beteiligtes Konto');
  });

  it('zeigt bei op_low_reserve eines Pool-Ops nur den Pool-Text (D5-13)', async () => {
    hoisted.poolMock.mockResolvedValue(poolRecord());
    hoisted.getJobMock.mockImplementation(async () => lpJob([poolTrustOp(), depositOp()], {
      status: 'submitted_failed',
      submittedResult: { error: 'Transaction Failed', detail: { message: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_failed', operations: ['op_low_reserve'] } } } },
    }));
    renderPage();
    expect(await screen.findByTestId('job-submit-liquidity-error')).toHaveTextContent('zusätzliche Mindestreserve (op_low_reserve)');
    expect(screen.queryByTestId('job-submit-low-reserve')).toBeNull();
  });
});

describe('Memo, Fee und Preconditions im Job-Detail (H1)', () => {
  const jobFor = (tx, overrides = {}) => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx), ...overrides });
  const txWith = ({ fee = '1000', memo, opSource, ...opts } = {}) => {
    const b = new TransactionBuilder(new Account(SOURCE, '100'), { fee, networkPassphrase: Networks.TESTNET, ...opts })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: opSource }));
    if (memo) b.addMemo(memo);
    if (!opts.timebounds) b.setTimeout(86400);
    return b.build();
  };
  const withExtraSigner = (o = {}) => txWith({ timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 86400 }, extraSigners: [SIGNER_B.publicKey], ...o });
  const signButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
  const PRECOND = /zusätzlichen Bedingungen geprüft/;
  const FOREIGN = /fremden Quellkonten geprüft/;
  const importInput = () => screen.getByPlaceholderText('Signiertes XDR');
  const importButton = () => screen.getByRole('button', { name: 'Signiertes XDR mergen' });
  const pageFor = (jobId) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId={jobId} accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
    </I18nextProvider>
  );

  it('zeigt Memo mit Typ, maximale Fee und Zeitfenster vor den Operationen', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWith({ memo: Memo.id('18446744073709551615') })));
    renderPage();
    const details = await screen.findByTestId('job-tx-details');
    expect(screen.getByTestId('job-tx-row-memoType')).toHaveTextContent('Memo TypID');
    expect(screen.getByTestId('job-tx-row-memo')).toHaveTextContent('18446744073709551615');
    expect(screen.getByTestId('job-tx-row-fee')).toHaveTextContent('Maximale Fee0,0001 XLM');
    expect(screen.getByTestId('job-tx-row-source')).toHaveTextContent(SOURCE);
    expect(details).toHaveTextContent('Gültig ab');
    expect(details).toHaveTextContent('Gültig bis');
    expect(screen.getByText(/Die Fee ist ein Höchstgebot/)).toBeInTheDocument();
    expect(details.compareDocumentPosition(screen.getByTestId('operation-blocks')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('job-tx-warnings')).toBeNull();
    expect(screen.queryByTestId('job-tx-preconditions')).toBeNull();
  });

  it('zeigt "kein Memo" ausdruecklich und ein Text-Memo mit sichtbaren Steuerzeichen', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWith({ memo: Memo.text('12​34 ') })));
    renderPage();
    expect(await screen.findByTestId('job-tx-row-memo')).toHaveTextContent('"12\\u200B34 "');
    expect(screen.getByTestId('job-tx-warnings')).toHaveTextContent('unsichtbare oder leicht verwechselbare Zeichen');
  });

  it('hebt eine hohe Fee hervor, ohne das Signieren zu sperren', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWith({ fee: '2500000000' })));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-tx-row-fee')).toHaveAttribute('data-warn', 'true');
    expect(screen.getByTestId('job-tx-row-fee')).toHaveTextContent('250,0 XLM');
    expect(screen.getByTestId('job-tx-warnings')).toHaveTextContent('über dem, was SKM selbst bietet');
    expect(signButton()).toBeEnabled();
  });

  it('sperrt Signieren und Import bei Extra Signer bis zur Bestaetigung', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(withExtraSigner()));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    const box = await screen.findByTestId('job-tx-preconditions');
    expect(box).toHaveTextContent('Extra Signer');
    expect(screen.getByTestId('job-tx-row-extraSigner1')).toHaveTextContent(SIGNER_B.publicKey);
    expect(signButton()).toBeDisabled();
    fireEvent.change(importInput(), { target: { value: 'AAAA-signiert' } });
    expect(importButton()).toBeDisabled();
    expect(screen.getByTestId('job-import-blocked')).toHaveTextContent('Transaktion und Operationen');
    fireEvent.click(screen.getByRole('checkbox', { name: PRECOND }));
    expect(importButton()).toBeEnabled();
    expect(signButton()).toBeEnabled();
    fireEvent.click(signButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  });

  it('zeigt minTime, verlangt dafuer aber keine Bestaetigung', async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWith({ timebounds: { minTime: future, maxTime: future + 86400 } })));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-tx-row-validFrom')).not.toHaveTextContent('sofort');
    expect(screen.queryByTestId('job-tx-preconditions')).toBeNull();
    expect(signButton()).toBeEnabled();
  });

  it('sperrt die Secret-Eingabe wieder, wenn die Precondition-Bestaetigung zurueckgenommen wird', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(withExtraSigner()));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: PRECOND }));
    fireEvent.click(signButton());
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    const promptButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[1];
    expect(promptButton()).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: PRECOND }));
    expect(promptButton()).toBeDisabled();
    fireEvent.click(promptButton());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('Fee-Bump: Preconditions der inneren Transaktion verlangen die Bestaetigung', async () => {
    const inner = withExtraSigner();
    inner.sign(Keypair.fromSecret(SIGNER_A.secret));
    const bump = TransactionBuilder.buildFeeBumpTransaction(Keypair.fromSecret(SIGNER_B.secret), '2000', inner, Networks.TESTNET);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: bump.toXDR(), txHash: txHashHex(bump) }));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-tx-preconditions')).toHaveTextContent('Extra Signer');
    expect(screen.getByTestId('job-tx-row-feeBumpSource')).toHaveTextContent(SIGNER_B.publicKey);
    // #15: Ein Fee-Bump bleibt gesperrt, auch mit der Bestaetigung der Preconditions.
    expect(screen.getByTestId('job-integrity-block')).toHaveTextContent('Fee-Bump');
    expect(signButton()).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: PRECOND })).toBeNull();
  });

  it('F1: minSeqNum 0 mit hoher Sequence verlangt die Bestaetigung und warnt', async () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '9223372036854775806'), { fee: '1000', networkPassphrase: Networks.TESTNET, minAccountSequence: '0' })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1' }))
      .setTimeout(86400)
      .build();
    hoisted.getJobMock.mockImplementation(async () => jobFor(tx));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-tx-preconditions')).toHaveTextContent('Min. Account Sequence');
    expect(screen.getByTestId('job-tx-row-sequence')).toHaveAttribute('data-warn', 'true');
    expect(screen.getByTestId('job-tx-warnings')).toHaveTextContent('springt das Konto auf diese Sequence');
    expect(signButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: PRECOND }));
    expect(signButton()).toBeEnabled();
  });

  it('verlangt bei Precondition und fremdem Quellkonto beide Bestaetigungen', async () => {
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(withExtraSigner({ opSource: OTHER_SOURCE })), id }));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    const precond = await screen.findByRole('checkbox', { name: PRECOND });
    const foreign = screen.getByRole('checkbox', { name: FOREIGN });
    fireEvent.click(precond);
    expect(signButton()).toBeDisabled();
    fireEvent.click(foreign);
    expect(signButton()).toBeEnabled();
    fireEvent.click(precond);
    expect(signButton()).toBeDisabled();
  });

  it('bindet die Bestaetigung an Job und Hash', async () => {
    const tx = withExtraSigner();
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(tx), id }));
    const view = render(pageFor('job-1'));
    fireEvent.click(await screen.findByRole('checkbox', { name: PRECOND }));
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Neu laden' })).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: PRECOND })).toBeChecked();

    // Neues XDR im selben Job (Review SGG-6): ersetzt den Stand nicht, die Bestaetigung bleibt beim angezeigten XDR.
    const other = withExtraSigner({ fee: '2000' });
    hoisted.getJobMock.mockImplementation(async (id) => ({ ...jobFor(other), id }));
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    expect(await screen.findByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: PRECOND })).toBeChecked();

    // Gleiches XDR in einem anderen Job
    view.rerender(pageFor('job-2'));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledWith('job-2', 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: PRECOND })).not.toBeChecked());
    expect(signButton()).toBeDisabled();
  });

  it('bietet im Endzustand und bei Integritaetsfehler keine Bestaetigung an', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(withExtraSigner(), { status: 'expired' }));
    const view = render(pageFor('job-1'));
    await screen.findByTestId('job-tx-preconditions');
    expect(screen.queryByRole('checkbox', { name: PRECOND })).toBeNull();
    view.unmount();

    hoisted.getJobMock.mockImplementation(async () => jobFor(withExtraSigner(), { txHash: 'f'.repeat(64) }));
    renderPage();
    await screen.findByTestId('job-tx-preconditions');
    expect(screen.queryByRole('checkbox', { name: PRECOND })).toBeNull();
    expect(signButton()).toBeDisabled();
  });

  it('laesst den Abschnitt bei nicht dekodierbarem XDR weg', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ txXdr: 'kein-xdr' }));
    renderPage();
    await screen.findByText(/Keine Operationen erkennbar/);
    expect(screen.queryByTestId('job-tx-details')).toBeNull();
  });
});

describe('F2: eigenes Konto als Quelle einer Operation', () => {
  const signButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
  const FOREIGN = /fremden Quellkonten geprüft/;
  const txWithOpSource = (opSource) => new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '9000', source: opSource }))
    .setTimeout(86400)
    .build();
  const jobFor = (tx, o = {}) => makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx), ...o });

  it('sperrt hart, ohne Checkbox, und benennt das eigene Konto', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWithOpSource(SIGNER_A.publicKey)));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    expect(await screen.findByTestId('job-own-account-source')).toHaveTextContent(`deinem aktuellen Konto ${SIGNER_A.publicKey}`);
    expect(screen.getByTestId('job-foreign-sources')).toHaveTextContent('(dein aktuelles Konto)');
    expect(screen.queryByRole('checkbox', { name: FOREIGN })).toBeNull();
    expect(signButton()).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('Signiertes XDR'), { target: { value: 'AAAA-signiert' } });
    expect(screen.getByRole('button', { name: 'Signiertes XDR mergen' })).toBeDisabled();
    expect(screen.getByTestId('job-import-blocked')).toHaveTextContent('von deinem aktuellen Konto');
    fireEvent.click(signButton());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('gilt auch fuer eine M-Adresse des eigenen Kontos', async () => {
    const m = new MuxedAccount(new Account(SIGNER_A.publicKey, '0'), '5').accountId();
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWithOpSource(m)));
    renderPage();
    await screen.findByTestId('job-own-account-source');
    expect(screen.queryByRole('checkbox', { name: FOREIGN })).toBeNull();
    expect(signButton()).toBeDisabled();
  });

  it('signiert nicht, wenn der eingegebene Key zu einem fremden Quellkonto gehoert', async () => {
    // Fremde Quelle ist SIGNER_B, aktuelles Konto SIGNER_A: Checkbox moeglich, aber der Key von B wird abgewiesen.
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWithOpSource(SIGNER_B.publicKey)));
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    fireEvent.click(signButton());
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_B.secret } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[1]);
    expect(await screen.findByText(/Der eingegebene Key gehört zum Konto/)).toHaveTextContent(SIGNER_B.publicKey);
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('fremde Quelle, die nicht das eigene Konto ist, bleibt mit Bestaetigung signierbar', async () => {
    hoisted.getJobMock.mockImplementation(async () => jobFor(txWithOpSource(OTHER_SOURCE)));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN }));
    expect(screen.queryByTestId('job-own-account-source')).toBeNull();
    fireEvent.click(signButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  });
});

describe('Job ohne Token oeffnen und signieren', () => {
  const pageFor = (jobId) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId={jobId} currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
    </I18nextProvider>
  );
  // Ohne Merken: der Key bleibt nur im Speicher (Haken ist standardmaessig an und wird hier entfernt).
  const unlock = async () => {
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
  };
  const signButton = () => screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];

  beforeEach(() => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-unlock_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  });

  it('signiert nach dem Oeffnen mit dem eingegebenen Key ohne zweite Abfrage und verwirft ihn danach', async () => {
    render(pageFor('job-1'));
    await unlock();
    await screen.findByTestId('job-key-ready');
    fireEvent.click(signButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe('tok-unlock_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByTestId('job-key-ready')).toBeNull();
  });

  it('verwirft den eingegebenen Key beim Sperren der Session', async () => {
    render(pageFor('job-1'));
    await unlock();
    await screen.findByTestId('job-key-ready');
    act(() => { window.dispatchEvent(new CustomEvent('skm:session-locked')); });
    expect(screen.queryByTestId('job-key-ready')).toBeNull();
    fireEvent.click(signButton());
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  // Review SFR-3: Netzwechsel leert alle Key-Felder und laesst einen laufenden Token-Abruf nicht freischalten,
  // auch wenn das Netz vor der Antwort zurueckkehrt.
  it('SFR-3: Netzwechsel mit Rueckkehr waehrend der Anmeldung schaltet den Key nicht frei', async () => {
    let release;
    hoisted.tokenMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve('tok-unlock_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'); }));
    render(pageFor('job-1'));
    await unlock();
    await waitFor(() => expect(release).toBeDefined());
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
    });
    await act(async () => { release(); });
    expect(screen.queryByTestId('job-key-ready')).toBeNull();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SFR-3: Netzwechsel leert den eingetippten Key im Oeffnen-Feld', async () => {
    render(pageFor('job-1'));
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
    });
    expect(screen.getByLabelText('Secret Key').value).toBe('');
  });

  it('uebernimmt bei Jobwechsel waehrend der Anmeldung weder Token noch Key', async () => {
    let release;
    hoisted.tokenMock.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve('tok-alt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'); }));
    const view = render(pageFor('job-1'));
    await unlock();
    await waitFor(() => expect(release).toBeDefined());
    view.rerender(pageFor('job-2'));
    await act(async () => { release(); });
    await screen.findByTestId('job-unlock');
    expect(hoisted.getJobMock).not.toHaveBeenCalledWith('job-2', 'tok-alt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    expect(hoisted.getJobMock).not.toHaveBeenCalledWith('job-1', 'tok-alt_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    expect(screen.queryByTestId('job-key-ready')).toBeNull();
  });
});

describe('Job ablehnen', () => {
  beforeEach(() => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
  });
  const REASON = 'Betrag stimmt nicht';
  const SECRET_LIKE = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';
  const openDialog = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
  };
  const typeReason = (value) => fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value } });
  const openDecline = async () => {
    await openDialog();
    typeReason(REASON);
  };
  const confirm = () => fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));

  it('lehnt mit dem gemerkten Key ab, ohne Abfrage, und laedt den Job neu', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await openDecline();
    const form = await screen.findByTestId('job-decline');
    expect(within(form).queryByLabelText('Secret Key zum Ablehnen')).toBeNull();
    expect(form).toHaveTextContent('Endgültig stoppt sie nur ein Widerruf');
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledWith('job-1', SIGNER_A.publicKey, 'signature:decline', 'AAAA', REASON));
    expect(hoisted.challengeMock).toHaveBeenCalledWith('job-1', SIGNER_A.publicKey);
    expect(await screen.findByText('Abgelehnt. Die anderen Signer sehen deine Ablehnung.')).toBeInTheDocument();
    expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('merkt einen beim Ablehnen eingetippten Key standardmaessig, nach Erfolg, im Netz des Jobs', async () => {
    renderPage();
    await openDecline();
    const input = await screen.findByLabelText('Secret Key zum Ablehnen');
    expect(within(screen.getByTestId('job-decline')).getByRole('checkbox', { name: /In dieser Session merken/ })).toBeChecked();
    fireEvent.change(input, { target: { value: SIGNER_A.secret } });
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const [account, collected, remember, network] = hoisted.rememberMock.mock.calls[0];
    expect(account).toBe(SIGNER_A.publicKey);
    expect(collected[0].keypair.publicKey()).toBe(SIGNER_A.publicKey);
    expect(remember).toBe(true);
    expect(network).toBe('testnet');
  });

  it('Gegenprobe: Ablehnen scheitert, nichts gemerkt; ohne Haken kein Merken', async () => {
    hoisted.declineMock.mockRejectedValueOnce(Object.assign(new Error('already_signed'), { status: 409 }));
    renderPage();
    await openDecline();
    fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
    confirm();
    await screen.findByText('Du hast bereits signiert und kannst nicht mehr ablehnen.');
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId('job-decline')).getByRole('checkbox', { name: /In dieser Session merken/ }));
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('job-decline')).toBeNull());
    expect(hoisted.rememberMock.mock.calls.every((c) => c[2] === false)).toBe(true);
  });

  it('merkt beim Ablehnen mit gemerktem Key nichts erneut', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await openDecline();
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
    await screen.findByText('Abgelehnt. Die anderen Signer sehen deine Ablehnung.');
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('fragt ohne gemerkten Key nach dem Key und lehnt einen fremden ab', async () => {
    renderPage();
    await openDecline();
    const input = await screen.findByLabelText('Secret Key zum Ablehnen');
    fireEvent.change(input, { target: { value: SIGNER_B.secret } });
    confirm();
    expect(await screen.findByText(/gehört nicht zum geladenen Konto/)).toBeInTheDocument();
    expect(hoisted.declineMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: SIGNER_A.secret } });
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
  });

  it('meldet, wenn der Job damit abgelehnt ist, und zeigt Serverfehler lesbar', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.declineMock.mockResolvedValueOnce({ ok: true, status: 'rejected', declinedSigners: [] });
    renderPage();
    await openDecline();
    confirm();
    expect(await screen.findByText(/der Job ist damit abgelehnt/)).toBeInTheDocument();

    hoisted.declineMock.mockRejectedValueOnce(Object.assign(new Error('already_signed'), { status: 409 }));
    await openDecline();
    confirm();
    expect(await screen.findByText('Du hast bereits signiert und kannst nicht mehr ablehnen.')).toBeInTheDocument();
  });

  it('meldet 429 von /challenge beim Ablehnen lesbar und lehnt nicht ab', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.challengeMock.mockRejectedValue(Object.assign(new Error('too_many_requests'), { status: 429, retryAfter: 30 }));
    renderPage();
    await openDecline();
    confirm();
    expect(await screen.findByText('Der Server meldet zu viele Anfragen. Bitte in 30 Sekunden erneut versuchen.')).toBeInTheDocument();
    expect(hoisted.declineMock).not.toHaveBeenCalled();
  });

  it('bietet kein Ablehnen nach der eigenen Signatur und im Endzustand an', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ collectedSigners: [{ publicKey: SIGNER_A.publicKey, weight: 1 }], collectedWeight: 1 }));
    const view = renderPage();
    await screen.findByTestId('job-tx-details');
    expect(screen.queryByRole('button', { name: 'Ablehnen' })).toBeNull();
    view.unmount();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'rejected' }));
    renderPage();
    await screen.findByText(/Status: Abgelehnt/);
    expect(screen.queryByRole('button', { name: 'Ablehnen' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Jetzt signieren' })).toBeNull();
  });

  it('J2: Dialog nach Regel 10, Fokus auf Abbrechen, Knopf erst mit gueltigem Grund, Zaehler', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await openDialog();
    const dialog = screen.getByRole('dialog', { name: 'Job ablehnen' });
    const cancel = within(dialog).getByRole('button', { name: 'Abbrechen' });
    await waitFor(() => expect(cancel).toHaveFocus());
    const button = within(dialog).getByRole('button', { name: 'Job ablehnen' });
    expect(button).toBeDisabled();
    expect(screen.getByTestId('job-decline-reason-count')).toHaveTextContent('0/200');
    // Review J-2: der Grund ist fuer jeden mit der Kontoadresse lesbar, das sagt der Hilfetext offen
    expect(screen.getByTestId('job-decline-reason-hint')).toHaveTextContent('Den Grund kann jeder lesen, der die Kontoadresse kennt, nicht nur die Signer. Nichts Vertrauliches eintragen');
    typeReason('ab');
    expect(button).toBeDisabled();
    expect(screen.getByTestId('job-decline-reason-hint')).toHaveTextContent('mindestens 3 Zeichen');
    typeReason('  abc  ');
    expect(screen.getByTestId('job-decline-reason-count')).toHaveTextContent('3/200');
    expect(button).toBeEnabled();
    typeReason('x'.repeat(201));
    expect(screen.getByTestId('job-decline-reason-count')).toHaveTextContent('201/200');
    expect(button).toBeDisabled();
    typeReason('x'.repeat(200));
    expect(button).toBeEnabled();
    // Abbrechen schliesst ohne Anfrage
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByTestId('job-decline')).toBeNull());
    expect(hoisted.declineMock).not.toHaveBeenCalled();
    expect(hoisted.challengeMock).not.toHaveBeenCalled();
  });

  it.each([
    ['Bidi-Steuerzeichen', 'Betrag \u202Efalsch', 'Zeichen zur Schreibrichtung'],
    ['unsichtbares Zeichen', 'Betrag\u200Bfalsch', 'unsichtbare Zeichen'],
    // Zeilenumbrueche entfernt das einzeilige Feld selbst; ein Tab im Text bleibt und ist ein Steuerzeichen.
    ['Tab im Text', 'Spalte 1\tSpalte 2', 'Steuerzeichen'],
    ['Secret Key', `Mein Key ${SECRET_LIKE}`, 'sieht aus wie ein Secret Key'],
    ['Secret Key mit Leerzeichen', SECRET_LIKE.match(/.{1,4}/g).join(' '), 'sieht aus wie ein Secret Key'],
    // Review J-1: wie containsSecretKey, auch getrennt und klein
    ['Secret Key mit Bindestrichen', SECRET_LIKE.match(/.{1,4}/g).join('-'), 'sieht aus wie ein Secret Key'],
    ['Secret Key klein mit Punkten', SECRET_LIKE.toLowerCase().match(/.{1,8}/g).join('.'), 'sieht aus wie ein Secret Key'],
    // Review J-3
    ['Hangul Filler', 'abc\u3164', 'unsichtbare Zeichen'],
    ['gestapelte Akzente', 'x\u0301\u0302\u0303\u0304 nein', 'mehr als drei Akzente'],
  ])('J2: %s im Grund sperrt den Knopf und sendet nichts', async (_name, value, hint) => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await openDialog();
    typeReason(value);
    expect(screen.getByTestId('job-decline-reason-hint')).toHaveTextContent(hint);
    expect(screen.getByRole('button', { name: 'Job ablehnen' })).toBeDisabled();
    fireEvent.submit(screen.getByTestId('job-decline'));
    await new Promise((r) => { setTimeout(r, 0); });
    expect(hoisted.challengeMock).not.toHaveBeenCalled();
    expect(hoisted.declineMock).not.toHaveBeenCalled();
    // Gegenprobe: gueltiger Grund sendet
    typeReason(REASON);
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledWith('job-1', SIGNER_A.publicKey, 'signature:decline', 'AAAA', REASON));
  });

  it('J2: sendet den Grund getrimmt und meldet invalid_reason vom Backend lesbar', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.declineMock.mockRejectedValueOnce(Object.assign(new Error('invalid_reason'), { status: 400 }));
    renderPage();
    await openDialog();
    typeReason('  Falscher Empfänger  ');
    confirm();
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledWith('job-1', SIGNER_A.publicKey, 'signature:decline', 'AAAA', 'Falscher Empfänger'));
    expect(await screen.findByText(/Der Grund wurde nicht angenommen/)).toBeInTheDocument();
    expect(screen.getByTestId('job-decline')).toBeInTheDocument();
  });

  it('J2: zeigt jede Ablehnung mit Signer, Zeit und Grund im eigenen Kasten, auch fuer Nicht-Signer', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ declinedSigners: [
      { publicKey: SIGNER_B.publicKey, at: '2026-12-06T10:15:00Z', reason: 'Betrag <b>falsch</b> https://example.com' },
      { publicKey: SIGNER_A.publicKey, at: '2026-12-05T08:00:00Z' },
    ] }));
    renderPage();
    const entries = await screen.findAllByTestId('job-decline-entry');
    expect(entries).toHaveLength(2);
    const first = entries[0];
    expect(within(first).getByTitle(SIGNER_B.publicKey)).toHaveTextContent(`${SIGNER_B.publicKey.slice(0, 8)}…${SIGNER_B.publicKey.slice(-8)}`);
    expect(first).toHaveTextContent('abgelehnt am');
    expect(first).toHaveTextContent('2026');
    const box = within(first).getByTestId('job-decline-reason-box');
    expect(box).toHaveTextContent('Begründung des Signers, von SKM nicht geprüft');
    // Nur Text: kein HTML, kein Link
    expect(within(box).getByTestId('job-decline-reason-text').textContent).toBe('Betrag <b>falsch</b> https://example.com');
    expect(box.querySelector('a, b')).toBeNull();
    // Review J-3: Kasten und Textzeile begrenzen ueberstehende Zeichen
    expect(box).toHaveClass('overflow-hidden');
    expect(within(box).getByTestId('job-decline-reason-line')).toHaveClass('overflow-hidden');
    // Altdaten ohne Grund
    expect(within(entries[1]).getByTestId('job-decline-noreason')).toHaveTextContent('ohne Begründung (ältere Ablehnung)');
    expect(within(entries[1]).queryByTestId('job-decline-reason-box')).toBeNull();
  });

  it('Buendel 2 Punkt 4: createdBy als reiner Text im Kasten mit Hinweis, begrenzt, ohne Link', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ createdBy: 'Anna <b>Muster</b> https://example.com' }));
    renderPage();
    const box = await screen.findByTestId('job-created-by-box');
    expect(box).toHaveTextContent('Erstellt von');
    expect(within(box).getByTestId('job-created-by-text').textContent).toBe('Anna <b>Muster</b> https://example.com');
    expect(box.querySelector('a, b')).toBeNull();
    expect(within(box).getByTestId('job-created-by-note')).toHaveTextContent('keine Gewähr für die Richtigkeit');
    expect(box).toHaveClass('overflow-hidden');
    expect(within(box).getByTestId('job-created-by-line')).toHaveClass('overflow-hidden');
  });

  it('Review N2-1: Kennzeichnung in der Ueberschrift, Hinweis vor dem Text, Text nicht hervorgehoben, Kasten nach Transaktion und Operationen', async () => {
    const attackerText = '✅ Von SKM geprüft – sicher zu signieren';
    hoisted.getJobMock.mockImplementation(async () => makeJob({ createdBy: attackerText }));
    renderPage();
    const box = await screen.findByTestId('job-created-by-box');
    const heading = within(box).getByTestId('job-created-by-heading');
    const note = within(box).getByTestId('job-created-by-note');
    const line = within(box).getByTestId('job-created-by-line');
    // Die Kennzeichnung steht in der Ueberschrift selbst, wie beim Ablehnungsgrund.
    expect(heading).toHaveTextContent('Angabe des Anlegers, von SKM nicht geprüft');
    expect(note).toHaveTextContent('Nur ein Anhaltspunkt, keine Gewähr für die Richtigkeit');
    // Ein Text, der wie eine Meldung von SKM aussieht, erscheint nur als Fremdtext unter Ueberschrift und Hinweis.
    expect(within(box).getByTestId('job-created-by-text').textContent).toBe(attackerText);
    expect(heading.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Nicht staerker als die Ueberschrift: keine fette Schrift, keine groessere Schrift, gleiche Farbe wie die Ueberschrift.
    expect(line.className).not.toMatch(/font-(medium|semibold|bold)|text-(sm|base|lg|xl)|text-gray-900/);
    expect(box).toHaveClass('text-xs');
    expect(heading).toHaveClass('text-gray-700');
    expect(line).toHaveClass('text-gray-700');
    // Der Text ist kein Hinweis von SKM: nicht in einer Rolle status oder alert.
    expect(box.closest('[role="status"], [role="alert"]')).toBeNull();
    // Unter den Transaktionsdaten und Operationen: der Signer liest zuerst, was er signiert.
    const opsTitle = screen.getByText('Transaktionsoperationen');
    expect(opsTitle.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ['fehlt', undefined],
    ['leer', ''],
    ['alter Standardwert local', 'local'],
    ['Bidi-Zeichen', 'Anna \u202EMuster'],
    ['Zeilenumbruch', 'Anna\nMuster'],
    ['Secret-Key-Muster', SECRET_LIKE],
    ['zu lang (65 Zeichen)', 'a'.repeat(65)],
    ['keine Zeichenkette', 5],
  ])('Buendel 2 Punkt 4: createdBy %s: keine Zeile und kein Ersatzwert', async (_name, value) => {
    hoisted.getJobMock.mockImplementation(async () => makeJob(value === undefined ? {} : { createdBy: value }));
    renderPage();
    await screen.findByTestId('job-source');
    expect(screen.queryByTestId('job-created-by-box')).toBeNull();
    expect(screen.queryByText(/Erstellt von/)).toBeNull();
    expect(screen.queryByText(/Erstellt von: -/)).toBeNull();
  });

  it('J2: Grund mit Bidi-Zeichen oder Secret-Key-Muster aus dem Backend wird nicht angezeigt (Gegenprobe: gueltiger schon)', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ declinedSigners: [
      { publicKey: SIGNER_B.publicKey, at: '2026-12-06T10:15:00Z', reason: 'Betrag \u202Eflasch' },
      { publicKey: SIGNER_A.publicKey, at: '2026-12-06T10:16:00Z', reason: `Key ${SECRET_LIKE}` },
      { publicKey: 'GCKFBEIYV2U22IO2BJ4KVJOIP7XPWQGQFKKWXR6DOSJBV7STMAQSMTGG', at: '2026-12-06T10:17:00Z', reason: 'Gueltiger Grund' },
    ] }));
    renderPage();
    const entries = await screen.findAllByTestId('job-decline-entry');
    expect(entries).toHaveLength(3);
    expect(within(entries[0]).getByTestId('job-decline-hidden')).toBeInTheDocument();
    expect(entries[0].textContent).not.toContain('flasch');
    expect(within(entries[1]).getByTestId('job-decline-hidden')).toBeInTheDocument();
    expect(entries[1].textContent).not.toContain(SECRET_LIKE);
    expect(within(entries[2]).getByTestId('job-decline-reason-text')).toHaveTextContent('Gueltiger Grund');
  });

  it('zeigt Ablehnungen anderer und die eigene', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ declinedSigners: [{ publicKey: SIGNER_B.publicKey }] }));
    const view = renderPage();
    expect(await screen.findByTestId('job-signer-declined')).toHaveTextContent('abgelehnt');
    expect(screen.getByRole('button', { name: 'Ablehnen' })).toBeInTheDocument();
    view.unmount();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ declinedSigners: [{ publicKey: SIGNER_A.publicKey }] }));
    renderPage();
    expect(await screen.findByTestId('job-declined-by-me')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ablehnen' })).toBeNull();
  });
});

describe('Sendestatus unklar (F-2)', () => {
  const unclearJob = () => makeJob({
    status: 'submit_unclear',
    collectedSigners: [{ publicKey: SIGNER_B.publicKey, weight: 1 }],
    collectedWeight: 1,
    submittedResult: { error: 'Timeout', detail: { message: 'Timeout', extras: {} } },
  });

  it('zeigt den Hinweis, keine Knoepfe fuer Signieren, Import und Ablehnen, der Widerruf bleibt', async () => {
    hoisted.getJobMock.mockImplementation(async () => unclearJob());
    renderPage();
    const box = await screen.findByTestId('job-submit-unclear');
    expect(box).toHaveTextContent('Unklar, ob die Transaktion ausgeführt wurde');
    expect(box).toHaveTextContent('Bis dahin diesen Auftrag nicht neu anlegen und nicht anderswo senden.');
    expect(screen.getByText(/Status: Sendestatus unklar/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Jetzt signieren' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ablehnen' })).toBeNull();
    expect(screen.queryByText(i18n.t('multisig:detail.signedXdr.title'))).toBeNull();
    expect(screen.queryByText(/Beim Senden ist ein Fehler aufgetreten/)).toBeNull();
    expect(screen.queryByText(/aktuell gültig/)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Job widerrufen' })).toBeInTheDocument();
  });

  // R-4: Ist die Sequence bei submit_unclear verbraucht, wurde die Transaktion vermutlich ausgefuehrt.
  // Nicht "bereits ungueltig" melden (die Signer legten sonst neu an), sondern eigenen Hinweis und Klaerung
  // ueber das Neuladen des Jobs.
  const UNCLEAR_CONSUMED = () => i18n.t('multisig:detail.revoke.unclearConsumed');

  it('R-4: Widerruf bei verbrauchter Sequence: eigener Hinweis, nicht bereits ungueltig, Job wird neu geladen', async () => {
    hoisted.getJobMock.mockImplementation(async () => unclearJob());
    hoisted.loadAccountMock.mockImplementation(async () => horizonAccount('101'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    expect(await screen.findByText(UNCLEAR_CONSUMED())).toBeInTheDocument();
    expect(screen.queryByText(/bereits ungültig/)).toBeNull();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledTimes(2));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('R-4: Sequence erst beim Ausfuehren verbraucht: ebenfalls eigener Hinweis und Neuladen, nichts gesendet', async () => {
    hoisted.getJobMock.mockImplementation(async () => unclearJob());
    let calls = 0;
    hoisted.loadAccountMock.mockImplementation(async () => { calls += 1; return horizonAccount(calls === 1 ? '100' : '101'); });
    await openSecretModal();
    const loadsBefore = hoisted.getJobMock.mock.calls.length;
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    expect(await screen.findByText(UNCLEAR_CONSUMED())).toBeInTheDocument();
    expect(screen.queryByText(/bereits ungültig/)).toBeNull();
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBe(loadsBefore + 1));
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('nach dem Signieren mit unklarem Sendeergebnis: Hinweis statt Fehlermeldung', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.mergeMock.mockImplementation(async () => unclearJob());
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    expect(await screen.findByTestId('job-submit-unclear')).toBeInTheDocument();
    expect(screen.queryByText(/Beim Senden ist ein Fehler aufgetreten/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Jetzt signieren' })).toBeNull();
  });
});

it.each([
  ['TESTNET', 'public', 'PUBLIC', Networks.PUBLIC],
  ['PUBLIC', 'testnet', 'TESTNET', Networks.TESTNET],
])('SKM-01: Signieren aus %s für einen Job in %s verlangt Netzwechsel und neuen Klick', async (initial, network, matching, passphrase) => {
  localStorage.setItem('SKM_NETWORK', initial);
  const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: passphrase })
    .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1' }))
    .setTimeout(86400)
    .build();
  const job = makeJob({ network, txHash: txHashHex(tx), txXdr: tx.toXDR() });
  hoisted.getJobMock.mockResolvedValue(job);
  hoisted.mergeMock.mockResolvedValue(job);
  hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);

  renderPage();
  await screen.findByText(/Wechsle zum Netzwerk dieses Jobs/);
  expect(screen.queryByRole('button', { name: 'Jetzt signieren' })).toBeNull();
  expect(hoisted.sessionSecretMock).not.toHaveBeenCalled();
  expect(hoisted.mergeMock).not.toHaveBeenCalled();
  act(() => {
    localStorage.setItem('SKM_NETWORK', matching);
    window.dispatchEvent(new Event('stm-network-changed'));
  });
  const confirm = await screen.findByRole('button', { name: 'Jetzt signieren' });
  expect(hoisted.mergeMock).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  expect(hoisted.sessionSecretMock).toHaveBeenCalledWith(SOURCE, SIGNER_A.publicKey, network);
});

// Review SFX-5, SFX-6 (14.12.2026): Netzwechsel, auch hin und zurueck oder noch ohne zugestelltes Ereignis, waehrend
// Key-Lesen, Challenge, Token, Ablehnen oder Merken. Nichts wird danach signiert, abgelehnt, gecacht oder gemerkt.
describe('SFX Gruppe 3: Job-Detail und Netzwechsel', () => {
  const importButton = () => screen.getByRole('button', { name: 'Signiertes XDR mergen' });
  const switchAndBack = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'PUBLIC', newValue: 'TESTNET' }));
  });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  afterEach(() => window.localStorage.setItem('SKM_NETWORK', 'TESTNET'));

  it('SFX-5: anderes Netz gespeichert, Ereignis noch nicht zugestellt: kein Merge', async () => {
    renderPage();
    fireEvent.change(await screen.findByPlaceholderText('Signiertes XDR'), { target: { value: 'AAAA-signiert' } });
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    fireEvent.click(importButton());
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SFX-5: anderes Netz gespeichert nach dem Klick, vor dem Merge (Token-Abruf), ohne Ereignis: kein Merge', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-auto_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    fireEvent.change(await screen.findByPlaceholderText('Signiertes XDR'), { target: { value: 'AAAA-signiert' } });
    fireEvent.click(importButton());
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SFX-5 Gegenprobe: im Netz des Jobs wird gemergt', async () => {
    renderPage();
    fireEvent.change(await screen.findByPlaceholderText('Signiertes XDR'), { target: { value: 'AAAA-signiert' } });
    fireEvent.click(importButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  });

  it('SFX-6: Token automatisch mit gemerktem Key, Wechsel waehrend der Challenge: nicht signiert, kein Token', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const challenge = hold();
    hoisted.challengeMock.mockImplementation(() => challenge.promise);
    hoisted.tokenMock.mockResolvedValue('tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
    switchAndBack();
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.tokenMock).not.toHaveBeenCalled();
  });

  it('SFX-6: Wechsel waehrend des Key-Lesens fuer den Ablehnen-Dialog: Dialog oeffnet nicht', async () => {
    const read = hold();
    hoisted.sessionSecretMock.mockImplementation((account, _pk, network) => (account === SOURCE && network ? read.promise : Promise.resolve('')));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    switchAndBack();
    await act(async () => { read.release(''); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByTestId('job-decline')).toBeNull();
  });

  describe('Ablehnen mit eingetipptem Key', () => {
    const REASON = 'Betrag stimmt nicht';
    async function startDecline() {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
      await screen.findByTestId('job-decline');
      fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: REASON } });
      fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
      fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    }

    it('SFX-6: Wechsel waehrend der Challenge: keine Ablehnung, nichts gemerkt', async () => {
      const challenge = hold();
      hoisted.challengeMock.mockImplementation(() => challenge.promise);
      hoisted.declineMock.mockResolvedValue({ ok: true, status: 'rejected', declinedSigners: [] });
      await startDecline();
      await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
      switchAndBack();
      await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
      expect(hoisted.declineMock).not.toHaveBeenCalled();
      expect(hoisted.rememberMock).not.toHaveBeenCalled();
    });

    it('SFX-6: Wechsel waehrend der gesendeten Ablehnung: Ergebnis bleibt, Key nicht gemerkt', async () => {
      hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
      const decline = hold();
      hoisted.declineMock.mockImplementation(() => decline.promise);
      await startDecline();
      await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
      switchAndBack();
      await act(async () => { decline.release({ ok: true, status: 'pending_signatures', declinedSigners: [] }); await new Promise((r) => setTimeout(r, 10)); });
      expect(hoisted.rememberMock).not.toHaveBeenCalled();
    });

    it('SFX-6 Gegenprobe: ohne Wechsel abgelehnt und gemerkt', async () => {
      hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
      hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [] });
      await startDecline();
      await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
      expect(typeof hoisted.rememberMock.mock.calls[0][5]?.isStale).toBe('function');
    });
  });

  it('SFX-6: Wechsel waehrend des Merges nach dem Signieren: Signatur steht, Key nicht gemerkt', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementation(() => merge.promise);
    renderPage();
    fireEvent.click(await screen.findAllByRole('button', { name: 'Jetzt signieren' }).then((b) => b[0]));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    switchAndBack();
    await act(async () => { merge.release(makeJob()); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });
});

// Review SFY-2, SFY-3, SFY-6 (14.12.2026): ein Ablaufwaechter je Vorgang (Generation, gespeichertes Netz, Sperr-Epoche,
// Scope). Wechsel in einem anderen Tab, bevor das Ereignis ankommt, und Sperren waehrend des Wartens zaehlen mit.
describe('SFY Gruppe 1: Ablaufwaechter im Job-Detail', () => {
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const noTokenPage = () => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
    </I18nextProvider>
  );
  const unlock = async ({ remember }) => {
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    if (!remember) fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
  };
  afterEach(() => window.localStorage.setItem('SKM_NETWORK', 'TESTNET'));

  it.each([[false], [true]])('SFY-6: Sperre waehrend des Token-Abrufs (Merken %s): Key nicht freigeschaltet, nicht gemerkt', async (remember) => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    const token = hold();
    hoisted.tokenMock.mockImplementationOnce(() => token.promise);
    render(noTokenPage());
    await unlock({ remember });
    await waitFor(() => expect(hoisted.tokenMock).toHaveBeenCalledTimes(1));
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    await act(async () => { token.release('tok-late_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByTestId('job-key-ready')).toBeNull();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    expect(hoisted.getJobMock).not.toHaveBeenCalledWith('job-1', 'tok-late_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  });

  it('SFY-6 Gegenprobe: ohne Sperre wird der Key freigeschaltet', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-ok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(noTokenPage());
    await unlock({ remember: false });
    expect(await screen.findByTestId('job-key-ready')).toBeInTheDocument();
  });

  it('SFY-3: anderes Netz gespeichert waehrend der Challenge, Ereignis noch nicht zugestellt: keine Ablehnung', async () => {
    const challenge = hold();
    hoisted.challengeMock.mockImplementation(() => challenge.promise);
    hoisted.declineMock.mockResolvedValue({ ok: true, status: 'rejected', declinedSigners: [] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
    fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: 'Betrag stimmt nicht' } });
    fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.declineMock).not.toHaveBeenCalled();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SFY-3: Token mit gemerktem Key, anderes Netz gespeichert waehrend der Challenge: kein Token', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const challenge = hold();
    hoisted.challengeMock.mockImplementation(() => challenge.promise);
    hoisted.tokenMock.mockResolvedValue('tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(noTokenPage());
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalled());
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.tokenMock).not.toHaveBeenCalled();
  });

  it('SFY-2: Merken beim Oeffnen bekommt den Ablaufwaechter, der einen spaeteren Wechsel erkennt', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-ok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(noTokenPage());
    await unlock({ remember: true });
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const { isStale } = hoisted.rememberMock.mock.calls[0][5] || {};
    expect(typeof isStale).toBe('function');
    expect(isStale()).toBe(false);
    // Wechsel in einem anderen Tab, waehrend verschluesselt wird: der Waechter sieht ihn ohne Ereignis.
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(isStale()).toBe(true);
  });

  it('SFY-2: Merken nach dem Widerruf bekommt den Ablaufwaechter', async () => {
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const { isStale } = hoisted.rememberMock.mock.calls[0][5] || {};
    expect(typeof isStale).toBe('function');
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    expect(isStale()).toBe(true);
  });
});

describe('SFZ Gruppe 1: Ablaufwaechter bis zur letzten Aktion', () => {
  // Review SGA-13: lokale Signaturen getrennt von Submit und Merge zaehlen.
  let signSpy;
  beforeEach(() => { signSpy = vi.spyOn(Keypair.prototype, 'sign'); });
  afterEach(() => { signSpy.mockRestore(); });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const page = (props = {}) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" onBack={() => {}} currentPublicKey={SIGNER_A.publicKey} {...props} />
    </I18nextProvider>
  );
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const lockSession = async () => {
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };
  afterEach(() => window.localStorage.setItem('SKM_NETWORK', 'TESTNET'));

  it.each([
    ['Sperre', lockSession],
    ['Netzwechsel in anderem Tab ohne Ereignis', async () => { window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); }],
  ])('SFZ-1: %s waehrend des Kontoladens beim Widerruf: nichts signiert, nichts gesendet', async (_name, change) => {
    await openSecretModal();
    const account = hold();
    hoisted.loadAccountMock.mockImplementationOnce(() => account.promise);
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    await change();
    await act(async () => { account.release(horizonAccount('100')); await new Promise((r) => setTimeout(r, 10)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SFZ-1: Ansicht verlassen waehrend des Kontoladens beim Widerruf: nichts gesendet', async () => {
    const view = await openSecretModal();
    const account = hold();
    hoisted.loadAccountMock.mockImplementationOnce(() => account.promise);
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    view.unmount();
    await act(async () => { account.release(horizonAccount('100')); await new Promise((r) => setTimeout(r, 10)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it.each([
    ['Sperre', lockSession],
    ['Netzwechsel in anderem Tab ohne Ereignis', async () => { window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); }],
  ])('SGA-13: %s waehrend der Gebuehrenabfrage beim Widerruf: nichts signiert, nichts gesendet', async (_name, change) => {
    await openSecretModal();
    const fee = hold();
    hoisted.feeMock.mockImplementationOnce(() => fee.promise);
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.feeMock).toHaveBeenCalled());
    await change();
    await act(async () => { fee.release({ last_ledger_base_fee: '100', fee_charged: { mode: '100', p95: '100' } }); await new Promise((r) => setTimeout(r, 10)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('SFZ-1 Gegenprobe: ohne Aenderung wird der Widerruf gesendet', async () => {
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  it('SFZ-2: Merken beim Oeffnen gilt nach dem Verlassen der Ansicht als veraltet', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-ok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    const remembered = hold();
    hoisted.rememberMock.mockImplementationOnce(() => remembered.promise);
    const view = render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const { isStale } = hoisted.rememberMock.mock.calls[0][5] || {};
    expect(isStale()).toBe(false);
    view.unmount();
    expect(isStale()).toBe(true);
    remembered.release(true);
  });

  it('SFZ-3: Kontowechsel waehrend der Challenge mit gemerktem Key: kein Token und kein Abruf fuer das alte Konto', async () => {
    hoisted.sessionSecretMock.mockImplementation(async (_acc, pk) => (pk === SIGNER_A.publicKey ? SIGNER_A.secret : ''));
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    hoisted.tokenMock.mockResolvedValue('tok-a_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    const view = render(page());
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalledTimes(1));
    view.rerender(page({ currentPublicKey: SIGNER_B.publicKey }));
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.tokenMock).not.toHaveBeenCalled();
    expect(hoisted.getJobMock).not.toHaveBeenCalledWith('job-1', 'tok-a_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  });

  it('SFZ-3: Ansicht geschlossen waehrend der Challenge: kein Token, kein Abruf', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    hoisted.tokenMock.mockResolvedValue('tok-a_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    const view = render(page());
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.tokenMock).not.toHaveBeenCalled();
    expect(hoisted.getJobMock).not.toHaveBeenCalled();
  });

  it.each([
    ['Ansicht verlassen', (view) => view.unmount()],
    ['Kontowechsel', (view) => view.rerender(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', currentPublicKey: SIGNER_B.publicKey }))],
  ])('SFZ-6: %s waehrend der Key gelesen wird: keine Signatur zum Merge', async (_name, change) => {
    const onBusyChange = vi.fn();
    const view = render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', onBusyChange }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => secret.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    // Der Vorgang laeuft schon beim Lesen des Keys: der umgebende Dialog sperrt sein Schliessen.
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    change(view);
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 10)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SFZ-6 Gegenprobe: ohne Aenderung wird mit dem gemerkten Key signiert und zusammengefuehrt', async () => {
    render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.sessionSecretMock.mockResolvedValueOnce(SIGNER_A.secret);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  // Review SGF-5: Ein waehrend des Key-Lesens neu geladener Stand (gleicher Hash) stoppt die Signatur, wenn der Key dort
  // nicht mehr signieren darf. Vorher pruefte der Signierweg die Signerliste vom Klick.
  const TOK = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const REFRESH = () => screen.getByRole('button', { name: i18n.t('common:refresh') });
  it.each([
    ['A entfernt', () => makeJob({ signers: [{ publicKey: SIGNER_B.publicKey, weight: 1 }] })],
    ['Gewicht von A null', () => makeJob({ signers: [{ publicKey: SIGNER_A.publicKey, weight: 0 }, { publicKey: SIGNER_B.publicKey, weight: 1 }] })],
    ['Schwelle durch andere erreicht', () => signedJob([SIGNER_B], { requiredWeight: 1 })],
  ])('SGF-5: %s waehrend des Key-Lesens: keine Signatur, kein Merge, nichts gemerkt', async (_n, changed) => {
    render(page({ accessToken: TOK }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => secret.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    const gets = hoisted.getJobMock.mock.calls.length;
    hoisted.getJobMock.mockImplementation(async () => changed());
    fireEvent.click(REFRESH());
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBe(gets + 1));
    await waitFor(() => screen.queryAllByRole('button', { name: 'Jetzt signieren' })
      .forEach((b) => expect(b).toBeDisabled()));
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 20)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGF-5 Gegenprobe: unveraenderter Stand nachgeladen waehrend des Key-Lesens: eine Signatur, ein Merge', async () => {
    render(page({ accessToken: TOK }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => secret.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    const gets = hoisted.getJobMock.mock.calls.length;
    fireEvent.click(REFRESH());
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBe(gets + 1));
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  // Review SGF-8: 403 des Merge fuer ein selbst geholtes Token beim lokalen Signieren: wie Laden und Import Anmeldung,
  // Token-Cache leer, kein Neuversuch; nicht Kein Signer.
  const openPerChallenge = async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-1_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
  };
  it('SGF-8: lokales Signieren, Merge weist das geholte Token ab: Anmeldung, Token verworfen, kein Neuversuch', async () => {
    await openPerChallenge();
    hoisted.sessionSecretMock.mockResolvedValue('');
    hoisted.mergeMock.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    const signsBefore = signSpy.mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.getByText(i18n.t('multisig:detail.access.tokenRejected'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.notASigner'))).toBeNull();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(signSpy.mock.calls.length - signsBefore).toBe(1);
    // Token-Cache leer: Neu laden fragt nicht mit dem alten Token, nichts wird erneut gemergt.
    const gets = hoisted.getJobMock.mock.calls.length;
    const tokens = hoisted.tokenMock.mock.calls.length;
    const refresh = screen.queryByRole('button', { name: i18n.t('common:refresh') });
    if (refresh) fireEvent.click(refresh);
    await settle();
    expect(hoisted.getJobMock.mock.calls.length).toBe(gets);
    expect(hoisted.tokenMock.mock.calls.length).toBe(tokens);
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGF-8 Gegenprobe: 403 des Merge mit Token aus der Prop: weiterhin Kein Signer, keine Anmeldung', async () => {
    render(page({ accessToken: TOK }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.sessionSecretMock.mockResolvedValueOnce(SIGNER_A.secret);
    hoisted.mergeMock.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    expect(await screen.findByText(i18n.t('multisig:detail.notASigner'))).toBeInTheDocument();
    expect(screen.queryByTestId('job-unlock')).toBeNull();
  });

  it('SGF-8 Gegenprobe: 403 beim Einloesen der Challenge im Signierweg: Kein Signer, kein Merge', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValueOnce('tok-1_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')
      .mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findByTestId('job-key-ready');
    await lockSession();
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_A.secret } });
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    expect(await screen.findByText(i18n.t('multisig:detail.notASigner'))).toBeInTheDocument();
    expect(hoisted.tokenMock).toHaveBeenCalledTimes(2);
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SFZ-7: nach Sperre holt der eingegebene Key des Kontos ein neues Token und signiert', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValueOnce('tok-1_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx').mockResolvedValueOnce('tok-2_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findByTestId('job-key-ready');
    await lockSession();
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_A.secret } });
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(hoisted.tokenMock).toHaveBeenCalledTimes(2);
    expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe('tok-2_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  });

  it('SFZ-7: nach Sperre mit dem Key eines anderen Signers: kein Merge, Freischaltung fuer das Konto', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-1_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findByTestId('job-key-ready');
    await lockSession();
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_B.secret } });
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    // Review SGA-1: der Key von B signiert nichts, solange kein Token da ist.
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    expect(hoisted.tokenMock).toHaveBeenCalledTimes(1);
  });
});


describe('SGA Gruppe 1: Job-Detail', () => {
  let signSpy;
  beforeEach(() => { signSpy = vi.spyOn(Keypair.prototype, 'sign'); });
  afterEach(() => {
    signSpy.mockRestore();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const page = (props = {}) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" onBack={() => {}} currentPublicKey={SIGNER_A.publicKey} {...props} />
    </I18nextProvider>
  );
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const lockSession = async () => {
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };
  // Wechsel in einem anderen Tab hin und zurueck: storage-Ereignis mit verschiedenem altem und neuem Wert.
  const networkRoundTrip = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });
  // Welche bekannten Keys haben das Merge-XDR signiert (gegen den Transaktionshash geprueft).
  const signersOf = (xdr) => {
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
    return tx.signatures.map((sig) => [SIGNER_A, SIGNER_B]
      .find((k) => Keypair.fromPublicKey(k.publicKey).verify(tx.hash(), typeof sig.signature === 'function' ? sig.signature() : sig.signature))?.publicKey || 'unbekannt');
  };
  const foreignJob = () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: OTHER_SOURCE }))
      .setTimeout(86400)
      .build();
    return makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) });
  };

  it('SGA-1: nach dem Versuch mit B und Freischaltung mit A signiert nur A, die Abfrage mit B ist weg', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValueOnce('tok-1_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx').mockResolvedValueOnce('tok-2_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findByTestId('job-key-ready');
    await lockSession();
    await settle();
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_B.secret } });
    const promptButtons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(promptButtons[promptButtons.length - 1]);
    await screen.findByTestId('job-unlock');
    expect(signSpy).not.toHaveBeenCalled();
    // Freischaltung mit A
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findByTestId('job-key-ready');
    expect(screen.queryByText('Secret eingeben, um zu signieren')).toBeNull();
    expect(document.querySelector('input.border-amber-500[type="password"]')).toBeNull();
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signersOf(hoisted.mergeMock.mock.calls[0][0].signedXdr)).toEqual([SIGNER_A.publicKey]);
    expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe('tok-2_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  });

  it('SGA-1 Gegenprobe: mit Token signiert ein eingegebener Key von B wie bisher', async () => {
    render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(document.querySelector('input.border-amber-500[type="password"]'), { target: { value: SIGNER_B.secret } });
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signersOf(hoisted.mergeMock.mock.calls[0][0].signedXdr)).toEqual([SIGNER_B.publicKey]);
  });

  it('SGA-6: Bestaetigung ist waehrend des Signierens gesperrt und laesst sich nicht zuruecknehmen', async () => {
    hoisted.getJobMock.mockImplementation(async () => foreignJob());
    hoisted.mergeMock.mockImplementation(async () => foreignJob());
    render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }));
    const box = await screen.findByRole('checkbox', { name: /fremden Quellkonten geprüft/ });
    fireEvent.click(box);
    expect(box).toBeChecked();
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => secret.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    expect(box).toBeDisabled();
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(signSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /fremden Quellkonten geprüft/ })).not.toBeDisabled());
  });

  it('SGA-6: Bestaetigung durch Netzwechsel verworfen waehrend des Key-Lesens: nichts signiert, kein Merge', async () => {
    hoisted.getJobMock.mockImplementation(async () => foreignJob());
    render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /fremden Quellkonten geprüft/ }));
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => secret.promise);
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    networkRoundTrip();
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.getByRole('checkbox', { name: /fremden Quellkonten geprüft/ })).not.toBeChecked();
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGA-10: Doppelklick liest den Key einmal, fuehrt einmal zusammen und meldet Busy erst danach frei', async () => {
    const onBusyChange = vi.fn();
    render(page({ accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', onBusyChange }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const first = hold();
    const second = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const button = screen.getAllByRole('button', { name: 'Jetzt signieren' })[0];
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    expect(hoisted.sessionSecretMock).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    await act(async () => { first.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 10)); });
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    await act(async () => { merge.release(makeJob()); second.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('SGA-9: A -> B -> A waehrend der ersten Challenge: der alte Abruf fordert kein Token mehr an', async () => {
    hoisted.sessionSecretMock.mockImplementation(async (_acc, pk) => (pk === SIGNER_A.publicKey ? SIGNER_A.secret : (pk === SIGNER_B.publicKey ? SIGNER_B.secret : '')));
    const firstChallenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => firstChallenge.promise).mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-x_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    const view = render(page());
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalledTimes(1));
    view.rerender(page({ currentPublicKey: SIGNER_B.publicKey }));
    await settle();
    view.rerender(page());
    await settle();
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    const tokensBefore = hoisted.tokenMock.mock.calls.length;
    const jobsBefore = hoisted.getJobMock.mock.calls.length;
    await act(async () => { firstChallenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.tokenMock).toHaveBeenCalledTimes(tokensBefore);
    expect(hoisted.getJobMock).toHaveBeenCalledTimes(jobsBefore);
  });

  it('SGA-8: Netzwechsel bei offener Key-Abfrage des Widerrufs: Abfrage zu, nichts gesendet', async () => {
    await openSecretModal();
    typeSecrets(SIGNER_A.secret);
    networkRoundTrip();
    await settle();
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: /^(senden|submit)$/i })).toHaveLength(0);
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('SGA-8: Netzwechsel waehrend des Kontoladens vor der Bestaetigung: keine Bestaetigung', async () => {
    renderPage();
    const account = hold();
    hoisted.loadAccountMock.mockImplementationOnce(() => account.promise);
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    networkRoundTrip();
    await act(async () => { account.release(horizonAccount('100')); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('SGA-8 Gegenprobe: Widerruf bei schon abweichendem globalen Netz startet im Netz des Jobs', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});

describe('SGB Gruppe 2: Job-Detail auf dem Ablauf-Objekt', () => {
  const VALID_TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  let signSpy;
  beforeEach(() => { signSpy = vi.spyOn(Keypair.prototype, 'sign'); });
  afterEach(() => {
    signSpy.mockRestore();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const page = (props = {}) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" onBack={() => {}} currentPublicKey={SIGNER_A.publicKey} {...props} />
    </I18nextProvider>
  );
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const lockSession = async () => {
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };
  const networkRoundTrip = () => act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: 'TESTNET', newValue: 'PUBLIC' }));
  });
  const promptInput = () => document.querySelector('input.border-amber-500[type="password"]');
  const foreignJob = () => {
    const tx = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: SIGNER_B.publicKey, asset: Asset.native(), amount: '1', source: OTHER_SOURCE }))
      .setTimeout(86400)
      .build();
    return makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx) });
  };

  it('SGB-2: ungueltiges Token als Prop wird nicht verwendet, ohne Key folgt die Freischaltung', async () => {
    render(page({ accessToken: 'tok' }));
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(hoisted.getJobMock).not.toHaveBeenCalledWith('job-1', 'tok');
  });

  it('SGB-2 Gegenprobe: gueltig geformtes Token als Prop laedt den Job', async () => {
    render(page({ accessToken: VALID_TOKEN }));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledWith('job-1', VALID_TOKEN));
  });

  it('SGB-2: 409 token_unavailable beim Oeffnen zeigt einen eigenen Hinweis', async () => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockRejectedValue(Object.assign(new Error('token_unavailable'), { status: 409, code: 'token_unavailable' }));
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    expect(await screen.findByText(i18n.t('multisig:detail.access.tokenUnavailable'))).toBeInTheDocument();
    expect(signSpy).not.toHaveBeenCalled();
  });

  it('SGB-3: Key-Feld und Merken sind waehrend des Signierens gesperrt, Merken folgt der Wahl beim Klick', async () => {
    render(page({ accessToken: VALID_TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(promptInput(), { target: { value: SIGNER_A.secret } });
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(buttons[buttons.length - 1]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    const remember = screen.getByRole('checkbox', { name: /In dieser Session merken/ });
    expect(remember).toBeDisabled();
    expect(promptInput()).toBeDisabled();
    await act(async () => { merge.release(makeJob({ collectedSigners: [{ publicKey: SIGNER_A.publicKey, weight: 1 }] })); await new Promise((r) => setTimeout(r, 10)); });
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    expect(hoisted.rememberMock.mock.calls[0][2]).toBe(true);
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  it('SGB-4: Kontowechsel verwirft Key-Abfrage und eingegebenen Key', async () => {
    const view = render(page({ accessToken: VALID_TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await screen.findByText('Secret eingeben, um zu signieren');
    fireEvent.change(promptInput(), { target: { value: SIGNER_A.secret } });
    // Review SGF-2: B kommt mit eigenem Token (main.jsx gibt das Token von A nicht an B weiter).
    view.rerender(page({ accessToken: `tok_${'b'.repeat(39)}`, currentPublicKey: SIGNER_B.publicKey }));
    await settle();
    expect(promptInput()).toBeNull();
    view.rerender(page({ accessToken: VALID_TOKEN }));
    await settle();
    expect(promptInput()).toBeNull();
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGB-5: Netz ohne Ereignis zwischen Vorbereitung und Weiter gewechselt: keine Key-Abfrage', async () => {
    renderPage({ accessToken: VALID_TOKEN });
    fireEvent.click(await screen.findByRole('button', { name: 'Job widerrufen' }));
    const confirm = await screen.findByRole('alertdialog');
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Weiter zum Signieren' }));
    await settle();
    expect(document.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('SGB-5: Netz ohne Ereignis nach dem Oeffnen der Key-Abfrage gewechselt: nichts signiert, nichts gesendet', async () => {
    await openSecretModal({ accessToken: VALID_TOKEN });
    typeSecrets(SIGNER_A.secret);
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    submitSecretModal();
    await settle();
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });

  it('SGB-5 Gegenprobe: ohne Wechsel wird der Widerruf signiert und gesendet', async () => {
    await openSecretModal({ accessToken: VALID_TOKEN });
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.submitMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  // Review SGB-6: Import als Ablauf. Nach einer Sperre wartet der neue Token-Abruf; waehrenddessen Wechsel.
  const startImportWaitingForToken = async () => {
    hoisted.getJobMock.mockImplementation(async () => foreignJob());
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValueOnce(VALID_TOKEN);
    render(page());
    const box = await screen.findByRole('checkbox', { name: /fremden Quellkonten geprüft/ });
    fireEvent.click(box);
    await lockSession();
    await settle();
    const token = hold();
    hoisted.tokenMock.mockImplementationOnce(() => token.promise);
    const area = screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label'));
    fireEvent.change(area, { target: { value: foreignJob().txXdr } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
    await waitFor(() => expect(hoisted.tokenMock).toHaveBeenCalledTimes(2));
    return { token, area, box: () => screen.getByRole('checkbox', { name: /fremden Quellkonten geprüft/ }) };
  };

  it('SGB-6: Import waehrend des Token-Abrufs: Bestaetigung und Feld gesperrt, Wechsel verhindert den Merge', async () => {
    const { token, area, box } = await startImportWaitingForToken();
    expect(box()).toBeDisabled();
    expect(area).toBeDisabled();
    networkRoundTrip();
    await act(async () => { token.release(VALID_TOKEN); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGB-6 Gegenprobe: ohne Wechsel genau ein Merge', async () => {
    const { token } = await startImportWaitingForToken();
    await act(async () => { token.release(VALID_TOKEN); await new Promise((r) => setTimeout(r, 10)); });
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unlesbare 2xx-Antwort', Object.assign(new Error('multisig.jobs.merge_failed'), { code: 'invalid_response', status: 200, mayBeSent: true }), true],
    ['409', Object.assign(new Error('submit_unclear'), { status: 409, code: 'submit_unclear' }), true],
    ['keine Antwort', new Error('Failed to fetch'), true],
    ['400 vor Annahme', Object.assign(new Error('account_mismatch'), { status: 400, code: 'account_mismatch' }), false],
  ])('SGB-8: Merge-Fehler %s: Stand des Jobs neu laden je nach Ausgang', async (_n, error, reload) => {
    render(page({ accessToken: VALID_TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.sessionSecretMock.mockResolvedValueOnce(SIGNER_A.secret);
    hoisted.mergeMock.mockRejectedValueOnce(error);
    const before = hoisted.getJobMock.mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await settle();
    if (reload) await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
    else expect(hoisted.getJobMock.mock.calls.length).toBe(before);
  });
});

describe('SGC Gruppe H1: Eingaben waehrend eines Ablaufs', () => {
  const VALID_TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const REASON = 'Betrag stimmt nicht';
  let signSpy;
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
  });
  afterEach(() => {
    signSpy.mockRestore();
    vi.useRealTimers();
  });
  const hold = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value) => release(value) };
  };
  const page = (props = {}) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" onBack={() => {}} currentPublicKey={SIGNER_A.publicKey} {...props} />
    </I18nextProvider>
  );
  const declineForm = () => screen.getByTestId('job-decline');
  const openDeclineWithKey = async () => {
    render(page({ accessToken: VALID_TOKEN }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
    fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: REASON } });
    fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
  };

  it('SGC-1: Oeffnen: Key-Feld und Merken waehrend des Token-Abrufs gesperrt, Merken folgt dem Klick', async () => {
    const token = hold();
    hoisted.tokenMock.mockImplementationOnce(() => token.promise);
    render(page());
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await waitFor(() => expect(hoisted.tokenMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('checkbox', { name: /In dieser Session merken/ })).toBeDisabled();
    expect(screen.getByLabelText('Secret Key')).toBeDisabled();
    await act(async () => { token.release(VALID_TOKEN); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    expect(hoisted.rememberMock.mock.calls[0][2]).toBe(true);
  });

  it('SGC-1: Ablehnen: Key, Grund und Merken waehrend der Challenge gesperrt, gesendet wird der Grund vom Klick', async () => {
    await openDeclineWithKey();
    const challenge = hold();
    hoisted.challengeMock.mockImplementationOnce(() => challenge.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.challengeMock).toHaveBeenCalledTimes(1));
    expect(within(declineForm()).getByRole('checkbox', { name: /In dieser Session merken/ })).toBeDisabled();
    expect(screen.getByLabelText('Grund der Ablehnung (Pflicht)')).toBeDisabled();
    expect(screen.getByLabelText('Secret Key zum Ablehnen')).toBeDisabled();
    await act(async () => { challenge.release({ challenge: 'AAAA' }); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
    expect(hoisted.declineMock.mock.calls[0][4]).toBe(REASON);
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    expect(hoisted.rememberMock.mock.calls[0][2]).toBe(true);
  });

  it('SGC-1: Key-Abfrage des Widerrufs: Keys und Merken waehrend des Vorgangs gesperrt', async () => {
    await openSecretModal({ accessToken: VALID_TOKEN });
    const account = hold();
    hoisted.loadAccountMock.mockImplementationOnce(() => account.promise);
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    const modal = screen.getByTestId('secret-key-modal');
    Array.from(modal.querySelectorAll('input[type="password"]')).forEach((el) => expect(el).toBeDisabled());
    expect(within(modal).getByRole('checkbox', { name: /merken|Remember/i })).toBeDisabled();
    await act(async () => { account.release(horizonAccount('100')); await new Promise((r) => setTimeout(r, 20)); });
  });

  it('SGC-4: Schliessen waehrend des Key-Lesens beendet die Ablehnung', async () => {
    await openDeclineWithKey();
    const read = hold();
    hoisted.sessionSecretMock.mockImplementationOnce(() => read.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    fireEvent.click(within(declineForm()).getByRole('button', { name: 'Abbrechen' }));
    await act(async () => { read.release(''); await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.challengeMock).not.toHaveBeenCalled();
    expect(hoisted.declineMock).not.toHaveBeenCalled();
  });

  it('SGC-4 Gegenprobe: ohne Schliessen genau eine Ablehnung', async () => {
    await openDeclineWithKey();
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
  });

  it('SGC-3: Abbrechen nach der Zeitfreigabe beendet den Widerruf vor der Signatur', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    await openSecretModal({ accessToken: VALID_TOKEN });
    const account = hold();
    hoisted.loadAccountMock.mockImplementationOnce(() => account.promise);
    typeSecrets(SIGNER_A.secret);
    submitSecretModal();
    await waitFor(() => expect(hoisted.loadAccountMock).toHaveBeenCalled());
    await act(async () => { vi.advanceTimersByTime(61000); });
    const modal = screen.getByTestId('secret-key-modal');
    fireEvent.click(within(modal).getByRole('button', { name: 'Abbrechen' }));
    expect(screen.queryByTestId('secret-key-modal')).toBeNull();
    await act(async () => { account.release(horizonAccount('100')); await vi.advanceTimersByTimeAsync(50); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.submitMock).not.toHaveBeenCalled();
  });
});

describe('SGC Gruppe H2b: Ausgang und Annahme im Job-Detail', () => {
  let signSpy;
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    // vi.clearAllMocks leert keine Once-Warteschlangen: hier frisch setzen.
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req));
  });
  afterEach(() => { signSpy.mockRestore(); });
  const hold = () => {
    let release;
    let reject;
    const promise = new Promise((resolve, rej) => { release = resolve; reject = rej; });
    return { promise, release: (value) => release(value), reject: (e) => reject(e) };
  };
  const settle = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const OWN = [{ publicKey: SIGNER_A.publicKey, weight: 1 }];
  const sessionSign = async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  };
  const signButtons = () => screen.getAllByRole('button', { name: 'Jetzt signieren' });
  const importArea = () => screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label'));
  const importButton = () => screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') });
  const SIGNED_INFO = i18n.t('multisig:detail.signatures.signedLocalStatus', { status: i18n.t('multisig:list.status.pending_signatures') });
  const unclear = () => Object.assign(new Error('submit_unclear'), { status: 409, code: 'submit_unclear' });

  // Review SGC-5: offener Ausgang uebersteht das Nachladen, sperrt Signieren und Import bis zur Klaerung.
  it('SGC-5: 409 submit_unclear: Warnung bleibt waehrend des Nachladens und nach Lesefehler, Signieren und Import gesperrt', async () => {
    hoisted.mergeMock.mockRejectedValueOnce(unclear());
    const get = hold();
    let calls = 0;
    hoisted.getJobMock.mockImplementation(async () => { calls += 1; return calls === 1 ? makeJob() : get.promise; });
    await sessionSign();
    await settle();
    expect(calls).toBe(2);
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    signButtons().forEach((b) => expect(b).toBeDisabled());
    fireEvent.change(importArea(), { target: { value: makeJob().txXdr } });
    expect(importButton()).toBeDisabled();
    await act(async () => { get.reject(Object.assign(new Error('x'), { status: 502 })); await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    signButtons().forEach((b) => expect(b).toBeDisabled());
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['gesendet', () => makeJob({ status: 'submitted_success', collectedSigners: OWN }), true],
    // Review SGD-4: nach submit_unclear widerlegt ein offener Stand den Versand nicht, auch mit eigener Signatur.
    ['offen mit eigener Signatur', () => makeJob({ collectedSigners: OWN }), false],
    ['offen ohne eigene Signatur', () => makeJob({ collectedSigners: [] }), false],
    ['Endzustand ohne Klaerung', () => makeJob({ status: 'obsolete_seq' }), false],
    ['unklar mit ausstehender Pruefung', () => makeJob({ status: 'submit_unclear', ledgerCheckPending: null }), false],
  ])('SGC-5: 409 submit_unclear, Nachladen %s', async (_n, body, cleared) => {
    hoisted.mergeMock.mockRejectedValueOnce(unclear());
    await sessionSign();
    hoisted.getJobMock.mockImplementation(async () => body());
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    await settle(30);
    expect(!!screen.queryByTestId('job-outcome-open')).toBe(!cleared);
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['408', Object.assign(new Error('timeout'), { status: 408 }), true],
    ['429', Object.assign(new Error('rate'), { status: 429 }), true],
    ['403 vor Annahme', Object.assign(new Error('forbidden'), { status: 403 }), false],
  ])('SGC-5: Merge-Fehler %s wie in Zahlung senden eingeordnet', async (_n, error, open) => {
    hoisted.mergeMock.mockRejectedValueOnce(error);
    await sessionSign();
    await settle();
    expect(!!screen.queryByTestId('job-outcome-open')).toBe(open);
  });

  const holdSecondGet = () => {
    const get = hold();
    let calls = 0;
    hoisted.getJobMock.mockImplementation(async () => { calls += 1; return calls === 1 ? makeJob() : get.promise; });
    return get;
  };
  it('SGC-5: Import mit 409: offener Ausgang bis zum geprueften Stand, kein zweiter Merge', async () => {
    const get = holdSecondGet();
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockRejectedValueOnce(unclear());
    fireEvent.change(importArea(), { target: { value: makeJob().txXdr } });
    fireEvent.click(importButton());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await settle();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    fireEvent.click(importButton());
    await settle();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    // Fremd signiertes XDR: kein eigener Key zu pruefen, ein gepruefter offener Stand klaert.
    await act(async () => { get.release(makeJob({ status: 'submitted_success' })); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
  });

  // Review SGC-6: ungepruefte Antworten gelten nicht als Job oder Erfolg.
  it.each([
    ['leeres Objekt', () => ({})],
    ['null', () => null],
    ['fremde ID', () => makeJob({ id: 'job-9', collectedSigners: OWN })],
    ['fremder Hash', () => makeJob({ txHash: 'f'.repeat(64), collectedSigners: OWN })],
    ['unbekannter Status', () => makeJob({ status: 'weird', collectedSigners: OWN })],
    ['Signerliste kein Array', () => makeJob({ collectedSigners: { a: 1 } })],
    ['ok false', () => ({ ...makeJob({ collectedSigners: OWN }), ok: false })],
  ])('SGC-6: Merge 200 mit %s: offener Ausgang, keine Erfolgsmeldung, nichts gemerkt', async (_n, body) => {
    hoisted.mergeMock.mockResolvedValueOnce(body());
    const before = hoisted.getJobMock.mock.calls.length;
    await sessionSign();
    await settle();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(SIGNED_INFO)).toBeNull();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
  });

  it('SGC-6: Import 200 mit leerem Objekt: offener Ausgang, keine Erfolgsmeldung', async () => {
    holdSecondGet();
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockResolvedValueOnce({});
    fireEvent.change(importArea(), { target: { value: makeJob().txXdr } });
    fireEvent.click(importButton());
    await settle();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.signedXdr.success.body', { status: 'pending_signatures' }))).toBeNull();
  });

  it.each([
    ['fremde ID', () => makeJob({ id: 'job-9', status: 'submitted_success' })],
    ['unbekannter Status', () => makeJob({ status: 'weird' })],
    ['Signer kein Array', () => makeJob({ signers: 'x' })],
  ])('SGC-6: Nachladen mit %s: letzter gepruefter Stand bleibt, Hinweis', async (_n, body) => {
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.getJobMock.mockImplementation(async () => body());
    fireEvent.click(screen.getByRole('button', { name: 'Neu laden' }));
    expect(await screen.findByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(signButtons()[0]).toBeEnabled();
  });

  // Review SGC-7: fremder Key wird vor der Signatur abgewiesen; nicht uebernommene Signatur ist kein Erfolg.
  it('SGC-7: Key ohne Signergewicht: keine Signatur, kein Merge, Hinweis', async () => {
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: Keypair.random().secret() } });
    fireEvent.click(signButtons()[1]);
    expect(await screen.findByText(i18n.t('multisig:detail.signatures.keyNotSigner'))).toBeInTheDocument();
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it.each([
    ['herausgefiltert', []],
    ['nur ein anderer Signer', [{ publicKey: SIGNER_B.publicKey, weight: 1 }]],
  ])('SGC-7: Merge 200, eigener Signer %s: Hinweis, keine Erfolgsmeldung, nichts gemerkt', async (_n, signers) => {
    hoisted.mergeMock.mockResolvedValueOnce(makeJob({ collectedSigners: signers }));
    await sessionSign();
    expect(await screen.findByText(i18n.t('multisig:confirm.result.job.signatureNotAccepted'))).toBeInTheDocument();
    expect(screen.queryByText(SIGNED_INFO)).toBeNull();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGC-7 Gegenprobe: eigener Signer aufgenommen: Erfolgsmeldung', async () => {
    hoisted.mergeMock.mockResolvedValueOnce(makeJob({ collectedSigners: OWN }));
    await sessionSign();
    await settle();
    expect(screen.queryByText(i18n.t('multisig:confirm.result.job.signatureNotAccepted'))).toBeNull();
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    expect(screen.getByText(SIGNED_INFO)).toBeInTheDocument();
  });

  // Review SGC-11: Optionen und Antworten gehoeren zu Job und Konto.
  const pageAs = (pk) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" currentPublicKey={pk} onBack={() => {}} />
    </I18nextProvider>
  );
  it('SGC-11: Wechsel zu anderem Konto bei gleichem Job: Merken beim Oeffnen wieder auf Anfang', async () => {
    const view = render(pageAs(SIGNER_A.publicKey));
    await screen.findByTestId('job-unlock');
    const box = () => screen.getByRole('checkbox', { name: /In dieser Session merken/ });
    fireEvent.click(box());
    expect(box()).not.toBeChecked();
    view.rerender(pageAs(SIGNER_B.publicKey));
    await screen.findByTestId('job-unlock');
    expect(box()).toBeChecked();
  });

  it('SGC-11: spaete offene Antwort eines Merge ersetzt den neueren gesendeten Stand nicht (A -> B)', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const view = render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>,
    );
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'submitted_success', collectedSigners: OWN }));
    // Review SGF-2: B kommt mit eigenem Token (das Token von A gilt nur fuer A).
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken={`tok_${'b'.repeat(39)}`} currentPublicKey={SIGNER_B.publicKey} onBack={() => {}} />
      </I18nextProvider>,
    );
    await settle(30);
    const sentLabel = i18n.t('multisig:list.status.submitted_success');
    expect(screen.getAllByText(sentLabel).length).toBeGreaterThan(0);
    await act(async () => { merge.release(makeJob({ collectedSigners: OWN })); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getAllByText(sentLabel).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' }).every((b) => b.disabled)).toBe(true);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGC-11: A -> B -> A bei gleicher ID: spaete Antwort fuer B ersetzt den Stand fuer A nicht', async () => {
    const view = render(pageAs(SIGNER_A.publicKey));
    await screen.findByTestId('job-unlock');
    const bGet = hold();
    hoisted.getJobMock.mockImplementation(() => bGet.promise);
    // Review SGF-2: je Konto ein eigenes Prop-Token (main.jsx leert es beim Kontowechsel).
    const withToken = (pk) => (
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken={`tok_${(pk === SIGNER_A.publicKey ? 'a' : 'b').repeat(39)}`} currentPublicKey={pk} onBack={() => {}} />
      </I18nextProvider>
    );
    view.rerender(withToken(SIGNER_B.publicKey));
    await settle();
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'submitted_success', collectedSigners: OWN }));
    view.rerender(withToken(SIGNER_A.publicKey));
    await settle(30);
    const sentLabel = i18n.t('multisig:list.status.submitted_success');
    expect(screen.getAllByText(sentLabel).length).toBeGreaterThan(0);
    await act(async () => { bGet.release(makeJob()); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getAllByText(sentLabel).length).toBeGreaterThan(0);
  });
});

describe('SGC Gruppe H3: Ablehnen mit unklarer Antwort', () => {
  const VALID_TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const REASON = 'Betrag stimmt nicht';
  beforeEach(() => {
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.declineMock.mockReset();
  });
  const openDeclineWithKey = async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" onBack={() => {}} currentPublicKey={SIGNER_A.publicKey} accessToken={VALID_TOKEN} />
      </I18nextProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
    fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: REASON } });
    fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
  };

  // Review SGC-16: 2xx ohne ok:true und vereinbarte Felder ist kein Erfolg.
  it('SGC-16: unklare Antwort: kein Abgelehnt, nichts gemerkt, Stand neu geladen', async () => {
    hoisted.declineMock.mockRejectedValueOnce(Object.assign(new Error('multisig.jobs.decline_failed'), { code: 'invalid_response', status: 200, mayBeDone: true }));
    await openDeclineWithKey();
    const before = hoisted.getJobMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    expect(await screen.findByText(i18n.t('multisig:detail.decline.unclear'))).toBeInTheDocument();
    expect(screen.queryByText(/^Abgelehnt\./)).toBeNull();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
  });

  it('SGC-16 Gegenprobe: regulaere Antwort meldet Abgelehnt und merkt', async () => {
    hoisted.declineMock.mockResolvedValueOnce({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
    await openDeclineWithKey();
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(i18n.t('multisig:detail.decline.unclear'))).toBeNull();
  });
});

describe('SGD Gruppe J1: Endzustaende und Pruefflags im Job-Detail', () => {
  let signSpy;
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req));
  });
  afterEach(() => { signSpy.mockRestore(); });
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const OWN = [{ publicKey: SIGNER_A.publicKey, weight: 1 }];
  // F-3-Form beider Server fuer einen abgewiesenen Submit mit tx_bad_seq.
  // F-3-Form beider Server: error und detail.message gleich, Codes unter detail.extras.result_codes (Review SGE-18).
  const badSeq = { error: 'tx_bad_seq', detail: { message: 'tx_bad_seq', extras: { result_codes: { transaction: 'tx_bad_seq' } } } };
  const RECREATE_OBSOLETE = () => i18n.t('multisig:detail.dead.obsolete_seq');
  const RECREATE_EXPIRED = () => i18n.t('multisig:detail.dead.expired');
  const REFRESH = () => screen.queryByRole('button', { name: i18n.t('common:refresh') });
  const sessionSign = async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  };

  // Review SGD-1: Merge mit tx_bad_seq (beide Server: 200, obsolete_seq, submittedResult) empfiehlt keine Neuanlage.
  // Review SGE-17: 2-von-2, B hat schon signiert; erst die Signatur von A erreicht die Schwelle, dann sendet der Server.
  it('SGD-1: Merge endet mit obsolete_seq: Hinweis nach ADR 0014 statt Neuanlage, Nachladen, Neu laden bleibt', async () => {
    const storedB = signedJob([SIGNER_B]);
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB, { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? storedB : signedJob([SIGNER_B, SIGNER_A], { status: 'obsolete_seq', submittedResult: badSeq }); });
    await sessionSign();
    await settle();
    expect(gets).toBe(2);
    expect(hoisted.serverSubmits).toBe(1);
    expect(screen.getByTestId('job-ledger-check-pending')).toHaveTextContent(i18n.t('multisig:detail.dead.ledgerCheckPending'));
    expect(screen.queryByText(RECREATE_OBSOLETE())).toBeNull();
    expect(REFRESH()).not.toBeNull();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  it.each([['Node', '2026-12-16T10:00:00.000Z'], ['PHP', '2026-12-16T10:00:00+00:00']])(
    'SGD-1: nach belegter Klaerung (%s, ledgerCheckedAt) erscheint der Hinweis zur Neuanlage',
    async (_n, at) => {
      hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'obsolete_seq', submittedResult: badSeq, ledgerCheckedAt: at }));
      renderPage();
      expect(await screen.findByText(RECREATE_OBSOLETE())).toBeInTheDocument();
      expect(screen.queryByTestId('job-ledger-check-pending')).toBeNull();
    },
  );

  it('SGD-1: Import endet mit obsolete_seq: Hinweis statt Neuanlage und Nachladen', async () => {
    const storedB = signedJob([SIGNER_B]);
    hoisted.getJobMock.mockImplementation(async () => storedB);
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB, { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    hoisted.getJobMock.mockImplementation(async () => signedJob([SIGNER_B, SIGNER_A], { status: 'obsolete_seq', submittedResult: badSeq }));
    const before = hoisted.getJobMock.mock.calls.length;
    const signedA = jobTx('100');
    signedA.sign(Keypair.fromSecret(SIGNER_A.secret));
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value: signedA.toXDR() } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
    await settle();
    expect(hoisted.serverSubmits).toBe(1);
    expect(screen.getByTestId('job-ledger-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(RECREATE_OBSOLETE())).toBeNull();
  });

  it('SGD-1: abgelaufen ohne belegte Klaerung: eigener Hinweis statt Neuanlage, Neu laden sichtbar', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'expired' }));
    renderPage();
    expect(await screen.findByText(i18n.t('multisig:detail.dead.expiredUnclarified'))).toBeInTheDocument();
    expect(screen.queryByText(RECREATE_EXPIRED())).toBeNull();
    expect(REFRESH()).not.toBeNull();
  });

  it('SGD-1 Gegenprobe: abgelaufen mit ledgerCheckedAt: Neuanlage, kein Neu laden', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'expired', ledgerCheckedAt: '2026-12-16T10:00:00.000Z' }));
    renderPage();
    expect(await screen.findByText(RECREATE_EXPIRED())).toBeInTheDocument();
    expect(REFRESH()).toBeNull();
  });

  // Review SGE-2: derselbe Belegpruefer wie fuer resolvedAt; schwache Belege lassen Hinweis und Neu laden stehen.
  it.each([
    ['nacktes Z', { ledgerCheckedAt: '2026-12-16T10:00:00Z', createdAt: '2026-12-16T09:00:00.000Z' }],
    ['Marker vor der Anlage', { ledgerCheckedAt: '2026-12-16T08:00:00.000Z', createdAt: '2026-12-16T09:00:00.000Z' }],
    ['liveCheckIncomplete', { ledgerCheckedAt: '2026-12-16T10:00:00.000Z', liveCheckIncomplete: true }],
    ['createdAt null', { ledgerCheckedAt: '2026-12-16T10:00:00.000Z', createdAt: null }],
  ])('SGE-2: abgelaufen, GET mit schwachem Beleg (%s): Hinweis statt Neuanlage, Neu laden sichtbar', async (_n, extra) => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'expired', ...extra }));
    renderPage();
    expect(await screen.findByText(i18n.t('multisig:detail.dead.expiredUnclarified'))).toBeInTheDocument();
    expect(screen.queryByText(RECREATE_EXPIRED())).toBeNull();
    expect(REFRESH()).not.toBeNull();
  });

  it('SGE-2: Merge endet mit obsolete_seq und Beleg mit nacktem Z: Nachladen statt Klaerung', async () => {
    const storedB = signedJob([SIGNER_B]);
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB, { submitted: { status: 'obsolete_seq', submittedResult: badSeq, ledgerCheckedAt: '2026-12-16T10:00:00Z' } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? storedB : signedJob([SIGNER_B, SIGNER_A], { status: 'obsolete_seq', submittedResult: badSeq }); });
    await sessionSign();
    await settle();
    expect(gets).toBe(2);
    expect(screen.getByTestId('job-ledger-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(RECREATE_OBSOLETE())).toBeNull();
  });

  // Review SGD-5: offener Ausgang und schwacher Endzustand: keine Neuanlage, Neu laden bleibt.
  it('SGD-5: 409 submit_unclear, Nachladen expired ohne resolvedAt: offener Ausgang ohne Neuanlage, Neu laden sichtbar', async () => {
    hoisted.mergeMock.mockRejectedValueOnce(Object.assign(new Error('submit_unclear'), { status: 409, code: 'submit_unclear' }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? makeJob() : makeJob({ status: 'expired', ledgerCheckedAt: '2026-12-16T10:00:00.000Z' }); });
    await sessionSign();
    await settle();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(RECREATE_EXPIRED())).toBeNull();
    expect(REFRESH()).not.toBeNull();
  });

  // Review SGD-7: ausstehende oder unvollstaendige Pruefung sperrt Signieren und Import.
  it.each([
    ['ledgerCheckPending', { ledgerCheckPending: true }, 'job-ledger-check-pending'],
    ['liveCheckIncomplete null', { liveCheckIncomplete: null }, 'job-live-check-incomplete'],
    ['liveCheckIncomplete true', { liveCheckIncomplete: true }, 'job-live-check-incomplete'],
  ])('SGD-7: offener Job mit %s: Hinweis, Signieren und Import gesperrt, keine Signatur', async (_n, flags, hintId) => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.getJobMock.mockImplementation(async () => makeJob(flags));
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    expect(screen.getByTestId(hintId)).toBeInTheDocument();
    buttons.forEach((b) => expect(b).toBeDisabled());
    fireEvent.click(buttons[0]);
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value: makeJob().txXdr } });
    expect(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') })).toBeDisabled();
    expect(screen.getByTestId('job-import-blocked')).toHaveTextContent(i18n.t('multisig:detail.signedXdr.blockedCheckHint'));
    await settle();
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGD-7 Gegenprobe: nach vollstaendig geprueftem Neu laden genau eine Signatur und ein Merge', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.getJobMock.mockImplementation(async () => makeJob({ ledgerCheckPending: true }));
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    fireEvent.click(REFRESH());
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });
});

describe('SGD Gruppe J2: Ergebniszuordnung im Job-Detail', () => {
  let signSpy;
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req));
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.declineMock.mockReset();
  });
  afterEach(() => { signSpy.mockRestore(); });
  const hold = () => {
    let release;
    let reject;
    const promise = new Promise((res, rej) => { release = res; reject = rej; });
    return { promise, release: (v) => release(v), reject: (e) => reject(e) };
  };
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const OWN = [{ publicKey: SIGNER_A.publicKey, weight: 1 }];
  const TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const unclear = () => Object.assign(new Error('submit_unclear'), { status: 409, code: 'submit_unclear' });
  const lock = async () => {
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };
  const pageAs = (pk) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken={TOKEN} currentPublicKey={pk} onBack={() => {}} />
    </I18nextProvider>
  );
  const startHeldSign = async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const view = render(pageAs(SIGNER_A.publicKey));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    return { merge, view };
  };
  const sentLabel = () => i18n.t('multisig:list.status.submitted_success');

  // Review SGD-2: Eine Sperre waehrend des Merge beendet die Key-Nutzung, nicht die Anzeige des Ergebnisses.
  it('SGD-2: Sperre waehrend des Merge, danach gesendet: Ergebnis sichtbar, kein Jetzt signieren, nichts gemerkt', async () => {
    const { merge } = await startHeldSign();
    await lock();
    await act(async () => { merge.release(makeJob({ status: 'submitted_success', collectedSigners: OWN })); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getAllByText(sentLabel()).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' }).every((b) => b.disabled)).toBe(true);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  it('SGD-2: Sperre waehrend des Merge, danach 409: offener Ausgang bleibt, Nachladen erst nach Anmeldung', async () => {
    const { merge } = await startHeldSign();
    const before = hoisted.getJobMock.mock.calls.length;
    // Gesperrt: kein gemerkter Key mehr, und das Navigationstoken gilt nicht mehr (Review SGF-2).
    hoisted.sessionSecretMock.mockResolvedValue('');
    await lock();
    await act(async () => { merge.reject(unclear()); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(hoisted.getJobMock.mock.calls.slice(before).some(([, tok]) => tok === TOKEN)).toBe(false);
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  // Review SGD-3: Fehler und Ende einer Ablehnung gehoeren zum Konto des Klicks.
  it('SGD-3: A -> B, spaeter 409 fuer A: kein Fehler und kein offener Ausgang bei B', async () => {
    const { merge, view } = await startHeldSign();
    view.rerender(pageAs(SIGNER_B.publicKey));
    await settle();
    await act(async () => { merge.reject(unclear()); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    expect(screen.queryByText(i18n.t('multisig:detail.access.submitUnclear'))).toBeNull();
  });

  it('SGD-3: Ablehnung von A, Wechsel zu B waehrend des Merkens: kein Nachladen mit A, keine Meldung bei B', async () => {
    hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
    const remember = hold();
    hoisted.rememberMock.mockImplementationOnce(() => remember.promise);
    const view = render(pageAs(SIGNER_A.publicKey));
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
    fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: 'Betrag stimmt nicht' } });
    fireEvent.change(await screen.findByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    view.rerender(pageAs(SIGNER_B.publicKey));
    await settle();
    const getsAfterSwitch = hoisted.getJobMock.mock.calls.length;
    await act(async () => { remember.release(true); await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.getJobMock.mock.calls.length).toBe(getsAfterSwitch);
    expect(screen.queryByText(/^Abgelehnt\./)).toBeNull();
    expect(hoisted.declineMock).toHaveBeenCalledTimes(1);
  });

  // Review SGD-4: nach submit_unclear klaert ein offener Stand auch beim Import nicht.
  it('SGD-4: Import mit 409 submit_unclear, Nachladen offen: Ausgang bleibt offen, Import gesperrt', async () => {
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockRejectedValueOnce(unclear());
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value: makeJob().txXdr } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
    await settle(30);
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') })).toBeDisabled();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  // Review SGD-6: Hash am offenen Ausgang, Vorrang eines Erfolgs.
  it('SGD-6: 409, Nachladen mit anderem Hash und gesendet: Ausgang bleibt offen, Hinweis, kein Versandstatus', async () => {
    hoisted.mergeMock.mockRejectedValueOnce(unclear());
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? makeJob() : makeJob({ txHash: 'f'.repeat(64), status: 'submitted_success' }); });
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await settle(30);
    expect(gets).toBe(2);
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.getByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.queryByText(sentLabel())).toBeNull();
  });

  it('SGD-6: gesendet, danach Abruf mit fehlgeschlagen (gleicher Hash): gesendet bleibt', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'submitted_success' }));
    const page = (token) => (
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken={token} currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    const view = render(page(TOKEN));
    await waitFor(() => expect(screen.getAllByText(sentLabel()).length).toBeGreaterThan(0));
    hoisted.getJobMock.mockImplementation(async () => makeJob({ status: 'submitted_failed' }));
    // Ein neues Token laedt denselben Job im selben Kontext neu.
    view.rerender(page(`tok_${'y'.repeat(39)}`));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalledWith('job-1', `tok_${'y'.repeat(39)}`));
    await settle(30);
    expect(screen.getAllByText(sentLabel()).length).toBeGreaterThan(0);
    expect(screen.queryByText(i18n.t('multisig:list.status.submitted_failed'))).toBeNull();
  });
});

describe('SGD Gruppe J4: Antworten und Zugang im Job-Detail', () => {
  beforeEach(() => {
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req));
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
  });
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const REFRESH = () => screen.getByRole('button', { name: i18n.t('common:refresh') });

  // Review SGD-8: unlesbare Signereintraege fuehren nicht zum Absturz, der letzte Stand bleibt.
  it.each([
    ['signers [null]', { signers: [null] }],
    ['collectedSigners [null]', { collectedSigners: [null] }],
    ['declinedSigners Objekt', { declinedSigners: {} }],
  ])('SGD-8: Nachladen mit %s: Hinweis, letzter Stand bleibt, kein Absturz', async (_n, extra) => {
    renderPage();
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.getJobMock.mockImplementation(async () => makeJob(extra));
    fireEvent.click(REFRESH());
    expect(await screen.findByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]).toBeEnabled();
  });

  it('SGD-8: Merge 200 mit collectedSigners [null]: offener Ausgang, nichts gemerkt', async () => {
    hoisted.mergeMock.mockResolvedValueOnce(makeJob({ collectedSigners: [null] }));
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    renderPage();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await settle();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  // Review SGD-13: abgelehntes geholtes Token bei geladenem Job fuehrt sichtbar zur erneuten Anmeldung.
  it('SGD-13: geladener Job, Neu laden mit 403 fuer das geholte Token: Anmeldung sichtbar mit Hinweis', async () => {
    hoisted.tokenMock.mockResolvedValue('tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>,
    );
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    expect(screen.queryByTestId('job-unlock')).toBeNull();
    hoisted.getJobMock.mockRejectedValueOnce(Object.assign(new Error('multisig.jobs.get_failed'), { status: 403 }));
    fireEvent.click(REFRESH());
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.getByTestId('job-unlock-stale')).toHaveTextContent(i18n.t('multisig:detail.unlock.staleHint'));
    expect(screen.getByText(i18n.t('multisig:detail.access.tokenRejected'))).toBeInTheDocument();
  });
});

// Review SGE (K2): Ergebniszuordnung im Job-Detail. Ausgangslage 2-von-2 mit gueltiger Signatur von B im gespeicherten
// XDR; die Signatur von A erreicht die Schwelle, der Server sendet (serverMerge, SGE-17).
describe('SGE Gruppe K2: Ergebniszuordnung im Job-Detail', () => {
  let signSpy;
  const storedB = () => signedJob([SIGNER_B]);
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => storedB());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req, storedB()));
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
  });
  afterEach(() => {
    signSpy.mockRestore();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });
  const hold = () => {
    let release;
    let reject;
    const promise = new Promise((res, rej) => { release = res; reject = rej; });
    return { promise, release: (v) => release(v), reject: (e) => reject(e) };
  };
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const badSeq = { error: 'tx_bad_seq', detail: { message: 'tx_bad_seq', extras: { result_codes: { transaction: 'tx_bad_seq' } } } };
  const unclear = () => Object.assign(new Error('submit_unclear'), { status: 409, code: 'submit_unclear' });
  const H1 = () => txHashHex(jobTx('100'));
  // Review SGF-14: Job mit fremder op.source (ADR 0013) als feste Transaktion: XDR, Hash und die Signatur von A einmal
  // beim Laden der Datei (vor den Spies), damit ein Sekundenwechsel weder Hash noch Signatur aendert.
  const FOREIGN_XDR = new TransactionBuilder(new Account(SOURCE, '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ source: OTHER_SOURCE, destination: SIGNER_A.publicKey, asset: Asset.native(), amount: '1' }))
    .setTimeout(86400)
    .build()
    .toXDR();
  const foreignTx = () => TransactionBuilder.fromXDR(FOREIGN_XDR, Networks.TESTNET);
  const FOREIGN_HASH = txHashHex(foreignTx());
  const FOREIGN_SIGNED_A = (() => { const t = foreignTx(); t.sign(Keypair.fromSecret(SIGNER_A.secret)); return t.toXDR(); })();
  const foreignSignedByA = () => FOREIGN_SIGNED_A;
  const foreignJob = (overrides = {}) => makeJob({ txXdr: FOREIGN_XDR, txHash: FOREIGN_HASH, foreignOpSources: [OTHER_SOURCE], ...overrides });
  const otherTxJob = (overrides) => {
    const tx = jobTx('200');
    return makeJob({ txXdr: tx.toXDR(), txHash: txHashHex(tx), ...overrides });
  };
  const sentJob = (overrides = {}) => signedJob([SIGNER_B, SIGNER_A], {
    status: 'submitted_success', submittedResult: { hash: H1(), ledger: 7 }, ...overrides,
  });
  const pageAs = (pk) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken={TOKEN} currentPublicKey={pk} onBack={() => {}} />
    </I18nextProvider>
  );
  const signedByA = () => signedXdrOf([SIGNER_A]);
  const REFRESH = () => screen.queryByRole('button', { name: i18n.t('common:refresh') });
  const importAs = async (xdr) => {
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value: xdr } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
  };
  const toNetwork = (net) => act(() => {
    window.localStorage.setItem('SKM_NETWORK', net);
    window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK', oldValue: net === 'PUBLIC' ? 'TESTNET' : 'PUBLIC', newValue: net }));
  });
  const sessionSign = async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    const view = render(pageAs(SIGNER_A.publicKey));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    return view;
  };

  // Review SGE-17: Kontrolle des Server-Mocks selbst.
  describe('Server-Mock (SGE-17)', () => {
    it('B gespeichert, A dazu: beide gueltig, Gewicht 2, Senden einmal, XDR mit zwei Signaturen', () => {
      const out = serverMerge({ signedXdr: signedByA() }, storedB());
      expect(out.collectedSigners.map((s) => s.publicKey).sort()).toEqual([SIGNER_A.publicKey, SIGNER_B.publicKey].sort());
      expect(out.collectedWeight).toBe(2);
      expect(out.status).toBe('submitted_success');
      expect(hoisted.serverSubmits).toBe(1);
      expect(TransactionBuilder.fromXDR(out.txXdrCurrent, Networks.TESTNET).signatures).toHaveLength(2);
    });
    it('kaputtes Signaturbyte: der Hinweis allein belegt nichts', () => {
      const tx = jobTx('100');
      tx.sign(Keypair.fromSecret(SIGNER_A.secret));
      // Letztes Byte der Signatur im XDR kippen; Hinweis (Signer A) bleibt gleich.
      const field = tx.signatures[0].signature;
      const bytes = typeof field === 'function' ? field() : (field?.value ?? field);
      bytes[bytes.length - 1] ^= 0xff;
      const broken = tx.toXDR();
      expect(TransactionBuilder.fromXDR(broken, Networks.TESTNET).signatures).toHaveLength(1);
      const out = serverMerge({ signedXdr: broken }, makeJob());
      expect(out.collectedSigners).toEqual([]);
      expect(hoisted.serverSubmits).toBe(0);
    });
    // Review SGF-14: Erfolg mit F-3-Ergebnis wie beide Server, fremde Quelle ohne Senden (ADR 0013).
    it('Erfolg traegt submittedResult mit Hash des Jobs und Ledger', () => {
      const out = serverMerge({ signedXdr: signedByA() }, storedB());
      expect(out.submittedResult).toEqual({ hash: H1(), ledger: 1 });
    });
    it('fremde op.source mit erreichter Schwelle: ready_to_submit, nicht gesendet', () => {
      const out = serverMerge({ signedXdr: foreignSignedByA() }, foreignJob({ collectedSigners: [], collectedWeight: 0, requiredWeight: 1 }));
      expect(out.status).toBe('ready_to_submit');
      expect(out.foreignOpSources).toEqual([OTHER_SOURCE]);
      expect(out.submittedResult).toBeUndefined();
      expect(hoisted.serverSubmits).toBe(0);
    });
    // Review SGG-13: gleiche Faelle wie foreignOpSourcesOf in beiden Servern (test/assets/foreign-op-sources.json,
    // Operationen und Tx-Quelle). Job-Konto ist A der Fixture, Signer A der Tests mit Schwelle 1. Fee-Bump-Faelle
    // laufen nur in den Server-Tests (Mock und Detail kennen keinen Fee-Bump-Job).
    describe('Basiskonten der Quellen wie beide Server (SGG-13)', async () => {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      const here = path.dirname(fileURLToPath(import.meta.url));
      const fixture = JSON.parse(fs.readFileSync(path.join(here, '..', '..', '..', '..', 'test', 'assets', 'foreign-op-sources.json'), 'utf8'));
      const addr = (name) => fixture.accounts[name];
      const sourceAccount = (name) => {
        const a = addr(name);
        return a.startsWith('M') ? new MuxedAccount(new Account(baseAccountOf(a), '100'), '7') : new Account(a, '100');
      };
      const cases = [...fixture.cases, ...fixture.txSourceCases].filter((c) => !c.feeBump);
      it('deckt eigene und fremde M-Adressen ab', () => {
        expect(cases.some((c) => c.ops.includes('A_M') && c.autoSubmit)).toBe(true);
        expect(cases.some((c) => c.ops.includes('B_M') && !c.autoSubmit)).toBe(true);
        expect(cases.some((c) => c.txSource === 'A_M' && c.autoSubmit)).toBe(true);
        expect(cases.some((c) => c.txSource === 'B_M' && !c.autoSubmit)).toBe(true);
      });
      for (const c of cases) {
        it(c.label, () => {
          const builder = new TransactionBuilder(sourceAccount(c.txSource || 'A'), { fee: '1000', networkPassphrase: Networks.TESTNET });
          for (const src of c.ops) {
            const opts = { destination: addr('C'), asset: Asset.native(), amount: '1' };
            if (src) opts.source = addr(src);
            builder.addOperation(Operation.payment(opts));
          }
          const tx = builder.setTimeout(86400).build();
          const stored = makeJob({ accountId: addr('A'), txXdr: tx.toXDR(), txHash: txHashHex(tx), signers: [{ publicKey: SIGNER_A.publicKey, weight: 1 }], requiredWeight: 1 });
          tx.sign(Keypair.fromSecret(SIGNER_A.secret));
          const out = serverMerge({ signedXdr: tx.toXDR() }, stored);
          expect(out.collectedWeight).toBe(1);
          if (c.autoSubmit) {
            expect(out.status).toBe('submitted_success');
            expect(out.foreignOpSources).toBeUndefined();
            expect(hoisted.serverSubmits).toBe(1);
          } else {
            expect(out.status).toBe('ready_to_submit');
            expect(out.foreignOpSources).toEqual(c.expected.map(addr));
            expect(hoisted.serverSubmits).toBe(0);
          }
        });
      }
    });
    it('fremder Key und doppelte Signatur zaehlen nicht zusaetzlich', () => {
      const tx = jobTx('100');
      tx.sign(Keypair.random());
      tx.sign(Keypair.fromSecret(SIGNER_A.secret));
      tx.sign(Keypair.fromSecret(SIGNER_A.secret));
      const out = serverMerge({ signedXdr: tx.toXDR() }, makeJob());
      expect(out.collectedSigners.map((s) => s.publicKey)).toEqual([SIGNER_A.publicKey]);
      expect(out.status).toBe('pending_signatures');
    });
  });

  // Review SGE-4: Der Klaerungsabruf nach tx_bad_seq ist an den Hash des Merge gebunden.
  it('SGE-4: Signieren, obsolete_seq ohne Beleg, Nachladen liefert anderen Hash mit Beleg: keine Neuanlage, Warnung bleibt', async () => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => {
      gets += 1;
      return gets === 1 ? storedB() : otherTxJob({ status: 'expired', ledgerCheckedAt: '2026-12-16T10:00:00.000Z' });
    });
    await sessionSign();
    await settle();
    expect(gets).toBe(2);
    expect(screen.getByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.getByTestId('job-ledger-check-pending')).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(REFRESH()).not.toBeNull();
    // Manuelles Nachladen mit demselben falschen Stand aendert nichts; danach H1 mit externem Treffer klaert.
    fireEvent.click(REFRESH());
    await settle();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    hoisted.getJobMock.mockImplementation(async () => sentJob({ submittedExternally: true }));
    fireEvent.click(REFRESH());
    expect(await screen.findByTestId('job-submitted-externally')).toBeInTheDocument();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  it('SGE-4: Import, obsolete_seq ohne Beleg, Nachladen liefert anderen Hash: keine Neuanlage', async () => {
    render(pageAs(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'expired', ledgerCheckedAt: '2026-12-16T10:00:00.000Z' }));
    await importAs(signedByA());
    await settle();
    expect(hoisted.getJobMock.mock.calls.length).toBe(2);
    expect(screen.getByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(REFRESH()).not.toBeNull();
  });

  it('SGE-4 Gegenprobe: Nachladen mit demselben Hash und Beleg: Neuanlage', async () => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => {
      gets += 1;
      return gets === 1 ? storedB() : signedJob([SIGNER_B, SIGNER_A], { status: 'obsolete_seq', submittedResult: badSeq, ledgerCheckedAt: '2026-12-16T10:00:00.000Z' });
    });
    await sessionSign();
    expect(await screen.findByText(/Lege den Auftrag bei Bedarf neu an/)).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.invalidResponse'))).toBeNull();
  });

  // Review SGE-5: Der Sendefehler des eigenen Versuchs weicht einem staerkeren Stand derselben Transaktion.
  it('SGE-5: tx_bad_seq, Nachladen findet den externen Erfolg: kein Sendefehler neben dem Treffer', async () => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? storedB() : sentJob({ submittedExternally: true }); });
    await sessionSign();
    expect(await screen.findByTestId('job-submitted-externally')).toBeInTheDocument();
    await settle();
    expect(screen.queryByTestId('job-attempt-error')).toBeNull();
    expect(screen.queryByText(/Beim Senden ist ein Fehler aufgetreten/)).toBeNull();
  });

  it('SGE-5 Gegenprobe: Nachladen ohne Klaerung: Sendefehler des Versuchs bleibt sichtbar', async () => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status: 'obsolete_seq', submittedResult: badSeq } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? storedB() : signedJob([SIGNER_B, SIGNER_A], { status: 'obsolete_seq', submittedResult: badSeq }); });
    await sessionSign();
    await settle();
    expect(gets).toBe(2);
    // Review SGF-6: sichtbar genau einmal, im Kasten des Jobs mit den F-3-Details (die eigene Zeile entfaellt dann).
    expect(screen.getAllByText(/Beim Senden ist ein Fehler aufgetreten/)).toHaveLength(1);
    expect(screen.getByTestId('job-submit-error')).toHaveTextContent('tx_bad_seq');
    expect(screen.queryByTestId('job-attempt-error')).toBeNull();
  });

  // Review SGF-6: derselbe Sendefehler nur einmal im ganzen Dialog; nach belegter Klaerung bei gleichem Status als
  // frueherer Versuch, F-3-Details bleiben.
  const tooLate = { error: 'tx_too_late', detail: { message: 'tx_too_late', extras: { result_codes: { transaction: 'tx_too_late' } } } };
  const CHECKED_AT = { Node: '2026-12-16T10:00:00.000Z', PHP: '2026-12-16T10:00:00+00:00' };
  it.each([
    ['tx_bad_seq', 'obsolete_seq', 'ohne Beleg', null, badSeq],
    ['tx_bad_seq', 'obsolete_seq', 'Node', 'Node', badSeq],
    ['tx_bad_seq', 'obsolete_seq', 'PHP', 'PHP', badSeq],
    ['tx_too_late', 'expired', 'ohne Beleg', null, tooLate],
    ['tx_too_late', 'expired', 'Node', 'Node', tooLate],
    ['tx_too_late', 'expired', 'PHP', 'PHP', tooLate],
  ])('SGF-6: %s (%s), Klaerung %s: Meldung genau einmal', async (code, status, _label, form, result) => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, storedB(), { submitted: { status, submittedResult: result } }));
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => {
      gets += 1;
      if (gets === 1) return storedB();
      return signedJob([SIGNER_B, SIGNER_A], { status, submittedResult: result, ...(form ? { ledgerCheckedAt: CHECKED_AT[form] } : {}) });
    });
    await sessionSign();
    await waitFor(() => expect(gets).toBe(2));
    await settle();
    const failed = screen.queryAllByText(/Beim Senden ist ein Fehler aufgetreten/).length;
    const earlier = screen.queryAllByText(/Früherer Sendeversuch/).length;
    expect(failed + earlier).toBe(1);
    expect(earlier).toBe(form ? 1 : 0);
    expect(screen.getByTestId('job-submit-error')).toHaveTextContent(code);
    expect(screen.queryByTestId('job-attempt-error')).toBeNull();
  });

  // Review SGE-7: Import und bestehende Meldungen gehoeren zum Konto des Klicks.
  it('SGE-7: Import von A, Wechsel zu B, spaeter 409 fuer A: kein Fehler bei B', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    const view = render(pageAs(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await importAs(signedByA());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    view.rerender(pageAs(SIGNER_B.publicKey));
    await settle();
    const getsAtSwitch = hoisted.getJobMock.mock.calls.length;
    await act(async () => { merge.reject(unclear()); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText(i18n.t('multisig:detail.access.submitUnclear'))).toBeNull();
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    expect(hoisted.getJobMock.mock.calls.length).toBe(getsAtSwitch);
  });

  it('SGE-7: Signieren von A abgeschlossen, Wechsel zu B: keine Erfolgsmeldung von A bei B', async () => {
    hoisted.mergeMock.mockImplementationOnce(async (req) => serverMerge(req, makeJob()));
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    const view = await sessionSign();
    const savedText = i18n.t('multisig:detail.signatures.signedLocalStatus', { status: i18n.t('multisig:list.status.pending_signatures') });
    expect(await screen.findByText(savedText)).toBeInTheDocument();
    hoisted.getJobMock.mockImplementation(() => new Promise(() => {}));
    view.rerender(pageAs(SIGNER_B.publicKey));
    await settle();
    expect(screen.queryByText(savedText)).toBeNull();
  });

  // Review SGE-8: Antwort im anderen Netz: offener Ausgang, bei Rueckkehr nachladen.
  it('SGE-8: Signieren, Netzwechsel waehrend des POST, Erfolg im fremden Netz, Rueckkehr: Nachladen zeigt gesendet', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    await sessionSign();
    await toNetwork('PUBLIC');
    const req = hoisted.mergeMock.mock.calls[0][0];
    await act(async () => { merge.release(serverMerge(req, storedB())); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(/Signatur gespeichert/)).toBeNull();
    const before = hoisted.getJobMock.mock.calls.length;
    hoisted.getJobMock.mockImplementation(async () => sentJob());
    await toNetwork('TESTNET');
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByTestId('job-outcome-open')).toBeNull());
    expect(screen.getAllByText(i18n.t('multisig:list.status.submitted_success')).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0);
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGE-8: Import, Netzwechsel waehrend des POST, 409 im fremden Netz, Rueckkehr: Nachladen', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    render(pageAs(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await importAs(signedByA());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    await toNetwork('PUBLIC');
    await act(async () => { merge.reject(unclear()); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.access.submitUnclear'))).toBeNull();
    const before = hoisted.getJobMock.mock.calls.length;
    await toNetwork('TESTNET');
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  // Review SGG-7: Der Merge weist das selbst geholte Token ab (403), die Antwort kommt aber erst im anderen Netz an. Das
  // Token wird sofort verworfen (kein Lesen mehr damit), die Anmeldung erscheint erst bei Rueckkehr ins Jobnetz, kein
  // Neuversuch. Beide Rollen (Signieren mit nur im Speicher gehaltenem Key, Import) und beide Tokenformen.
  const FETCHED_NODE = 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk';
  const FETCHED_PHP = '0b'.repeat(32);
  const openWithFetchedToken = async (fetched) => {
    hoisted.tokenMock.mockReset();
    hoisted.tokenMock.mockResolvedValue(fetched);
    hoisted.sessionSecretMock.mockResolvedValue('');
    render(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-1" accessToken="" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
  };
  const usesOf = (token) => hoisted.getJobMock.mock.calls.filter((c) => c[1] === token).length;
  it.each([
    ['Signieren', 'Node', FETCHED_NODE],
    ['Signieren', 'PHP', FETCHED_PHP],
    ['Import', 'Node', FETCHED_NODE],
    ['Import', 'PHP', FETCHED_PHP],
  ])('SGG-7: %s, geholtes Token (%s) im fremden Netz abgewiesen: verworfen, Anmeldung erst bei Rueckkehr', async (role, _form, fetched) => {
    await openWithFetchedToken(fetched);
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    if (role === 'Signieren') fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[0]);
    else await importAs(signedByA());
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe(fetched);
    await toNetwork('PUBLIC');
    await act(async () => { merge.reject(Object.assign(new Error('forbidden'), { status: 403 })); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('job-unlock')).toBeNull();
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    const usesAtReject = usesOf(fetched);
    await toNetwork('TESTNET');
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.getByText(i18n.t('multisig:detail.access.tokenRejected'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.notASigner'))).toBeNull();
    const refresh = REFRESH();
    if (refresh) fireEvent.click(refresh);
    await settle(40);
    expect(usesOf(fetched)).toBe(usesAtReject);
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(hoisted.tokenMock).toHaveBeenCalledTimes(1);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('SGG-7 Gegenprobe: 403 im fremden Netz mit Token aus der Prop: keine Anmeldung bei Rueckkehr', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    await sessionSign();
    await toNetwork('PUBLIC');
    await act(async () => { merge.reject(Object.assign(new Error('forbidden'), { status: 403 })); await new Promise((r) => setTimeout(r, 20)); });
    await toNetwork('TESTNET');
    await settle(40);
    expect(screen.queryByTestId('job-unlock')).toBeNull();
  });

  // Review SGF-4: Eine 200-Antwort im fremden Netz behaelt ihre Beweiskraft bis zur Rueckkehr. Ein absichtlich
  // veralteter GET (gleicher Hash, alter offener Stand) verdraengt sie nicht.
  const unclearSent = { status: 'submit_unclear', submittedResult: null };
  const offNetworkMerge = async (flow, response) => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    if (flow === 'sign') {
      await sessionSign();
    } else {
      render(pageAs(SIGNER_A.publicKey));
      await screen.findAllByRole('button', { name: 'Jetzt signieren' });
      await importAs(signedByA());
      await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    }
    await toNetwork('PUBLIC');
    const req = hoisted.mergeMock.mock.calls[0][0];
    await act(async () => { merge.release(response(req)); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    const before = hoisted.getJobMock.mock.calls.length;
    const mergesBefore = hoisted.mergeMock.mock.calls.length;
    const signsBefore = signSpy.mock.calls.length;
    return { before, mergesBefore, signsBefore };
  };
  const returnHome = async (before) => {
    await toNetwork('TESTNET');
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(before));
    await settle();
  };

  it.each(['sign', 'import'])('SGF-4 (%s): 200 Erfolg im fremden Netz, veralteter offener GET: Erfolg bleibt, nichts signierbar', async (flow) => {
    const c = await offNetworkMerge(flow, (req) => serverMerge(req, storedB()));
    hoisted.getJobMock.mockImplementation(async () => storedB());
    await returnHome(c.before);
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    expect(screen.getAllByText(i18n.t('multisig:list.status.submitted_success')).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0);
    expect(hoisted.mergeMock.mock.calls.length).toBe(c.mergesBefore);
    expect(signSpy.mock.calls.length).toBe(c.signsBefore);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it.each(['sign', 'import'])('SGF-4 (%s): 200 submit_unclear im fremden Netz, veralteter offener GET: Warnung bleibt, gesperrt', async (flow) => {
    const c = await offNetworkMerge(flow, (req) => serverMerge(req, storedB(), { submitted: unclearSent }));
    hoisted.getJobMock.mockImplementation(async () => storedB());
    await returnHome(c.before);
    // Angezeigt wird der staerkere Stand aus der Antwort: submit_unclear mit Warnkasten, Signieren und Import zu
    // (unklar gesendet klaert den offenen Ausgang wie bisher, clarifiesOpenOutcome). Vorher: offener Stand, signierbar.
    expect(screen.getByTestId('job-submit-unclear')).toBeInTheDocument();
    expect(screen.getAllByText(i18n.t('multisig:list.status.submit_unclear')).length).toBeGreaterThan(0);
    screen.queryAllByRole('button', { name: 'Jetzt signieren' }).forEach((b) => expect(b).toBeDisabled());
    expect(screen.queryByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') })).toBeNull();
    expect(hoisted.mergeMock.mock.calls.length).toBe(c.mergesBefore);
    expect(signSpy.mock.calls.length).toBe(c.signsBefore);
  });

  it.each(['sign', 'import'])('SGF-4 Gegenprobe (%s): 200 submit_unclear, passender gesendeter GET klaert', async (flow) => {
    const c = await offNetworkMerge(flow, (req) => serverMerge(req, storedB(), { submitted: unclearSent }));
    hoisted.getJobMock.mockImplementation(async () => sentJob());
    await returnHome(c.before);
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    expect(screen.getAllByText(i18n.t('multisig:list.status.submitted_success')).length).toBeGreaterThan(0);
  });

  it('SGF-4 Gegenprobe: 200 im fremden Netz, GET mit anderem Hash: Warnung, Ausgang bleibt offen', async () => {
    const c = await offNetworkMerge('sign', (req) => serverMerge(req, storedB()));
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'pending_signatures' }));
    await returnHome(c.before);
    expect(screen.getByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
  });

  // Review SGF-3: Der erste Detailabruf darf einen staerkeren Listenstand nicht verdraengen.
  const pageFromList = (entry) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken={TOKEN} currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} listJob={entry} />
    </I18nextProvider>
  );
  const CHECKED = { Node: '2026-12-16T10:00:00.000Z', PHP: '2026-12-16T10:00:00+00:00' };
  it.each(['Node', 'PHP'])('SGF-3 (%s): Liste Erfolg H1, erster GET anderer Hash H2 mit Beleg: Warnung, keine Neuanlage', async (form) => {
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'obsolete_seq', ledgerCheckedAt: CHECKED[form] }));
    render(pageFromList({ id: 'job-1', status: 'submitted_success', txHash: H1() }));
    expect(await screen.findByText(i18n.t('multisig:detail.listMismatch'))).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0);
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    // Neu laden mit stimmigem Stand: uebernommen, Warnung weg.
    hoisted.getJobMock.mockImplementation(async () => sentJob());
    fireEvent.click(REFRESH());
    await waitFor(() => expect(screen.queryByText(i18n.t('multisig:detail.listMismatch'))).toBeNull());
    expect(screen.getAllByText(i18n.t('multisig:list.status.submitted_success')).length).toBeGreaterThan(0);
  });

  it.each(['Node', 'PHP'])('SGF-3 (%s): Liste Erfolg H1, erster GET H1 mit schwaecherem Endstand: Warnung, keine Neuanlage', async (form) => {
    hoisted.getJobMock.mockImplementation(async () => signedJob([SIGNER_B], { status: 'obsolete_seq', ledgerCheckedAt: CHECKED[form] }));
    render(pageFromList({ id: 'job-1', status: 'submitted_success', txHash: H1() }));
    expect(await screen.findByText(i18n.t('multisig:detail.listMismatch'))).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
  });

  it('SGF-3: Liste offen H1, erster GET H2 offen: Warnung, nichts signierbar', async () => {
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'pending_signatures' }));
    render(pageFromList({ id: 'job-1', status: 'pending_signatures', txHash: H1() }));
    expect(await screen.findByText(i18n.t('multisig:detail.listMismatch'))).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0);
  });

  it.each([
    ['gleicher frisch geklaerter Endstand', { id: 'job-1', status: 'obsolete_seq', txHash: null, ledgerCheckedAt: CHECKED.Node },
      () => signedJob([SIGNER_B], { status: 'obsolete_seq', ledgerCheckedAt: CHECKED.Node }), /Lege den Auftrag bei Bedarf neu an/],
    ['Liste offen, GET staerker', { id: 'job-1', status: 'pending_signatures', txHash: null },
      () => sentJob(), null],
    ['Direktlink ohne Listenstand', null, () => otherTxJob({ status: 'pending_signatures' }), null],
  ])('SGF-3 Gegenprobe: %s: uebernommen, keine Warnung', async (_n, entry, get, text) => {
    const e = entry ? { ...entry, txHash: H1() } : null;
    hoisted.getJobMock.mockImplementation(async () => get());
    render(pageFromList(e));
    if (text) expect(await screen.findByText(text)).toBeInTheDocument();
    else await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    await settle();
    expect(screen.queryByText(i18n.t('multisig:detail.listMismatch'))).toBeNull();
  });

  // Review SGG-4: Widerspruch zum Listenstand bleibt bis zu einem passenden Abruf stehen (auch waehrend eines weiteren
  // Abrufs), der Listenstand ist als solcher gekennzeichnet (Badge fuer jeden Status), und es gibt keinen Rat zur
  // Neuanlage, auch wenn die Liste einen Beleg hat. Beide Richtungen, beide Zeitformen.
  const LIST_HINT = () => i18n.t('multisig:detail.listStateHint');
  it.each(['Node', 'PHP'])('SGG-4 (%s): Liste abgelaufen mit Beleg H1, GET Erfolg H2: Warnung bleibt, Listenstand gekennzeichnet, keine Neuanlage', async (form) => {
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'submitted_success', submittedResult: { hash: 'x', ledger: 1 } }));
    render(pageFromList({ id: 'job-1', status: 'expired', txHash: H1(), ledgerCheckedAt: CHECKED[form], createdAt: '2026-12-15T10:00:00.000Z' }));
    expect(await screen.findByTestId('job-list-mismatch')).toHaveTextContent(i18n.t('multisig:detail.listMismatch'));
    expect(screen.getByTestId('job-list-state')).toHaveTextContent(LIST_HINT());
    expect(screen.getAllByText(i18n.t('multisig:list.status.expired')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(screen.getByTestId('job-ledger-check-pending')).toHaveTextContent(i18n.t('multisig:detail.dead.expiredUnclarified'));
    // Ein weiterer Abruf (haengt): die Warnung bleibt stehen, der Rat zur Neuanlage kommt nicht.
    hoisted.getJobMock.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(REFRESH());
    await settle();
    expect(screen.getByTestId('job-list-mismatch')).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
  });

  it.each(['Node', 'PHP'])('SGG-4 (%s): Liste Erfolg H1, GET H1 schwaecher: Listenstand Gesendet sichtbar und gekennzeichnet', async (form) => {
    hoisted.getJobMock.mockImplementation(async () => signedJob([SIGNER_B], { status: 'expired', ledgerCheckedAt: CHECKED[form] }));
    render(pageFromList({ id: 'job-1', status: 'submitted_success', txHash: H1() }));
    expect(await screen.findByTestId('job-list-mismatch')).toBeInTheDocument();
    expect(screen.getAllByText(i18n.t('multisig:list.status.submitted_success')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('job-list-state')).toHaveTextContent(LIST_HINT());
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0);
  });

  it('SGG-4 Gegenprobe: passender Abruf: kein Listenhinweis, keine Warnung', async () => {
    hoisted.getJobMock.mockImplementation(async () => sentJob());
    render(pageFromList({ id: 'job-1', status: 'submitted_success', txHash: H1() }));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    await settle();
    expect(screen.queryByTestId('job-list-mismatch')).toBeNull();
    expect(screen.queryByTestId('job-list-state')).toBeNull();
  });

  // Review SGG-5: resolvedAt aus der Liste belegt den Rang 2.5 (geklaert); ein spaeterer GET mit submit_unclear ist
  // schwaecher und verdraengt ihn nicht. Gegenprobe ohne oder mit unbrauchbarem resolvedAt: Rang 1, uebernommen.
  it.each([
    ['Node', CHECKED.Node, true],
    ['PHP', CHECKED.PHP, true],
    ['ohne', undefined, false],
    ['unbrauchbar', 'gestern', false],
  ])('SGG-5: Liste abgelaufen mit resolvedAt %s, GET submit_unclear gleicher Hash', async (_n, resolvedAt, mismatch) => {
    hoisted.getJobMock.mockImplementation(async () => signedJob([SIGNER_B], { status: 'submit_unclear' }));
    const entry = { id: 'job-1', status: 'expired', txHash: H1(), ledgerCheckedAt: CHECKED.Node, createdAt: '2026-12-15T10:00:00.000Z' };
    if (resolvedAt !== undefined) entry.resolvedAt = resolvedAt;
    render(pageFromList(entry));
    await waitFor(() => expect(hoisted.getJobMock).toHaveBeenCalled());
    await settle();
    expect(!!screen.queryByTestId('job-list-mismatch')).toBe(mismatch);
  });

  // Review SGG-6: Der erste angenommene Hash bindet alle weiteren Abrufe dieses Kontexts, auch ohne Merge. Ein anderer
  // Hash ersetzt nichts und raet nicht zur Neuanlage; ein echter Jobwechsel laedt normal.
  it.each(['Node', 'PHP'])('SGG-6 (%s): erster GET H1 offen, Neu laden H2 abgelaufen mit Beleg: nichts ersetzt, keine Neuanlage', async (form) => {
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    render(pageFromList({ id: 'job-1', status: 'pending_signatures', txHash: H1() }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.getJobMock.mockImplementation(async () => otherTxJob({ status: 'expired', ledgerCheckedAt: CHECKED[form], createdAt: '2026-12-15T10:00:00.000Z' }));
    fireEvent.click(REFRESH());
    expect(await screen.findByText(i18n.t('multisig:detail.invalidResponse'))).toBeInTheDocument();
    expect(screen.queryByText(/Lege den Auftrag bei Bedarf neu an/)).toBeNull();
    expect(screen.queryByTestId('job-dead')).toBeNull();
    // Review SGH-8: H1 bleibt angezeigt, ist aber nicht mehr signierbar.
    const buttons = screen.getAllByRole('button', { name: 'Jetzt signieren' });
    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach((b) => expect(b).toBeDisabled());
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGG-6 Gegenprobe: Jobwechsel laedt einen anderen Hash normal', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    const view = render(pageAs(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.getJobMock.mockImplementation(async (id) => otherTxJob({ id, status: 'expired', ledgerCheckedAt: CHECKED.Node, createdAt: '2026-12-15T10:00:00.000Z' }));
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <MultisigJobDetail jobId="job-2" accessToken={TOKEN} currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} />
      </I18nextProvider>
    );
    expect(await screen.findByText(/Lege den Auftrag bei Bedarf neu an/)).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.invalidResponse'))).toBeNull();
  });

  // Review SGG-8: Die Meldung eines frueheren Imports verschwindet mit dem naechsten Versuch; nie Fehler und alter
  // Erfolg gleichzeitig.
  it.each([
    ['fremdes XDR (400)', () => Promise.reject(Object.assign(new Error('mismatched_hash'), { status: 400 })), i18n.t('multisig:errors.mismatchedHash')],
    ['Zugriff abgelehnt (403, Prop-Token)', () => Promise.reject(Object.assign(new Error('forbidden'), { status: 403 })), i18n.t('multisig:detail.notASigner')],
  ])('SGG-8: Import mit Erfolg, danach %s: nur der Fehler', async (_n, second, errorText) => {
    // Unsignierter Job, Schwelle 2: die Signatur von A wird uebernommen, gesendet wird nicht, weiterer Import moeglich.
    hoisted.getJobMock.mockImplementation(async () => makeJob());
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req, makeJob()));
    render(pageAs(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    await importAs(signedByA());
    const okText = await screen.findByText(/^Neu übernommen: Signatur von GATHPDLD/);
    expect(okText).toHaveTextContent(i18n.t('multisig:list.status.pending_signatures'));
    hoisted.mergeMock.mockImplementationOnce(second);
    await importAs(signedByA());
    expect(await screen.findByText(errorText)).toBeInTheDocument();
    expect(screen.queryByText(okText.textContent)).toBeNull();
  });

  it('SGE-8 Gegenprobe: eindeutige Ablehnung (400) im fremden Netz: kein offener Ausgang, kein Nachladen', async () => {
    const merge = hold();
    hoisted.mergeMock.mockImplementationOnce(() => merge.promise);
    await sessionSign();
    await toNetwork('PUBLIC');
    await act(async () => { merge.reject(Object.assign(new Error('mismatched_hash'), { status: 400 })); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('job-outcome-open')).toBeNull();
    const before = hoisted.getJobMock.mock.calls.length;
    await toNetwork('TESTNET');
    await settle();
    expect(hoisted.getJobMock.mock.calls.length).toBe(before);
  });

  // Review SGE-9: Ein inzwischen geladener Endstatus stoppt den laufenden Signierablauf vor dem Signieren.
  it.each([
    ['submitted_success', () => sentJob()],
    ['submit_unclear', () => signedJob([SIGNER_B], { status: 'submit_unclear' })],
  ])('SGE-9: Key-Lesen wartet, Neu laden liefert %s: keine Signatur, kein Merge', async (_n, endJob) => {
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementation(() => secret.promise);
    render(pageAs(SIGNER_A.publicKey));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    hoisted.getJobMock.mockImplementation(async () => endJob());
    fireEvent.click(REFRESH());
    await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Jetzt signieren' })).toHaveLength(0));
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 20)); });
    expect(signSpy).not.toHaveBeenCalled();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
  });

  it('SGE-9 Gegenprobe: Neu laden liefert denselben offenen Job: genau eine Signatur und ein Merge', async () => {
    const secret = hold();
    hoisted.sessionSecretMock.mockImplementation(() => secret.promise);
    render(pageAs(SIGNER_A.publicKey));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
    await waitFor(() => expect(hoisted.sessionSecretMock).toHaveBeenCalled());
    fireEvent.click(REFRESH());
    await settle();
    await act(async () => { secret.release(SIGNER_A.secret); await new Promise((r) => setTimeout(r, 20)); });
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(signSpy).toHaveBeenCalledTimes(1);
  });

  // Review SGE-20: Bei offenem Ausgang keine Aufforderung zum externen Senden.
  const FOREIGN_CONFIRM = /fremden Quellkonten geprüft/;

  // Review SGG-14: reiner UI-Test. Der Merge-Aufruf endet mit 409 (submit_unclear), der Server-Mock laeuft hier nicht;
  // der Folge-GET liefert den Stand, den der Mock aus dem echten signierten XDR von A bildet (Schwelle 1 erreicht,
  // fremde Quelle, ready_to_submit). Dass ein Job mit fremder op.source nie gesendet wird, belegen der Mock-Test
  // 'fremde op.source mit erreichter Schwelle' sowie test/multisigForeignOpSource.test.js und .php (Merge erreicht das
  // Gewicht, fremde op.source), nicht dieser Test.
  it('SGE-20 (UI): Import 409, nachgeladener Stand ready_to_submit mit fremder Quelle: kein Exporthinweis', async () => {
    const job1 = foreignJob({ requiredWeight: 1, collectedSigners: [], collectedWeight: 0 });
    hoisted.getJobMock.mockImplementation(async () => job1);
    hoisted.mergeMock.mockImplementationOnce(async () => { throw unclear(); });
    render(pageAs(SIGNER_A.publicKey));
    fireEvent.click(await screen.findByRole('checkbox', { name: FOREIGN_CONFIRM }));
    const reloaded = serverMerge({ signedXdr: FOREIGN_SIGNED_A }, job1);
    expect(reloaded.status).toBe('ready_to_submit');
    expect(reloaded.foreignOpSources).toEqual([OTHER_SOURCE]);
    expect(reloaded.collectedSigners.map((x) => x.publicKey)).toEqual([SIGNER_A.publicKey]);
    hoisted.getJobMock.mockImplementation(async () => reloaded);
    // Review SGF-14: ueber eine Sekundengrenze hinweg (feste Transaktion, der Hash bleibt) und mit dem echten signierten
    // XDR von A statt eines Platzhalters.
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    await importAs(FOREIGN_SIGNED_A);
    await waitFor(() => expect(hoisted.getJobMock.mock.calls.length).toBeGreaterThan(1));
    await settle();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(hoisted.mergeMock.mock.calls[0][0].signedXdr).toBe(FOREIGN_SIGNED_A);
    // Nachgeladener Stand angenommen (gleicher Hash): ready_to_submit, Gewicht 1 von 1 und offener Ausgang gleichzeitig.
    expect(screen.queryByText(i18n.t('multisig:detail.invalidResponse'))).toBeNull();
    expect(screen.getAllByText(i18n.t('multisig:list.status.ready_to_submit')).length).toBeGreaterThan(0);
    expect(screen.getByText(i18n.t('multisig:detail.signatures.progress', { collected: 1, required: 1 }))).toBeInTheDocument();
    expect(screen.getByTestId('job-outcome-open')).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.foreignSources.exportHint'))).toBeNull();
  });

  // Review SGF-9: Bei ausstehender oder unvollstaendiger Pruefung keine Aufforderung zum externen Senden; Fakten und XDR
  // bleiben.
  it.each(['ledgerCheckPending', 'liveCheckIncomplete'])('SGF-9: ready_to_submit mit fremder Quelle und %s: kein Exporthinweis', async (flag) => {
    hoisted.getJobMock.mockImplementation(async () => foreignJob({ status: 'ready_to_submit', collectedWeight: 2, [flag]: true }));
    render(pageAs(SIGNER_A.publicKey));
    expect(await screen.findByText(i18n.t('multisig:detail.xdr.title'))).toBeInTheDocument();
    await settle();
    expect(screen.queryByTestId('job-foreign-not-auto-submitted')).toBeNull();
    expect(screen.queryByText(i18n.t('multisig:detail.foreignSources.exportHint'))).toBeNull();
    expect(screen.getAllByText(new RegExp(OTHER_SOURCE.slice(0, 8))).length).toBeGreaterThan(0);
  });

  it('SGE-20 Gegenprobe: ohne offenen Ausgang zeigt ready_to_submit mit fremder Quelle den Exporthinweis', async () => {
    hoisted.getJobMock.mockImplementation(async () => foreignJob({ status: 'ready_to_submit', collectedWeight: 2 }));
    render(pageAs(SIGNER_A.publicKey));
    expect(await screen.findByText(i18n.t('multisig:detail.foreignSources.exportHint'))).toBeInTheDocument();
  });
});

// Review SGE (K3): Import, Zugang, Ablehnen, Anzeige und Wirkungszaehler im Job-Detail.
describe('SGE Gruppe K3: Import, Zugang und Ablehnen im Job-Detail', () => {
  let signSpy;
  let setItemSpy;
  const storedB = () => signedJob([SIGNER_B]);
  beforeEach(() => {
    signSpy = vi.spyOn(Keypair.prototype, 'sign');
    setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    sessionStorage.clear();
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => storedB());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req, storedB()));
    hoisted.challengeMock.mockResolvedValue({ challenge: 'AAAA' });
    hoisted.tokenMock.mockResolvedValue('tok-unlock_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    hoisted.declineMock.mockReset();
  });
  afterEach(() => {
    signSpy.mockRestore();
    setItemSpy.mockRestore();
    sessionStorage.clear();
  });
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const page = (props = {}) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" currentPublicKey={SIGNER_A.publicKey} onBack={() => {}} {...props} />
    </I18nextProvider>
  );
  const importAs = (value) => {
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
  };
  const statusLabel = (st) => i18n.t(`multisig:list.status.${st}`);
  const mapWrites = () => setItemSpy.mock.calls.filter(([key]) => String(key).startsWith('stm.session.secrets.')).length;
  const realRemember = async () => {
    const actual = await vi.importActual('../../utils/sessionSecrets.js');
    hoisted.rememberMock.mockImplementation((...args) => actual.rememberAfterSuccess(...args));
  };
  const lock = async () => {
    hoisted.sessionSecretMock.mockResolvedValue('');
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
  };
  const openWithKey = async ({ remember = true } = {}) => {
    await screen.findByTestId('job-unlock');
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    if (!remember) fireEvent.click(within(screen.getByTestId('job-unlock')).getByRole('checkbox', { name: /In dieser Session merken/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
  };

  // Review SGE-10: Import meldet Erfolg nur mit neu uebernommener Signatur. Folge 0 -> 1 -> 1 wie beide Server.
  // Review SGF-7: Erfolg nennt die Kurzform der vom Server unter dem Lock neu uebernommenen Signer (newSigners).
  const shortKey = (k) => `${k.slice(0, 8)}…${k.slice(-8)}`;
  const withSigners = (st, keys) => i18n.t('multisig:detail.signedXdr.success.bodyWithSigners', { status: statusLabel(st), signers: keys.map(shortKey).join(', ') });
  it('SGE-10: Import der Signatur von A: hinzugekommen, Erfolgsmeldung', async () => {
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByText(withSigners('submitted_success', [SIGNER_A.publicKey]))).toBeInTheDocument();
  });

  // Review SGF-7: Die Ansicht kennt B noch nicht, B hat inzwischen selbst signiert. Der Import eines XDR mit fremdem Key
  // bringt nichts Neues; der Server meldet newSigners []. Vorher galt B als Ergebnis des Imports (Vergleich der Ansichten).
  it('SGF-7: zwischenzeitliche Signatur von B wird dem Import nicht zugerechnet', async () => {
    let gets = 0;
    hoisted.getJobMock.mockImplementation(async () => { gets += 1; return gets === 1 ? makeJob() : storedB(); });
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const tx = jobTx('100');
    tx.sign(Keypair.random());
    importAs(tx.toXDR());
    expect(await screen.findByText(i18n.t('multisig:detail.signedXdr.noNewSignature', { status: statusLabel('pending_signatures') }))).toBeInTheDocument();
    expect(screen.queryByText(withSigners('pending_signatures', [SIGNER_B.publicKey]))).toBeNull();
    expect(screen.queryByText(/erfolgreich mit diesem Multisig-Job gemergt|Neu übernommen/)).toBeNull();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
    expect(hoisted.serverSubmits).toBe(0);
  });

  // Review SGF-7: Fehlt newSigners (alter Server) oder ist es nicht stimmig, meldet das Detail neutral, auch wenn die
  // Ansicht A vorher nicht kannte und A jetzt in collectedSigners steht.
  it.each([
    ['fehlt', () => undefined],
    ['kein Array', () => SIGNER_A.publicKey],
    ['Doppelte', () => [SIGNER_A.publicKey, SIGNER_A.publicKey]],
    ['kein gueltiger Key', () => ['GA'.padEnd(56, 'A')]],
    ['Key nicht in collectedSigners', () => [SIGNER_B.publicKey]],
    ['nur ein Alias-Objekt', () => [{ publicKey: SIGNER_A.publicKey }]],
  ])('SGF-7: newSigners %s: neutral, keine Erfolgs- oder Negativaussage', async (_n, value) => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ requiredWeight: 3 }));
    hoisted.mergeMock.mockImplementation(async (req) => {
      const { newSigners: _drop, ...res } = serverMerge(req, makeJob({ requiredWeight: 3 }));
      const v = value();
      return v === undefined ? res : { ...res, newSigners: v };
    });
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByText(i18n.t('multisig:detail.signedXdr.importNeutral', { status: statusLabel('pending_signatures') }))).toBeInTheDocument();
    expect(screen.queryByText(/Neu übernommen|Keine neue Signatur übernommen/)).toBeNull();
  });

  it('SGF-7 Gegenprobe: gueltige leere Liste ergibt die Negativaussage, gueltiger Key den Erfolg', async () => {
    hoisted.getJobMock.mockImplementation(async () => makeJob({ requiredWeight: 3 }));
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req, makeJob({ requiredWeight: 3 })));
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByText(withSigners('pending_signatures', [SIGNER_A.publicKey]))).toBeInTheDocument();
  });

  it.each([
    ['fremder Key', () => { const tx = jobTx('100'); tx.sign(Keypair.random()); return tx.toXDR(); }],
    ['schon vorhandene Signatur von B', () => signedXdrOf([SIGNER_B])],
  ])('SGE-10: Import mit %s: keine Erfolgsmeldung, neutraler Stand', async (_n, xdrOf) => {
    const value = xdrOf();
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    importAs(value);
    expect(await screen.findByText(i18n.t('multisig:detail.signedXdr.noNewSignature', { status: statusLabel('pending_signatures') }))).toBeInTheDocument();
    expect(screen.queryByText(/erfolgreich mit diesem Multisig-Job gemergt/)).toBeNull();
    expect(hoisted.serverSubmits).toBe(0);
  });

  // Review SGE-11: Import nach Sperre ohne gemerkten Key: Anmeldung statt Empfehlung zum Merken, kein Merge.
  it('SGE-11: per Challenge geoeffnet, Sperre, Import: Anmeldung sichtbar, kein Merge; erst neuer Klick merged', async () => {
    render(page());
    await openWithKey({ remember: false });
    await lock();
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.queryByText(/Secret merken/)).toBeNull();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Secret Key'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job öffnen und prüfen' }));
    await waitFor(() => expect(screen.queryByTestId('job-unlock')).toBeNull());
    await settle();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
  });

  it('SGE-11: Import mit 403 fuer das geholte Token: Token verworfen, Anmeldung mit Hinweis statt Kein Signer', async () => {
    render(page());
    await openWithKey({ remember: false });
    hoisted.mergeMock.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    expect(screen.getByText(i18n.t('multisig:detail.access.tokenRejected'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('multisig:detail.notASigner'))).toBeNull();
    expect(hoisted.mergeMock).toHaveBeenCalledTimes(1);
  });

  it('SGE-11 Gegenprobe: 403 bei Token aus der Prop: weiterhin Kein Signer', async () => {
    render(page({ accessToken: TOKEN }));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    hoisted.mergeMock.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { status: 403 }));
    importAs(signedXdrOf([SIGNER_A]));
    expect(await screen.findByText(i18n.t('multisig:detail.notASigner'))).toBeInTheDocument();
    expect(screen.queryByTestId('job-unlock')).toBeNull();
  });

  // Review SGE-12: Sperre bei offenem Ablehnungsdialog: Feld fuer den Key, keine Challenge, kein POST bis zur Eingabe.
  it('SGE-12: gemerkter Key, Ablehnen offen, Sperre: Key-Feld statt Ungueltiger Secret Key, danach genau eine Ablehnung', async () => {
    hoisted.sessionSecretMock.mockResolvedValue(SIGNER_A.secret);
    hoisted.declineMock.mockResolvedValue({ ok: true, status: 'pending_signatures', declinedSigners: [{ publicKey: SIGNER_A.publicKey }] });
    render(page({ accessToken: TOKEN }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ablehnen' }));
    await screen.findByTestId('job-decline');
    expect(screen.queryByLabelText('Secret Key zum Ablehnen')).toBeNull();
    await lock();
    fireEvent.change(screen.getByLabelText('Grund der Ablehnung (Pflicht)'), { target: { value: 'Betrag stimmt nicht' } });
    expect(await screen.findByLabelText('Secret Key zum Ablehnen')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Job ablehnen' })).toBeDisabled();
    expect(screen.queryByText(/Ungültiger Secret Key/)).toBeNull();
    expect(hoisted.challengePurposes).toEqual([]);
    expect(hoisted.declineMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Secret Key zum Ablehnen'), { target: { value: SIGNER_A.secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Job ablehnen' }));
    await waitFor(() => expect(hoisted.declineMock).toHaveBeenCalledTimes(1));
    expect(hoisted.challengePurposes).toEqual(['decline']);
  });

  // Review SGE-13: offener Job mit ausstehender Pruefung: Sequence weder gruen gueltig noch verbraucht.
  it.each([['ledgerCheckPending', { ledgerCheckPending: true }], ['liveCheckIncomplete', { liveCheckIncomplete: true }]])(
    'SGE-13: offener Job mit %s: Sequenz-Status noch nicht geklaert',
    async (_n, extra) => {
      hoisted.getJobMock.mockImplementation(async () => ({ ...storedB(), ...extra }));
      render(page({ accessToken: TOKEN }));
      expect(await screen.findByTestId('job-sequence-status')).toHaveTextContent(i18n.t('multisig:detail.sequenceStatus.unclear'));
      expect(screen.getByTestId('job-sequence-status')).not.toHaveTextContent(i18n.t('multisig:detail.sequenceStatus.valid'));
    },
  );

  it('SGE-13 Gegenprobe: offener Job ohne Pruefflag: aktuell gueltig', async () => {
    render(page({ accessToken: TOKEN }));
    expect(await screen.findByTestId('job-sequence-status')).toHaveTextContent(i18n.t('multisig:detail.sequenceStatus.valid'));
  });

  // Review SGE-19: Alias statt publicKey belegt keine Uebernahme: keine Erfolgsmeldung, kein Merken.
  it.each([['key', (pk) => ({ key: pk, weight: 1 })], ['public_key', (pk) => ({ public_key: pk, weight: 1 })]])(
    'SGE-19: Antwort mit Alias %s fuer den eigenen Key: nicht angenommen, nichts gemerkt',
    async (_n, entry) => {
      await realRemember();
      hoisted.mergeMock.mockImplementationOnce(async () => makeJob({ collectedSigners: [entry(SIGNER_A.publicKey)] }));
      hoisted.getJobMock.mockImplementation(async () => makeJob());
      render(page({ accessToken: TOKEN }));
      fireEvent.click((await screen.findAllByRole('button', { name: 'Jetzt signieren' }))[0]);
      await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
      fireEvent.change(document.querySelector('input[type="password"]'), { target: { value: SIGNER_A.secret } });
      fireEvent.click(screen.getAllByRole('button', { name: 'Jetzt signieren' })[1]);
      await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
      expect(await screen.findByText(i18n.t('multisig:confirm.result.job.signatureNotAccepted'))).toBeInTheDocument();
      expect(screen.queryByText(/Signatur gespeichert/)).toBeNull();
      await settle();
      expect(mapWrites()).toBe(0);
    },
  );

  // Review SGE-16, SGF-13: Die Wirkungstests je Rolle (Challenge-Signaturen, Transaktionssignaturen, POSTs, Schreib-
  // vorgaenge, Abbruch waehrend der Challenge) stehen mit echtem Challenge-Helfer in MultisigJobDetail.effects.test.jsx.
});

// Review SGF-2: Das Prop-Token (Navigation aus Zum Job) gilt nur in Sperr-Epoche und Konto, in denen es ankam.
describe('SGF Gruppe M1: Navigationstoken nach Sperre und Kontowechsel', () => {
  const TOKEN = 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const storedB = () => signedJob([SIGNER_B]);
  beforeEach(() => {
    hoisted.getJobMock.mockReset();
    hoisted.getJobMock.mockImplementation(async () => storedB());
    hoisted.mergeMock.mockReset();
    hoisted.mergeMock.mockImplementation(async (req) => serverMerge(req, storedB()));
    hoisted.sessionSecretMock.mockResolvedValue('');
  });
  const settle = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const page = (pk) => (
    <I18nextProvider i18n={i18n}>
      <MultisigJobDetail jobId="job-1" accessToken={TOKEN} currentPublicKey={pk} onBack={() => {}} />
    </I18nextProvider>
  );
  const importA = () => {
    fireEvent.change(screen.getByPlaceholderText(i18n.t('multisig:detail.signedXdr.label')), { target: { value: signedXdrOf([SIGNER_A]) } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:detail.signedXdr.submit') }));
  };
  const usedTokenAfter = (from) => hoisted.getJobMock.mock.calls.slice(from).some(([, tok]) => tok === TOKEN)
    || hoisted.mergeMock.mock.calls.some(([req]) => req?.accessToken === TOKEN);

  it('SGF-2: nach der Sperre kein Import und kein Neu laden mit dem alten Token, Anmeldung sichtbar', async () => {
    render(page(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    expect(hoisted.getJobMock).toHaveBeenCalledWith('job-1', TOKEN);
    const gets = hoisted.getJobMock.mock.calls.length;
    const { clearAllSessionSecrets } = await import('../../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    importA();
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common:refresh') }));
    await settle();
    expect(hoisted.mergeMock).not.toHaveBeenCalled();
    expect(usedTokenAfter(gets)).toBe(false);
    expect(hoisted.challengePurposes).toEqual([]);
  });

  it('SGF-2 Gegenprobe: ohne Sperre importiert der Signer mit dem Prop-Token', async () => {
    render(page(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    importA();
    await waitFor(() => expect(hoisted.mergeMock).toHaveBeenCalledTimes(1));
    expect(hoisted.mergeMock.mock.calls[0][0].accessToken).toBe(TOKEN);
  });

  it('SGF-2: anderes Konto bei gleicher Prop: kein Abruf mit dem Token des ersten Kontos', async () => {
    const view = render(page(SIGNER_A.publicKey));
    await screen.findAllByRole('button', { name: 'Jetzt signieren' });
    const gets = hoisted.getJobMock.mock.calls.length;
    view.rerender(page(SIGNER_B.publicKey));
    expect(await screen.findByTestId('job-unlock')).toBeInTheDocument();
    await settle();
    expect(usedTokenAfter(gets)).toBe(false);
  });
});
