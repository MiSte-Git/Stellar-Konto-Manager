// SFR-10 (Node): Die Jobliste zaehlt X-Total-Count nach Netz, Konto und Signer, vor dem Statusfilter (wie PHP).
// Ein unbekannter Status ergibt 400 invalid_status, leere oder nur aus Leerraum bestehende Werte fuer accountId und
// signer gelten als fehlend (400 accountId_or_signer_required, vorher listete signer=%20 alle Jobs des Netzes).
// Sonst wird exakt verglichen. Node teilt nicht in Seiten (Spalte unpaged der Fixture).
// SFX-11: Mehrfach gesetzte oder nicht skalare Filter ergeben 400 invalid_query (rawQuery der Fixture).
// Faelle: test/assets/job-list-filter.json. Pendant: test/jobListFilter.test.php.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');
const { normalizeQueryKey } = require('../services/jobListQuery.js');

const PORT = 3990;
const BASE = `http://127.0.0.1:${PORT}/api/multisig/jobs`;
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'job-list-filter.json'), 'utf8'));

const owner = Keypair.random();
const signer = Keypair.random();
const now = Math.floor(Date.now() / 1000);
const seeded = fixture.jobs.map(({ id, status }) => {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), '100'), {
    fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: now + 3600 },
  }).addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' })).build();
  return {
    id, accessToken: `tok-${id}`, network: 'testnet', accountId: owner.publicKey(), status,
    txHash: Buffer.from(tx.hash()).toString('hex'), txXdrOriginal: tx.toXDR(), txXdrCurrent: tx.toXDR(),
    createdAt: new Date().toISOString(), submittedAt: new Date().toISOString(), maxTimeUnix: now + 3600,
    signers: [
      { publicKey: owner.publicKey(), weight: 1, type: 'ed25519_public_key' },
      { publicKey: signer.publicKey(), weight: 1, type: 'ed25519_public_key' },
    ],
    requiredWeight: 1, collectedSigners: [], collectedWeight: 0,
  };
});

const fill = (value) => value.replaceAll('$OWNER', owner.publicKey()).replaceAll('$SIGNER', signer.publicKey());
const urlFor = (c) => {
  // SFX-11: rawQuery unveraendert senden (Wiederholungen und Klammern bleiben erhalten).
  if (c.rawQuery !== undefined) {
    const padding = Array.from({ length: c.padding || 0 }, (_, i) => `p${i}=1&`).join('');
    return `${BASE}?${padding}${fill(c.rawQuery)}`;
  }
  const params = new URLSearchParams({ network: 'testnet' });
  for (const [k, v] of Object.entries(c.scope || { accountId: '$OWNER' })) params.append(k, fill(v));
  for (const [k, v] of Object.entries(c.query || {})) params.append(k, v);
  return `${BASE}?${params}`;
};

let server;
let dataDir;
let dbPath;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-list-filter-'));
  dbPath = path.join(dataDir, 'multisig_jobs.json');
  fs.writeFileSync(dbPath, JSON.stringify({ items: seeded }));
  const accountsPath = path.join(dataDir, 'horizon_accounts.json');
  fs.writeFileSync(accountsPath, JSON.stringify({}));
  server = spawn(process.execPath, ['--require', './test/helpers/horizonAccountsMock.js', 'server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: dbPath, SKM_TEST_HORIZON_ACCOUNTS: accountsPath },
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

for (const k of fixture.keyCases) {
  test(`SFX-11 Schluessel ${k.raw} wie PHP: ${k.name}`, () => {
    assert.deepEqual(normalizeQueryKey(k.raw), { name: k.name, nested: k.nested });
  });
}

// Je Fall eine eigene Client-IP (trust proxy loopback): Es gibt mehr Faelle als das Listen-Limit (60 je Minute) erlaubt.
const clientIp = (group, i) => ({ 'x-forwarded-for': `10.${group}.${Math.floor(i / 250)}.${(i % 250) + 1}` });

fixture.cases.forEach((c, i) => {
  test(`SFR-10 ${c.name}`, async () => {
    const r = await fetch(urlFor(c), { headers: clientIp(1, i) });
    const body = await r.json();
    assert.equal(r.status, c.status, JSON.stringify(body));
    if (c.status !== 200) {
      assert.deepEqual(body, { ok: false, error: c.error });
      return;
    }
    assert.deepEqual(body.map((j) => j.id), c.unpaged);
    assert.equal(r.headers.get('x-total-count'), String(c.total));
    assert.equal(r.headers.get('access-control-expose-headers'), 'X-Total-Count, X-Skm-List-Partial');
    // Nur Endzustaende, keine Live-Pruefung noetig: nie unvollstaendig.
    assert.equal(r.headers.get('x-skm-list-partial'), null);
    for (const j of body) assert.equal(j.liveCheckIncomplete, false, j.id);
  });
});

test('SFR-10 Fehlerfaelle lesen die Jobdatei nicht (auch kaputte Datei ergibt 400, nicht 500)', async () => {
  const saved = fs.readFileSync(dbPath, 'utf8');
  fs.writeFileSync(dbPath, '{kaputt');
  try {
    for (const [i, c] of fixture.cases.filter((x) => x.status === 400).entries()) {
      // Eigene Client-IP je Fall, sonst antworten spaete Faelle wegen des Listen-Limits 429 statt 400.
      const r = await fetch(urlFor(c), { headers: clientIp(2, i) });
      assert.equal(r.status, 400, c.name);
    }
  } finally {
    fs.writeFileSync(dbPath, saved);
  }
});
