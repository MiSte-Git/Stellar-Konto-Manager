// Review XC-19, XC-23: Ablauf nach dem Build mit eingesetzten Operationen (keine Verbindung, kein Upload). Fehlt ein
// Pflichteintrag in api/_config.php oder ist die Pruefung nicht lesbar, bricht der Deploy vor jedem Upload ab; fehlt nur
// der optionale Key, warnt er sichtbar. Die api geht vor dem Frontend hoch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const d = require('../scripts/deploy-cyon.js');

function harness(configResult, { apiChanges = ['>f+++++++++ price.php'], frontendChanges = ['>f+++++++++ assets/x.js'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-deploy-flow-'));
  const events = [];
  const ops = {
    checkBuildOutput() {},
    checkGit() { return 'abc1234'; },
    startSshMaster() { events.push('ssh'); },
    rsync(_root, { source, dryRun, excludes }) {
      events.push(`${dryRun ? 'dry' : 'upload'}:${source}${excludes ? ':phase1' : ''}`);
      if (!dryRun) return [];
      return source.startsWith('frontend') ? frontendChanges : apiChanges;
    },
    checkApiUpload() {},
    requireTestnetE2e() { return 'ok'; },
    verifyDistHashes() {},
    async ask(q) { events.push(`ask:${q}`); return true; },
    async smokeTestFrontend() { events.push('smoke'); return true; },
    async healthCheckApi() { events.push('health'); return true; },
    writeLog(_root, entry) { events.push(`log:${entry.config}`); },
  };
  const vendorOps = {
    composerInstall() { events.push('composer'); },
    localHash() { return 'a'.repeat(64); },
    remoteHash() { return 'a'.repeat(64); },
    rsyncVendor() { return []; },
    swap() {},
  };
  const deploy = d.createDeploy({
    root, frontendDir: root, run: async () => {}, npmCmd: () => 'npm', dryRun: false, vendorOps, configCheck: () => configResult, ops,
  });
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { deploy, events, cleanup };
}

const uploads = (events) => events.filter((e) => e.startsWith('upload:'));

test('XC-19: Pflichteintrag fehlt: Abbruch vor vendor und vor jedem Upload', async () => {
  const h = harness({ status: 'ok', missingRequired: ['DB_PASS'], missingOptional: [] });
  try {
    await assert.rejects(h.deploy.afterBuild(), /Eintrag fehlt oder leer: DB_PASS/);
    assert.deepEqual(uploads(h.events), []);
    assert.ok(!h.events.includes('composer'));
    assert.ok(!h.events.some((e) => e.startsWith('ask:')));
  } finally { h.cleanup(); }
});

test('XC-18/XC-19: ssh mit Fehlercode: Abbruch vor jedem Upload, auch bei passender Ausgabe', async () => {
  const result = d.configCheckFromSsh({ status: 255, stdout: 'SKM_CONFIG ok required= optional=\n' });
  const h = harness(result);
  try {
    await assert.rejects(h.deploy.afterBuild(), /nicht lesbar/);
    assert.deepEqual(uploads(h.events), []);
  } finally { h.cleanup(); }
});

test('XC-19: nur der optionale Key fehlt: Warnung sichtbar, Upload laeuft, Log mit Namen', async () => {
  const h = harness({ status: 'ok', missingRequired: [], missingOptional: ['COINGECKO_DEMO_API_KEY'] });
  const warns = [];
  const orig = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    await h.deploy.afterBuild();
  } finally {
    console.warn = orig;
    h.cleanup();
  }
  assert.ok(warns.some((w) => /WARNUNG: COINGECKO_DEMO_API_KEY fehlt/.test(w)), warns.join('\n'));
  assert.ok(uploads(h.events).length > 0);
  assert.ok(h.events.includes('log:missing:COINGECKO_DEMO_API_KEY'));
});

test('XC-23: api vor dem Frontend, Health-Check der api vor dem Frontend-Upload', async () => {
  const h = harness({ status: 'ok', missingRequired: [], missingOptional: [] });
  try {
    await h.deploy.afterBuild();
  } finally { h.cleanup(); }
  assert.deepEqual(uploads(h.events), ['upload:api/:phase1', 'upload:api/', 'upload:frontend/dist/']);
  const iHealth = h.events.indexOf('health');
  const iFront = h.events.indexOf('upload:frontend/dist/');
  assert.ok(iHealth > -1 && iHealth < iFront);
  assert.ok(h.events.indexOf('smoke') > iFront);
  // Master-Verbindung vor dem ersten rsync
  assert.ok(h.events.indexOf('ssh') < h.events.findIndex((e) => e.startsWith('dry:')));
});

test('XC-23: Funktionsprobe der Kursroute ohne Abruf beim Anbieter', () => {
  const probe = d.API_FUNCTION_PROBES.find((p) => p.name === 'kurs');
  assert.ok(probe);
  assert.equal(probe.status, 400);
  assert.match(probe.path, /^\/api\/price\/xlm\/history\?currency=eur&source=x$/);
  assert.equal(probe.check({ ok: false, error: 'invalid_request' }), true);
  assert.equal(probe.check({ ok: true }), false);
});
