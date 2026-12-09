// Buendel 2, Punkt 2 (Node, Route): Antwortet Horizon auf POST /transactions mit 200, Hash und kaputtem result_xdr,
// ist der Job submitted_success (wie PHP), nicht submit_unclear. Vorher dekodierte das SDK result_xdr, warf ohne
// HTTP-Antwort, und der Job blieb bis zur Klaerung unklar. Echtes POST gegen einen lokalen Stub
// (SKM_TEST_SUBMIT_REAL_URL in test/helpers/horizonAccountsMock.js). PHP: gleiche Faelle ueber test/assets/submit-classification.json (submitClassification.test.php).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3982;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const owner = Keypair.random();

let server;
let stub;
let dataDir;
let dbPath;
let reply;
let posts = 0;

const signedPayment = () => {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
    .setTimeout(3600)
    .build();
  tx.sign(owner);
  return tx;
};
const create = async (tx = signedPayment()) => {
  const r = await fetch(BASE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network: 'testnet', accountId: owner.publicKey(), txXdr: tx.toXDR() }) });
  return { status: r.status, body: await r.json() };
};
const stored = (id) => JSON.parse(fs.readFileSync(dbPath, 'utf8')).items.find((j) => j.id === id);

test.before(async () => {
  stub = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST') posts += 1;
      res.statusCode = reply.status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(reply.data));
    });
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-resultxdr-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [] }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: { signers: [{ key: owner.publicKey(), weight: 1 }], thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, sequence: '100' },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath,
      SKM_TEST_HORIZON_ACCOUNTS: accountsPath, SKM_TEST_SUBMIT_REAL_URL: `http://127.0.0.1:${stub.address().port}`,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});
test.after(() => {
  server?.kill();
  stub?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('200 mit Hash und kaputtem result_xdr: submitted_success, Hash und Ledger gespeichert, kein result_xdr in der Antwort', async () => {
  const tx = signedPayment();
  const expectedHash = Buffer.from(tx.hash()).toString('hex');
  reply = { status: 200, data: { hash: expectedHash, ledger: 12, result_xdr: '!!kein-base64-xdr!!' } };
  const res = await create(tx);
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'submitted_success');
  assert.equal(res.body.submittedResult.hash, expectedHash);
  assert.equal(res.body.submittedResult.ledger, 12);
  assert.equal(JSON.stringify(res.body).includes('result_xdr'), false);
  const saved = stored(res.body.id);
  assert.equal(saved.status, 'submitted_success');
  assert.equal(JSON.stringify(saved).includes('kein-base64'), false, 'result_xdr wird nicht gespeichert (F-3)');
});

test('Gegenprobe: 200 ohne Hash bleibt submit_unclear', async () => {
  reply = { status: 200, data: { result_xdr: '!!kein-base64-xdr!!' } };
  const res = await create();
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'submit_unclear');
});

test('Gegenprobe: 400 mit result_codes bleibt submitted_failed, 504 ohne Codes submit_unclear', async () => {
  reply = { status: 400, data: { title: 'Transaction Failed', extras: { result_codes: { transaction: 'tx_insufficient_fee' }, result_xdr: 'kaputt' } } };
  const failed = await create();
  assert.equal(failed.body.status, 'submitted_failed');
  reply = { status: 504, data: { title: 'Timeout' } };
  const unclear = await create();
  assert.equal(unclear.body.status, 'submit_unclear');
  assert.ok(posts >= 3);
});
