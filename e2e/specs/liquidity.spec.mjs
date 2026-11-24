// Liquidity Pools: Pool per ID laden, einzahlen, Pool-Ansicht /trading/pools/<id> mit Position und Gebuehren,
// dort abheben (100 %, Pool-Trustline bleibt), dann in Meine Trustlines die an den Pool gebundene
// SKMA-Trustline sehen und die Pool-Trustline mit 0 Shares entfernen (LP Stufe 3). Zweite Runde: erneut
// einzahlen und mit 100 % abheben, Pool-Trustline in derselben Transaktion entfernen (kombinierter Weg).
import { test, expect } from '@playwright/test';
import { readFixtures, accountBalances } from '../setup/fixtures.mjs';
import { openApp, loadAccount, openMenuItem, signWithKey, pollUntil } from '../helpers.mjs';

test.describe.configure({ mode: 'serial' });

const poolShares = (balances) => balances.filter((b) => b.asset_type === 'liquidity_pool_shares');

test('Einzahlen und Abheben im Pool XLM/SKMA', async ({ page }) => {
  const fx = readFixtures();
  await openApp(page);
  await loadAccount(page, fx.lp.public);
  await openMenuItem(page, 'Liquidity Pools');

  // Pool per Pool-ID laden.
  await page.getByRole('tab', { name: 'Pool-ID', exact: true }).click();
  await page.getByLabel(/Pool-ID \(64/).fill(fx.poolId);
  await page.getByRole('button', { name: 'Pool laden' }).click();
  await expect(page.getByText(/Pool-Fakten: XLM \/ SKMA/)).toBeVisible({ timeout: 20000 });

  // Einzahlen: Vorschau, dann signieren.
  await page.getByRole('button', { name: 'Einzahlen', exact: true }).last().click();
  await page.getByLabel(/^Betrag XLM/).fill('5');
  await expect(page.getByText(/Erwartete Pool Shares/)).toBeVisible();
  await page.getByRole('button', { name: 'Operationen prüfen' }).click();
  await expect(page.getByText(/Liquidität einzahlen in Pool/)).toBeVisible();
  await page.getByRole('button', { name: 'Signieren und senden' }).click();
  await signWithKey(page, fx.lp.secret);
  await expect(page.getByText('Transaktion erfolgreich gesendet.')).toBeVisible({ timeout: 40000 });
  await pollUntil(async () => poolShares(await accountBalances(fx.lp.public)).length === 1);
  await page.getByRole('button', { name: 'Schließen' }).first().click();

  // Danach ist die Seite nicht gesperrt: Position sichtbar.
  await expect(page.getByText('Meine Positionen')).toBeVisible();

  // Pool-Ansicht (24.11.): Details fuehrt nach /trading/pools/<id> mit Position, Gebuehren und Abheben.
  await page.getByRole('button', { name: 'Pool-Details anzeigen' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/trading/pools/${fx.poolId}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Pool XLM / SKMA' })).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('pool-view-position')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('pool-fee-disclaimer')).toContainText('keine Zusage');
  await expect(page.getByTestId('pool-fee-stats-table')).toBeVisible({ timeout: 60000 });
  await page.getByTestId('pool-view-own').getByRole('button', { name: 'Abheben', exact: true }).click();
  await page.getByRole('button', { name: '100 %' }).click();
  // Pool-Trustline diesmal stehen lassen: sie wird danach in Meine Trustlines entfernt.
  await page.getByLabel(/Pool-Trustline danach entfernen/).uncheck();
  await page.getByRole('button', { name: 'Operationen prüfen' }).click();
  await page.getByRole('button', { name: 'Signieren und senden' }).click();
  await signWithKey(page, fx.lp.secret);
  await expect(page.getByText('Transaktion erfolgreich gesendet.')).toBeVisible({ timeout: 40000 });
  await pollUntil(async () => {
    const lines = poolShares(await accountBalances(fx.lp.public));
    return lines.length === 1 && Number(lines[0].balance) === 0;
  });
  await page.getByRole('button', { name: 'Schließen' }).first().click();

  // Meine Trustlines: SKMA ist an den Pool gebunden (nicht waehlbar), die Pool-Trustline hat 0 Shares.
  await openMenuItem(page, 'Meine Trustlines');
  const boundRow = page.getByTestId('trustline-row-bound').filter({ hasText: 'SKMA' });
  await expect(boundRow).toBeVisible({ timeout: 30000 });
  await expect(boundRow.getByRole('checkbox')).toBeDisabled();
  const poolRow = page.getByTestId('pool-trustline-row');
  await expect(poolRow).toContainText('Pool XLM / SKMA');
  await poolRow.getByRole('button', { name: 'Pool-Trustline entfernen' }).click();
  await page.getByRole('button', { name: 'Operationen prüfen' }).click();
  await expect(page.getByText(/Trustline für Pool .* entfernen/)).toBeVisible();
  await page.getByRole('button', { name: 'Signieren und senden' }).click();
  await signWithKey(page, fx.lp.secret);
  await expect(page.getByText('Transaktion erfolgreich gesendet.')).toBeVisible({ timeout: 40000 });
  await pollUntil(async () => poolShares(await accountBalances(fx.lp.public)).length === 0);
  await page.getByRole('button', { name: 'Schließen' }).first().click();
  // Danach ist SKMA nicht mehr gebunden.
  await expect(page.getByTestId('trustline-row-bound').filter({ hasText: 'SKMA' })).toHaveCount(0, { timeout: 30000 });

  // Zweite Runde (Review TO-5): einzahlen, dann 100 % abheben mit Pool-Trustline entfernen in einer Transaktion.
  await openMenuItem(page, 'Liquidity Pools');
  await page.getByRole('tab', { name: 'Pool-ID', exact: true }).click();
  await page.getByLabel(/Pool-ID \(64/).fill(fx.poolId);
  await page.getByRole('button', { name: 'Pool laden' }).click();
  await expect(page.getByText(/Pool-Fakten: XLM \/ SKMA/)).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'Einzahlen', exact: true }).last().click();
  await page.getByLabel(/^Betrag XLM/).fill('5');
  await page.getByRole('button', { name: 'Operationen prüfen' }).click();
  await page.getByRole('button', { name: 'Signieren und senden' }).click();
  await signWithKey(page, fx.lp.secret);
  await expect(page.getByText('Transaktion erfolgreich gesendet.')).toBeVisible({ timeout: 40000 });
  await pollUntil(async () => poolShares(await accountBalances(fx.lp.public)).some((b) => Number(b.balance) > 0));
  await page.getByRole('button', { name: 'Schließen' }).first().click();
  await page.getByRole('button', { name: 'Abheben', exact: true }).first().click();
  await page.getByRole('button', { name: '100 %' }).click();
  await expect(page.getByLabel(/Pool-Trustline danach entfernen/)).toBeChecked();
  await page.getByRole('button', { name: 'Operationen prüfen' }).click();
  await expect(page.getByText(/Trustline für Pool .* entfernen/)).toBeVisible();
  await page.getByRole('button', { name: 'Signieren und senden' }).click();
  await signWithKey(page, fx.lp.secret);
  await expect(page.getByText('Transaktion erfolgreich gesendet.')).toBeVisible({ timeout: 40000 });
  await pollUntil(async () => poolShares(await accountBalances(fx.lp.public)).length === 0);
});
