// SFY-13 (Node): Die Ladefunktion des Signer-Caches (services/accountMetaFetch.js) gleicht das Listenbudget vor jeder
// Auswertung ab, auch vor der eines 404. Ein 404 nach Fristende gilt wie ein Abbruch (budgetExhausted, notFound
// false, also liveCheckIncomplete in der Liste) und kommt nicht in den Cache. Ohne Budget und vor Fristende bleiben
// Verhalten und Rueckgabeform wie vorher in server.js. Pendant PHP: test/jobListBudget.test.php (gleiche Szenarien
// aus test/assets/job-list-budget.json ueber die Route, Cache-Datei geprueft).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createAccountMetaFetch } = require('../services/accountMetaFetch.js');
const { createHorizonBudget } = require('../services/horizonBudget.js');
const { createSignerCache } = require('../services/signerCache.js');

const notFoundError = () => Object.assign(new Error('Not Found'), { name: 'NotFoundError', response: { status: 404 } });
const isAccountNotFound = (err) => err?.response?.status === 404 || err?.name === 'NotFoundError';
const extractSignerMeta = (account) => ({ signers: account.signers, thresholds: account.thresholds, sequence: account.sequence });
const account = { signers: [{ publicKey: 'GA', weight: 1, type: 'ed25519_public_key' }], thresholds: { low: 1, med: 2, high: 3 }, sequence: '100' };
const EXHAUSTED = { ok: false, signers: [], thresholds: { low: 0, med: 0, high: 0 }, sequence: null, notFound: false, budgetExhausted: true };
const failed = (notFound) => ({ ok: false, signers: [], thresholds: { low: 0, med: 0, high: 0 }, sequence: null, notFound });

// Uhr des Budgets; der Lader stellt sie optional vor (Ergebnis nach Fristende) und wirft oder liefert dann.
function setup(outcome, { advanceTo = null } = {}) {
  const clock = { t: 0 };
  const calls = [];
  const fetch = createAccountMetaFetch({
    defaultTimeoutMs: 10_000,
    isAccountNotFound,
    extractSignerMeta,
    loadAccount: async (net, accountId, timeoutMs) => {
      calls.push({ net, accountId, timeoutMs });
      if (advanceTo !== null) clock.t = advanceTo;
      if (outcome === 'notFound') throw notFoundError();
      if (outcome === 'error') throw new Error('horizon_down');
      return account;
    },
  });
  const budget = createHorizonBudget(3000, () => clock.t);
  return { fetch, budget, calls };
}

test('SFY-13 404 vor Fristende: Konto unbekannt (notFound true), wie bisher', async () => {
  const { fetch, budget } = setup('notFound', { advanceTo: 2000 });
  assert.deepEqual(await fetch('testnet', 'GA', { budget }), failed(true));
});

test('SFY-13 404 nach Fristende: wie ein Abbruch (budgetExhausted, notFound false)', async () => {
  const { fetch, budget } = setup('notFound', { advanceTo: 3001 });
  assert.deepEqual(await fetch('testnet', 'GA', { budget }), EXHAUSTED);
});

test('SFY-13 anderer Fehler nach Fristende: ebenfalls budgetExhausted', async () => {
  const { fetch, budget } = setup('error', { advanceTo: 3001 });
  assert.deepEqual(await fetch('testnet', 'GA', { budget }), EXHAUSTED);
});

test('SFX-12 Erfolg nach Fristende: budgetExhausted (unveraendert)', async () => {
  const { fetch, budget } = setup('ok', { advanceTo: 3001 });
  assert.deepEqual(await fetch('testnet', 'GA', { budget }), EXHAUSTED);
});

test('Rueckgabeform unveraendert: Erfolg, Fehler, 404 und erschoepftes Budget vor dem Abruf', async () => {
  assert.deepEqual(await setup('ok').fetch('testnet', 'GA'), { ok: true, ...extractSignerMeta(account) });
  assert.deepEqual(await setup('error').fetch('testnet', 'GA'), failed(false));
  assert.deepEqual(await setup('notFound').fetch('testnet', 'GA'), failed(true));
  const { fetch, calls } = setup('ok');
  const spent = createHorizonBudget(500, () => 0);
  assert.deepEqual(await fetch('testnet', 'GA', { budget: spent }), EXHAUSTED, 'Rest unter 1 s: kein Abruf');
  assert.equal(calls.length, 0);
});

test('Frist des Abrufs: ohne Budget der Standard, mit Budget hoechstens der Rest', async () => {
  const a = setup('ok');
  await a.fetch('testnet', 'GA');
  assert.equal(a.calls[0].timeoutMs, 10_000);
  const b = setup('ok');
  await b.fetch('testnet', 'GA', { budget: b.budget });
  assert.equal(b.calls[0].timeoutMs, 3000);
});

test('SFY-13 spaetes 404 kommt nicht in den Cache: der naechste Aufruf laedt erneut', async () => {
  const { fetch, budget, calls } = setup('notFound', { advanceTo: 3001 });
  const cached = createSignerCache(fetch);
  assert.deepEqual(await cached('testnet', 'GA', { budget }), EXHAUSTED);
  assert.deepEqual(await cached('testnet', 'GA', {}), failed(true));
  assert.equal(calls.length, 2);
});

test('SFY-13 Quelle: catch-Zweig gleicht das Budget vor der Auswertung des Fehlers ab, server.js nutzt das Modul', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'accountMetaFetch.js'), 'utf8');
  assert.match(src, /\} catch \(e\) \{\n(\s*\/\/[^\n]*\n)*\s*if \(budget && !budget\.allowsResult\(\)\) return budgetExhaustedMeta\(\);\n/);
  const catchBody = src.slice(src.indexOf('} catch (e) {'));
  assert.ok(catchBody.indexOf('budget.allowsResult()') < catchBody.indexOf('isAccountNotFound(e)'), 'Abgleich vor isAccountNotFound');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const fetchAccountMetaCached = createSignerCache\(createAccountMetaFetch\(\{/);
});
