// Review SGF-15 (Node): Wirkung des ersten Lesens je Route. Jeder Fall startet aus einem frischen, zeitlich stimmigen
// Stand (eigener Serverstart, nur dieser Job in der Datei), einmal mit dem Detail zuerst und einmal mit der Liste
// zuerst. Antwort und Datei werden direkt nach dem ersten GET geprueft: Marker ledgerCheckedAt, gespeicherter Status,
// ledgerCheckPending, Anzahl GET /transactions/{hash}, liveCheckIncomplete der Liste, nie ein Submit. Dazu Wettlaeufe
// waehrend des Ledger-Abrufs (Statuswechsel per Merge, Loeschen per Route): die alte Klaerung ueberschreibt nichts.
// Faelle aus test/assets/external-submit.json (firstReadCases, firstReadRaceCases, Erklaerung _firstReadComment).
// Horizon per test/helpers/horizonAccountsMock.js. Pendant: test/multisigFirstRead.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

const PORT = 3994;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'external-submit.json'), 'utf8'));
const NOW = Math.floor(Date.now() / 1000);
const LEDGER_AT = NOW - 5;
const iso = (unix) => new Date(unix * 1000).toISOString();

const hashOf = (tx) => Buffer.from(tx.hash()).toString('hex');

// Stand eines Falls: Konto, Transaktion, Job, Horizon-Daten.
function setup(c, id) {
  const owner = Keypair.random();
  const cosigner = Keypair.random();
  const foreign = Keypair.random();
  const maxTime = LEDGER_AT - c.maxTimeBeforeLedger;
  const op = Operation.payment({
    destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1',
    ...(c.foreignSource ? { source: foreign.publicKey() } : {}),
  });
  const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), {
    fee: '1000', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime },
  }).addOperation(op).build();
  tx.sign(owner);
  const required = c.threshold === 'below' ? 2 : 1;
  const job = {
    id, accessToken: `tok-${id}`, network: 'testnet', accountId: owner.publicKey(),
    txHash: hashOf(tx), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
    status: c.storedStatus, createdAt: iso(maxTime - 3600), maxTimeUnix: maxTime,
    signers: [{ publicKey: owner.publicKey(), weight: 1, type: 'ed25519_public_key' }, { publicKey: cosigner.publicKey(), weight: 1, type: 'ed25519_public_key' }],
    requiredWeight: required, collectedSigners: [{ publicKey: owner.publicKey(), weight: 1 }], collectedWeight: 1,
    ...(c.foreignSource ? { foreignOpSources: [foreign.publicKey()] } : {}),
  };
  const account = {
    signers: [{ key: owner.publicKey(), weight: 1 }, { key: cosigner.publicKey(), weight: 1 }],
    thresholds: { low_threshold: required, med_threshold: required, high_threshold: required },
  };
  if (c.accountSequence !== null) account.sequence = c.accountSequence;
  const root = c.ledger === 'error' ? { status: 503 }
    : { history_latest_ledger_closed_at: c.ledger === 'unreadable' ? 'kein Datum' : iso(LEDGER_AT).replace('.000Z', 'Z') };
  if (c.delayMs) root.delayMs = c.delayMs;
  const txs = { [job.txHash]: c.horizon?.notFound ? { notFound: true } : (c.horizon || { notFound: true }) };
  return { owner, tx, job, account, root, txs };
}

