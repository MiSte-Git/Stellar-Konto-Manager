// N2-3 / SKM-04: Der erste Zugriff nach dem Start wartet auf die Jobdatei. Ein verzögerter
// Lesevorgang darf weder eine leere Liste liefern noch gespeicherte Jobs beim Anlegen verlieren.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3987;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const BASE = `${ORIGIN}/api/multisig/jobs`;
const LOAD_DELAY_MS = 1500;
const owner = Keypair.random();

const tx = () => new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(3600)
  .build();
const storedJob = (id) => {
  const t = tx();
  return {
    id, accessToken: `tok-${id}`, network: 'testnet', accountId: owner.publicKey(), txHash: Buffer.from(t.hash()).toString('hex'),
    txXdrOriginal: t.toXDR(), txXdrCurrent: t.toXDR(), status: 'pending_signatures', createdAt: new Date().toISOString(),
    maxTimeUnix: Math.floor(Date.now() / 1000) + 3600, signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 2,
    collectedSigners: [], collectedWeight: 0,
  };
};

let dataDir;
let dbPath;
let accountsPath;

test.before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-loadwait-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: Keypair.random().publicKey(), weight: 1 }],
      thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, sequence: '100',
    },
  }));
});
test.after(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

// Startet server.js mit verzoegertem Laden und wartet nur, bis der Port antwortet (eine Route ausserhalb von
// /api/multisig), ohne vorher auf die Jobdatei zuzugreifen.
async function startServer() {
  const startedAt = Date.now();
  const server = spawn(process.execPath, [
    '--require', './test/helpers/horizonAccountsMock.js', '--require', './test/helpers/slowMultisigLoad.js', 'server.js',
  ], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath,
      SKM_TEST_NO_JOB_CREATE_LIMIT: '1', SKM_TEST_MULTISIG_LOAD_DELAY_MS: String(LOAD_DELAY_MS),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 300; i += 1) {
    try { await fetch(`${ORIGIN}/api/admin/check`); return { server, startedAt }; } catch { await new Promise((r) => setTimeout(r, 10)); }
  }
  server.kill();
  throw new Error('server did not start');
}

test('N2-3: Anlegen waehrend des Ladens wartet; die Datei behaelt alle Jobs und bekommt den neuen dazu', async () => {
  fs.writeFileSync(dbPath, JSON.stringify({ items: [storedJob('alt-1'), storedJob('alt-2')] }));
  const { server, startedAt } = await startServer();
  try {
    assert.ok(Date.now() - startedAt < LOAD_DELAY_MS, 'Sanity: die Bereitschaftsprobe wartet nicht auf den Dateizugriff');
    const requestedAt = Date.now();
    const r = await fetch(BASE, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ network: 'testnet', accountId: owner.publicKey(), txXdr: tx().toXDR() }),
    });
    const body = await r.json();
    assert.ok(Date.now() - requestedAt >= LOAD_DELAY_MS);
    assert.equal(r.status, 200);
    const ids = JSON.parse(fs.readFileSync(dbPath, 'utf8')).items.map((j) => j.id);
    assert.deepEqual(ids, [body.id, 'alt-1', 'alt-2']);
  } finally { server.kill(); }
});

test('N2-3: die Liste waehrend des Ladens liefert die gespeicherten Jobs, nicht die leere Liste', async () => {
  fs.writeFileSync(dbPath, JSON.stringify({ items: [storedJob('alt-1')] }));
  const { server, startedAt } = await startServer();
  try {
    assert.ok(Date.now() - startedAt < LOAD_DELAY_MS, 'Sanity: die Bereitschaftsprobe wartet nicht auf den Dateizugriff');
    const requestedAt = Date.now();
    const items = await (await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`)).json();
    assert.ok(Date.now() - requestedAt >= LOAD_DELAY_MS);
    assert.deepEqual(items.map((j) => j.id), ['alt-1']);
  } finally { server.kill(); }
});
