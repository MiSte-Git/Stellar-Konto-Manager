// Multisig-Job loeschen mit Export vor dem Loeschen (J1, Review J-6 und J-8), nur Testnet.
// Eigenes Node-Backend (e2e/setup/multisigBackend.mjs), Tresor mit drei Signern (Master, B, C, je Gewicht 1,
// Schwellen 2). Der Job wird per API von Master und B abgelehnt und ist damit rejected (nicht gesendet, sofort
// loeschbar). Geprueft im echten Browser: Download der JSON-Datei vor jeder Loeschanfrage, Inhalt ohne Token und XDR,
// eigene Rueckfrage nach dem Export (Fokus auf Abbrechen), Abbrechen loescht nichts, Jetzt loeschen loescht.
// Gesendet wird nichts.
import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { openApp, loadAccount, openMenuItem, expectNoCrash } from '../helpers.mjs';
import {
  attachBackendLogOnFailure, createJob, createVault, declineViaApi, listJobs, routeMultisig, startMultisigBackend,
  stopMultisigBackend,
} from '../setup/multisigBackend.mjs';

test.describe.configure({ mode: 'serial' });

const REASON_VAULT = 'Empfaenger stimmt nicht';
const REASON_B = 'Betrag zu hoch';

let backend;
let vault;
let signerB;
let jobId;

test.beforeAll(async () => {
  test.setTimeout(180000);
  ({ vault, signerB } = await createVault());
  backend = await startMultisigBackend('delete');
  jobId = await createJob(backend.base, vault, signerB.publicKey());
  await declineViaApi(backend.base, jobId, vault, REASON_VAULT);
  const res = await declineViaApi(backend.base, jobId, signerB, REASON_B);
  if (res.status !== 'rejected') throw new Error(`Job nicht abgelehnt: ${JSON.stringify(res)}`);
});

test.afterEach(async ({}, testInfo) => { // eslint-disable-line no-empty-pattern
  await attachBackendLogOnFailure(backend, testInfo);
});

test.afterAll(async () => {
  await stopMultisigBackend(backend);
});

// Loeschfeld oeffnen, Key eintragen, Loeschen klicken; liefert den Inhalt der heruntergeladenen Datei.
async function startDeleteAndReadExport(page) {
  await page.getByRole('checkbox', { name: 'Alle abgeschlossenen auswählen' }).check();
  await page.getByRole('button', { name: 'Auswahl löschen (1)' }).click();
  const panel = page.getByTestId('job-delete-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('job-delete-export-hint')).toContainText('Gelöscht wird erst, wenn du danach bestätigst');
  await panel.getByLabel('Secret Key zum Löschen').fill(vault.secret());
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Löschen', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^multisig-jobs-testnet-${vault.publicKey()}-.+-loeschung\\.json$`));
  return fs.readFileSync(await download.path(), 'utf8');
}

test('Loeschen speichert erst die Datei, loescht erst nach eigener Bestaetigung (J1, Review J-6)', async ({ page }) => {
  await routeMultisig(page, backend.base);
  await openApp(page);
  await loadAccount(page, vault.publicKey());
  await openMenuItem(page, 'Offene Multisig-Transaktionen');
  await expect(page.getByTestId('job-row').first()).toBeVisible({ timeout: 30000 });

  // 1. Durchgang: Datei kommt, Rueckfrage erscheint, Abbrechen loescht nichts.
  const text = await startDeleteAndReadExport(page);
  const exported = JSON.parse(text);
  expect(exported.map((j) => j.id)).toEqual([jobId]);
  expect(exported[0].status).toBe('rejected');
  // Kein Token, kein XDR, kein Secret; die Gruende der Ablehnungen sind drin (wie in der Liste, Review J-2).
  expect(text).not.toContain('accessToken');
  expect(text).not.toContain('txXdrCurrent');
  expect(text).not.toContain('txXdrOriginal');
  expect(text).not.toContain(vault.secret());
  expect(text).not.toContain(signerB.secret());
  expect(exported[0].declinedSigners.map((d) => d.reason).sort()).toEqual([REASON_B, REASON_VAULT].sort());

  const confirmDialog = page.getByTestId('job-delete-confirm');
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).toContainText('Datei gespeichert? 1 Jobs jetzt löschen');
  await expect(page.getByTestId('job-delete-confirm-cancel')).toBeFocused();
  await page.getByTestId('job-delete-confirm-cancel').click();
  await expect(confirmDialog).toHaveCount(0);
  await expect(page.getByText('Nicht gelöscht. Die Datei wurde trotzdem an den Browser übergeben.')).toBeVisible();
  await expect(page.getByLabel('Secret Key zum Löschen')).toHaveValue('');
  expect((await listJobs(backend.base, vault.publicKey())).map((j) => j.id)).toContain(jobId);

  // 2. Durchgang: Jetzt loeschen loescht genau den exportierten Job.
  await page.getByLabel('Secret Key zum Löschen').fill(vault.secret());
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('job-delete-panel').getByRole('button', { name: 'Löschen', exact: true }).click(),
  ]);
  expect(JSON.parse(fs.readFileSync(await download.path(), 'utf8')).map((j) => j.id)).toEqual([jobId]);
  await page.getByTestId('job-delete-confirm-ok').click();
  await expect(page.getByTestId('job-delete-result')).toContainText('1 Jobs gelöscht.', { timeout: 30000 });
  expect((await listJobs(backend.base, vault.publicKey())).map((j) => j.id)).not.toContain(jobId);
  await expectNoCrash(page);
});