// Frischer Server nur mit diesem Job.
async function start(state) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-firstread-'));
  const files = {
    dataDir,
    db: path.join(dataDir, 'multisig_jobs.json'),
    accounts: path.join(dataDir, 'accounts.json'),
    txs: path.join(dataDir, 'txs.json'),
    root: path.join(dataDir, 'root.json'),
    rootLog: path.join(dataDir, 'root.log'),
    release: path.join(dataDir, 'release'),
    txLog: path.join(dataDir, 'tx.log'),
    submitLog: path.join(dataDir, 'submit.log'),
  };
  fs.writeFileSync(files.db, JSON.stringify({ items: [state.job] }));
  fs.writeFileSync(files.accounts, JSON.stringify({ [state.owner.publicKey()]: state.account }));
  fs.writeFileSync(files.txs, JSON.stringify(state.txs));
  fs.writeFileSync(files.root, JSON.stringify(state.root));
  const server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: files.db,
      SKM_TEST_HORIZON_ACCOUNTS: files.accounts, SKM_TEST_HORIZON_TXS: files.txs, SKM_TEST_HORIZON_TX_LOG: files.txLog,
      SKM_TEST_HORIZON_ROOT: files.root, SKM_TEST_HORIZON_ROOT_LOG: files.rootLog, SKM_TEST_SUBMIT_HASH: 'c'.repeat(64), SKM_TEST_SUBMIT_LOG: files.submitLog,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await fetch(`${BASE}?network=testnet&accountId=${Keypair.random().publicKey()}`); return { server, files }; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  server.kill();
  throw new Error('server did not start');
}
async function stop(run) {
  run.server.kill();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(run.files.dataDir, { recursive: true, force: true });
}

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const stored = (run, id) => JSON.parse(fs.readFileSync(run.files.db, 'utf8')).items.find((j) => j.id === id);
const get = async (url, headers = {}) => {
  const r = await fetch(url, { headers });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const post = async (url, body, headers = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const detail = (id) => get(`${BASE}/${id}`, { 'x-job-token': `tok-${id}` });
const list = async (owner, id) => {
  const r = await get(`${BASE}?network=testnet&accountId=${owner.publicKey()}`);
  return { status: r.status, body: Array.isArray(r.body) ? r.body.find((j) => j.id === id) : undefined };
};
const withChallenge = async (id, kp, purpose) => {
  const { body } = await post(`${BASE}/${id}/challenge`, { signer: kp.publicKey() });
  const data = Buffer.concat([Buffer.from(`skm:${purpose}:`), Buffer.from(body.challenge, 'base64')]);
  return post(`${BASE}/${id}/${purpose}`, { signer: kp.publicKey(), signature: Buffer.from(kp.sign(data)).toString('base64'), challenge: body.challenge });
};

for (const [i, c] of fixture.firstReadCases.entries()) {
  for (const first of ['detail', 'list']) {
    test(`SGF-15 (${first} zuerst): ${c.name}`, async () => {
      const id = `first-${i}-${first}`;
      const state = setup(c, id);
      const run = await start(state);
      try {
        const res = first === 'detail' ? await detail(id) : await list(state.owner, id);
        assert.equal(res.status, 200);
        const row = res.body;
        assert.ok(row, 'Job in der Antwort');
        // Review SGH-11: Identitaet wie PHP (auch beim Detail).
        assert.equal(row.id, id, 'Job in der Antwort: ID');
        const e = c.expected;
        // Antwort
        assert.equal(row.status, e.status, 'Status in der Antwort');
        assert.equal(Boolean(row.ledgerCheckedAt), e.ledgerChecked, 'ledgerCheckedAt in der Antwort');
        assert.equal(row.ledgerCheckPending, e.ledgerCheckPending, 'ledgerCheckPending in der Antwort');
        if (first === 'list') assert.equal(row.liveCheckIncomplete === true, e.liveCheckIncompleteList, 'liveCheckIncomplete der Liste');
        // Datei direkt nach dem ersten GET
        const s = stored(run, id);
        assert.equal(s.status, e.stored, 'Status in der Datei');
        assert.equal(Boolean(s.ledgerCheckedAt), e.ledgerChecked, 'ledgerCheckedAt in der Datei');
        assert.equal(s.ledgerCheckPending, undefined, 'ledgerCheckPending nie gespeichert');
        assert.equal(s.liveCheckIncomplete, undefined, 'liveCheckIncomplete nie gespeichert');
        assert.equal(readLines(run.files.txLog).filter((h) => h === state.job.txHash).length, e.lookups, 'Abfragen der Transaktion');
        assert.equal(readLines(run.files.submitLog).length, 0, 'nie gesendet');
      } finally {
        await stop(run);
      }
    });
  }
}

// Review SGG-16: statt fester Wartezeit haelt der Root-Stub den Ledger-Abruf an (releaseFile). Der Test wartet, bis der
// Abruf begonnen hat (Zeile im Root-Log), fuehrt dann Merge bzw. Loeschen aus und gibt danach frei. Gleiche Pruefungen
// wie PHP: Detail 200 mit Identitaet und Antwortstand, Datei, folgender GET 200; eine leere Fehlerantwort scheitert.
const waitFor = async (check, what, ms = 10000) => {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`Zeitlimit: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

for (const [i, c] of fixture.firstReadRaceCases.entries()) {
  test(`SGF-15 Wettlauf: ${c.name}`, async () => {
    const id = `race-${i}`;
    const state = setup({ ...c, ledger: 'ok', horizon: { notFound: true } }, id);
    const { delayMs, ...root } = state.root;
    const run = await start({ ...state, root });
    try {
      fs.writeFileSync(run.files.root, JSON.stringify({ ...root, releaseFile: run.files.release }));
      let settled = false;
      const pending = detail(id).finally(() => { settled = true; });
      await waitFor(() => readLines(run.files.rootLog).length >= 1, 'Ledger-Abruf beginnt');
      const during = c.during === 'merge'
        ? await post(`${BASE}/${id}/merge-signed-xdr`, { signedXdr: state.tx.toXDR() }, { 'x-job-token': `tok-${id}` })
        : await withChallenge(id, state.owner, 'delete');
      assert.equal(readLines(run.files.rootLog).length, 1, 'Merge bzw. Loeschen waehrend des einen laufenden Ledger-Abrufs');
      assert.equal(settled, false, 'Detail wartet noch auf den Ledger-Abruf');
      assert.equal(during.status, c.expected.duringStatus, JSON.stringify(during.body));
      // Review SGH-10: auch den Inhalt der Antwort der parallelen Aktion pruefen.
      for (const [k, v] of Object.entries(c.expected.duringBody)) assert.deepEqual(during.body[k], v, `Antwort waehrenddessen: ${k}`);
      fs.writeFileSync(run.files.release, '1');
      const res = await pending;
      const e = c.expected;
      assert.equal(res.status, 200, `Detail 200 ${JSON.stringify(res.body)}`);
      assert.equal(res.body.id, id, 'Detail: Job');
      assert.equal(res.body.status, e.responseStatus, 'Detail: Status der Antwort');
      assert.equal(Boolean(res.body.ledgerCheckedAt), e.responseLedgerChecked, 'Antwort ohne Beleg der alten Klaerung');
      const s = stored(run, id);
      if (e.storedAfter === null) {
        assert.equal(s, undefined, 'geloescht bleibt geloescht');
        const next = await detail(id);
        assert.equal(next.status, 404, 'folgender GET: geloescht');
      } else {
        assert.equal(s.status, e.storedAfter, 'Stand des Merge bleibt');
        assert.equal(Boolean(s.ledgerCheckedAt), e.ledgerCheckedAfter, 'kein Marker der alten Klaerung');
        // Naechstes Lesen klaert den neuen Stand.
        fs.writeFileSync(run.files.root, JSON.stringify(root));
        const next = await detail(id);
        assert.equal(next.status, 200, 'folgender GET 200');
        assert.equal(next.body.id, id, 'folgender GET: Job');
        assert.equal(next.body.status, e.nextStored, 'folgender GET: Status');
        assert.equal(Boolean(next.body.ledgerCheckedAt), e.nextLedgerChecked, 'folgender GET: Marker in der Antwort');
        const after = stored(run, id);
        assert.equal(after.status, e.nextStored);
        assert.equal(Boolean(after.ledgerCheckedAt), e.nextLedgerChecked);
      }
      assert.equal(readLines(run.files.submitLog).length, 0, 'nie gesendet');
    } finally {
      fs.writeFileSync(run.files.release, '1');
      await stop(run);
    }
  });
}
