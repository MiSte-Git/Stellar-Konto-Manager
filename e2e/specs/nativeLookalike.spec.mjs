// XLM-Lookalike (05.12., lokal/analysen/xlm-lookalike-bestandsaufnahme.md): Ein Token mit dem Code XLM wird ueberall
// vom nativen XLM getrennt. Zahlung senden: Auswahl mit XLM (nativ) und dem Token mit Herausgeber und Abzeichen-Text,
// Hinweis unter der Auswahl und im Pruefdialog. Pool-Ansicht: Titel mit XLM (nativ) und dem Token mit Herausgeber,
// Hinweis oben. Es wird nichts gesendet.
import { test, expect } from '@playwright/test';
import { readFixtures } from '../setup/fixtures.mjs';
import { openApp, loadAccount, openMenuItem, inputAfterLabel, signWithKey, expectNoCrash } from '../helpers.mjs';

test.setTimeout(180000);

const shortKey = (g) => `${g.slice(0, 8)}...${g.slice(-8)}`;

test('Zahlung senden trennt natives XLM und ein Token namens XLM', async ({ page }) => {
  const fx = readFixtures();
  const fakeLabel = `XLM:${shortKey(fx.issuer.public)}`;
  await openApp(page);
  await loadAccount(page, fx.look.public);
  await openMenuItem(page, 'Zahlung senden');

  const select = page.getByText('Asset', { exact: true }).first().locator('xpath=following::select[1]');
  await expect(select.locator(`option[value="${fx.assets.fakeXlm}"]`)).toHaveCount(1, { timeout: 30000 });
  await expect(select.locator('option[value="XLM"]')).toHaveText('XLM (nativ)');
  await expect(select.locator(`option[value="${fx.assets.fakeXlm}"]`)).toHaveText(`${fakeLabel} – Token, kein natives XLM`);
  await expect(page.getByTestId('native-lookalike-notice')).toHaveCount(0);

  await select.selectOption(fx.assets.fakeXlm);
  await expect(page.getByTestId('native-lookalike-notice')).toContainText('Natives XLM von Stellar hat keinen Herausgeber.');

  // Pruefdialog: Token mit Herausgeber und Abzeichen; abbrechen, nichts senden
  await page.getByPlaceholder('G... oder user*domain').fill(fx.main.public);
  await inputAfterLabel(page, 'Betrag').fill('1');
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await signWithKey(page, fx.look.secret);
  await expect(page.getByText('Transaktion bestätigen')).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(`1 ${fakeLabel}`)).toBeVisible();
  await expect(page.getByTestId('activity-fake-native').first()).toBeVisible();
  await page.getByRole('button', { name: 'Abbrechen' }).last().click();
  await expectNoCrash(page);
});

test('Pool-Ansicht trennt natives XLM und ein Token namens XLM', async ({ page }) => {
  const fx = readFixtures();
  const fakeLabel = `XLM:${shortKey(fx.issuer.public)}`;
  await openApp(page);
  await page.goto(`/trading/pools/${fx.lookPoolId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Pool XLM (nativ) / ${fakeLabel}`, { timeout: 30000 });
  await expect(page.getByTestId('native-lookalike-notice')).toContainText('Natives XLM von Stellar hat keinen Herausgeber.');

  // Gegenprobe: normaler Pool XLM / SKMA ohne Hinweis und ohne nativ
  await page.goto(`/trading/pools/${fx.poolId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pool XLM / SKMA', { timeout: 30000 });
  await expect(page.getByTestId('native-lookalike-notice')).toHaveCount(0);
  await expectNoCrash(page);
});

// Sammelzahlung (Review NL-14): ein Token namens XLM wird nicht gesperrt, sondern in Auswahl und Pruefung markiert.
// Empfaenger ist der Herausgeber selbst (braucht keine Trustline). Es wird nichts gesendet.
test('Sammelzahlung markiert ein Token namens XLM in Auswahl und Pruefung, ohne zu sperren', async ({ page }) => {
  const fx = readFixtures();
  const fakeLabel = `XLM:${shortKey(fx.issuer.public)}`;
  const row = {
    id: 'e2elook0', source: fx.look.public, dest: fx.issuer.public, assetKey: fx.assets.fakeXlm,
    amount: '1', memoType: 'text', memoVal: `e2e-look-${Date.now() % 100000}`,
  };
  await page.addInitScript(([key, value]) => {
    try { window.localStorage.setItem(key, value); } catch { /* noop */ }
  }, ['skm_batch_payment_v1', JSON.stringify({ version: 1, networks: { TESTNET: [row] } })]);
  await openApp(page);
  await openMenuItem(page, 'Sammelzahlung');
  await expect(page.getByTestId('batch-payment-page')).toBeVisible();
  // Auswahl: Option mit Herausgeber und Abzeichen-Text, Hinweis darunter
  await expect(page.locator(`option[value="${fx.assets.fakeXlm}"]`)).toHaveText(`${fakeLabel} – Token, kein natives XLM`, { timeout: 30000 });
  await expect(page.getByTestId('native-lookalike-notice').first()).toContainText('Natives XLM von Stellar hat keinen Herausgeber.');

  await page.getByRole('button', { name: 'Prüfen', exact: true }).click();
  await expect(page.getByRole('button', { name: /^1 Zahlung/ })).toBeEnabled({ timeout: 60000 });
  await expect(page.getByText(/Es wird nicht gesendet/)).toHaveCount(0);
  await expect(page.getByTestId('native-lookalike-notice').first()).toContainText(`XLM ist hier ein Token des Herausgebers ${shortKey(fx.issuer.public)}`);
  await expect(page.getByTestId('activity-fake-native').first()).toBeVisible();
  await expectNoCrash(page);
});
