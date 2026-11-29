// Konto erstellen: Schutz vor Verlust nicht gesicherter Schluessel (Menuewechsel, Netzwechsel,
// Verwerfen-Dialog). Es werden nur Zufallsschluessel erzeugt, nichts gesendet.
import { test, expect } from '@playwright/test';
import { openApp, openMenuItem } from '../helpers.mjs';

test('Konto erstellen: Guards fuer nicht gesicherte Schluessel', async ({ page }) => {
  await openApp(page);
  // Eigener Eintrag in der History, damit Browser-Zurueck spaeter innerhalb der App bleibt
  await page.evaluate(() => {
    window.history.pushState({}, '', `${window.location.pathname}?e2e=vorher`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await openMenuItem(page, 'Neues Konto erstellen');
  await page.getByRole('button', { name: 'Schlüssel generieren' }).click();
  const keysShown = page.getByText('Schlüssel jetzt sichern!');
  await expect(keysShown).toBeVisible();

  // Menuewechsel: Rueckfrage im Dialog der App (KS-9, kein Browser-Dialog), bei Bleiben
  // bleiben Seite und Schluessel.
  let nativeDialog = false;
  page.on('dialog', (d) => { nativeDialog = true; d.dismiss(); });
  const leaveDialog = page.getByRole('dialog', { name: 'Seite verlassen?' });
  await openMenuItem(page, 'Wallet');
  await expect(leaveDialog).toBeVisible();
  await expect(leaveDialog).toContainText('Trotzdem verlassen?');
  await expect(leaveDialog.getByRole('button', { name: 'Bleiben' })).toBeFocused();
  await leaveDialog.getByRole('button', { name: 'Bleiben' }).click();
  await expect(leaveDialog).toHaveCount(0);
  await expect(keysShown).toBeVisible();
  // Escape heisst ebenfalls Bleiben
  await openMenuItem(page, 'Wallet');
  await expect(leaveDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(leaveDialog).toHaveCount(0);
  await expect(keysShown).toBeVisible();

  // Browser-Zurueck (Review C5-11): URL bleibt, Bleiben behaelt Seite und Schluessel
  const urlBefore = page.url();
  expect(urlBefore).toContain('e2e=vorher');
  await page.evaluate(() => window.history.back());
  await expect(leaveDialog).toBeVisible();
  await expect.poll(() => page.url()).toBe(urlBefore);
  await leaveDialog.getByRole('button', { name: 'Bleiben' }).click();
  await expect(leaveDialog).toHaveCount(0);
  await expect(keysShown).toBeVisible();
  // Impressum-Link im Footer: angehalten, Bleiben behaelt die Seite
  const imprint = page.locator('a[href$="/legal"]').first();
  await imprint.click();
  await expect(leaveDialog).toBeVisible();
  await leaveDialog.getByRole('button', { name: 'Bleiben' }).click();
  await expect(keysShown).toBeVisible();
  expect(new URL(page.url()).pathname.endsWith('/legal')).toBe(false);

  // Netzwechsel auf Mainnet: Testnet-Schluessel sind gesperrt, Hinweis erscheint.
  await page.getByRole('radio', { name: 'Mainnet' }).check();
  await expect(page.getByText(/gewählt ist jetzt Mainnet/)).toBeVisible();
  await page.getByRole('radio', { name: 'Testnet' }).check();

  // Verwerfen-Dialog: Escape und X lassen die Schluessel stehen.
  await page.getByRole('button', { name: 'Schlüssel verwerfen' }).click();
  await expect(page.getByText('Aktion bestätigen')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(keysShown).toBeVisible();

  // Bei Trotzdem verlassen wird verlassen, die Schluessel sind weg.
  await openMenuItem(page, 'Wallet');
  await leaveDialog.getByRole('button', { name: 'Trotzdem verlassen' }).click();
  await expect(page.getByText('Konto + Multisig erstellen')).toHaveCount(0);
  expect(nativeDialog).toBe(false);
});
