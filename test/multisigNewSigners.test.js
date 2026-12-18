// Review SGF-7 (Node): Die 200-Antwort von merge-signed-xdr nennt in newSigners die Signer, deren gueltige Signatur
// nach diesem Merge zaehlt und im gespeicherten XDR davor fehlte (unter dem Job-Lock, mit den live geholten Signern).
// Das Feld steht nie in der Jobdatei, nie in GET und nie in 409. Gemeinsame Fixture test/assets/merge-new-signers.json,
// Horizon per test/helpers/horizonAccountsMock.js, Senden per SKM_TEST_SUBMIT_HASH (gezaehlt im Log).
// Pendant: test/multisigNewSigners.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Keypair, Networks, TransactionBuilder } = require('@stellar/stellar-sdk');
const fx = require('./assets/merge-new-signers.json');

const PORT = 3995;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const pub = (name) => fx.keys[name].publicKey;
// Faelle mit tx foreign nutzen die Transaktion mit fremder op.source (ADR 0013).
const txOf = (c) => (c.tx === 'foreign' ? fx.txForeign : fx);
const signedBy = (names, c) => {
  const tx = TransactionBuilder.fromXDR(txOf(c).txXdr, Networks.TESTNET);
  names.forEach((n) => tx.sign(Keypair.fromSecret(fx.keys[n].secret)));
  return tx.toXDR();
};
const jobId = (i) => `ns-job-${i}`;
const token = (i) => `tok-ns-${i}`;

let server;
let dataDir;
let dbPath;
let submitLog;
const submits = () => (fs.existsSync(submitLog) ? fs.readFileSync(submitLog, 'utf8').split('\n').filter(Boolean).length : 0);
const fileHasField = () => fs.readFileSync(dbPath, 'utf8').includes('newSigners');
const sorted = (list) => [...list].sort();

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-newsigners-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  submitLog = path.join(dataDir, 'submits.log');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  const signers = fx.horizonSigners.map((s) => ({ publicKey: pub(s.key), weight: s.weight }));
  fs.writeFileSync(dbPath, JSON.stringify({ items: fx.cases.map((c, i) => ({
    id: jobId(i), accessToken: token(i), network: fx.network, accountId: fx.accountId, txHash: txOf(c).txHashHex,
    txXdrOriginal: txOf(c).txXdr, txXdrCurrent: signedBy(c.storedSigners, c), status: c.storedStatus || 'pending_signatures',
    createdAt: new Date().toISOString(), maxTimeUnix: 0, signers, requiredWeight: fx.thresholds.med_threshold,
    collectedSigners: c.storedSigners.map((n) => ({ publicKey: pub(n), weight: 1 })), collectedWeight: c.storedSigners.length,
  })) }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [fx.accountId]: {
      signers: fx.horizonSigners.map((s) => ({ key: pub(s.key), weight: s.weight })),
      thresholds: fx.thresholds,
      sequence: fx.accountSequence,
    },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath,
      SKM_TEST_SUBMIT_HASH: 'actual', SKM_TEST_SUBMIT_LOG: submitLog,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${BASE}?network=testnet&accountId=${fx.accountId}`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const merge = async (i, name, c) => {
  const res = await fetch(`${BASE}/${jobId(i)}/merge-signed-xdr`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-job-token': token(i) },
    body: JSON.stringify({ signedXdr: txOf(c).signedXdr[name] }),
  });
  return { status: res.status, body: await res.json() };
};

fx.cases.forEach((c, i) => {
  test(`SGF-7: ${c.name}`, async () => {
    for (const [n, step] of c.steps.entries()) {
      const before = submits();
      const res = await merge(i, step.import, c);
      const at = `Schritt ${n + 1} (${step.import})`;
      assert.equal(res.status, step.status, at);
      if (step.newSigners === 'absent') {
        // Review SGH-9: auch die Fehlerantwort selbst pruefen, sonst bestuende ein leeres Objekt.
        if (step.error) assert.equal(res.body.error, step.error, `${at}: Fehlercode`);
        if (step.jobStatus) assert.equal(res.body.job?.status, step.jobStatus, `${at}: Job in der Antwort`);
        assert.equal(Object.prototype.hasOwnProperty.call(res.body, 'newSigners'), false, at);
        if (res.body.job) assert.equal(Object.prototype.hasOwnProperty.call(res.body.job, 'newSigners'), false, at);
      } else {
        assert.equal(res.body.status, step.jobStatus, at);
        assert.ok(Array.isArray(res.body.newSigners), at);
        assert.equal(new Set(res.body.newSigners).size, res.body.newSigners.length, at);
        assert.deepEqual(sorted(res.body.newSigners), sorted(step.newSigners.map(pub)), at);
        assert.deepEqual(sorted(res.body.collectedSigners.map((s) => s.publicKey)), sorted(step.collected.map(pub)), at);
      }
      assert.equal(submits() - before, step.submits || 0, at);
      assert.equal(fileHasField(), false, at);
    }
    // Review SGG-15: wie PHP Status und Identitaet pruefen, sonst bestuende eine leere Fehlerantwort die Feldabwesenheit.
    const get = await fetch(`${BASE}/${jobId(i)}`, { headers: { 'x-job-token': token(i) } });
    const getBody = await get.json();
    assert.equal(get.status, 200, 'GET danach');
    assert.equal(getBody.id, jobId(i), 'GET danach: Job');
    assert.equal(Object.prototype.hasOwnProperty.call(getBody, 'newSigners'), false, 'GET danach ohne newSigners');
    const list = await fetch(`${BASE}?network=${fx.network}&accountId=${fx.accountId}`);
    const listBody = await list.json();
    assert.equal(list.status, 200, 'Liste');
    assert.ok(Array.isArray(listBody) && listBody.length > 0, 'Liste nicht leer');
    const entries = listBody.filter((row) => row?.id === jobId(i));
    assert.equal(entries.length, 1, 'Liste mit genau diesem Eintrag');
    assert.equal(listBody.some((row) => Object.prototype.hasOwnProperty.call(row || {}, 'newSigners')), false, 'Liste ohne newSigners');
  });
});
