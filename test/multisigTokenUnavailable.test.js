// SGB-2 Server (Node): Der Token-Abruf antwortet fuer einen Job ohne brauchbares Token nicht mit 200, sondern nach
// Challenge-, Signatur- und Signer-Pruefung mit 409 token_unavailable. Vorher kam 200 ohne Feld (Node) bzw. mit
// leerem String (PHP). Detail und Merge vergleichen nur mit einem gespeicherten String-Token; aus einem Wert, der
// kein String ist, entsteht kein vergleichbarer Header mehr (String(['tok-a']) war 'tok-a'). Der Header verliert am
// Rand nur Leerzeichen und Tab, ein NBSP gilt nicht (vorher JS-trim). Faelle aus test/assets/job-token-cases.json,
// gleich in test/multisigTokenUnavailable.test.php. Horizon per test/helpers/horizonAccountsMock.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { challengeMessage } = require('../services/challengeStore.js');

const PORT = 3957;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'job-token-cases.json'), 'utf8'));

const owner = Keypair.random();
const zeroWeight = Keypair.random();
const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(3600)
  .build();

const jobId = (i) => `st-${i}`;
const validIndex = fixture.stored.findIndex((s) => s.value === 'tok-valid');
const missingIndex = fixture.stored.findIndex((s) => s.omit);

let server;
let dataDir;

const post = async (url, body, headers = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const get = async (url, headers = {}) => {
  const res = await fetch(url, { headers });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const challenge = async (id, kp) => (await post(`${BASE}/${id}/challenge`, { signer: kp.publicKey() })).body.challenge;
const sign = (kp, nonce, purpose = 'token') => Buffer.from(kp.sign(challengeMessage(nonce, purpose))).toString('base64');
const requestToken = async (id, kp = owner, purpose = 'token') => {
  const nonce = await challenge(id, kp);
  assert.ok(nonce, 'Challenge ausgestellt');
  return post(`${BASE}/${id}/token`, { signer: kp.publicKey(), signature: sign(kp, nonce, purpose), challenge: nonce });
};

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-token-unavailable-'));
  const dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  const items = fixture.stored.map((s, i) => {
    const job = {
      id: jobId(i), network: 'testnet', accountId: owner.publicKey(),
      txHash: Buffer.from(tx.hash()).toString('hex'), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
      status: 'pending_signatures', createdAt: new Date().toISOString(), maxTimeUnix: Math.floor(Date.now() / 1000) + 3600,
      signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
    };
    if (!s.omit) job.accessToken = s.value;
    return job;
  });
  fs.writeFileSync(dbPath, JSON.stringify({ items }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: zeroWeight.publicKey(), weight: 0 }],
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
    try { await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Fixture: gueltiges Token und fehlendes Token vorhanden', () => {
  assert.ok(validIndex >= 0);
  assert.ok(missingIndex >= 0);
});

// Reihenfolge: Signatur und Signer werden vor dem Token geprueft, ein Job ohne Token verraet das nicht vorher.
test('Job ohne Token: falscher Zweck bleibt 403 invalid_signature, Signer mit Gewicht 0 bleibt 403 forbidden', async () => {
  const wrong = await requestToken(jobId(missingIndex), owner, 'decline');
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, 'invalid_signature');
  const zero = await requestToken(jobId(missingIndex), zeroWeight);
  assert.equal(zero.status, 403);
  assert.equal(zero.body.error, 'forbidden');
});

fixture.stored.forEach((s, i) => {
  test(`Token-Abruf, gespeichert ${s.name}: ${s.token === 'ok' ? '200 mit genau diesem Token' : '409 token_unavailable'}`, async () => {
    const res = await requestToken(jobId(i));
    if (s.token === 'ok') {
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { accessToken: s.value });
      // Positivprobe: das ausgegebene Token oeffnet Detail und Merge (Merge ohne signedXdr: 400 nach der Token-Pruefung).
      const detail = await get(`${BASE}/${jobId(i)}`, { 'x-job-token': s.value });
      assert.equal(detail.status, 200);
      const merge = await post(`${BASE}/${jobId(i)}/merge-signed-xdr`, {}, { 'x-job-token': s.value });
      assert.equal(merge.status, 400);
      assert.equal(merge.body.error, 'invalid_xdr');
    } else {
      assert.equal(res.status, 409);
      assert.deepEqual(res.body, { ok: false, error: 'token_unavailable' });
    }
  });

  for (const header of s.probeHeaders || []) {
    test(`gespeichert ${s.name}: Header ${JSON.stringify(header)} oeffnet weder Detail noch Merge (403)`, async () => {
      const detail = await get(`${BASE}/${jobId(i)}`, { 'x-job-token': header });
      assert.equal(detail.status, 403);
      assert.equal(detail.body.error, 'forbidden');
      const merge = await post(`${BASE}/${jobId(i)}/merge-signed-xdr`, {}, { 'x-job-token': header });
      assert.equal(merge.status, 403);
      assert.equal(merge.body.error, 'forbidden');
    });
  }
});

// SGD-18: Auch nach 409 token_unavailable ist die Nonce verbraucht, derselbe Request ergibt danach 400. Nur der
// Token-Abruf kennt 409 token_unavailable, Ablehnen und Loeschen nicht (dort deckt challengeCases den Verbrauch ab).
test('Job ohne Token: nach 409 token_unavailable ist die Nonce verbraucht, derselbe Request ergibt 400', async () => {
  const id = jobId(missingIndex);
  const nonce = await challenge(id, owner);
  assert.ok(nonce, 'Challenge ausgestellt');
  const body = { signer: owner.publicKey(), signature: sign(owner, nonce), challenge: nonce };
  const first = await post(`${BASE}/${id}/token`, body);
  assert.equal(first.status, 409);
  assert.deepEqual(first.body, { ok: false, error: 'token_unavailable' });
  const replay = await post(`${BASE}/${id}/token`, body);
  assert.equal(replay.status, 400);
  assert.deepEqual(replay.body, { ok: false, error: 'challenge_missing_or_expired' });
});

test('gespeichert fehlend: ohne Header und mit leerem Header kein Zugriff (403)', async () => {
  for (const headers of [{}, { 'x-job-token': '' }]) {
    assert.equal((await get(`${BASE}/${jobId(missingIndex)}`, headers)).status, 403);
    assert.equal((await post(`${BASE}/${jobId(missingIndex)}/merge-signed-xdr`, {}, headers)).status, 403);
  }
});

for (const p of fixture.provided) {
  test(`Header ${p.name} zum gueltigen Token: Detail ${p.status}, Merge ${p.status === 200 ? '400 invalid_xdr' : '403'}`, async () => {
    const headers = p.omit ? {} : { 'x-job-token': p.header };
    const detail = await get(`${BASE}/${jobId(validIndex)}`, headers);
    assert.equal(detail.status, p.status);
    const merge = await post(`${BASE}/${jobId(validIndex)}/merge-signed-xdr`, {}, headers);
    if (p.status === 200) {
      assert.equal(merge.status, 400);
      assert.equal(merge.body.error, 'invalid_xdr');
    } else {
      assert.equal(merge.status, 403);
      assert.equal(merge.body.error, 'forbidden');
    }
  });
}
