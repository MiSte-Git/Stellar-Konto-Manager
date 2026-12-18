// F-14: Das Deploy bricht ab, wenn die hochzuladende api/.htaccess die Sperren fuer vendor/, vendor_old/,
// vendor_next/, composer.json und composer.lock nicht enthaelt oder der api-Filter die .htaccess vom Upload
// ausnimmt (checkApiUpload in scripts/deploy-cyon.js, vor dem rsync von api/). Die echte Wirkung der Regeln
// prueft test/apiHtaccess.test.js mit Apache.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkApiUpload } = require('../scripts/deploy-cyon.js');

const root = path.join(__dirname, '..');
const htaccess = fs.readFileSync(path.join(root, 'api', '.htaccess'), 'utf8');
const filter = fs.readFileSync(path.join(root, 'scripts', 'deploy', 'api.rsync-filter'), 'utf8');

const fakeRoot = (htaccessText, filterText) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-deploy-ht-'));
  fs.mkdirSync(path.join(dir, 'api'));
  fs.mkdirSync(path.join(dir, 'scripts', 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'api', '.htaccess'), htaccessText);
  fs.writeFileSync(path.join(dir, 'scripts', 'deploy', 'api.rsync-filter'), filterText);
  return dir;
};

test('F-14: die api/.htaccess und der api-Filter im Repo bestehen die Pruefung', () => {
  assert.doesNotThrow(() => checkApiUpload(root));
});

