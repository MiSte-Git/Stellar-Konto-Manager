// Multisig-Job ablehnen mit Pflichtgrund (J2), nur Testnet.
// Eigenes Node-Backend (e2e/setup/multisigBackend.mjs): leerer Datenordner, freier Port, /api/multisig/* der App per
// page.route dorthin, Ausgabe in einer Temp-Datei, bei Fehlschlag am Test. Das Backend prueft die Signer live gegen
// Horizon Testnet. Konten: frisch per Friendbot, Tresor mit drei Signern (Master, B, C, je Gewicht 1, Schwellen 2),
// damit der Job nach einer Ablehnung offen bleibt. Gesendet wird nichts.
import { test, expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { openApp, loadAccount, openMenuItem, expectNoCrash } from '../helpers.mjs';
import {
  attachBackendLogOnFailure, createJob, createVault, listJobs, routeMultisig, startMultisigBackend, stopMultisigBackend,
} from '../setup/multisigBackend.mjs';

test.describe.configure({ mode: 'serial' });

// Muster eines Secret Keys: zur Laufzeit von einem zufaelligen, nie finanzierten Keypair (keine Keys im Spec).
const SECRET_LIKE = Keypair.random().secret();
const REASON = 'Betrag stimmt nicht, bitte neu anlegen';

let backend;
let vault;
let signerB;
let jobId;

async function listJob() {
  return (await listJobs(backend.base, vault.publicKey())).find((j) => j.id === jobId);
}

// Job im Detail mit dem Key eines Signers oeffnen (Konto des Signers geladen).
async function openJobAs(page, accountPk, secret) {
  await routeMultisig(page, backend.base);
  await openApp(page);
  await loadAccount(page, accountPk);
  await openMenuItem(page, 'Offene Multisig-Transaktionen');
  await page.getByRole('button', { name: 'Details & Signieren' }).first().click();
  await page.getByLabel('Secret Key', { exact: true }).fill(secret);
  await page.getByRole('button', { name: 'Job öffnen und prüfen' }).click();
}

test.beforeAll(async () => {
  test.setTimeout(180000);
  ({ vault, signerB } = await createVault());
  backend = await startMultisigBackend('decline');
  jobId = await createJob(backend.base, vault, signerB.publicKey());
});

test.afterEach(async ({}, testInfo) => { // eslint-disable-line no-empty-pattern
  await attachBackendLogOnFailure(backend, testInfo);
});

test.afterAll(async () => {
  await stopMultisigBackend(backend);
});

test('Ablehnen nur mit gueltigem Grund, Grund fuer alle sichtbar (J2)', async ({ page }) => {
  // Job mit dem Key des Tresors oeffnen (Master ist Signer).
  await openJobAs(page, vault.publicKey(), vault.secret());
  await expect(page.getByRole('button', { name: 'Ablehnen', exact: true })).toBeVisible({ timeout: 30000 });

  await page.getByRole('button', { name: 'Ablehnen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Job ablehnen' });
  await expect(dialog).toBeVisible();
  // Regel 10: Anfangsfokus auf Abbrechen
  await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
  const confirm = dialog.getByRole('button', { name: 'Job ablehnen' });
  const reason = dialog.getByLabel('Grund der Ablehnung (Pflicht)');
  await expect(confirm).toBeDisabled();
  // Review J-2: Der Hilfetext sagt, wer den Grund lesen kann.
  await expect(dialog.getByText(/Den Grund kann jeder lesen, der die Kontoadresse kennt/)).toBeVisible();

  // Gegenproben: zu kurz, Secret-Key-Muster (auch mit Leerzeichen und mit Bindestrichen, Review J-1), Bidi-Steuerzeichen
  await reason.fill('ab');
  await expect(confirm).toBeDisabled();
  await reason.fill(`Mein Key ${SECRET_LIKE}`);
  await expect(dialog.getByText(/sieht aus wie ein Secret Key/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await reason.fill(SECRET_LIKE.match(/.{1,4}/g).join(' '));
  await expect(confirm).toBeDisabled();
  await reason.fill(SECRET_LIKE.match(/.{1,4}/g).join('-'));
  await expect(dialog.getByText(/sieht aus wie ein Secret Key/)).toBeVisible();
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

  // Backend: Grund getrimmt gespeichert, Job bleibt offen (B und C reichen noch). Die Liste ohne Token liefert den
  // Grund (bewusst, Review J-2).
  const stored = await listJob();
  expect(stored.status).toBe('pending_signatures');
  expect(stored.declinedSigners).toEqual([expect.objectContaining({ publicKey: vault.publicKey(), reason: REASON })]);
});

test('Ein anderer Signer sieht die Ablehnung mit Grund als Text des Signers (Review J-8)', async ({ page }) => {
  // Signer B laedt sein eigenes Konto; der Job steht in seiner Liste, weil er Signer ist.
  await openJobAs(page, signerB.publicKey(), signerB.secret());
  const entry = page.getByTestId('job-decline-entry').first();
  await expect(entry).toBeVisible({ timeout: 30000 });
  await expect(entry.getByTitle(vault.publicKey())).toBeVisible();
  await expect(entry.getByTestId('job-decline-reason-box')).toContainText('Begründung des Signers, von SKM nicht geprüft');
  await expect(entry.getByTestId('job-decline-reason-text')).toHaveText(REASON);
  // B kann selbst noch ablehnen oder signieren, die Ablehnung des Tresors aendert daran nichts.
  await expect(page.getByRole('button', { name: 'Ablehnen', exact: true })).toBeVisible();
  await expectNoCrash(page);
});
