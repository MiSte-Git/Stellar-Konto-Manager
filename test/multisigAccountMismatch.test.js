// K1: Die Quelle eines Multisig-Jobs muss der Transaktion entsprechen.
// Laeuft als echter HTTP-Test gegen server.js in einem eigenen Prozess mit
// eigenem Datenordner (Pendant: test/multisigAccountMismatch.test.php).
// Alle Konten sind zufaellig. Horizon per test/helpers/horizonAccountsMock.js mit Eintrag "*": jedes
// Konto existiert mit sich selbst als Signer (Gewicht 1, Schwelle 2, es wird also nie gesendet). Seit
// F-8 legt das Anlegen ohne Signer-Daten keinen Job mehr an.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, MuxedAccount, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { txSourceBaseAccount } = require('../services/txSignatures.js');

const PORT = 3917;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const NOT_SIGNED_BY_ANYONE = Keypair.random();

function paymentTx(sourceAccount) {
  return new TransactionBuilder(sourceAccount, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: NOT_SIGNED_BY_ANYONE.publicKey(), asset: Asset.native(), amount: '9000' }))
    .setTimeout(3600)
    .build();
}

const attackerAccount = Keypair.random().publicKey();
const victim = Keypair.random();
const victimTx = paymentTx(new Account(victim.publicKey(), '100'));

// Altjob von vor dem Fix: gespeichertes accountId weicht von der Tx-Quelle ab.
const legacyJob = {
  id: 'legacy-mismatch',
  accessToken: 'legacy-token',
  network: 'testnet',
  accountId: attackerAccount,
  txHash: Buffer.from(victimTx.hash()).toString('hex'),
  txXdrOriginal: victimTx.toXDR(),
  txXdrCurrent: victimTx.toXDR(),
  status: 'pending_signatures',
  createdAt: new Date().toISOString(),
  maxTimeUnix: Math.floor(Date.now() / 1000) + 3600,
  signers: [{ publicKey: victim.publicKey(), weight: 1 }],
  requiredWeight: 1,
  collectedSigners: [],
  collectedWeight: 0,
};

// Fee-Bump-Altjob (in PHP vor der Sperre angelegt): txHash ist der Hash der Fee-Bump-Huelle.
const fbOwner = Keypair.random();
const fbInner = paymentTx(new Account(fbOwner.publicKey(), '100'));
fbInner.sign(fbOwner);
const fbLegacyTx = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '2000', fbInner, Networks.TESTNET);
const legacyFeeBumpJob = {
  ...legacyJob,
  id: 'legacy-feebump',
  accessToken: 'fb-token',
  accountId: fbOwner.publicKey(),
  txHash: Buffer.from(fbLegacyTx.hash()).toString('hex'),
  txXdrOriginal: fbLegacyTx.toXDR(),
  txXdrCurrent: fbLegacyTx.toXDR(),
};

