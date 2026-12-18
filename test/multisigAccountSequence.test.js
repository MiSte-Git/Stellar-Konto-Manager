// Review SGG-1 und SGG-2 (Node): Rohwert der Konto-Sequence in Schreib- und Lesewegen. Je Rohwert aus
// test/assets/account-sequence-routes.json ein frischer Server: Anlegen, Merge (mit und ohne neue Signatur), Lesen
// (Detail) und Loeschen durch die echten Routen; geprueft werden Antwort, Datei, Sendeversuche und Abrufe
// GET /transactions/{hash}. Unbekannte Sequence (fehlt, null, Bruch, fuehrende Null, hex, Exponent, Text) fuehrt nie zu
// Anlage, Signaturaenderung, Senden oder Marker; danach mit gueltiger verbrauchter Sequence genau ein Hashabruf.
// Kontodaten kommen ueber accounts().accountId().call() aus test/helpers/horizonAccountsMock.js, also roh wie von
// Horizon (nicht ueber AccountResponse). Pendant: test/multisigAccountSequence.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3993;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'account-sequence-routes.json'), 'utf8'));
const NOW = Math.floor(Date.now() / 1000);
const iso = (unix) => new Date(unix * 1000).toISOString();
const hashOf = (tx) => Buffer.from(tx.hash()).toString('hex');

