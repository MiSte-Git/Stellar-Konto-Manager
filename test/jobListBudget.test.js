// SFR-11 (Node): Ein gemeinsames Zeitbudget je Listenanfrage begrenzt alle Horizon-Abrufe (Signer, Klaerung,
// Ledger-Zeit). Jeder Abruf startet nur bei freiem Budget und endet spaetestens mit ihm. Ist es erschoepft, gilt fuer
// offene Jobs der gespeicherte Stand, Klaerungen entfallen; betroffene Jobs tragen liveCheckIncomplete, die Antwort
// den Header X-Skm-List-Partial. Gespeichert wird dabei nichts. Budget im Test per MULTISIG_LIST_BUDGET_MS, Horizon per
// test/helpers/horizonAccountsMock.js (hang, delayMs). Faelle: test/assets/job-list-budget.json.
// Pendant: test/jobListBudget.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { LIST_BUDGET_MS, LIST_BUDGET_MIN_CALL_MS, createHorizonBudget } = require('../services/horizonBudget');

const PORT = 3991;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'job-list-budget.json'), 'utf8'));
const now = Math.floor(Date.now() / 1000);

// Je Szenario eigene Konten und ein eigener Signer, damit der Signer-Cache nicht zwischen Szenarien wirkt.
const scenarios = fixture.scenarios.map((s) => ({
  ...s,
  signer: Keypair.random(),
  keys: Object.fromEntries(Object.keys(s.accounts).map((name) => [name, Keypair.random()])),
}));
const accounts = {};
const txs = {};
const items = [];
for (const s of scenarios) {
  for (const [name, kind] of Object.entries(s.accounts)) {
    const kp = s.keys[name];
    accounts[kp.publicKey()] = kind === 'slow'
      ? { hang: true }
      : {
        signers: [{ key: kp.publicKey(), weight: 1 }],
        thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
        sequence: kind === 'fastConsumed' ? '101' : '100',
      };
  }
  for (const j of s.jobs) {
    const kp = s.keys[j.account];
    const tx = new TransactionBuilder(new Account(kp.publicKey(), '100'), {
      fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: now + 3600 },
    }).addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' })).build();
    const hash = Buffer.from(tx.hash()).toString('hex');
    if (j.tx === 'slow') txs[hash] = { notFound: true, delayMs: fixture.slowSeconds * 1000 };
    items.push({
      id: j.id, accessToken: `tok-${j.id}`, network: 'testnet', accountId: kp.publicKey(), status: j.status,
      txHash: hash, txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(), createdAt: new Date().toISOString(),
      ...(j.status.startsWith('submit') ? { submittedAt: new Date().toISOString() } : {}),
      ...(j.ledgerCheckedAt ? { ledgerCheckedAt: j.ledgerCheckedAt } : {}),
      maxTimeUnix: now + 3600,
      signers: [
        { publicKey: kp.publicKey(), weight: 1, type: 'ed25519_public_key' },
        { publicKey: s.signer.publicKey(), weight: 1, type: 'ed25519_public_key' },
      ],
      thresholds: { low: 1, med: 1, high: 1 }, requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
    });
  }
}

let server;
let dataDir;
let dbPath;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-list-budget-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items }));
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  const txsPath = path.join(dataDir, 'horizon_txs.json');
  fs.writeFileSync(accountsPath, JSON.stringify(accounts));
  fs.writeFileSync(txsPath, JSON.stringify(txs));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath,
      SKM_TEST_HORIZON_ACCOUNTS: accountsPath, SKM_TEST_HORIZON_TXS: txsPath,
      MULTISIG_LIST_BUDGET_MS: String(fixture.budgetSeconds * 1000),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${BASE}?network=testnet&accountId=x`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('SFR-11 Budget: Frist hoechstens der Rest, unter 1 s kein Abruf mehr, danach dauerhaft erschoepft', () => {
  let t = 0;
  const budget = createHorizonBudget(3000, () => t);
  assert.equal(budget.callTimeout(10_000), 3000);
  t = 1500;
  assert.equal(budget.callTimeout(200), 200);
  assert.equal(budget.callTimeout(10_000), 1500);
  t = 3000 - LIST_BUDGET_MIN_CALL_MS + 1;
  assert.equal(budget.callTimeout(10_000), null, 'Rest unter 1 s');
  t = 0;
  assert.equal(budget.callTimeout(10_000), null, 'einmal erschoepft, bleibt es erschoepft');
});

test('SFR-11 Budget: 40 s in Node und PHP', () => {
  assert.equal(LIST_BUDGET_MS, 40_000);
  const php = fs.readFileSync(path.join(__dirname, '..', 'api', 'horizonBudget.php'), 'utf8');
  assert.match(php, /const SKM_LIST_BUDGET_SECONDS = 40\.0;/);
  assert.match(php, /const SKM_LIST_BUDGET_MIN_CALL_SECONDS = 1\.0;/);
  assert.equal(LIST_BUDGET_MIN_CALL_MS, 1000);
});

for (const s of scenarios) {
  test(`SFR-11 ${s.name}`, async () => {
    const started = Date.now();
    const r = await fetch(`${BASE}?network=testnet&signer=${s.signer.publicKey()}`);
    const elapsed = (Date.now() - started) / 1000;
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.ok(elapsed <= fixture.maxElapsedSeconds, `Antwort nach ${elapsed} s`);
    assert.deepEqual(body.map((j) => j.id).sort(), s.jobs.map((j) => j.id).sort());
    assert.equal(r.headers.get('x-skm-list-partial'), s.expect.partial ? '1' : null);
    assert.equal(r.headers.get('access-control-expose-headers'), 'X-Total-Count, X-Skm-List-Partial');
    for (const j of body) {
      assert.equal(j.liveCheckIncomplete, s.expect.incomplete.includes(j.id), `${j.id} liveCheckIncomplete`);
      assert.equal(j.status, s.expect.status[j.id], `${j.id} status`);
    }
    const stored = JSON.parse(fs.readFileSync(dbPath, 'utf8')).items;
    for (const j of s.jobs) {
      const row = stored.find((x) => x.id === j.id);
      assert.equal(row.status, j.status, `${j.id} gespeichert unveraendert`);
      assert.equal('liveCheckIncomplete' in row, false, `${j.id}: Feld nie gespeichert`);
    }
  });
}

test('SFR-11 Detail traegt kein liveCheckIncomplete (Budget und Feld nur in der Liste)', async () => {
  const id = scenarios[0].jobs[0].id;
  const r = await fetch(`${BASE}/${id}`, { headers: { 'x-job-token': `tok-${id}` } });
  assert.equal(r.status, 200);
  assert.equal('liveCheckIncomplete' in (await r.json()), false);
});
