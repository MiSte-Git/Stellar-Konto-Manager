// Buendel 2 (B3-2, B3-3) ueber die echten Routen (Node): Nach einem Speicherfehler gleicht der Speicher der Datei,
// nichts Halbes bleibt. Der Fehler entsteht wie in multisigStorageFail.test.js durch einen schreibgeschuetzten
// Datenordner; danach wird er wieder beschreibbar gemacht, und ein spaeteres Speichern zeigt, was im Speicher stand
// (es schreibt alle Jobs). Pendant zur PHP-Seite: dort entsteht kein Speicherzustand ausserhalb der Datei.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3981;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const owner = Keypair.random();
const b = Keypair.random();
const nowUnix = Math.floor(Date.now() / 1000);

const buildTx = (timeout = 3600) => new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(timeout)
  .build();
const mergeTx = buildTx();
const signedByOwner = (() => { const t = TransactionBuilder.fromXDR(mergeTx.toXDR(), Networks.TESTNET); t.sign(owner); return t; })();
const base = {
  network: 'testnet', accountId: owner.publicKey(), createdAt: new Date().toISOString(),
  collectedSigners: [], collectedWeight: 0,
};
// Gespeicherter Stand bewusst anders als der Live-Stand des Kontos (Mock: Owner und B, Schwelle 2):
// nur ein Signer, noetiges Gewicht 1, kein maxTimeUnix. Ein Merge, der dieses Objekt in place aendert,
// schreibt beim naechsten Speichern irgendeines Jobs den Live-Stand mit (B3-3).
const mergeJob = {
  ...base, id: 'merge-job', accessToken: 'tok-merge', txHash: Buffer.from(mergeTx.hash()).toString('hex'),
  txXdrOriginal: mergeTx.toXDR(), txXdrCurrent: mergeTx.toXDR(), status: 'pending_signatures',
  signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 1,
};
// Offener Job, dessen Zeitfenster vorbei ist: der Waechter (expireStalePendingJobs) wuerde ihn beim Anlegen auf expired setzen.
const staleTx = buildTx(3600);
const staleJob = {
  ...base, id: 'stale-job', accessToken: 'tok-stale', txHash: Buffer.from(staleTx.hash()).toString('hex'),
  txXdrOriginal: staleTx.toXDR(), txXdrCurrent: staleTx.toXDR(), status: 'pending_signatures', maxTimeUnix: nowUnix - 100,
  signers: [{ publicKey: owner.publicKey(), weight: 1 }, { publicKey: b.publicKey(), weight: 1 }], requiredWeight: 2,
};
const finalJob = (id) => ({ ...mergeJob, id, accessToken: `tok-${id}`, status: 'expired' });
// N2-8: offener Job fuer das Ablehnen im B3-2-Routentest. Dessen Schreiben scheitert gezielt ueber
// test/helpers/failMarkedWrite.js (Daten enthalten die Markierung im Grund), parallel gelingt ein Loeschen.
const FAIL_MARKER = 'B32-FAIL-MARKER';
const declineTx = buildTx();
const declineJob = {
  ...base, id: 'decline-job', accessToken: 'tok-decline', txHash: Buffer.from(declineTx.hash()).toString('hex'),
  txXdrOriginal: declineTx.toXDR(), txXdrCurrent: declineTx.toXDR(), status: 'pending_signatures',
  signers: [{ publicKey: owner.publicKey(), weight: 1 }, { publicKey: b.publicKey(), weight: 1 }], requiredWeight: 2,
};
const INITIAL_IDS = ['merge-job', 'stale-job', 'final-1', 'final-2', 'final-3', 'decline-job', 'final-4', 'final-5'];

