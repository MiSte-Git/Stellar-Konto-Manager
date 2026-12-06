// Review Buendel 2, N2-4 (Node): Merge und Ablehnen lesen den Job vor dem Warten auf Horizon. Der Job-Lock schuetzt nur
// vor anderen Wegen auf demselben Job, nicht vor dem Waechter (expireStalePendingJobs), den jedes Anlegen ueber alle
// Jobs laufen laesst. Jetzt schreibt der Mutator nur, wenn der gespeicherte Status noch dem gelesenen gleicht, sonst 409
// mit dem aktuellen Status; vor dem Senden laeuft der Waechter auf den frischen Stand. Dazu: ein Altjob ohne Zeitgrenze,
// aelter als 7 Tage, wird nicht mehr gesendet (gleicher Fall in PHP: test/multisigStaleWrite.test.php).
//
// Wettlauf: Horizon antwortet fuer das Job-Konto erst nach 5 s (test/helpers/horizonAccountsMock.js, delayMs). In der
// Zeit legt ein anderer Request einen Job an; dessen Waechter setzt die wartenden Jobs auf expired (gespeichertes
// maxTimeUnix ist dann vorbei, die Zeitgrenze im XDR nicht, damit die Lebenszyklus-Pruefung des Merge sie nicht selbst
// erkennt).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3986;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const HORIZON_DELAY_MS = 5000;
const owner = Keypair.random();
const b = Keypair.random();
const single = Keypair.random();
const nowSec = () => Math.floor(Date.now() / 1000);

