// SFX-12 (Node): Lese-Abfragen bei Horizon haben eine harte Transportgrenze, nicht nur eine Wartefrist. Gegen einen
// echten lokalen HTTP-Server: Eine haengende Antwort und ein langsamer Body werden nach der Frist abgebrochen (die
// Verbindung schliesst), eine Weiterleitung wird nicht verfolgt, ein normales Konto laedt weiter. Die Tests werden rot,
// wenn ein SDK-Update den Interceptor-Weg (timeout, maxRedirects 0 -> boundedFetchAdapter) still aendert.
// Dazu: Budgetdeckel fuer MULTISIG_LIST_BUDGET_MS, allowsResult mit Testuhr, Verdrahtung in server.js.
// Pendant PHP: test/jobListBudget.test.php (Weiterleitung im Stub, allowsResult, Verdrahtung).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');
const { boundedHorizonServer, isHorizonNotFound } = require('../services/horizonTransport.js');
const { LIST_BUDGET_MS, createHorizonBudget, resolveListBudgetMs } = require('../services/horizonBudget.js');

const TIMEOUT_MS = 400;
const kp = StellarSdk.Keypair.random();
const accountJson = {
  id: kp.publicKey(), account_id: kp.publicKey(), sequence: '100', subentry_count: 0,
  thresholds: { low_threshold: 0, med_threshold: 1, high_threshold: 2 }, flags: {}, balances: [],
  signers: [{ key: kp.publicKey(), weight: 1, type: 'ed25519_public_key' }], data: {}, _links: {},
};

// mode je Pfad: ok, hang, slowBody, redirect. Merkt Aufrufe und wann die Verbindung schloss.
function startServer(mode) {
  const state = { hits: {}, closedAfterMs: null, startedAt: 0 };
  const server = http.createServer((req, res) => {
    state.hits[req.url] = (state.hits[req.url] || 0) + 1;
    req.socket.once('close', () => { state.closedAfterMs = Date.now() - state.startedAt; });
    if (req.url === '/target') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(accountJson));
      return;
    }
    if (mode === 'ok') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(accountJson));
    } else if (mode === 'redirect') {
      res.statusCode = 302;
      res.setHeader('location', '/target');
      res.end();
    } else if (mode === 'notFoundEmpty' || mode === 'notFoundStatus' || mode === 'unavailable' || mode === 'unavailableStatus') {
      // Review SGH-4: 404 mit leerem Koerper (Proxy) und mit Horizon-Koerper, 503 mit und ohne Statusfeld.
      res.writeHead(mode.startsWith('notFound') ? 404 : 503, { 'content-type': 'application/json' });
      res.end(mode.endsWith('Status') ? JSON.stringify({ status: mode.startsWith('notFound') ? 404 : 503 }) : '{}');
    } else if (mode === 'slowBody') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"id":');
    }
    // hang: keine Antwort
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

const NO_ABORT = Symbol('no_abort');

async function load(mode) {
  const { server, state, url } = await startServer(mode);
  state.startedAt = Date.now();
  let result;
  let error;
  // Obergrenze des Tests selbst: Bricht der Transport nicht ab, wird der Test rot statt zu haengen.
  let guardTimer;
  const guard = new Promise((resolve) => { guardTimer = setTimeout(() => resolve(NO_ABORT), TIMEOUT_MS * 5); });
  try {
    // Review SGH-4: derselbe Kontoabruf wie server.js (roh, SGG-2), nicht loadAccount.
    const call = boundedHorizonServer(url, TIMEOUT_MS, { allowHttp: true }).accounts().accountId(kp.publicKey()).call();
    call.catch(() => {});
    result = await Promise.race([call, guard]);
  } catch (e) {
    error = e;
  } finally {
    clearTimeout(guardTimer);
  }
  const elapsed = Date.now() - state.startedAt;
  // Kurz warten, damit ein Schliessen der Verbindung beobachtet wird (bzw. ein Folgeaufruf ankommt).
  await new Promise((r) => setTimeout(r, 150));
  server.closeAllConnections();
  server.close();
  return { result, error, elapsed, state };
}

test('SFX-12 Interceptor setzt timeout und maxRedirects 0 fuer den Adapter', async () => {
  const { server, url } = await startServer('ok');
  const horizon = boundedHorizonServer(url, TIMEOUT_MS, { allowHttp: true });
  let seen;
  horizon.httpClient.interceptors.request.use((config) => { seen = config; return config; });
  await horizon.loadAccount(kp.publicKey());
  server.close();
  assert.equal(seen.timeout, TIMEOUT_MS);
  assert.equal(seen.maxRedirects, 0);
});

test('SFX-12 normales Konto laedt weiter', async () => {
  const { result, error } = await load('ok');
  assert.equal(error, undefined);
  assert.equal(result.sequence, '100');
});

test('SFX-12 haengende Antwort: Verbindung wird nach der Frist geschlossen', async () => {
  const { error, elapsed, state } = await load('hang');
  assert.ok(error, 'Abbruch erwartet');
  assert.ok(elapsed < TIMEOUT_MS + 300, `Antwort nach ${elapsed} ms`);
  assert.ok(state.closedAfterMs !== null && state.closedAfterMs < TIMEOUT_MS + 300, `Verbindung geschlossen nach ${state.closedAfterMs} ms`);
});

