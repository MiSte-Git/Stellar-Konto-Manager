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

// Review SF-5 und SFR-12: Integritaetspruefung der Sprachdateien, Grundlage fuer das Backup.
function localeFixture(t, files, languages = 'de,en') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-locales-valid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return spawnSync(process.execPath, [path.join(__dirname, '../scripts/check_locales_json.mjs'), root, '--languages', languages], { encoding: 'utf8' });
}
const ok = { 'de/common.json': '{"a":"A","b":"B"}', 'en/common.json': '{"a":"A"}' };

test('check_locales_json: gueltige Dateien, auch mit fehlenden Schluesseln, bestehen', (t) => {
  const r = localeFixture(t, ok);
  assert.equal(r.status, 0, r.stderr);
});

test('check_locales_json: Stand des Repos besteht mit der Sprachliste der App', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '../scripts/check_locales_json.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('check_locales_json: kaputtes JSON, Wurzel ohne Objekt und fehlende Datei schlagen fehl', (t) => {
  const r = localeFixture(t, {
    'de/common.json': '{"a":"A"}', 'de/menu.json': '{}',
    'en/common.json': '{"a":', 'fr/common.json': '[]', 'fr/menu.json': '{}',
  }, 'de,en,fr');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /en\/common\.json: /);
  assert.match(r.stderr, /en\/menu\.json: Datei fehlt/);
  assert.match(r.stderr, /fr\/common\.json: Wurzel ist kein Objekt/);
});

// Review SFX-16: Sprachliste aus dem Export (nicht per Regex), Codes gueltig und eindeutig, oberste Ebene unabhaengig
// vom Namensmuster. Die Faelle laufen ohne --languages, mit einer eigenen Sprachliste per --languages-file.
function localeFixtureWithList(t, files, languagesSource) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-locales-list-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const locales = path.join(root, 'locales');
  fs.mkdirSync(locales);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(locales, rel)), { recursive: true });
    fs.writeFileSync(path.join(locales, rel), content);
  }
  const listFile = path.join(root, 'languages.mjs');
  fs.writeFileSync(listFile, languagesSource);
  return spawnSync(process.execPath, [path.join(__dirname, '../scripts/check_locales_json.mjs'), locales, '--languages-file', listFile], { encoding: 'utf8' });
}
const listDeEn = `export const languages = [{ code: 'de' }, { code: "en" }];\n`;

test('check_locales_json SFX-16: Sprachliste mit doppelten Anfuehrungszeichen, en fehlt: Fehler', (t) => {
  const r = localeFixtureWithList(t, { 'de/common.json': '{}' }, listDeEn);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /en: Sprachordner fehlt/);
});

test('check_locales_json SFX-16: ungueltige, doppelte oder fehlende Codes in der Sprachliste', (t) => {
  for (const [source, message] of [
    [`export const languages = [{ code: 'de' }, { code: 'pt-br' }];\n`, /ungueltiger Code "pt-br"/],
    [`export const languages = [{ code: 'de' }, { code: 'de' }];\n`, /Code de doppelt/],
    [`export const languages = [{ code: 'de' }, { name: 'ohne Code' }];\n`, /ungueltiger Code undefined/],
    [`export const languages = { de: true };\n`, /kein Array languages/],
  ]) {
    const r = localeFixtureWithList(t, ok, source);
    assert.equal(r.status, 1, `erwartet Fehler: ${message}`);
    assert.match(r.stderr, message);
  }
});

test('check_locales_json SFX-16: fremder Ordner jeden Namens, Link und JSON in __pycache__ auf oberster Ebene', (t) => {
  for (const [files, message] of [
    [{ ...ok, 'pt-br/common.json': '{"a":' }, /pt-br: Ordner nicht in der Sprachliste/],
    [{ ...ok, 'json/bad.json': '{' }, /json: Ordner nicht in der Sprachliste/],
    [{ ...ok, 'EN/common.json': '{}' }, /EN: Ordner nicht in der Sprachliste/],
    [{ ...ok, '__pycache__/x.json': '{}' }, /__pycache__\/x\.json: JSON-Datei in einem Hilfsordner/],
    // Review SFY-15: auch tiefer liegend.
    [{ ...ok, '__pycache__/a/b.json': '{' }, /__pycache__\/a\/b\.json: JSON-Datei in einem Hilfsordner/],
  ]) {
    const r = localeFixtureWithList(t, files, listDeEn);
    assert.equal(r.status, 1, `erwartet Fehler: ${message}`);
    assert.match(r.stderr, message);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-locales-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(ok)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  fs.symlinkSync(path.join(root, 'en'), path.join(root, 'fr'));
  fs.mkdirSync(path.join(root, '__pycache__', 'tief'), { recursive: true });
  fs.symlinkSync(path.join(root, 'de'), path.join(root, '__pycache__', 'tief', 'link'));
  const r = spawnSync(process.execPath, [path.join(__dirname, '../scripts/check_locales_json.mjs'), root, '--languages', 'de,en'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /fr: Link auf oberster Ebene nicht erlaubt/);
  assert.match(r.stderr, /__pycache__\/tief\/link: Link in einem Hilfsordner nicht erlaubt/);
});

test('check_locales_json SFX-16 Gegenprobe: Hilfsdateien, Punkt-Ordner mit JSON und leerer __pycache__ bestehen', (t) => {
  const r = localeFixtureWithList(t, {
    ...ok, 'sync_i18n_hashes.py': '', 'de.snapshot.json': '{}', 'json': 'binaer', '.i18n_hash/en_from_de.json': '{}',
    '__pycache__/x.pyc': '',
  }, listDeEn);
  assert.equal(r.status, 0, r.stderr);
});

test('check_locales_json SFR-12: fehlende Sprache, leeres de, Zusatzdatei, Unterordner, ungueltiges UTF-8, fremder Sprachordner', (t) => {
  const cases = [
    [{ 'de/common.json': '{}' }, /en: Sprachordner fehlt/],
    [{ 'de/.keep': '', 'en/.keep': '' }, /de: keine Sprachdateien/],
    [{ 'de/menu.json': '{}', 'en/menu.json': '{}' }, /de\/common\.json: Pflichtdatei fehlt/],
    [{ ...ok, 'en/extra.json': '{}' }, /en\/extra\.json: Datei ohne Gegenstueck in de/],
    [{ 'de/json/common.json': '{}', 'en/json/common.json': '{}' }, /de\/json: Unterordner nicht erlaubt/],
    [{ ...ok, 'en/common.json': Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]) }, /en\/common\.json: kein gueltiges UTF-8/],
    [{ ...ok, 'xx/common.json': '{}' }, /xx: Ordner nicht in der Sprachliste/],
  ];
  for (const [files, message] of cases) {
    const r = localeFixture(t, files);
    assert.equal(r.status, 1, `erwartet Fehler: ${message}`);
    assert.match(r.stderr, message);
  }
});
