// Buendel 2, Punkt 4 (Node): createdBy eines Multisig-Jobs. Angabe des Anlegers, von SKM nie geprueft, Text eines
// Fremden. Gleiche Regeln wie der Ablehnungsgrund, aber 1 bis 64 Zeichen (Fixture test/assets/created-by.json).
// Ungueltig oder leer: Feld wird nicht gespeichert, das Anlegen gelingt trotzdem; Altwerte (auch `local`) fallen beim
// Lesen und Schreiben weg. Pendant: test/multisigCreatedBy.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { CREATED_BY_MAX, CREATED_BY_MIN, normalizeCreatedBy, withSanitizedCreatedBy } = require('../services/multisigCreatedBy.js');
const fixture = require('./assets/created-by.json');

const PORT = 3984;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const owner = Keypair.random();
const SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';

test('Fixture created-by.json: Grenzen und alle Faelle', () => {
  assert.equal(CREATED_BY_MIN, fixture.min);
  assert.equal(CREATED_BY_MAX, fixture.max);
  assert.ok(fixture.cases.length >= 40);
  for (const c of fixture.cases) assert.equal(normalizeCreatedBy(c.input), c.expect, c.name);
  // Nur Node: einzelne Surrogate (in JSON fuer PHP nicht darstellbar)
  assert.equal(normalizeCreatedBy('Anna\ud800'), null);
});

test('Gegenprobe: der Grund und createdBy haben dieselben Regeln, nur die Laenge unterscheidet sich', () => {
  const { normalizeDeclineReason } = require('../services/multisigDecline.js');
  assert.equal(normalizeCreatedBy('ab'), 'ab');
  assert.equal(normalizeDeclineReason('ab'), null, 'Grund braucht mindestens 3 Zeichen');
  assert.equal(normalizeCreatedBy('a'.repeat(65)), null);
  assert.equal(normalizeDeclineReason('a'.repeat(65)), 'a'.repeat(65));
  for (const bad of ['Anna\u202eX', 'An\nna', `Anna ${SECRET}`.slice(0, 64)]) {
    assert.equal(normalizeCreatedBy(bad), null, bad);
    assert.equal(normalizeDeclineReason(bad), null, bad);
  }
});

test('Bereinigung: ungueltige und nicht normalisierte Altwerte fallen weg, gueltige und der Rest des Jobs bleiben', () => {
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a', createdBy: 'Anna' }), { id: 'a', createdBy: 'Anna' });
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a', createdBy: 'local' }), { id: 'a' });
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a', createdBy: ' Anna ' }), { id: 'a' });
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a', createdBy: 'x\u202ey' }), { id: 'a' });
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a', createdBy: 5 }), { id: 'a' });
  assert.deepEqual(withSanitizedCreatedBy({ id: 'a' }), { id: 'a' });
  assert.equal(withSanitizedCreatedBy(null), null);
});

const tx = () => new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimeout(3600)
  .build();
const legacyTx = tx();
const legacy = (id, createdBy) => ({
  id, accessToken: `tok-${id}`, network: 'testnet', accountId: owner.publicKey(), txHash: Buffer.from(legacyTx.hash()).toString('hex'),
  txXdrOriginal: legacyTx.toXDR(), txXdrCurrent: legacyTx.toXDR(), status: 'pending_signatures', createdAt: new Date().toISOString(),
  maxTimeUnix: Math.floor(Date.now() / 1000) + 3600, signers: [{ publicKey: owner.publicKey(), weight: 1 }], requiredWeight: 2,
  collectedSigners: [], collectedWeight: 0, ...(createdBy === undefined ? {} : { createdBy }),
});

let server;
let dataDir;
let dbPath;
const stored = () => JSON.parse(fs.readFileSync(dbPath, 'utf8')).items;
const create = async (extra) => {
  const body = { network: 'testnet', accountId: owner.publicKey(), txXdr: tx().toXDR(), ...extra };
  const r = await fetch(BASE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const list = async () => (await (await fetch(`${BASE}?network=testnet&accountId=${owner.publicKey()}`)).json());

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-createdby-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: [legacy('alt-local', 'local'), legacy('alt-bidi', 'x\u202ey'), legacy('alt-ok', 'Anna'), legacy('alt-ohne')] }));
  fs.writeFileSync(accountsPath, JSON.stringify({
    [owner.publicKey()]: {
      signers: [{ key: owner.publicKey(), weight: 1 }, { key: Keypair.random().publicKey(), weight: 1 }],
      thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 }, sequence: '100',
    },
  }));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath, SKM_TEST_NO_JOB_CREATE_LIMIT: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { await list(); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
});
test.after(() => { server?.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('Altjobs: ungueltige Werte werden beim Lesen verworfen (Liste), gueltige bleiben', async () => {
  const items = await list();
  const byId = Object.fromEntries((items.items || items).map((j) => [j.id, j]));
  assert.equal('createdBy' in byId['alt-local'], false);
  assert.equal('createdBy' in byId['alt-bidi'], false);
  assert.equal('createdBy' in byId['alt-ohne'], false);
  assert.equal(byId['alt-ok'].createdBy, 'Anna');
});

test('Anlegen mit gueltigem createdBy: gespeichert (NFC, getrimmt), in Antwort und Liste', async () => {
  const res = await create({ createdBy: '  Anna Muster ' });
  assert.equal(res.status, 200);
  assert.equal(res.body.createdBy, 'Anna Muster');
  assert.equal(stored().find((j) => j.id === res.body.id).createdBy, 'Anna Muster');
  const listed = (await list());
  assert.equal((listed.items || listed).find((j) => j.id === res.body.id).createdBy, 'Anna Muster');
});

test('Anlegen ohne createdBy, leer, local, ungueltig oder Secret Key: Job entsteht, Feld fehlt (nie ein Ersatzwert)', async () => {
  const values = [undefined, '', '   ', 'local', 'x\u202ey', 'Anna\nMuster', SECRET, SECRET.toLowerCase(), '-'.repeat(0) + 'a'.repeat(65), 5, ['Anna'], { a: 1 }, null];
  for (const v of values) {
    const res = await create(v === undefined ? {} : { createdBy: v });
    assert.equal(res.status, 200, JSON.stringify(v));
    assert.equal('createdBy' in res.body, false, `Antwort ${JSON.stringify(v)}`);
    assert.equal('createdBy' in stored().find((j) => j.id === res.body.id), false, `Datei ${JSON.stringify(v)}`);
  }
  assert.equal(JSON.stringify(stored()).includes(SECRET), false, 'der Secret Key steht nirgends in der Jobdatei');
});

test('Altwerte fallen auch beim Schreiben der Jobdatei weg', () => {
  // Die Anlege-Aufrufe oben haben die Datei geschrieben: kein Altwert mehr ausser dem gueltigen.
  const byId = Object.fromEntries(stored().map((j) => [j.id, j]));
  assert.equal('createdBy' in byId['alt-local'], false);
  assert.equal('createdBy' in byId['alt-bidi'], false);
  assert.equal(byId['alt-ok'].createdBy, 'Anna');
});
