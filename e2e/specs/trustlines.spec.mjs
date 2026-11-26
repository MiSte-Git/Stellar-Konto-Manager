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

  // TO-8: Vergleich mit lp. Gemeinsam ist SKMA; main haelt Bestand, also nicht loeschbar und nichts vorgewaehlt.
  // Keine Secret-Abfrage mehr im Vergleich.
  await page.getByPlaceholder('e.g., GBZVTOY...').fill(fx.lp.public);
  // Die offene Eingabe-Historie liegt sonst ueber dem Knopf; Escape schliesst nur sie.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Trustlines vergleichen' }).click();
  const table = page.getByTestId('compare-table');
  await expect(table).toBeVisible({ timeout: 30000 });
  await expect(table.locator('tr[data-status]')).toHaveCount(1);
  await expect(table.locator('tr[data-status="hasBalance"]')).toContainText('SKMA');
  await expect(page.getByTestId('compare-open-trustlines')).toBeDisabled({ timeout: 30000 });
  await expect(page.getByTestId('compare-summary')).toContainText('0 davon sind in deinem Konto löschbar');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});
