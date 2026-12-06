// Feature 31.10.: Ablehnen einzelner Multisig-Jobs (Node). Loeschen: test/multisigDelete.test.js.
// Pendant: test/multisigDecline.test.php (dort auch der volle Ablauf mit vorbelegtem Signer-Cache).
// J2: Grund Pflicht (Fixture test/assets/decline-reason.json), vor dem Verbrauch der Challenge geprueft, gespeichert
// in declinedSigners[].reason, ungueltige Altwerte beim Lesen und Schreiben der Jobdatei verworfen.
// Horizon per test/helpers/horizonAccountsMock.js: Das Job-Konto existiert mit sich selbst als einzigem Signer,
// kein Test fragt das echte Testnet (frueher lieferte dort ein 404 fuer das Zufallskonto das 403).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const {
  DECLINE_REASON_MAX, DECLINE_REASON_MIN, applyDecline, dropDeclinesOfCollected, normalizeDeclineReason, sanitizeDeclinedSigners,
} = require('../services/multisigDecline.js');
const reasonFixture = require('./assets/decline-reason.json');

const REASON = 'Testgrund fuer die Ablehnung';

const signers = (...w) => w.map((weight, i) => ({ publicKey: `S${i}`, weight }));

test('applyDecline: bleibt offen, solange die uebrigen Signer das Gewicht erreichen', () => {
  const r = applyDecline({ requiredWeight: 2, status: 'pending_signatures' }, 'S1', signers(1, 1, 1), 'now', 'Grund eins');
  assert.equal(r.status, 'pending_signatures');
  assert.equal(r.possibleWeight, 2);
  assert.deepEqual(r.declinedSigners, [{ publicKey: 'S1', at: 'now', reason: 'Grund eins' }]);
});

test('applyDecline: abgelehnt, wenn das Gewicht nicht mehr reicht; doppelte Ablehnung zaehlt einmal', () => {
  const first = applyDecline({ requiredWeight: 2, status: 'pending_signatures' }, 'S1', signers(1, 1, 1), 't1', 'Grund eins');
  const second = applyDecline({ requiredWeight: 2, status: first.status, declinedSigners: first.declinedSigners }, 'S2', signers(1, 1, 1), 't2', 'Grund zwei');
  assert.equal(second.status, 'rejected');
  const again = applyDecline({ requiredWeight: 2, status: 'pending_signatures', declinedSigners: first.declinedSigners }, 'S1', signers(1, 1, 1), 't3', 'neuer Grund');
  assert.equal(again.declinedSigners.length, 1);
  assert.equal(again.declinedSigners[0].at, 't3');
  // J2: erneutes Ablehnen ersetzt den Grund
  assert.equal(again.declinedSigners[0].reason, 'neuer Grund');
});

test('applyDecline: ohne bekanntes requiredWeight nie abgelehnt, Signer mit Gewicht 0 zaehlen nicht', () => {
  assert.equal(applyDecline({ requiredWeight: 0, status: 'pending_signatures' }, 'S0', signers(1), 'x', 'abc').status, 'pending_signatures');
  assert.equal(applyDecline({ requiredWeight: 1, status: 'pending_signatures' }, 'S0', signers(1, 0), 'x', 'abc').status, 'rejected');
});

test('dropDeclinesOfCollected: wer signiert hat, lehnt nicht mehr ab', () => {
  assert.deepEqual(dropDeclinesOfCollected([{ publicKey: 'A' }, { publicKey: 'B' }], [{ publicKey: 'B' }]), [{ publicKey: 'A' }]);
  // J2: der Grund faellt mit der Ablehnung weg, der andere bleibt
  assert.deepEqual(
    dropDeclinesOfCollected([{ publicKey: 'A', reason: 'Grund A' }, { publicKey: 'B', reason: 'Grund B' }], [{ publicKey: 'B' }]),
    [{ publicKey: 'A', reason: 'Grund A' }],
  );
});

test('J2: Fixture decline-reason.json (Laenge, NFC, trim, Steuer-, Bidi- und unsichtbare Zeichen, Secret Key)', () => {
  assert.equal(DECLINE_REASON_MIN, reasonFixture.min);
  assert.equal(DECLINE_REASON_MAX, reasonFixture.max);
  for (const c of reasonFixture.cases) assert.equal(normalizeDeclineReason(c.input), c.expect, c.name);
  // Nur Node: einzelne Surrogate (in JSON fuer PHP nicht darstellbar, PHP lehnt den Body vorher ab)
  assert.equal(normalizeDeclineReason('abc\ud800def'), null);
});

test('J2: Bereinigung verwirft ungueltige und nicht normalisierte Gruende, die Ablehnungen bleiben', () => {
  assert.deepEqual(sanitizeDeclinedSigners([
    { publicKey: 'A', at: 't', reason: 'a\u202Eb c' },
    { publicKey: 'B', at: 't', reason: 'gueltig' },
    { publicKey: 'C', at: 't', reason: ' nicht getrimmt ' },
    { publicKey: 'D', at: 't' },
  ]), [{ publicKey: 'A', at: 't' }, { publicKey: 'B', at: 't', reason: 'gueltig' }, { publicKey: 'C', at: 't' }, { publicKey: 'D', at: 't' }]);
});

