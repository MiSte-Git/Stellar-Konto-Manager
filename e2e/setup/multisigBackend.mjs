// Gemeinsame Helfer fuer Multisig-Specs mit eigenem Node-Backend (nur Testnet).
// Jedes Spec startet server.js mit leerem Datenordner auf einem freien Port und leitet /api/multisig/* der App dorthin
// um; ein laufendes Dev-Backend bleibt unberuehrt. Die Ausgabe des Backends landet in einer Temp-Datei und wird bei
// einem Fehlschlag an den Test angehaengt (Review J-8). Tresor: Master, B und C je Gewicht 1, Schwellen 2.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { HORIZON, submit } from './fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function fund(kp) {
  for (let i = 0; i < 3; i += 1) {
    const res = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
    if (res.ok) return;
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  throw new Error(`Friendbot fehlgeschlagen fuer ${kp.publicKey()}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Startet server.js mit eigenem Datenordner. Liefert { base, logPath, stop }. */
export async function startMultisigBackend(name) {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `skm-e2e-${name}-`));
  const logPath = path.join(dataDir, 'backend.log');
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: path.join(dataDir, 'multisig_jobs.json') },
    stdio: ['ignore', logFd, logFd],
  });
  const base = `http://127.0.0.1:${port}`;
  const stop = () => {
    child.kill();
    try { fs.closeSync(logFd); } catch { /* schon zu */ }
  };
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/multisig/jobs?network=testnet&accountId=${Keypair.random().publicKey()}`);
      if (r.status < 500) return { base, logPath, dataDir, stop };
    } catch { /* startet noch */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  stop();
  throw new Error(`E2E-Backend startet nicht, Log: ${fs.readFileSync(logPath, 'utf8').slice(-2000)}`);
}

/** Backend beenden und Datenordner samt Log entfernen (vorher attachBackendLogOnFailure in afterEach). */
export async function stopMultisigBackend(backend) {
  if (!backend) return;
  backend.stop();
  fs.rmSync(backend.dataDir, { recursive: true, force: true });
}

/** Haengt das Backend-Log an den Test, wenn er nicht wie erwartet lief. Aufruf in test.afterEach. */
export async function attachBackendLogOnFailure(backend, testInfo) {
  if (!backend || testInfo.status === testInfo.expectedStatus) return;
  try {
    await testInfo.attach('backend.log', { body: fs.readFileSync(backend.logPath), contentType: 'text/plain' });
  } catch { /* kein Log */ }
}

/** Frischer Tresor im Testnet: Master, B und C je Gewicht 1, Schwellen 2. B ist finanziert (eigene Ansicht). */
export async function createVault() {
  const vault = Keypair.random();
  const signerB = Keypair.random();
  const signerC = Keypair.random();
  await Promise.all([fund(vault), fund(signerB)]);
  await submit(vault, [
    Operation.setOptions({ signer: { ed25519PublicKey: signerB.publicKey(), weight: 1 } }),
    Operation.setOptions({ signer: { ed25519PublicKey: signerC.publicKey(), weight: 1 } }),
    Operation.setOptions({ masterWeight: 1, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
  ]);
  return { vault, signerB, signerC };
}

/** Legt einen unsignierten Job (Zahlung 1 XLM an B) im eigenen Backend an. */
export async function createJob(base, vault, destination) {
  const server = new Horizon.Server(HORIZON);
  const account = await server.loadAccount(vault.publicKey());
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount: '1' }))
    .setTimeout(3600)
    .build();
  const r = await fetch(`${base}/api/multisig/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ network: 'testnet', accountId: vault.publicKey(), txXdr: tx.toXDR() }),
  });
  const body = await r.json();
  if (!r.ok || !body?.id) throw new Error(`Job nicht angelegt: ${r.status} ${JSON.stringify(body)}`);
  return body.id;
}

/** Ablehnen ueber die API wie das Frontend: Challenge holen, skm:decline: plus Nonce signieren (ADR 0004). */
export async function declineViaApi(base, jobId, kp, reason) {
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const ch = await post(`${base}/api/multisig/jobs/${jobId}/challenge`, { signer: kp.publicKey() });
  if (ch.status !== 200) throw new Error(`Challenge: ${ch.status} ${JSON.stringify(ch.body)}`);
  const data = Buffer.concat([Buffer.from('skm:decline:', 'utf8'), Buffer.from(ch.body.challenge, 'base64')]);
  // Im ESM-Build liefert sign ein Uint8Array (kein Buffer): erst Buffer, dann base64.
  const signature = Buffer.from(kp.sign(data)).toString('base64');
  const res = await post(`${base}/api/multisig/jobs/${jobId}/decline`, { signer: kp.publicKey(), signature, challenge: ch.body.challenge, reason });
  if (res.status !== 200) throw new Error(`Ablehnen: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

/** Jobs eines Kontos aus der Liste (ohne Token, wie jeder Dritte). */
export async function listJobs(base, accountId) {
  const r = await fetch(`${base}/api/multisig/jobs?network=testnet&accountId=${accountId}`);
  const list = await r.json();
  return Array.isArray(list) ? list : [];
}

/** Nur die Multisig-Routen der Seite an das eigene Backend leiten. */
export async function routeMultisig(page, base) {
  await page.route(/\/api\/multisig\//, (route) => {
    const u = new URL(route.request().url());
    return route.continue({ url: `${base}${u.pathname}${u.search}` });
  });
}