function buildTx(owner, maxTime, sign) {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), String(BigInt(fixture.txSequence) - 1n)), {
    fee: '1000', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime },
  }).addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' })).build();
  if (sign) tx.sign(owner);
  return tx;
}
function storedJob(id, owner, tx, maxTime) {
  return {
    id, accessToken: `tok-${id}`, network: 'testnet', accountId: owner.publicKey(),
    txHash: hashOf(tx), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
    status: 'pending_signatures', createdAt: iso(NOW - 60), maxTimeUnix: maxTime,
    signers: [{ publicKey: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
    requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
  };
}
function accountRecord(owner, value) {
  const acc = {
    // Review SGH-7: Gewicht bei Horizon (2) anders als im gespeicherten Job (1); uebernaehme ein abgewiesener Merge die
    // geladenen Signer, faende der Vergleich mit dem Vorher-Abbild das.
    signers: [{ key: owner.publicKey(), weight: 2 }],
    thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 },
  };
  if (!value.missing) acc.sequence = value.raw;
  return acc;
}

async function start(files) {
  const server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: files.dataDir, MULTISIG_DB_PATH: files.db,
      SKM_TEST_HORIZON_ACCOUNTS: files.accounts, SKM_TEST_HORIZON_TXS: files.txs, SKM_TEST_HORIZON_TX_LOG: files.txLog,
      SKM_TEST_HORIZON_ROOT: files.root, SKM_TEST_SUBMIT_HASH: 'actual', SKM_TEST_SUBMIT_LOG: files.submitLog,
      SKM_TEST_NO_JOB_CREATE_LIMIT: '1',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 150; i += 1) {
    try { await fetch(`${BASE}?network=testnet&accountId=${Keypair.random().publicKey()}`); return server; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  server.kill();
  throw new Error('server did not start');
}
async function stopServer(server) {
  server.kill();
  await new Promise((r) => server.once('exit', r));
}

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const allJobs = (files) => JSON.parse(fs.readFileSync(files.db, 'utf8')).items;
const post = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const detail = async (id) => {
  const r = await fetch(`${BASE}/${id}`, { headers: { 'x-job-token': `tok-${id}` } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const withChallenge = async (id, kp, purpose) => {
  const { body } = await post(`${BASE}/${id}/challenge`, { signer: kp.publicKey() });
  const data = Buffer.concat([Buffer.from(`skm:${purpose}:`), Buffer.from(body.challenge, 'base64')]);
  return post(`${BASE}/${id}/${purpose}`, { signer: kp.publicKey(), signature: Buffer.from(kp.sign(data)).toString('base64'), challenge: body.challenge });
};

// Stand eines Rohwerts: vier Konten (Anlegen, Merge, Merge ohne neue Signatur, Lesen), drei gespeicherte Jobs.
function setup(value, maxTime) {
  const owners = { create: Keypair.random(), merge: Keypair.random(), mergeNoNew: Keypair.random(), read: Keypair.random() };
  const txs = {
    create: buildTx(owners.create, maxTime, true),
    merge: buildTx(owners.merge, maxTime, false),
    mergeNoNew: buildTx(owners.mergeNoNew, maxTime, true),
    read: buildTx(owners.read, maxTime, false),
  };
  const jobs = {
    merge: storedJob('merge', owners.merge, txs.merge, maxTime),
    mergeNoNew: storedJob('merge-no-new', owners.mergeNoNew, txs.mergeNoNew, maxTime),
    read: storedJob('read', owners.read, txs.read, maxTime),
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-accseq-'));
  const files = {
    dataDir,
    db: path.join(dataDir, 'multisig_jobs.json'),
    accounts: path.join(dataDir, 'accounts.json'),
    txs: path.join(dataDir, 'txs.json'),
    root: path.join(dataDir, 'root.json'),
    txLog: path.join(dataDir, 'tx.log'),
    submitLog: path.join(dataDir, 'submit.log'),
  };
  fs.writeFileSync(files.db, JSON.stringify({ items: Object.values(jobs) }));
  fs.writeFileSync(files.accounts, JSON.stringify(Object.fromEntries(Object.values(owners).map((o) => [o.publicKey(), accountRecord(o, value)]))));
  fs.writeFileSync(files.txs, JSON.stringify(Object.fromEntries(Object.values(txs).map((t) => [hashOf(t), { notFound: true }]))));
  fs.writeFileSync(files.root, JSON.stringify({ history_latest_ledger_closed_at: iso(NOW - 5).replace('.000Z', 'Z') }));
  return { owners, txs, jobs, files };
}

const submitsSince = (files, before) => readLines(files.submitLog).length - before;
const lookupsOf = (files, tx) => readLines(files.txLog).filter((h) => h === hashOf(tx)).length;

for (const value of fixture.values) {
  const e = fixture.expectedByClass[value.class];
  test(`SGG-1/2 Konto-Sequence ${value.name} (${value.class})`, async () => {
    const s = setup(value, NOW + 3600);
    let server = await start(s.files);
    try {
      // Anlegen
      let before = readLines(s.files.submitLog).length;
      const created = await post(BASE, { network: 'testnet', accountId: s.owners.create.publicKey(), txXdr: s.txs.create.toXDR() });
      assert.equal(created.status, e.create.status, `Anlegen: ${JSON.stringify(created.body)}`);
      if (e.create.error) assert.equal(created.body.error, e.create.error, 'Anlegen: Fehlercode');
      if (e.create.jobStatus) assert.equal(created.body.status, e.create.jobStatus, 'Anlegen: Status in der Antwort');
      assert.equal(submitsSince(s.files, before), e.create.submits, 'Anlegen: Sendeversuche');
      const createdJob = allJobs(s.files).find((j) => j.accountId === s.owners.create.publicKey());
      if (e.create.stored === null) assert.equal(createdJob, undefined, 'Anlegen: kein Job in der Datei');
      else assert.equal(createdJob?.status, e.create.stored, 'Anlegen: Status in der Datei');

      // Merge mit neuer Signatur und ohne neue Signatur
      for (const [key, id, signedXdr] of [
        ['merge', 'merge', (() => { const t = TransactionBuilder.fromXDR(s.txs.merge.toXDR(), Networks.TESTNET); t.sign(s.owners.merge); return t.toXDR(); })()],
        ['mergeNoNew', 'merge-no-new', s.txs.mergeNoNew.toXDR()],
      ]) {
        const exp = e[key];
        before = readLines(s.files.submitLog).length;
        const res = await post(`${BASE}/${id}/merge-signed-xdr`, { signedXdr }, { 'x-job-token': `tok-${id}` });
        assert.equal(res.status, exp.status, `${key}: ${JSON.stringify(res.body)}`);
        if (exp.error) assert.equal(res.body.error, exp.error, `${key}: Fehlercode`);
        if (exp.jobStatus) assert.equal(res.body.status, exp.jobStatus, `${key}: Status in der Antwort`);
        assert.equal(submitsSince(s.files, before), exp.submits, `${key}: Sendeversuche`);
        const st = allJobs(s.files).find((j) => j.id === id);
        assert.equal(st.status, exp.stored, `${key}: Status in der Datei`);
        if (exp.xdrUnchanged) assert.equal(st.txXdrCurrent, s.jobs[key].txXdrCurrent, `${key}: Signaturen unveraendert`);
        // Review SGH-7: abgewiesener Merge (unbekannte Sequence) laesst den ganzen Job unveraendert, wie PHP.
        if (value.class === 'unknown') assert.deepEqual(st, s.jobs[key], `${key}: Job in der Datei unveraendert`);
      }

      // Lesen und Loeschen durch die echten Lesewege
      const read = await detail('read');
      assert.equal(read.status, 200);
      assert.equal(read.body.id, 'read', 'Lesen: Job');
      assert.equal(read.body.status, e.read.status, 'Lesen: Status');
      assert.equal(Boolean(read.body.ledgerCheckedAt), e.read.ledgerChecked, 'Lesen: Marker ledgerCheckedAt');
      assert.equal(read.body.ledgerCheckPending === true, e.read.ledgerCheckPending, 'Lesen: ledgerCheckPending');
      assert.equal(lookupsOf(s.files, s.txs.read), e.read.lookups, 'Lesen: Abrufe der Transaktion');
      const storedRead = allJobs(s.files).find((j) => j.id === 'read');
      assert.equal(Boolean(storedRead.ledgerCheckedAt), e.read.ledgerChecked, 'Lesen: Marker in der Datei');
      const del = await withChallenge('read', s.owners.read, 'delete');
      assert.equal(del.status, e.delete.status, `Loeschen: ${JSON.stringify(del.body)}`);
      if (e.delete.error) assert.equal(del.body.error, e.delete.error, 'Loeschen: Fehlercode');
      assert.ok(allJobs(s.files).find((j) => j.id === 'read'), 'Loeschen: Job bleibt');

      // Danach gueltige verbrauchte Sequence: der Leseweg prueft jetzt genau einmal per Hash.
      if (value.class === 'unknown') {
        await stopServer(server);
        const accs = JSON.parse(fs.readFileSync(s.files.accounts, 'utf8'));
        accs[s.owners.read.publicKey()].sequence = fixture.txSequence;
        fs.writeFileSync(s.files.accounts, JSON.stringify(accs));
        server = await start(s.files);
        const again = await detail('read');
        assert.equal(again.status, 200, 'erneut lesen: 200');
        assert.equal(again.body.id, 'read', 'erneut lesen: Job');
        assert.equal(again.body.status, fixture.afterConsumed.status, 'erneut lesen: Status');
        assert.equal(lookupsOf(s.files, s.txs.read), fixture.afterConsumed.lookups, 'erneut lesen: genau ein Hashabruf');
      }
      assert.equal(readLines(s.files.submitLog).length, e.create.submits + e.merge.submits + e.mergeNoNew.submits, 'Sendeversuche gesamt');
    } finally {
      await stopServer(server);
      fs.rmSync(s.files.dataDir, { recursive: true, force: true });
    }
  });
}

test('SGG-1: unbekannte Sequence und Zeitgrenze sicher vorbei: expired entscheidet wie bisher (409)', async () => {
  const x = fixture.expiredUnknown;
  const s = setup({ missing: true }, NOW - x.maxTimeAgoSeconds);
  const server = await start(s.files);
  try {
    const created = await post(BASE, { network: 'testnet', accountId: s.owners.create.publicKey(), txXdr: s.txs.create.toXDR() });
    assert.equal(created.status, x.create.status, JSON.stringify(created.body));
    assert.equal(created.body.error, x.create.error);
    assert.equal(created.body.status, x.create.jobStatus);
    const signed = TransactionBuilder.fromXDR(s.txs.merge.toXDR(), Networks.TESTNET);
    signed.sign(s.owners.merge);
    const merged = await post(`${BASE}/merge/merge-signed-xdr`, { signedXdr: signed.toXDR() }, { 'x-job-token': 'tok-merge' });
    assert.equal(merged.status, x.merge.status, JSON.stringify(merged.body));
    assert.equal(merged.body.error, x.merge.error);
    assert.equal(allJobs(s.files).find((j) => j.id === 'merge').status, x.merge.stored);
    assert.equal(readLines(s.files.submitLog).length, x.submits, 'nie gesendet');
  } finally {
    await stopServer(server);
    fs.rmSync(s.files.dataDir, { recursive: true, force: true });
  }
});
