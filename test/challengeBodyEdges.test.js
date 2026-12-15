// SGC-19: signer unveraendert lesen (kein trim), Positiv- und Zweckproben je Zweck (Node). Faelle aus
// test/assets/challenge-cases.json (bodyEdges), gleich in test/challengeBodyEdges.test.php. Die Randvarianten der
// signature laufen in test/challengeBodyEdgesSignature.test.js (eigener Server, 20 POST /challenge je Minute und IP).
// Vorher entfernte Node am signer per sanitizeHeader().trim() NBSP und U+2003, PHP per trim() NUL; dieselbe Anfrage
// galt nur in einem Backend. Diese Datei braucht 10 Challenges.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { challengeMessage } = require('../services/challengeStore.js');
const { bodyEdges } = require('./assets/challenge-cases.json');

const PORT = 3997;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const ACTIONS = ['token', 'decline', 'delete'];

const owner = Keypair.random();
const signer = Keypair.random();
const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(3600)
  .build();

let server;
let dataDir;

const post = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const sign = (kp, nonce, purpose) => Buffer.from(kp.sign(challengeMessage(nonce, purpose))).toString('base64');
const challenge = async (job) => {
  const res = await post(`${BASE}/${job}/challenge`, { signer: signer.publicKey() });
  assert.equal(res.status, 200, 'Challenge ausgestellt');
  return res.body.challenge;
};
const actionBody = (action, signerValue, signature, nonce) => ({
  signer: signerValue, signature, challenge: nonce, ...(action === 'decline' ? { reason: bodyEdges.declineReason } : {}),
});
const edged = (value, e) => `${e.prefix}${value}${e.suffix}`;
// Ablehnen veraendert den Job: je Zweck ein eigener Job.
const jobFor = (action) => `edge-${action}`;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-challenge-edges-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: ACTIONS.map((action) => ({
    id: jobFor(action), accessToken: `tok-${action}`, network: 'testnet', accountId: owner.publicKey(),
    txHash: Buffer.from(tx.hash()).toString('hex'), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
    status: 'pending_signatures', createdAt: new Date().toISOString(), maxTimeUnix: Math.floor(Date.now() / 1000) + 3600,
    signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
  })) }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: signer.publicKey(), weight: 1 }],
      thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
      sequence: '100',
    },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${BASE}/${jobFor('token')}`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Fixture: sechs Randvarianten, Leerzeichen-Signatur, Grund', () => {
  assert.equal(bodyEdges.edges.length, 6);
  assert.equal(bodyEdges.blankSignature.trim(), '');
  assert.ok(bodyEdges.declineReason.length >= 3);
});

test('signer mit Randzeichen an challenge -> 400 invalid_signer', async () => {
  for (const e of bodyEdges.edges) {
    const res = await post(`${BASE}/${jobFor('token')}/challenge`, { signer: edged(signer.publicKey(), e) });
    assert.equal(res.status, 400, e.label);
    assert.equal(res.body.error, 'invalid_signer', e.label);
  }
});

for (const action of ACTIONS) {
  test(`${action}: signer mit Randzeichen 400 invalid_signer ohne Verbrauch, dann gilt der unveraenderte Wert`, async () => {
    const job = jobFor(action);
    const nonce = await challenge(job);
    for (const e of bodyEdges.edges) {
      const r = await post(`${BASE}/${job}/${action}`, actionBody(action, edged(signer.publicKey(), e), sign(signer, nonce, action), nonce));
      assert.equal(r.status, 400, `${action}: ${e.label}`);
      assert.equal(r.body.error, 'invalid_signer', `${action}: ${e.label}`);
    }
    const ok = await post(`${BASE}/${job}/${action}`, actionBody(action, signer.publicKey(), sign(signer, nonce, action), nonce));
    if (action === 'token') {
      assert.equal(ok.status, 200);
      assert.equal(ok.body.accessToken, 'tok-token');
    } else if (action === 'decline') {
      assert.equal(ok.status, 200);
      assert.equal(ok.body.ok, true);
    } else {
      // Signatur bestanden, Abbruch erst am Jobzustand.
      assert.equal(ok.status, 409);
      assert.equal(ok.body.error, 'not_final');
    }
  });

  test(`${action}: falscher Zweck 403 invalid_signature, Nonce verbraucht`, async () => {
    const job = jobFor(action === 'decline' ? 'token' : action);
    const nonce = await challenge(job);
    const wrongPurpose = action === 'token' ? 'delete' : 'token';
    const wrong = await post(`${BASE}/${job}/${action}`, actionBody(action, signer.publicKey(), sign(signer, nonce, wrongPurpose), nonce));
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.error, 'invalid_signature');
    const again = await post(`${BASE}/${job}/${action}`, actionBody(action, signer.publicKey(), sign(signer, nonce, action), nonce));
    assert.equal(again.status, 400);
    assert.equal(again.body.error, 'challenge_missing_or_expired');
  });

  test(`${action}: Signatur nur aus Leerzeichen 403 invalid_signature mit Verbrauch`, async () => {
    const job = jobFor(action === 'decline' ? 'token' : action);
    const nonce = await challenge(job);
    const blank = await post(`${BASE}/${job}/${action}`, actionBody(action, signer.publicKey(), bodyEdges.blankSignature, nonce));
    assert.equal(blank.status, 403);
    assert.equal(blank.body.error, 'invalid_signature');
    const again = await post(`${BASE}/${job}/${action}`, actionBody(action, signer.publicKey(), sign(signer, nonce, action), nonce));
    assert.equal(again.status, 400);
    assert.equal(again.body.error, 'challenge_missing_or_expired');
  });
}
