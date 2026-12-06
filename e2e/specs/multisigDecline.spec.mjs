// Multisig-Job ablehnen mit Pflichtgrund (J2), nur Testnet.
// Das Spec startet ein eigenes Node-Backend (server.js) mit leerem Datenordner auf einem freien Port und leitet
// /api/multisig/* der App dorthin um; ein laufendes Dev-Backend bleibt unberuehrt. Das Backend prueft die Signer live
// gegen Horizon Testnet. Konten: frisch per Friendbot, Tresor mit drei Signern (Master, B, C, je Gewicht 1,
// Schwellen 2), damit der Job nach einer Ablehnung offen bleibt. Gesendet wird nichts.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { HORIZON, submit } from '../setup/fixtures.mjs';
import { openApp, loadAccount, openMenuItem, expectNoCrash } from '../helpers.mjs';

test.describe.configure({ mode: 'serial' });

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Muster eines Secret Keys: zur Laufzeit von einem zufaelligen, nie finanzierten Keypair (keine Keys im Spec).
const SECRET_LIKE = Keypair.random().secret();
const REASON = 'Betrag stimmt nicht, bitte neu anlegen';

let backend;
let dataDir;
let base;
let vault;
let signerB;
let signerC;
let jobId;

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

async function startBackend() {
  const port = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-e2e-decline-'));
  backend = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), BUG_DB_DIR: dataDir, MULTISIG_DB_PATH: path.join(dataDir, 'multisig_jobs.json') },
    stdio: 'ignore',
  });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/multisig/jobs?network=testnet&accountId=${Keypair.random().publicKey()}`);
      if (r.status < 500) return;
    } catch { /* startet noch */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('E2E-Backend startet nicht');
}

async function createJob() {
  const server = new Horizon.Server(HORIZON);
  const account = await server.loadAccount(vault.publicKey());
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: signerB.publicKey(), asset: Asset.native(), amount: '1' }))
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

async function listJob() {
  const r = await fetch(`${base}/api/multisig/jobs?network=testnet&accountId=${vault.publicKey()}`);
  const list = await r.json();
  return (Array.isArray(list) ? list : []).find((j) => j.id === jobId);
}

test.beforeAll(async () => {
  test.setTimeout(180000);
  vault = Keypair.random();
  signerB = Keypair.random();
  signerC = Keypair.random();
  await Promise.all([fund(vault), fund(signerB)]);
  await submit(vault, [
    Operation.setOptions({ signer: { ed25519PublicKey: signerB.publicKey(), weight: 1 } }),
    Operation.setOptions({ signer: { ed25519PublicKey: signerC.publicKey(), weight: 1 } }),
    Operation.setOptions({ masterWeight: 1, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
  ]);
  await startBackend();
  jobId = await createJob();
});

test.afterAll(() => {
  backend?.kill();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Ablehnen nur mit gueltigem Grund, Grund fuer alle sichtbar (J2)', async ({ page }) => {
  // Nur die Multisig-Routen gehen an das eigene Backend.
  await page.route(/\/api\/multisig\//, (route) => {
    const u = new URL(route.request().url());
    return route.continue({ url: `${base}${u.pathname}${u.search}` });
  });
  await openApp(page);
  await loadAccount(page, vault.publicKey());
  await openMenuItem(page, 'Offene Multisig-Transaktionen');
  await page.getByRole('button', { name: 'Details & Signieren' }).first().click();

  // Job mit dem Key des Tresors oeffnen (Master ist Signer).
  await page.getByLabel('Secret Key', { exact: true }).fill(vault.secret());
  await page.getByRole('button', { name: 'Job öffnen und prüfen' }).click();
  await expect(page.getByRole('button', { name: 'Ablehnen', exact: true })).toBeVisible({ timeout: 30000 });

  await page.getByRole('button', { name: 'Ablehnen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Job ablehnen' });
  await expect(dialog).toBeVisible();
  // Regel 10: Anfangsfokus auf Abbrechen
  await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
  const confirm = dialog.getByRole('button', { name: 'Job ablehnen' });
  const reason = dialog.getByLabel('Grund der Ablehnung (Pflicht)');
  await expect(confirm).toBeDisabled();

  // Gegenproben: zu kurz, Secret-Key-Muster (auch mit Leerzeichen), Bidi-Steuerzeichen
  await reason.fill('ab');
  await expect(confirm).toBeDisabled();
  await reason.fill(`Mein Key ${SECRET_LIKE}`);
  await expect(dialog.getByText(/sieht aus wie ein Secret Key/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await reason.fill(SECRET_LIKE.match(/.{1,4}/g).join(' '));
  await expect(confirm).toBeDisabled();
  await reason.fill('Betrag ‮falsch');
  await expect(dialog.getByText(/Zeichen zur Schreibrichtung/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  expect((await listJob())?.declinedSigners || []).toHaveLength(0);

  await reason.fill(`  ${REASON}  `);
  await expect(dialog.getByText(`${REASON.length}/200`)).toBeVisible();
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText('Abgelehnt. Die anderen Signer sehen deine Ablehnung.')).toBeVisible({ timeout: 30000 });
  await expect(dialog).toHaveCount(0);

  // Anzeige: Signer kurz (voll im Titel), Zeit, Grund im eigenen Kasten
  const entry = page.getByTestId('job-decline-entry').first();
  await expect(entry.getByTitle(vault.publicKey())).toBeVisible();
  await expect(entry).toContainText('abgelehnt am');
  await expect(entry.getByTestId('job-decline-reason-box')).toContainText('Begründung des Signers, von SKM nicht geprüft');
  await expect(entry.getByTestId('job-decline-reason-text')).toHaveText(REASON);
  await expectNoCrash(page);

  // Backend: Grund getrimmt gespeichert, Job bleibt offen (B und C reichen noch)
  const stored = await listJob();
  expect(stored.status).toBe('pending_signatures');
  expect(stored.declinedSigners).toEqual([expect.objectContaining({ publicKey: vault.publicKey(), reason: REASON })]);
});
