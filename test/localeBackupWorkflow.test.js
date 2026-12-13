const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/i18n-and-lint.yml'), 'utf8');
const posixFixture = { skip: process.platform === 'win32' && 'Die Testdatei verwendet Unix-Dateinamen.' };

function backupStep() {
  const match = workflow.match(/^      - name: Back up changed locales\n[\s\S]*?^        run: \|\n((?:^ {10}.*\n|^\n)+)/m);
  assert.ok(match, 'Shell-Schritt des Locale-Backups fehlt');
  return match[1].replace(/^ {10}/gm, '');
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-locale-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (command, args, options) => {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
    assert.ifError(result.error);
    return result;
  };
  const git = (args, input) => {
    const result = run('git', args, { input });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '--quiet']);

  const script = path.join(root, 'scripts/backup_locales.sh');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../scripts/backup_locales.sh'), script);
  const name = "Glossar mit Leerzeichen\nÄnderung & [alt] $ \".json";
  const data = '{\n  "text": "Grüße & [Test] $ \\"Zitat\\""\n}\n\n';
  const dir = path.join(root, 'frontend/src/locales/de');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), data);

  function makeTree(text) {
    const blob = git(['hash-object', '-w', '--stdin'], text);
    const de = git(['mktree', '-z'], `100644 blob ${blob}\t${name}\0`);
    const locales = git(['mktree'], `040000 tree ${de}\tde\n`);
    const src = git(['mktree'], `040000 tree ${locales}\tlocales\n`);
    const frontend = git(['mktree'], `040000 tree ${src}\tsrc\n`);
    return git(['mktree'], `040000 tree ${frontend}\tfrontend\n`);
  }
  const head = makeTree(data);
  const base = makeTree('{}\n');
  const output = path.join(root, 'github output.txt');
  return {
    root, name, data, head, base, output, script,
    backup: (before) => run('bash', ['-eo', 'pipefail', '-c', backupStep()], {
      env: { ...process.env, BEFORE_SHA: before, GITHUB_SHA: head, GITHUB_OUTPUT: output },
    }),
    extract: (archive) => run('tar', ['-xzf', archive, '-C', root]),
  };
}

test('Locale-Backup wartet im Push-Workflow auf die Integritaetspruefung, nicht auf fehlende Uebersetzungen (SF-5)', () => {
  assert.match(workflow, /^  backup-locales:\n    needs: locales-valid\n    if: github\.event_name == 'push'$/m);
  assert.match(workflow, /^  locales-valid:\n[\s\S]*?run: node scripts\/check_locales_json\.mjs$/m);
  const job = workflow.slice(workflow.indexOf('  locales-valid:'), workflow.indexOf('  backup-locales:'));
  assert.doesNotMatch(job, /i18n_ci_check/);
  assert.match(workflow, /if: steps\.backup\.outputs\.created == 'true'/);
  assert.doesNotMatch(backupStep(), /\$\{\{/);
});

test('Locale-Backup erhält Dateinamen und mehrzeilige Inhalte bytegleich', posixFixture, (t) => {
  const f = fixture(t);
  const result = f.backup(f.base);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(f.output, 'utf8'), 'created=true\n');
  const archives = fs.readdirSync(path.join(f.root, 'content_backups')).filter((name) => name.endsWith('.tar.gz'));
  assert.equal(archives.length, 1);
  const extracted = f.extract(path.join('content_backups', archives[0]));
  assert.equal(extracted.status, 0, extracted.stderr);
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'locales/de')), [f.name]);
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'locales/de', f.name)), Buffer.from(f.data));
});

test('keine Locale-Änderung ist erfolgreich und erzeugt kein Archiv', posixFixture, (t) => {
  const f = fixture(t);
  const result = f.backup(f.head);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(f.output, 'utf8'), 'created=false\n');
  assert.equal(fs.existsSync(path.join(f.root, 'content_backups')), false);
});

test('erster Push eines Zweigs erstellt ein vollständiges Locale-Backup', posixFixture, (t) => {
  const f = fixture(t);
  const result = f.backup('0'.repeat(40));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(fs.readFileSync(f.output, 'utf8'), 'created=true\n');
});

test('Git-Fehler bleiben sichtbar und ergeben keinen erfolgreichen Backup-Status', posixFixture, (t) => {
  const f = fixture(t);
  const result = f.backup('a'.repeat(40));
  assert.equal(result.status, 128, result.stdout + result.stderr);
  assert.match(result.stderr, /Locale-Änderungen konnten nicht geprüft werden/);
  assert.equal(fs.existsSync(f.output), false);
});

test('ein Fehler des Backup-Skripts schlägt den Schritt fehl', posixFixture, (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.script, "printf '%s\\n' 'Simulierter Archivfehler' >&2\nexit 23\n");
  const result = f.backup(f.base);
  assert.equal(result.status, 23, result.stdout + result.stderr);
  assert.match(result.stderr, /Simulierter Archivfehler/);
  assert.equal(fs.existsSync(f.output), false);
});

// Review SF-5: Integritaetspruefung der Sprachdateien, Grundlage fuer das Backup.
function localeFixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-locales-valid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return spawnSync(process.execPath, [path.join(__dirname, '../scripts/check_locales_json.mjs'), root], { encoding: 'utf8' });
}

test('check_locales_json: gueltige Dateien, auch mit fehlenden Schluesseln, bestehen', (t) => {
  const r = localeFixture(t, { 'de/common.json': '{"a":"A","b":"B"}', 'en/common.json': '{"a":"A"}' });
  assert.equal(r.status, 0, r.stderr);
});

test('check_locales_json: kaputtes JSON, Wurzel ohne Objekt und fehlende Datei schlagen fehl', (t) => {
  const r = localeFixture(t, {
    'de/common.json': '{"a":"A"}', 'de/menu.json': '{}',
    'en/common.json': '{"a":', 'fr/common.json': '[]', 'fr/menu.json': '{}',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /en\/common\.json: /);
  assert.match(r.stderr, /en\/menu\.json: Datei fehlt/);
  assert.match(r.stderr, /fr\/common\.json: Wurzel ist kein Objekt/);
});