let server;
let dataDir;
let dbPath;
const stored = () => JSON.parse(fs.readFileSync(dbPath, 'utf8')).items;
const postJson = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const act = async (jobId, action, kp, reason = 'Testgrund fuer die Ablehnung') => {
  const { body: ch } = await postJson(`${BASE}/${jobId}/challenge`, { signer: kp.publicKey() });
  const nonce = Buffer.from(ch.challenge, 'base64');
  const signature = Buffer.from(kp.sign(Buffer.concat([Buffer.from(`skm:${action}:`), nonce]))).toString('base64');
  return postJson(`${BASE}/${jobId}/${action}`, { signer: kp.publicKey(), signature, challenge: ch.challenge, reason });
};
const list = async () => {
  const res = await (await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`)).json();
  return res.items || res;
};
const readOnlyNow = () => { try { fs.writeFileSync(path.join(dataDir, 'probe'), 'x'); fs.unlinkSync(path.join(dataDir, 'probe')); return false; } catch { return true; } };
const lock = () => fs.chmodSync(dataDir, 0o500);
const unlock = () => fs.chmodSync(dataDir, 0o700);

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-storeroutes-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(dbPath, JSON.stringify({
    items: [mergeJob, staleJob, finalJob('final-1'), finalJob('final-2'), finalJob('final-3'), declineJob, finalJob('final-4'), finalJob('final-5')],
  }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: b.publicKey(), weight: 1 }],
      thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 },
      sequence: '100',
    },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', '--require', './test/helpers/failMarkedWrite.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath, SKM_TEST_FAIL_WRITE_MARKER: FAIL_MARKER },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await list(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});
test.after(() => {
  server?.kill();
  unlock();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Sanity: Ausgangslage und schreibgeschuetzter Ordner', (t) => {
  assert.deepEqual(stored().map((j) => j.id), INITIAL_IDS);
  lock();
  if (!readOnlyNow()) { unlock(); t.skip('Prozess darf trotz 0500 schreiben (z. B. root)'); return; }
  unlock();
});

test('Loeschen scheitert: Reihenfolge der Liste bleibt, der Job steht an seiner Stelle (B3-3)', async (t) => {
  lock();
  if (!readOnlyNow()) { unlock(); return t.skip('Speicherfehler nicht simulierbar'); }
  try {
    const before = (await list()).map((j) => j.id);
    const res = await act('final-2', 'delete', b);
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { ok: false, error: 'multisig.jobs.delete_failed' });
    assert.deepEqual((await list()).map((j) => j.id), before);
    assert.deepEqual(stored().map((j) => j.id), INITIAL_IDS);
  } finally { unlock(); }
});

test('Merge scheitert: das gespeicherte Objekt bleibt unveraendert, auch nach einem spaeteren Speichern (B3-3)', async (t) => {
  lock();
  if (!readOnlyNow()) { unlock(); return t.skip('Speicherfehler nicht simulierbar'); }
  try {
    const res = await postJson(`${BASE}/merge-job/merge-signed-xdr`, { signedXdr: signedByOwner.toXDR() }, { 'x-job-token': 'tok-merge' });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { ok: false, error: 'multisig.jobs.merge_failed' });
  } finally { unlock(); }
  // Ein anderer Weg speichert jetzt: Alle Jobs aus dem Speicher werden geschrieben.
  const del = await act('final-1', 'delete', b);
  assert.equal(del.status, 200);
  const job = stored().find((j) => j.id === 'merge-job');
  assert.equal(job.requiredWeight, 1, 'noetiges Gewicht nicht aus dem Merge uebernommen');
  assert.equal(job.signers.length, 1, 'Signer nicht aus dem Merge uebernommen');
  assert.equal(job.maxTimeUnix, undefined, 'maxTimeUnix nicht aus dem Merge nachgetragen');
  assert.equal(job.collectedWeight, 0);
  assert.equal(job.txXdrCurrent, mergeTx.toXDR(), 'Signatur nicht gespeichert');
});

test('Anlegen scheitert: der Ablauf anderer Jobs steht danach weder im Speicher noch in der Datei (B3-2)', async (t) => {
  lock();
  if (!readOnlyNow()) { unlock(); return t.skip('Speicherfehler nicht simulierbar'); }
  try {
    const res = await postJson(BASE, { network: 'testnet', accountId: owner.publicKey(), txXdr: buildTx().toXDR() });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { ok: false, error: 'multisig.jobs.save_failed' });
  } finally { unlock(); }
  // Speicher: ein spaeteres Speichern schreibt ihn mit. Der Waechter hat den Job nicht still auf expired gesetzt.
  const del = await act('final-3', 'delete', b);
  assert.equal(del.status, 200);
  const stale = stored().find((j) => j.id === 'stale-job');
  assert.equal(stale.status, 'pending_signatures');
});

test('Gegenprobe: das Anlegen bei beschreibbarem Ordner setzt den Job oben ein und wendet den Waechter an', async () => {
  const res = await postJson(BASE, { network: 'testnet', accountId: owner.publicKey(), txXdr: buildTx().toXDR() });
  assert.equal(res.status, 200);
  const items = stored();
  assert.equal(items[0].id, res.body.id);
  assert.equal(items.find((j) => j.id === 'stale-job').status, 'expired');
});

test('Gegenprobe: Loeschen bei beschreibbarem Ordner entfernt genau einen Job', async () => {
  const before = stored().map((j) => j.id);
  const res = await act('final-2', 'delete', b);
  assert.equal(res.status, 200);
  assert.deepEqual(stored().map((j) => j.id), before.filter((id) => id !== 'final-2'));
});

test('N2-8 (B3-2 ueber die Routen): Ablehnen scheitert beim Schreiben, parallel gelingt ein Loeschen; die Ablehnung steht weder auf der Platte noch in der Liste, auch nicht nach einem weiteren Schreiben', async () => {
  const [dec, del] = await Promise.all([
    act('decline-job', 'decline', b, `${FAIL_MARKER} Grund`),
    act('final-4', 'delete', b),
  ]);
  assert.equal(dec.status, 500);
  assert.deepEqual(dec.body, { ok: false, error: 'multisig.jobs.decline_failed' });
  assert.equal(del.status, 200);
  const declinedOnDisk = () => stored().find((j) => j.id === 'decline-job');
  assert.ok(!stored().some((j) => j.id === 'final-4'), 'Loeschen gespeichert');
  assert.deepEqual(declinedOnDisk().declinedSigners || [], [], 'Ablehnung nicht von einem parallelen Schreiben mitgenommen');
  assert.equal(declinedOnDisk().status, 'pending_signatures');
  const listed = (await list()).find((j) => j.id === 'decline-job');
  assert.deepEqual(listed.declinedSigners || [], [], 'Ablehnung nicht im Speicher');
  // Ein weiteres Schreiben schreibt den Speicher: die gescheiterte Ablehnung kommt nicht nachtraeglich auf die Platte.
  const again = await act('final-5', 'delete', b);
  assert.equal(again.status, 200);
  assert.deepEqual(declinedOnDisk().declinedSigners || [], []);
  assert.ok(!JSON.stringify(stored()).includes(FAIL_MARKER));
});
