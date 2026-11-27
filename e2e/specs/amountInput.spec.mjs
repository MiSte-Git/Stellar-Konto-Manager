// Betragsfeld mit Tausendertrennern (27.11., Review AI-12): echte Tastendruecke statt fill, Einfuegen aus der
// Zwischenablage, Rueckgaengig, und der Betrag im Pruefdialog. Nichts wird gesendet.
// Zeitzone Berlin, damit die Zahlensprache de-DE ist (in Zuerich waere sie de-CH, siehe numberLocale).
import { test, expect } from '@playwright/test';
import { readFixtures } from '../setup/fixtures.mjs';
import { openApp, loadAccount, openMenuItem, inputAfterLabel, signWithKey, expectNoCrash } from '../helpers.mjs';

test.use({ timezoneId: 'Europe/Berlin', permissions: ['clipboard-read', 'clipboard-write'] });

test('Betrag tippen, Rueckentaste am Trenner, falsche Dezimaltaste, mehrdeutiges Einfuegen, Pruefdialog', async ({ page }) => {
  const fx = readFixtures();
  await openApp(page);
  await loadAccount(page, fx.main.public);
  await openMenuItem(page, 'Zahlung senden');
  const amount = inputAfterLabel(page, 'Betrag');

  // Tippen: Trenner setzt SKM
  await amount.click();
  await amount.pressSequentially('1234567,5');
  await expect(amount).toHaveValue('1.234.567,5');

  // Ruecktaste direkt hinter dem ersten Trenner loescht die Ziffer davor
  await amount.press('Home');
  await amount.press('ArrowRight');
  await amount.press('ArrowRight');
  await amount.press('Backspace');
  await expect(amount).toHaveValue('234.567,5');

  // In de ist nur das Komma die Dezimaltaste
  await amount.press('End');
  await amount.press('.');
  await expect(amount).toHaveValue('234.567,5');
  await expect(page.getByTestId('amount-input-error')).toContainText('Als Dezimalzeichen gilt hier');

  // Mehrdeutiges Einfuegen ueber den ganzen Inhalt wird abgelehnt, der Wert bleibt
  await page.evaluate(() => navigator.clipboard.writeText('1.000'));
  await amount.press('ControlOrMeta+a');
  await amount.press('ControlOrMeta+v');
  await expect(amount).toHaveValue('234.567,5');
  await expect(page.getByTestId('amount-input-error')).toContainText('Nicht eindeutig');

  // Rueckgaengig erzeugt nie ein Dezimalzeichen aus einem Tausendertrenner
  await amount.fill('');
  await amount.pressSequentially('12345');
  await amount.press('ControlOrMeta+z');
  const afterUndo = await amount.inputValue();
  expect(afterUndo).not.toContain(',');
  expect(afterUndo).toMatch(/^(\d{1,3}(\.\d{3})*)?$/);

  // Pruefdialog zeigt den vollen Betrag, abbrechen sendet nichts
  await amount.fill('');
  await amount.pressSequentially('1,2345678');
  await page.getByPlaceholder('G... oder user*domain').fill(fx.lp.public);
  await page.getByRole('button', { name: 'Senden', exact: true }).click();
  await signWithKey(page, fx.main.secret);
  const review = page.getByTestId('send-review-dialog');
  await expect(review).toContainText('1,2345678');
  await review.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(review).toHaveCount(0);
  await expectNoCrash(page);
});