test('F-14: fehlt eine Sperre in der .htaccess, bricht das Deploy ab', () => {
  const lines = htaccess.split('\n');
  for (const marker of ['vendor|vendor_old|vendor_next', 'composer\\.(json|lock)', 'admin|bugreport|federation|health|multisig|price|trade']) {
    const without = lines.filter((l) => !l.includes(marker)).join('\n');
    assert.notEqual(without, htaccess, `sanity: ${marker} steht in der .htaccess`);
    const dir = fakeRoot(without, filter);
    try {
      assert.throws(() => checkApiUpload(dir), /api\/\.htaccess/, marker);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('F-14: nimmt der api-Filter die .htaccess vom Upload aus, bricht das Deploy ab', () => {
  for (const rule of ['- /.htaccess', '- .htaccess', '- /.ht*']) {
    const dir = fakeRoot(htaccess, `${filter}\n${rule}\n`);
    try {
      assert.throws(() => checkApiUpload(dir), /api\.rsync-filter/, rule);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('F-14: das Deploy ruft die Pruefung vor dem rsync von api/ auf', () => {
  const source = fs.readFileSync(path.join(root, 'scripts', 'deploy-cyon.js'), 'utf8');
  const call = source.indexOf('checkApiUpload(root);');
  const rsyncApi = source.indexOf('source: "api/"');
  assert.ok(call > -1 && rsyncApi > -1 && call < rsyncApi);
});

// Review SGH-12, SGH-13: Einstiege an einer Stelle; die Sperre interner Helfer in api/.htaccess nennt genau diese,
// und jeder Einstieg existiert. Upload in zwei Phasen: zuerst alles ausser Einstiegen, Fallbacks unter trade/ und
// .htaccess, danach der volle Upload.
const { API_ENTRY_POINTS, API_PHASE1_EXCLUDES, API_FUNCTION_PROBES } = require('../scripts/deploy-cyon.js');

test('SGH-13: Einstiege in deploy-cyon.js und api/.htaccess gleich, alle vorhanden', () => {
  const m = htaccess.match(/\^\(\?!\(([a-z|]+)\)\\\.php\$\)/);
  assert.ok(m, 'Sperrregel in api/.htaccess');
  assert.deepEqual(m[1].split('|').map((n) => `${n}.php`).sort(), [...API_ENTRY_POINTS].sort());
  for (const f of API_ENTRY_POINTS) assert.ok(fs.existsSync(path.join(root, 'api', f)), f);
  const helpers = fs.readdirSync(path.join(root, 'api')).filter((n) => n.endsWith('.php') && !API_ENTRY_POINTS.includes(n));
  assert.ok(helpers.length > 20, `${helpers.length} Helfer`);
});

test('SGH-12: Phase 1 schliesst Einstiege, trade/ und .htaccess aus, Phase 2 laedt alles', () => {
  for (const f of API_ENTRY_POINTS) assert.ok(API_PHASE1_EXCLUDES.includes(`- /${f}`), f);
  assert.ok(API_PHASE1_EXCLUDES.includes('- /trade/'));
  assert.ok(API_PHASE1_EXCLUDES.includes('- /.htaccess'));
  const source = fs.readFileSync(path.join(root, 'scripts', 'deploy-cyon.js'), 'utf8');
  const phase1 = source.indexOf('excludes: API_PHASE1_EXCLUDES });');
  const phase2 = source.indexOf('source: "api/", target: `${REMOTE_DIR}api/`, filter: API_FILTER, del: false });');
  const check = source.indexOf('checkApiUpload(root);');
  assert.ok(check > -1 && phase1 > check && phase2 > phase1, 'Pruefung, Phase 1, Phase 2');
});

test('SGH-12: Funktionsproben fuer Federation und Jobliste (XC-23: dazu Kurs)', () => {
  assert.deepEqual(API_FUNCTION_PROBES.map((p) => p.name), ['federation', 'jobliste', 'kurs']);
  const [fed, list] = API_FUNCTION_PROBES;
  assert.equal(fed.check({ ok: false, error: 'federation.invalidInput' }), true);
  assert.equal(fed.check({}), false);
  assert.equal(list.check([]), true);
  assert.equal(list.check({}), false);
});

// Eine SSH-Verbindung je Ausfuehrung: alle ssh- und rsync-Aufrufe nutzen den Socket und werden nie selbst Master;
// startSshMaster laeuft vor dem ersten Zugriff auf den Server. SKM_SSH_MULTIPLEX=0 schaltet das ab.
const { sshClientOptions, sshMasterArgs, rsyncSshArgs } = require('../scripts/deploy-cyon.js');

test('Deploy: SSH-Optionen fuer Master, Aufrufe und rsync', () => {
  assert.deepEqual(sshClientOptions({}), ['-o', 'ControlMaster=no', '-o', 'ControlPath=~/.ssh/skm-cm-%C']);
  assert.deepEqual(sshClientOptions({ SKM_SSH_MULTIPLEX: '0' }), []);
  assert.deepEqual(rsyncSshArgs({}), ['-e', 'ssh -o ControlMaster=no -o ControlPath=~/.ssh/skm-cm-%C']);
  assert.deepEqual(rsyncSshArgs({ SKM_SSH_MULTIPLEX: '0' }), []);
  const master = sshMasterArgs();
  assert.ok(master.includes('-fN') && master.includes('ControlMaster=yes') && master.includes('ControlPersist=1h'));
  assert.equal(master[master.length - 1], 'cyon-skm');
});

test('Deploy: Master vor dem ersten Server-Zugriff, alle Aufrufe mit den Optionen', () => {
  const source = fs.readFileSync(path.join(root, 'scripts', 'deploy-cyon.js'), 'utf8');
  const start = source.indexOf('    o.startSshMaster();');
  const firstRsync = source.indexOf('const frontendChanges = o.rsync(root');
  const vendorPrepare = source.indexOf('vendor.prepare(');
  assert.ok(start > -1 && start < firstRsync, 'vor dem ersten rsync');
  if (vendorPrepare > -1) assert.ok(start < vendorPrepare, 'vor dem vendor-Vergleich');
  assert.equal((source.match(/spawnSync\("rsync", args/g) || []).length, 2);
  assert.equal((source.match(/\.\.\.rsyncSshArgs\(\)/g) || []).length, 2, 'beide rsync-Aufrufe');
  assert.match(source, /spawnSync\("ssh", \[\.\.\.sshClientOptions\(\), REMOTE_HOST, command\]/);
});
