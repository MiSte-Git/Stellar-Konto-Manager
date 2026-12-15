// SGC-19: signature unveraendert lesen (kein trim), Node. Faelle aus test/assets/challenge-cases.json (bodyEdges),
// gleich in test/challengeBodyEdgesSignature.test.php. Je Zweck und Randvariante eine Challenge (18), daher eigener
// Server (20 POST /challenge je Minute und IP). Vorher entfernte Node NBSP und U+2003 am Rand, PHP NUL und LF; eine
// so veraenderte gueltige Signatur galt nur in einem Backend. Jetzt 403 invalid_signature mit Verbrauch der Nonce.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { challengeMessage } = require('../services/challengeStore.js');
const { bodyEdges } = require('./assets/challenge-cases.json');

const PORT = 3998;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const ACTIONS = ['token', 'decline', 'delete'];
const JOB = 'edge-sig';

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
const actionBody = (action, signature, nonce) => ({
  signer: signer.publicKey(), signature, challenge: nonce, ...(action === 'decline' ? { reason: bodyEdges.declineReason } : {}),
});

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-challenge-edges-sig-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [{
    id: JOB, accessToken: 'tok-sig', network: 'testnet', accountId: owner.publicKey(),
    txHash: Buffer.from(tx.hash()).toString('hex'), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
    status: 'pending_signatures', createdAt: new Date().toISOString(), maxTimeUnix: Math.floor(Date.now() / 1000) + 3600,
    signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
  }] }));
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
    try { await fetch(`${BASE}/${JOB}`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

for (const action of ACTIONS) {
  test(`${action}: gueltige Signatur mit Randzeichen 403 invalid_signature, Nonce verbraucht`, async () => {
    for (const e of bodyEdges.edges) {
      const ch = await post(`${BASE}/${JOB}/challenge`, { signer: signer.publicKey() });
      assert.equal(ch.status, 200, `Challenge: ${e.label}`);
      const nonce = ch.body.challenge;
      const valid = sign(signer, nonce, action);
      const r = await post(`${BASE}/${JOB}/${action}`, actionBody(action, `${e.prefix}${valid}${e.suffix}`, nonce));
      assert.equal(r.status, 403, `${action}: ${e.label}`);
      assert.equal(r.body.error, 'invalid_signature', `${action}: ${e.label}`);
      const again = await post(`${BASE}/${JOB}/${action}`, actionBody(action, valid, nonce));
      assert.equal(again.status, 400, `${action}: ${e.label} danach`);
      assert.equal(again.body.error, 'challenge_missing_or_expired', `${action}: ${e.label} danach`);
    }
  });
}
