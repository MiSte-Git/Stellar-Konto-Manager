// Wallet-Assets: Pool-Anteile mit Gegenwert, Filter. Asset-Detailseite: Wallet -> Details zu SKMA zeigt Saldo und Fakten, Handeln oeffnet Token suchen
// und handeln mit vorbelegtem SKMA (Detailansicht offen, nichts gesendet). Ein kaputter Link zeigt
// einen Hinweis statt eines Absturzes. Das Backend fehlt im E2E-Lauf: Asset-Suche und Fakten sind
// wie in trading.spec.mjs nachgebildet, das Konto kommt echt vom Testnet.
import { test, expect } from '@playwright/test';
import { readFixtures } from '../setup/fixtures.mjs';
import { openApp, loadAccount, expectNoCrash } from '../helpers.mjs';

test.setTimeout(180000);

async function mockAssetBackend(page, fx) {
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/trade/assets/search*', (route) => route.fulfill(json({
    items: [{ assetCode: 'SKMA', assetIssuer: fx.issuer.public, amount: '1000', numAccounts: 2, pagingToken: `SKMA_${fx.issuer.public}_credit_alphanum4` }],
  })));
  await page.route('**/api/trade/assets/facts*', (route) => route.fulfill(json({
    issuerAccount: { homeDomain: 'skm-e2e.example' },
    toml: { status: 'notChecked', url: '', currencies: [], matches: [], error: '' },
  })));
  await page.route('**/api/trade/assets/expert*', (route) => route.fulfill(json({ status: 'unavailable' })));
}

test('Wallet: Details zu SKMA, dann Handeln mit vorbelegtem Asset', async ({ page }) => {
  const fx = readFixtures();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockAssetBackend(page, fx);
  await openApp(page);
  await loadAccount(page, fx.main.public);

  const assets = page.getByTestId('wallet-home-assets');
  await expect(assets).toBeVisible({ timeout: 30000 });
  // Eingeklappt stehen nur XLM und Favoriten da (18.12.); zur vollen Liste aufklappen.
  const assetsToggle = assets.locator('button[aria-controls="wallet-home-asset-list"]');
  if ((await assetsToggle.getAttribute('aria-expanded')) !== 'true') await assetsToggle.click();
  await page.getByRole('button', { name: 'Details zu SKMA' }).click();

  await expect(page).toHaveURL(new RegExp(`/assets/SKMA-${fx.issuer.public}$`));
  await expect(page.getByTestId('asset-detail-code')).toHaveText('SKMA');
  await expect(page.getByTestId('asset-detail-balance-value')).toContainText('SKMA', { timeout: 30000 });
  await expect(page.getByText('skm-e2e.example')).toBeVisible();
  await expectNoCrash(page);

  await page.getByTestId('asset-detail-trade').click();
  await expect(page).toHaveURL(/\/trading\/assets$/);
  await expect(page.getByPlaceholder('USDC, G…, USDC:G… oder example.com')).toHaveValue(`SKMA:${fx.issuer.public}`);
  await expect(page.getByText('Trustline vorhanden').first()).toBeVisible({ timeout: 30000 });
  await expectNoCrash(page);
  expect(errors).toEqual([]);
});

test('Wallet: Pool-Anteile mit Gegenwert, Filter nach Code', async ({ page }) => {
  const fx = readFixtures();
  await openApp(page);
  await loadAccount(page, fx.main.public);
  const assets = page.getByTestId('wallet-home-assets');
  await expect(assets).toBeVisible({ timeout: 30000 });
  // Eingeklappt stehen nur XLM und Favoriten da (18.12.); zur vollen Liste aufklappen.
  const assetsToggle = assets.locator('button[aria-controls="wallet-home-asset-list"]');
  if ((await assetsToggle.getAttribute('aria-expanded')) !== 'true') await assetsToggle.click();
  // Eigene Pool-Karte, auch ohne aufgeklappte Assets sichtbar (13.11.)
  await expect(page.getByTestId('wallet-home-pools').getByText('Pool XLM / SKMA')).toBeVisible({ timeout: 30000 });
  // main haelt Pool Shares XLM/SKMA (Fixture): Paar und Gegenwert beider Assets. Der Text steht
  // auch in der Aktivitaet (Einzahlung der Fixture), deshalb auf die Asset-Liste eingrenzen.
  const list = page.locator('#wallet-home-asset-list');
  await expect(list.getByText('Pool XLM / SKMA')).toBeVisible({ timeout: 30000 });
  // Die Einzahlung der Fixture erscheint in der Aktivitaet mit Paar statt als namenlose Aktion
  await expect(page.getByText('In Pool eingezahlt').first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('activity-pool-label').first()).toHaveText('Pool XLM / SKMA');
  await expect(page.getByTestId('wallet-home-pool-value').first()).toContainText(/Gegenwert ≈ .* XLM \+ .* SKMA/);
  await page.getByTestId('wallet-home-asset-search').fill('SKMB');
  await expect(list).toContainText('SKMB');
  await expect(list).not.toContainText('Stellar Lumens');
  await expect(list).not.toContainText('Pool XLM / SKMA');
  await expectNoCrash(page);
});