const buildTx = (src, timeout) => new TransactionBuilder(new Account(src.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(timeout)
  .build();
const signed = (t, ...kps) => { const c = TransactionBuilder.fromXDR(t.toXDR(), Networks.TESTNET); kps.forEach((k) => c.sign(k)); return c.toXDR(); };
const jobOf = (id, src, t, extra) => ({
  id, accessToken: `tok-${id}`, network: 'testnet', accountId: src.publicKey(), txHash: Buffer.from(t.hash()).toString('hex'),
  txXdrOriginal: t.toXDR(), txXdrCurrent: t.toXDR(), status: 'pending_signatures', createdAt: new Date().toISOString(),
  collectedSigners: [], collectedWeight: 0, ...extra,
});

// Wettlauf-Jobs: Zeitgrenze im XDR 1 h, gespeichertes maxTimeUnix in 3 s (wird waehrend des Wartens ueberschritten).
const raceTxMerge = buildTx(owner, 3600);
const raceTxSubmit = buildTx(owner, 3600);
const raceTxDecline = buildTx(owner, 3600);
// Altjob ohne Zeitgrenze (setTimeout(0)), 8 Tage alt, Konto mit Schwelle 1: ein Merge erreicht das Gewicht.
const oldTx = buildTx(single, 0);
const ownerSigners = [{ publicKey: owner.publicKey(), weight: 1 }, { publicKey: b.publicKey(), weight: 1 }];

let server;
let dataDir;
let dbPath;
let submitLog;
const stored = () => JSON.parse(fs.readFileSync(dbPath, 'utf8')).items;
const byId = (id) => stored().find((j) => j.id === id);
const submits = () => (fs.existsSync(submitLog) ? fs.readFileSync(submitLog, 'utf8').split('\n').filter(Boolean).length : 0);
const postJson = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const merge = (id, signedXdr) => postJson(`${BASE}/${id}/merge-signed-xdr`, { signedXdr }, { 'x-job-token': `tok-${id}` });
const decline = async (id, kp) => {
  const { body: ch } = await postJson(`${BASE}/${id}/challenge`, { signer: kp.publicKey() });
  const signature = Buffer.from(kp.sign(Buffer.concat([Buffer.from('skm:decline:'), Buffer.from(ch.challenge, 'base64')]))).toString('base64');
  return postJson(`${BASE}/${id}/decline`, { signer: kp.publicKey(), signature, challenge: ch.challenge, reason: 'Grund fuer den Test' });
};

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-stalewrite-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  submitLog = path.join(dataDir, 'submits.log');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  const raceMax = nowSec() + 3;
  const eightDaysAgo = new Date(Date.now() - 8 * 86400 * 1000).toISOString();
  fs.writeFileSync(dbPath, JSON.stringify({
    items: [
      jobOf('race-merge', owner, raceTxMerge, { maxTimeUnix: raceMax, signers: ownerSigners, requiredWeight: 2 }),
      jobOf('race-submit', owner, raceTxSubmit, { maxTimeUnix: raceMax, signers: ownerSigners, requiredWeight: 2 }),
      jobOf('race-decline', owner, raceTxDecline, { maxTimeUnix: raceMax, signers: ownerSigners, requiredWeight: 2 }),
      jobOf('old-unbounded', single, oldTx, {
        maxTimeUnix: 0, createdAt: eightDaysAgo, signers: [{ publicKey: single.publicKey(), weight: 1 }], requiredWeight: 1,
      }),
    ],
  }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: b.publicKey(), weight: 1 }],
      thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, sequence: '100', delayMs: HORIZON_DELAY_MS,
    },
    [single.publicKey()]: {
      signers: [{ key: single.publicKey(), weight: 1 }], thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, sequence: '100',
    },
    '*': { thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, sequence: '100' },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath,
      SKM_TEST_NO_JOB_CREATE_LIMIT: '1', SKM_TEST_SUBMIT_HASH: 'ab'.repeat(32), SKM_TEST_SUBMIT_LOG: submitLog,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 200; i += 1) {
    try { await fetch(`http://127.0.0.1:${PORT}/api/admin/check`); return; } catch { await new Promise((r) => setTimeout(r, 25)); }
  }
});
test.after(() => { server?.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('N2-4: Altjob ohne Zeitgrenze, aelter als 7 Tage, wird beim Merge nicht gesendet: 409 expired, gespeichert expired', async () => {
  const res = await merge('old-unbounded', signed(oldTx, single));
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'expired');
  assert.equal(submits(), 0, 'nichts gesendet');
  const job = byId('old-unbounded');
  assert.equal(job.status, 'expired');
  assert.equal(job.txXdrCurrent, oldTx.toXDR(), 'keine Signatur uebernommen');
});

test('N2-4: Waechter eines anderen Requests aendert den Job waehrend des Wartens: Merge und Ablehnen schreiben nicht, 409 expired', async () => {
  const startedAt = Date.now();
  const running = Promise.all([
    merge('race-merge', signed(raceTxMerge, owner)),
    merge('race-submit', signed(raceTxSubmit, owner, b)),
    decline('race-decline', b),
  ]);
  // Nach Ablauf des gespeicherten maxTimeUnix, aber bevor Horizon antwortet: ein anderer Job wird angelegt.
  await new Promise((r) => setTimeout(r, Math.max(0, 4500 - (Date.now() - startedAt))));
  const other = Keypair.random();
  const created = await postJson(BASE, { network: 'testnet', accountId: other.publicKey(), txXdr: buildTx(other, 3600).toXDR() });
  assert.equal(created.status, 200);
  assert.ok(Date.now() - startedAt < HORIZON_DELAY_MS, 'Sanity: das Anlegen kam, waehrend Horizon noch wartete');
  assert.equal(byId('race-merge').status, 'expired', 'Sanity: der Waechter hat die wartenden Jobs gespeichert');

  const [mergeRes, submitRes, declineRes] = await running;
  for (const [name, res] of [['Merge', mergeRes], ['Merge mit Senden', submitRes], ['Ablehnen', declineRes]]) {
    assert.equal(res.status, 409, name);
    assert.equal(res.body.error, 'expired', name);
  }
  assert.equal(submits(), 0, 'Write-ahead nicht ueber expired geschrieben, nichts gesendet');
  assert.equal(byId('race-merge').status, 'expired');
  assert.equal(byId('race-merge').txXdrCurrent, raceTxMerge.toXDR());
  assert.equal(byId('race-submit').status, 'expired');
  assert.equal(byId('race-submit').txXdrCurrent, raceTxSubmit.toXDR());
  assert.equal(byId('race-decline').status, 'expired');
  assert.deepEqual(byId('race-decline').declinedSigners || [], []);
});