const PORT = 3921;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const owner = Keypair.random();
const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(3600)
  .build();
const baseJob = (id, status, token) => ({
  id,
  accessToken: token,
  network: 'testnet',
  accountId: owner.publicKey(),
  txHash: Buffer.from(tx.hash()).toString('hex'),
  txXdrOriginal: tx.toXDR(),
  txXdrCurrent: tx.toXDR(),
  status,
  createdAt: new Date().toISOString(),
  maxTimeUnix: Math.floor(Date.now() / 1000) + 3600,
  signers: [{ publicKey: owner.publicKey(), weight: 1 }],
  requiredWeight: 1,
  collectedSigners: [],
  collectedWeight: 0,
});

const ALT_B = Keypair.random().publicKey();
const ALT_C = Keypair.random().publicKey();
let server;
let dataDir;
let dbPath;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-decline-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [
    baseJob('offen', 'pending_signatures', 'tok-offen'), baseJob('alt', 'expired', 'tok-alt'),
    // J2: Altwerte, ein Grund mit Bidi-Steuerzeichen und ein gueltiger
    { ...baseJob('altgrund', 'pending_signatures', 'tok-altgrund'), declinedSigners: [
      { publicKey: ALT_B, at: new Date().toISOString(), reason: 'Zahle an \u202EKCBAG' },
      { publicKey: ALT_C, at: new Date().toISOString(), reason: 'gueltiger Grund' },
    ] },
  ] }));
  const accountsPath = path.join(dataDir, 'accounts.json');
  // Sequence 100: die Job-Transaktion (101) ist nicht verbraucht.
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: { signers: [{ key: owner.publicKey(), weight: 1 }], thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, sequence: '100' },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try {
      await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('server did not start');
});

test.after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const signChallenge = (kp, challenge, purpose = 'decline') => {
  const nonce = Buffer.from(challenge, 'base64');
  const data = purpose === null ? nonce : Buffer.concat([Buffer.from(`skm:${purpose}:`), nonce]);
  return Buffer.from(kp.sign(data)).toString('base64');
};

test('Ablehnen ohne Challenge -> 400, mit falscher Signatur -> 403', async () => {
  const signer = Keypair.random();
  let res = await post(`${BASE}/offen/decline`, { signer: signer.publicKey(), signature: 'AAAA', reason: REASON });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'challenge_missing_or_expired');
  const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: signer.publicKey() });
  res = await post(`${BASE}/offen/decline`, { signer: signer.publicKey(), signature: signChallenge(Keypair.random(), ch.challenge), challenge: ch.challenge, reason: REASON });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'invalid_signature');
});

test('Ablehnen: Signatur gueltig, aber kein Signer des Kontos -> 403, Job unveraendert', async () => {
  const stranger = Keypair.random();
  const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: stranger.publicKey() });
  const res = await post(`${BASE}/offen/decline`, { signer: stranger.publicKey(), signature: signChallenge(stranger, ch.challenge), challenge: ch.challenge, reason: REASON });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'forbidden');
  const stored = JSON.parse(fs.readFileSync(dbPath, 'utf8')).items.find((j) => j.id === 'offen');
  assert.equal(stored.declinedSigners, undefined);
});

test('Ablehnen: Token-Signatur und Rohsignatur der Nonce gelten nicht als Ablehnung', async () => {
  const signer = Keypair.random();
  for (const purpose of ['token', null]) {
    const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: signer.publicKey() });
    const res = await post(`${BASE}/offen/decline`, { signer: signer.publicKey(), signature: signChallenge(signer, ch.challenge, purpose), challenge: ch.challenge, reason: REASON });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'invalid_signature');
  }
});

// Token-Endpunkt: Der Zufalls-Signer ist kein Signer des Job-Kontos, eine gueltige Signatur endet bei
// 403 forbidden. Entscheidend ist, dass sie die Signaturpruefung besteht (nicht
// invalid_signature), waehrend Rohsignatur und decline-Signatur dort scheitern.
test('Token: skm:token: besteht die Signaturpruefung, Rohsignatur und decline-Signatur nicht', async () => {
  const signer = Keypair.random();
  const token = async (purpose) => {
    const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: signer.publicKey() });
    return post(`${BASE}/offen/token`, { signer: signer.publicKey(), signature: signChallenge(signer, ch.challenge, purpose), challenge: ch.challenge });
  };
  const ok = await token('token');
  assert.equal(ok.status, 403);
  assert.equal(ok.body.error, 'forbidden');
  for (const purpose of [null, 'decline']) {
    const res = await token(purpose);
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'invalid_signature');
  }
});