let server;
let dataDir;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-k1-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [legacyJob, legacyFeeBumpJob] }));
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(accountsPath, JSON.stringify({ '*': { thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, sequence: '100' } }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath, SKM_TEST_NO_JOB_CREATE_LIMIT: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      await fetch(`${BASE}?accountId=${attackerAccount}`);
      return;
    } catch {
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const createJob = (accountId, tx) => post(BASE, { network: 'testnet', accountId, txXdr: tx.toXDR() });

test('txSourceBaseAccount: G-Adresse, M-Adresse und ungueltige Quelle', () => {
  const base = Keypair.random().publicKey();
  assert.equal(txSourceBaseAccount(paymentTx(new Account(base, '1'))), base);
  assert.equal(txSourceBaseAccount(paymentTx(new MuxedAccount(new Account(base, '1'), '7'))), base);
  assert.equal(txSourceBaseAccount({ source: 'kaputt' }), null);
  assert.equal(txSourceBaseAccount(null), null);
});

test('Create: abweichende Quelle wird mit account_mismatch abgelehnt (Szenario K1)', async () => {
  const { status, body } = await createJob(attackerAccount, victimTx);
  assert.equal(status, 400);
  assert.deepEqual(body, { ok: false, error: 'account_mismatch', detail: 'Transaction source does not match accountId.' });
});

test('Create: accountId muss eine gueltige G-Adresse sein', async () => {
  const muxed = paymentTx(new MuxedAccount(new Account(victim.publicKey(), '100'), '7'));
  // Letztes Zeichen garantiert aendern, sonst bleibt die Adresse bei Endung A gueltig (Flake).
  const pk = victim.publicKey();
  const badChecksum = pk.slice(0, -1) + (pk.endsWith('A') ? 'B' : 'A');
  for (const accountId of ['', 'kaputt', 42, muxed.source, badChecksum]) {
    const { status, body } = await createJob(accountId, victimTx);
    assert.equal(status, 400, String(accountId));
    assert.equal(body.error, 'invalid_account', String(accountId));
  }
});

// Review B-1: Node trimmt accountId wie PHP (nur " \t\n\r\0\x0B"), gleicher Statuscode in beiden.
test('Create: accountId mit Randzeichen wird wie in PHP behandelt', async () => {
  for (const ch of ['\u00A0', '\uFEFF', '\f']) {
    const kp = Keypair.random();
    const { status, body } = await createJob(kp.publicKey() + ch, paymentTx(new Account(kp.publicKey(), '100')));
    assert.equal(status, 400, JSON.stringify(ch));
    assert.equal(body.error, 'invalid_account', JSON.stringify(ch));
  }
  for (const ch of ['\0', ' ', '\n']) {
    const kp = Keypair.random();
    const { status, body } = await createJob(ch + kp.publicKey() + ch, paymentTx(new Account(kp.publicKey(), '100')));
    assert.equal(status, 200, JSON.stringify(ch));
    assert.equal(body.accountId, kp.publicKey(), JSON.stringify(ch));
  }
});

test('Create: M-Adresse als Quelle mit gleichem Basiskonto wird angenommen', async () => {
  const base = Keypair.random().publicKey();
  const { status, body } = await createJob(base, paymentTx(new MuxedAccount(new Account(base, '100'), '7')));
  assert.equal(status, 200);
  assert.equal(body.accountId, base);
  assert.equal(body.status, 'pending_signatures');
});

test('Create: M-Adresse mit anderem Basiskonto wird abgelehnt', async () => {
  const { status, body } = await createJob(attackerAccount, paymentTx(new MuxedAccount(new Account(victim.publicKey(), '100'), '7')));
  assert.equal(status, 400);
  assert.equal(body.error, 'account_mismatch');
});

test('Merge: Altjob mit Abweichung lehnt ab und bleibt unveraendert gespeichert', async () => {
  const signed = TransactionBuilder.fromXDR(victimTx.toXDR(), Networks.TESTNET);
  signed.sign(victim);
  const { status, body } = await post(`${BASE}/legacy-mismatch/merge-signed-xdr`, { signedXdr: signed.toXDR() }, { 'x-job-token': 'legacy-token' });
  assert.equal(status, 400);
  assert.equal(body.error, 'account_mismatch');

  const res = await fetch(`${BASE}/legacy-mismatch`, { headers: { 'x-job-token': 'legacy-token' } });
  const stored = await res.json();
  assert.equal(stored.txXdrCurrent, victimTx.toXDR());
  assert.equal(stored.collectedWeight, 0);
});

test('Merge: passender Job kommt an der Pruefung vorbei', async () => {
  const owner = Keypair.random();
  const tx = paymentTx(new Account(owner.publicKey(), '100'));
  const created = await createJob(owner.publicKey(), tx);
  assert.equal(created.status, 200);
  const signed = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
  signed.sign(owner);
  const { status, body } = await post(`${BASE}/${created.body.id}/merge-signed-xdr`, { signedXdr: signed.toXDR() }, { 'x-job-token': created.body.accessToken });
  // Die Signatur wird uebernommen (Gewicht 1 von 2, nicht gesendet).
  assert.equal(status, 200);
  assert.equal(body.status, 'pending_signatures');
  assert.equal(body.collectedWeight, 1);
});

test('Merge: mismatched_hash kommt vor account_mismatch', async () => {
  const otherTx = paymentTx(new Account(victim.publicKey(), '101'));
  const { status, body } = await post(`${BASE}/legacy-mismatch/merge-signed-xdr`, { signedXdr: otherTx.toXDR() }, { 'x-job-token': 'legacy-token' });
  assert.equal(status, 400);
  assert.equal(body.error, 'mismatched_hash');
});

// Fee-Bump ist als Job nicht vorgesehen (#15): beide Backends lehnen ihn beim Anlegen und beim Merge
// ausdruecklich mit fee_bump_not_supported ab, vor Quelle, Zeitgrenze und Hash (Pendant: PHP-Test).
test('Fee-Bump: Create und Merge lehnen mit fee_bump_not_supported ab (auch bei passender und fremder Quelle)', async () => {
  const owner = Keypair.random();
  const inner = paymentTx(new Account(owner.publicKey(), '100'));
  inner.sign(owner);
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '2000', inner, Networks.TESTNET);

  for (const accountId of [owner.publicKey(), attackerAccount]) {
    const { status, body } = await createJob(accountId, feeBump);
    assert.equal(status, 400);
    assert.deepEqual(body, { ok: false, error: 'fee_bump_not_supported' });
  }

  const created = await createJob(owner.publicKey(), inner);
  assert.equal(created.status, 200);
  const merged = await post(`${BASE}/${created.body.id}/merge-signed-xdr`, { signedXdr: feeBump.toXDR() }, { 'x-job-token': created.body.accessToken });
  assert.equal(merged.status, 400);
  assert.deepEqual(merged.body, { ok: false, error: 'fee_bump_not_supported' });
});

test('txSourceBaseAccount: ein Fee-Bump hat keine Quelle (null), nie die innere', () => {
  const owner = Keypair.random();
  const inner = paymentTx(new Account(owner.publicKey(), '100'));
  inner.sign(owner);
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(Keypair.random(), '2000', inner, Networks.TESTNET);
  assert.equal(txSourceBaseAccount(inner), owner.publicKey());
  assert.equal(txSourceBaseAccount(feeBump), null);
});

// F7: gleiche Antworten wie PHP bei falschem Typ und gleiche Reihenfolge der Pruefungen.
test('Create: txXdr ist kein String oder leer -> 400 invalid_xdr (nie 500)', async () => {
  for (const txXdr of [123, ['a'], { a: 1 }, null, '']) {
    const { status, body } = await post(BASE, { network: 'testnet', accountId: attackerAccount, txXdr });
    assert.equal(status, 400, JSON.stringify(txXdr));
    assert.equal(body.error, 'invalid_xdr', JSON.stringify(txXdr));
  }
});

test('Merge: signedXdr fehlt oder ist kein String: erst Job (404) und Token (403), dann 400 invalid_xdr', async () => {
  const owner = Keypair.random();
  const tx = paymentTx(new Account(owner.publicKey(), '100'));
  const created = await createJob(owner.publicKey(), tx);
  assert.equal(created.status, 200);
  const url = `${BASE}/${created.body.id}/merge-signed-xdr`;
  const token = { 'x-job-token': created.body.accessToken };

  for (const body of [{}, { signedXdr: '' }, { signedXdr: 123 }, { signedXdr: ['a'] }, { signedXdr: null }]) {
    const unknown = await post(`${BASE}/gibt-es-nicht/merge-signed-xdr`, body, token);
    assert.equal(unknown.status, 404, `unbekannter Job ${JSON.stringify(body)}`);
    const noToken = await post(url, body);
    assert.equal(noToken.status, 403, `ohne Token ${JSON.stringify(body)}`);
    const wrongToken = await post(url, body, { 'x-job-token': 'falsch' });
    assert.equal(wrongToken.status, 403, `falsches Token ${JSON.stringify(body)}`);
    const withToken = await post(url, body, token);
    assert.equal(withToken.status, 400, `mit Token ${JSON.stringify(body)}`);
    assert.equal(withToken.body.error, 'invalid_xdr');
  }
});

// N1: network ist nur als String ein Netz. Array, Zahl, Objekt, null: 400 invalid_network (nie 200, nie 500).
test('Create: network ist kein String -> 400 invalid_network', async () => {
  const owner = Keypair.random();
  const txXdr = paymentTx(new Account(owner.publicKey(), '100')).toXDR();
  // SFZ-12 Zusatz: Prototyp-Schluessel ergaben in Node vorher 500 (TypeError in normalizeNetwork), PHP 400.
  for (const network of [['testnet'], 5, { a: 1 }, null, true, 'gibt-es-nicht', 'constructor', '__proto__', 'toString']) {
    const { status, body } = await post(BASE, { network, accountId: owner.publicKey(), txXdr });
    assert.equal(status, 400, JSON.stringify(network));
    assert.equal(body.error, 'invalid_network', JSON.stringify(network));
  }
});

// M1 (Backend-Seite): Merge in einen gespeicherten Fee-Bump-Altjob. Ein normales XDR passt nicht zum Hash der
// Huelle, ein Fee-Bump wird ausdruecklich abgelehnt; der Altjob bleibt unveraendert, kein 500.
test('Merge: Fee-Bump-Altjob nimmt weder ein normales XDR noch einen Fee-Bump an und bleibt unveraendert', async () => {
  const url = `${BASE}/legacy-feebump/merge-signed-xdr`;
  const token = { 'x-job-token': 'fb-token' };
  const plain = await post(url, { signedXdr: fbInner.toXDR() }, token);
  assert.equal(plain.status, 400);
  assert.equal(plain.body.error, 'mismatched_hash');
  const bump = await post(url, { signedXdr: fbLegacyTx.toXDR() }, token);
  assert.equal(bump.status, 400);
  assert.deepEqual(bump.body, { ok: false, error: 'fee_bump_not_supported' });
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, 'multisig_jobs.json'), 'utf8')).items.find((j) => j.id === 'legacy-feebump');
  assert.equal(stored.txXdrCurrent, fbLegacyTx.toXDR());
  assert.equal(stored.status, 'pending_signatures');
});