test('Token suchen und handeln: Kontoliste mit Filter, Handeln oeffnet die Detailansicht', async ({ page }) => {
  const fx = readFixtures();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await mockAssetBackend(page, fx);
  await openApp(page);
  await loadAccount(page, fx.main.public);
  await page.locator('header button').first().click();
  await page.locator('[data-nav-id="tradingAssets"]').first().evaluate((el) => el.click());
  const overlay = page.getByTestId('sidebar-overlay');
  if (await overlay.count()) await page.getByRole('button', { name: 'Navigation schließen' }).first().click();

  await expect(page.getByRole('button', { name: 'Im Konto', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const tokens = page.getByTestId('account-tokens');
  await expect(tokens.getByTestId('account-token-code')).toHaveText(['SKMA', 'SKMB'], { timeout: 30000 });
  await page.getByTestId('account-tokens-filter').fill('skmb');
  await expect(tokens.getByTestId('account-token-code')).toHaveText(['SKMB']);
  await page.getByTestId('account-tokens-filter').fill('');
  // Ausblenden mit Warn-Tag (Expert im Spec: nicht verfuegbar) blendet nichts aus,
  // Nur diese zeigen zeigt dann nichts (nicht pruefbar ist kein Treffer)
  await page.getByTestId('account-tokens-mode-hide').click();
  await expect(tokens.getByTestId('account-token-code')).toHaveText(['SKMA', 'SKMB']);
  await page.getByTestId('account-tokens-mode-only').click();
  await expect(tokens.getByTestId('account-token-code')).toHaveCount(0);
  await page.getByTestId('account-tokens-mode-all').click();
  await expect(tokens.getByTestId('account-token-code')).toHaveText(['SKMA', 'SKMB']);

  await page.getByRole('button', { name: 'SKMA handeln', exact: true }).click();
  await expect(page.getByText('Trustline vorhanden').first()).toBeVisible({ timeout: 30000 });
  await expectNoCrash(page);
  expect(errors).toEqual([]);
});

test('Kaputter Asset-Link zeigt einen Hinweis', async ({ page }) => {
  await openApp(page);
  await page.goto('/assets/SKMA-GKAPUTT');
  await expect(page.getByTestId('asset-detail-invalid')).toBeVisible();
  await expectNoCrash(page);
});

// Review XD-31: Auf schmalen Bildschirmen (360 px) brechen die Zeitraum-Knoepfe um, statt ueber die Karte zu ragen.
// XLM-Seite und Token-Seite; dazu die ganze Seite ohne waagerechtes Scrollen (Kopfzeile kompakt, 04.12.). Die Kurs-API von SKM (/api/price) ist nachgebildet, Horizon kommt echt vom Testnet.
test('Schmaler Bildschirm: Zeitraum-Knoepfe, Tooltip und Signierstatus passen auf XLM- und Token-Seite', async ({ page }) => {
  const fx = readFixtures();
  await page.setViewportSize({ width: 360, height: 740 });
  await mockAssetBackend(page, fx);
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const now = Date.now();
  await page.route('**/api/price/xlm/history*', (route) => route.fulfill(json({
    ok: true, at: now, prices: [[now - 2 * 86400000, 0.24], [now - 86400000, 0.25], [now, 0.26]],
  })));
  await page.route('**/api/price/xlm', (route) => route.fulfill(json({
    ok: true,
    rates: { xlm: { at: now, values: { eur: 0.26 } }, xrp: { at: now, values: { eur: 2 } } },
    change: { at: now, values: { xlm: { eur: 1 }, xrp: { eur: 1 } } },
  })));
  await openApp(page);
  await loadAccount(page, fx.main.public);

  // Die Karte ragt nicht ueber ihren Rand, und die Zeitraum-Knoepfe liegen ganz in der Karte
  const fitsCard = (card, group) => page.evaluate(([c, g]) => {
    const cr = c.getBoundingClientRect();
    const gr = g.getBoundingClientRect();
    return c.scrollWidth <= c.clientWidth && gr.left >= cr.left - 0.5 && gr.right <= cr.right + 0.5;
  }, [card, group]);
  // Ganze Seite ohne waagerechtes Scrollen; sonst die zu breiten Elemente als Diagnose (Testid, Tag, Text, rechter Rand)
  const pageOverflow = () => page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= w) return '';
    const wide = [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > w + 0.5 && el.getBoundingClientRect().width > 0)
      .filter((el) => ![...el.children].some((c) => c.getBoundingClientRect().right > w + 0.5))
      .slice(0, 5)
      .map((el) => `${el.dataset.testid || el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 30)}" bis ${Math.round(el.getBoundingClientRect().right)} px`);
    return `scrollWidth ${document.documentElement.scrollWidth} > ${w}: ${wide.join('; ')}`;
  });

  await page.goto('/assets/XLM');
  const xlmCard = page.getByTestId('xlm-price');
  await expect(xlmCard).toBeVisible({ timeout: 30000 });
  const yearXlm = xlmCard.getByRole('button', { name: '1 Jahr' });
  await yearXlm.scrollIntoViewIfNeeded();
  await expect(yearXlm).toBeInViewport();
  expect(await fitsCard(await xlmCard.elementHandle(), await xlmCard.getByRole('group', { name: 'Zeitraum' }).elementHandle())).toBe(true);
  await yearXlm.click();
  await expect(yearXlm).toHaveAttribute('aria-pressed', 'true');
  // Ganze Seite ohne waagerechtes Scrollen (hart seit dem gruenen Lauf nach 731dd34, Review XD-43)
  expect(await pageOverflow(), 'XLM-Seite scrollt waagerecht').toBe('');

  // Tooltip am letzten Punkt bleibt in der Grafik (Review XD-39)
  const chart = xlmCard.getByTestId('asset-chart');
  await expect(chart).toBeVisible({ timeout: 30000 });
  await chart.focus();
  await page.keyboard.press('End');
  const tip = xlmCard.getByTestId('asset-chart-tooltip');
  await expect(tip).toBeVisible();
  const tipInside = await page.evaluate(([c, t]) => {
    const box = c.getBoundingClientRect();
    const tr = t.getBoundingClientRect();
    return tr.left >= box.left - 0.5 && tr.right <= box.right + 0.5;
  }, [await chart.elementHandle(), await tip.elementHandle()]);
  expect(tipInside, 'Tooltip ragt ueber die Grafik').toBe(true);
  expect(await pageOverflow(), 'XLM-Seite scrollt mit offenem Tooltip waagerecht').toBe('');

  // Signierstatus: auf dem Handy nur das Symbol, der Zustand geht per Tippen auf (Review XD-38)
  const chip = page.getByTestId('signing-status-chip');
  await chip.scrollIntoViewIfNeeded();
  await expect(chip).toHaveAccessibleName(/Nur ansehen|Signieren möglich/);
  await chip.click();
  const hint = page.getByTestId('signing-status-hint');
  await expect(hint).toBeVisible();
  // Leer, wenn das Feld im Fenster liegt, sonst seine Lage als Diagnose
  const hintOutside = await hint.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const w = document.documentElement.clientWidth;
    return r.left >= 0 && r.right <= w + 0.5 ? '' : `links ${Math.round(r.left)} px, rechts ${Math.round(r.right)} px, Fenster ${w} px`;
  });
  expect(hintOutside, 'Hinweisfeld des Signierstatus ragt aus dem Fenster').toBe('');
  expect(await pageOverflow(), 'Seite scrollt mit offenem Hinweisfeld waagerecht').toBe('');
  await page.keyboard.press('Escape');
  await expect(hint).toBeHidden();
  // Tastatur: Tab aus der Titelleiste schliesst das Feld, damit es keinen Fokus verdeckt (Review XD-44)
  await chip.click();
  await expect(hint).toBeVisible();
  let leftStatus = false;
  for (let i = 0; i < 10 && !leftStatus; i += 1) {
    await page.keyboard.press('Tab');
    leftStatus = await page.evaluate(() => !document.activeElement?.closest('[data-testid="signing-status"]'));
  }
  expect(leftStatus, 'Fokus verlaesst den Signierstatus nicht').toBe(true);
  await expect(hint).toBeHidden();

  await page.goto(`/assets/SKMA-${fx.issuer.public}`);
  await expect(page.getByTestId('asset-detail-code')).toHaveText('SKMA', { timeout: 30000 });
  const tokenCard = page.getByTestId('asset-market');
  const yearToken = tokenCard.getByRole('button', { name: '1 Jahr' });
  await expect(yearToken).toBeVisible({ timeout: 30000 });
  await yearToken.scrollIntoViewIfNeeded();
  await expect(yearToken).toBeInViewport();
  expect(await fitsCard(await tokenCard.elementHandle(), await tokenCard.getByRole('group', { name: 'Zeitraum' }).elementHandle())).toBe(true);
  expect(await pageOverflow(), 'Token-Seite scrollt waagerecht').toBe('');
  await expectNoCrash(page);
});
