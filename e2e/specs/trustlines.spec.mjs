// Regression: "Meine Trustlines" stuerzte ab (localeCompare auf undefined), sobald das Konto
// Pool Shares hielt (Fix in loadTrustlines, 12.11.2026). TO-8: Vergleich zeigt Status, loescht nicht selbst.
import { test, expect } from '@playwright/test';
import { readFixtures } from '../setup/fixtures.mjs';
import { openApp, loadAccount, openMenuItem, expectNoCrash } from '../helpers.mjs';

test('Meine Trustlines und Trustlines vergleichen laufen mit Pool-Shares-Konto', async ({ page }) => {
  const fx = readFixtures();
  await openApp(page);
  await loadAccount(page, fx.main.public);

  await openMenuItem(page, 'Meine Trustlines');
  await expectNoCrash(page);
  await expect(page.getByText('SKMA').first()).toBeVisible();
  await expect(page.getByText('SKMB').first()).toBeVisible();
  // Pool Shares gehoeren nicht in die Trustline-Liste.
  await expect(page.getByText(/liquidity_pool_shares/i)).toHaveCount(0);

  await openMenuItem(page, 'Trustlines vergleichen');
  await expectNoCrash(page);

  // TO-8: Vergleich mit lp. Gemeinsam sind SKMA und SKMB; main haelt von beiden Bestand, also nichts vorwaehlbar.
  // Keine Secret-Abfrage mehr im Vergleich.
  await page.getByPlaceholder('G...', { exact: true }).fill(fx.lp.public);
  // Die offene Eingabe-Historie liegt sonst ueber dem Knopf; Escape schliesst nur sie.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Trustlines vergleichen' }).click();
  const table = page.getByTestId('compare-table');
  await expect(table).toBeVisible({ timeout: 30000 });
  await expect(table.locator('tr[data-status="hasBalance"]')).toHaveCount(2);
  // Erst die Summary belegt, dass die Pool-Pruefung fertig ist; der Knopf ist auch vorher gesperrt.
  await expect(page.getByTestId('compare-summary')).toContainText('0 davon sind in deinem Konto löschbar', { timeout: 30000 });
  await expect(page.getByTestId('compare-open-trustlines')).toBeDisabled();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});

// TO-8 Positivfall: lp hat SKMB ohne Bestand, main hat SKMB auch. Der Vergleich waehlt SKMB in Meine Trustlines vor;
// geloescht wird hier nicht (nur bis zur Uebersicht, dann Abbrechen).
test('Trustlines vergleichen waehlt eine loeschbare gemeinsame Trustline in Meine Trustlines vor', async ({ page }) => {
  const fx = readFixtures();
  await openApp(page);
  await loadAccount(page, fx.lp.public);

  await openMenuItem(page, 'Trustlines vergleichen');
  await page.getByPlaceholder('G...', { exact: true }).fill(fx.main.public);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Trustlines vergleichen' }).click();
  const table = page.getByTestId('compare-table');
  await expect(table.locator('tr[data-status="deletable"]')).toContainText('SKMB', { timeout: 30000 });
  await expect(table.locator('tr[data-status="hasBalance"]')).toContainText('SKMA');
  const open = page.getByTestId('compare-open-trustlines');
  await expect(open).toHaveText('In Meine Trustlines öffnen (1 vorgewählt)', { timeout: 30000 });
  await expect(open).toBeEnabled();
  await open.click();

  await expect(page.getByRole('heading', { name: 'Alle Trustlines auflisten', level: 2 })).toBeVisible({ timeout: 30000 });
  const skmbRow = page.locator('tr').filter({ hasText: 'SKMB' }).first();
  await expect(skmbRow.getByRole('checkbox')).toBeChecked({ timeout: 30000 });
  const skmaRow = page.locator('tr').filter({ hasText: 'SKMA' }).first();
  await expect(skmaRow.getByRole('checkbox')).not.toBeChecked();
  // Meine Trustlines hat den Knopf oben und unten; der obere reicht. Aktiv erst nach der Pool-Pruefung.
  const del = page.getByRole('button', { name: 'Trustlines löschen', exact: true }).first();
  await expect(del).toBeEnabled({ timeout: 30000 });
  await del.click();
  const overview = page.getByTestId('trustline-delete-overview');
  await expect(overview).toContainText('SKMB');
  await expect(overview).not.toContainText('SKMA');
  await overview.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(overview).toHaveCount(0);
});