test('SFX-12 langsamer Body: Transport wird mitten im Body abgebrochen', async () => {
  const { error, elapsed, state } = await load('slowBody');
  assert.ok(error, 'Abbruch erwartet');
  assert.ok(elapsed < TIMEOUT_MS + 300, `Antwort nach ${elapsed} ms`);
  assert.ok(state.closedAfterMs !== null && state.closedAfterMs < TIMEOUT_MS + 300, `Verbindung geschlossen nach ${state.closedAfterMs} ms`);
});

test('SFX-12 Weiterleitung wird nicht verfolgt und ist kein "Konto unbekannt"', async () => {
  const { result, error, state } = await load('redirect');
  assert.equal(result, undefined);
  assert.ok(error, 'Fehler erwartet');
  assert.equal(state.hits['/target'], undefined, 'Ziel der Weiterleitung wurde aufgerufen');
  assert.notEqual(error?.response?.status, 404);
  assert.notEqual(error?.name, 'NotFoundError');
  assert.equal(isHorizonNotFound(error), false);
});

// Review SGH-4: 404 ist Konto unbekannt, unabhaengig vom Koerper; 503 nie, auch mit Statusfeld. Gleiche Faelle in
// api/multisig.php ueber den HTTP-Status (test/horizonNotFound.test.php).
for (const [mode, notFound] of [['notFoundEmpty', true], ['notFoundStatus', true], ['unavailable', false], ['unavailableStatus', false]]) {
  test(`SGH-4 Kontoabruf ${mode}: Konto unbekannt ${notFound}`, async () => {
    const { result, error } = await load(mode);
    assert.equal(result, undefined);
    assert.ok(error, 'Fehler erwartet');
    assert.equal(isHorizonNotFound(error), notFound);
  });
}

test('SFX-12 MULTISIG_LIST_BUDGET_MS darf das Budget nur verkleinern', () => {
  assert.equal(resolveListBudgetMs(undefined), LIST_BUDGET_MS);
  assert.equal(resolveListBudgetMs(''), LIST_BUDGET_MS);
  assert.equal(resolveListBudgetMs('0'), LIST_BUDGET_MS);
  assert.equal(resolveListBudgetMs('-5'), LIST_BUDGET_MS);
  assert.equal(resolveListBudgetMs('abc'), LIST_BUDGET_MS);
  assert.equal(resolveListBudgetMs('3000'), 3000);
  assert.equal(resolveListBudgetMs('999999'), LIST_BUDGET_MS);
});

test('SFX-12 allowsResult: nach Ablauf des Budgets keine Uebernahme', () => {
  let t = 0;
  const budget = createHorizonBudget(3000, () => t);
  assert.equal(budget.allowsResult(), true);
  t = 3000;
  assert.equal(budget.allowsResult(), true);
  t = 3001;
  assert.equal(budget.allowsResult(), false);
});

test('SFX-12 server.js: Lese-Abfragen begrenzt, verspaetete Antworten verworfen, Budget gedeckelt', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /async function loadAccount\(net, accountId, timeoutMs = HORIZON_LOAD_TIMEOUT_MS\) \{\n  const server = horizonReadServerForNet\(net, timeoutMs\);/);
  assert.match(src, /horizonReadServerForNet\(network, timeoutMs\)\.transactions\(\)\.transaction\(hash\)\.call\(\)/);
  assert.match(src, /horizonReadServerForNet\(network, timeoutMs\)\.root\(\)/);
  assert.match(src, /return boundedHorizonServer\(stellarNetworks\.horizonUrlFor\(net\), timeoutMs\);/);
  // Kein Kontoabruf mehr ueber den unbegrenzten Server (nur Senden nutzt horizonServerForNet).
  assert.doesNotMatch(src, /loadAccount\(horizonServerForNet/);
  // Kontoabfrage der Liste: services/accountMetaFetch.js (seit SFY-13), Erfolg und Fehler dort abgeglichen.
  const metaSrc = fs.readFileSync(path.join(__dirname, '..', 'services', 'accountMetaFetch.js'), 'utf8');
  assert.match(metaSrc, /const account = await loadAccount\(net, accountId, timeoutMs\);\n\s+\/\/ SFX-12[^\n]*\n\s+if \(budget && !budget\.allowsResult\(\)\) return budgetExhaustedMeta\(\);/);
  assert.match(src, /createAccountMetaFetch\(\{\n\s+loadAccount, extractSignerMeta, isAccountNotFound, defaultTimeoutMs: HORIZON_LOAD_TIMEOUT_MS,/);
  assert.match(src, /if \(budget && !budget\.allowsResult\(\)\) lookup = \{ kind: 'error' \};/);
  assert.match(src, /fetchLedgerClosedAt\(net, timeoutMs\)\.then\(\(at\) => \(budget && !budget\.allowsResult\(\) \? null : at\)\)/);
  assert.match(src, /const LIST_BUDGET_EFFECTIVE_MS = resolveListBudgetMs\(process\.env\.MULTISIG_LIST_BUDGET_MS\);/);
  assert.match(src, /createHorizonBudget\(LIST_BUDGET_EFFECTIVE_MS\)/);
});