test('Ablehnen: Challenge ist einmalig und an den Job gebunden', async () => {
  const signer = Keypair.random();
  const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: signer.publicKey() });
  const sig = signChallenge(signer, ch.challenge);
  await post(`${BASE}/offen/decline`, { signer: signer.publicKey(), signature: sig, challenge: ch.challenge, reason: REASON });
  const again = await post(`${BASE}/offen/decline`, { signer: signer.publicKey(), signature: sig, challenge: ch.challenge, reason: REASON });
  assert.equal(again.status, 400);
  assert.equal(again.body.error, 'challenge_missing_or_expired');
  const { body: other } = await post(`${BASE}/offen/challenge`, { signer: signer.publicKey() });
  const elsewhere = await post(`${BASE}/alt/decline`, { signer: signer.publicKey(), signature: signChallenge(signer, other.challenge), challenge: other.challenge, reason: REASON });
  assert.equal(elsewhere.status, 400);
});

test('Ablehnen: Eingaben ohne String -> 400', async () => {
  const res = await post(`${BASE}/offen/decline`, { signer: 42, signature: ['x'] });
  assert.equal(res.status, 400);
});

test('J2: Altwerte beim Lesen verworfen (Liste), gueltige bleiben', async () => {
  const list = await (await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`)).json();
  const alt = list.find((j) => j.id === 'altgrund');
  assert.equal(alt.declinedSigners[0].publicKey, ALT_B);
  assert.ok(!('reason' in alt.declinedSigners[0]));
  assert.equal(alt.declinedSigners[1].reason, 'gueltiger Grund');
});

test('J2: ungueltiger Grund -> 400 invalid_reason vor dem Verbrauch der Challenge, dieselbe Nonce gilt danach', async () => {
  const { body: ch } = await post(`${BASE}/offen/challenge`, { signer: owner.publicKey() });
  const body = { signer: owner.publicKey(), signature: signChallenge(owner, ch.challenge), challenge: ch.challenge };
  for (const [label, bad] of [['fehlt', undefined], ['zu kurz', 'ok'], ['Bidi', 'Zahle an \u202EKCBAG'], ['Secret Key', 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y'],
    ['Secret Key mit Bindestrichen (J-1)', 'SDAI-DSY2-LAXR-5HPE-J2CK-WQ3Q-V67V-PYLX-B6C2-ATBY-3J7V-RKT6-YD7S-YV6Y'],
    ['unsichtbar (J-3)', '\u3164\u3164\u3164'], ['Zahl', 42]]) {
    const res = await post(`${BASE}/offen/decline`, bad === undefined ? body : { ...body, reason: bad });
    assert.equal(res.status, 400, label);
    assert.equal(res.body.error, 'invalid_reason', label);
  }
  const stored = () => JSON.parse(fs.readFileSync(dbPath, 'utf8')).items;
  assert.equal(stored().find((j) => j.id === 'offen').declinedSigners, undefined);
  // Der Owner ist einziger Signer (Gewicht 1 von 1): seine Ablehnung beendet den Job.
  const res = await post(`${BASE}/offen/decline`, { ...body, reason: '  Betrag stimmt nicht\u00a0 ' });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'rejected');
  assert.equal(res.body.declinedSigners[0].reason, 'Betrag stimmt nicht');
  const items = stored();
  assert.equal(items.find((j) => j.id === 'offen').declinedSigners[0].reason, 'Betrag stimmt nicht');
  // J-2 (Entscheidung Michael 06.12.): Die Liste ist ohne Token lesbar und liefert den Grund bewusst mit; der Hilfetext
  // im Dialog sagt das. Aendert sich das, muessen Text, SECURITY.md und Datenschutztext mit.
  const list = await (await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`)).json();
  assert.equal(list.find((j) => j.id === 'offen').declinedSigners[0].reason, 'Betrag stimmt nicht');
  // Beim Schreiben der Datei: ungueltiger Altgrund entfernt, gueltiger bleibt
  const alt = items.find((j) => j.id === 'altgrund');
  assert.ok(!('reason' in alt.declinedSigners[0]));
  assert.equal(alt.declinedSigners[1].reason, 'gueltiger Grund');
});

// Loeschen einzelner Jobs (C1, signierte Challenge mit Zweck delete): test/multisigDelete.test.js.

// C2: server.js haengt den eigenen Limiter an /challenge. Am Ende der Datei, weil das
// Budget danach verbraucht ist; die Tests davor haben schon einige Challenges geholt.
test('Challenge: spaetestens nach 20 Anfragen je Minute 429 too_many_requests mit retryAfter', async () => {
  const signer = Keypair.random().publicKey();
  let res;
  for (let i = 0; i <= 20; i += 1) {
    res = await post(`${BASE}/offen/challenge`, { signer });
    if (res.status === 429) break;
    assert.equal(res.status, 200);
  }
  assert.equal(res.status, 429);
  assert.equal(res.body.error, 'too_many_requests');
  assert.ok(res.body.retryAfter >= 1);
});
