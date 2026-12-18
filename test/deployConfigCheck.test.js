// Deploy prueft api/_config.php auf dem Server (18.12.2026): Die Datei geht nie mit dem Deploy; fehlt sie oder ein
// Pflichteintrag, bricht der Deploy vor dem Upload ab, fehlt nur COINGECKO_DEMO_API_KEY, gibt es eine Warnung.
// Ausgegeben werden nur Namen, nie Werte. Der PHP-Teil laeuft nur, wenn eine PHP-CLI da ist.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const d = require('../scripts/deploy-cyon.js');

test('parseConfigCheck: alle Formen der Ausgabe', () => {
  assert.deepEqual(d.parseConfigCheck('SKM_CONFIG ok required= optional='), { status: 'ok', missingRequired: [], missingOptional: [] });
  assert.deepEqual(d.parseConfigCheck('noise\nSKM_CONFIG ok required=DB_PASS optional=COINGECKO_DEMO_API_KEY\n'),
    { status: 'ok', missingRequired: ['DB_PASS'], missingOptional: ['COINGECKO_DEMO_API_KEY'] });
  assert.equal(d.parseConfigCheck('SKM_CONFIG missing_file').status, 'missing_file');
  assert.equal(d.parseConfigCheck('SKM_CONFIG invalid').status, 'invalid');
  assert.equal(d.parseConfigCheck('PHP Parse error').status, 'unknown');
  assert.equal(d.parseConfigCheck('').status, 'unknown');
  // Gegenprobe: ein Wert in der Ausgabe (etwa durch eine kaputte Pruefung) wird nicht als ok gelesen
  assert.equal(d.parseConfigCheck('SKM_CONFIG ok required=CG-geheim optional=').status, 'unknown');
});

test('XC-18: unvollstaendige oder widerspruechliche Ausgabe gilt als nicht lesbar', () => {
  for (const out of [
    'SKM_CONFIG ok required=, optional=',
    'SKM_CONFIG ok required=DB_PASS, optional=',
    'SKM_CONFIG ok required=,DB_PASS optional=',
    'SKM_CONFIG ok required= optional=FOO_BAR',
    'SKM_CONFIG ok required=FOO optional=',
    'SKM_CONFIG ok required=DB_PASS,DB_PASS optional=',
    'SKM_CONFIG ok required=COINGECKO_DEMO_API_KEY optional=',
    'SKM_CONFIG ok required= optional=\nSKM_CONFIG ok required=DB_PASS optional=',
    'SKM_CONFIG ok required= optional=\nSKM_CONFIG missing_file',
  ]) {
    assert.equal(d.parseConfigCheck(out).status, 'unknown', out);
  }
  // Gegenprobe: gueltige Namen aus beiden Listen
  assert.deepEqual(d.parseConfigCheck('SKM_CONFIG ok required=DB_DSN,DB_PASS optional=COINGECKO_DEMO_API_KEY'),
    { status: 'ok', missingRequired: ['DB_DSN', 'DB_PASS'], missingOptional: ['COINGECKO_DEMO_API_KEY'] });
});

test('XC-18: Exit-Code des ssh-Aufrufs zaehlt', () => {
  assert.equal(d.configCheckFromSsh({ status: 1, stdout: 'SKM_CONFIG ok required= optional=' }).status, 'unknown');
  assert.equal(d.configCheckFromSsh({ status: 0, error: new Error('x'), stdout: 'SKM_CONFIG ok required= optional=' }).status, 'unknown');
  assert.equal(d.configCheckFromSsh(null).status, 'unknown');
  assert.equal(d.configCheckFromSsh({ status: 0, stdout: 'SKM_CONFIG ok required= optional=' }).status, 'ok');
});

test('decideConfigCheck: Datei fehlt, unlesbar, Pflicht fehlt brechen ab; nur Key fehlt warnt', () => {
  assert.match(d.decideConfigCheck({ status: 'missing_file', missingRequired: [], missingOptional: [] }).abort, /fehlt auf dem Server/);
  assert.match(d.decideConfigCheck({ status: 'invalid', missingRequired: [], missingOptional: [] }).abort, /kein Array/);
  assert.match(d.decideConfigCheck({ status: 'unknown', missingRequired: [], missingOptional: [] }).abort, /nicht lesbar/);
  const req = d.decideConfigCheck({ status: 'ok', missingRequired: ['DB_DSN', 'DB_PASS'], missingOptional: [] });
  assert.match(req.abort, /DB_DSN, DB_PASS/);
  const opt = d.decideConfigCheck({ status: 'ok', missingRequired: [], missingOptional: ['COINGECKO_DEMO_API_KEY'] });
  assert.equal(opt.abort, null);
  assert.equal(opt.warnings.length, 1);
  assert.match(opt.warnings[0], /COINGECKO_DEMO_API_KEY/);
  assert.equal(opt.log, 'missing:COINGECKO_DEMO_API_KEY');
  // Gegenprobe: alles gesetzt
  assert.deepEqual(d.decideConfigCheck({ status: 'ok', missingRequired: [], missingOptional: [] }), { abort: null, warnings: [], log: 'ok' });
});

test('Befehl auf dem Server: PHP im api-Verzeichnis, nur Namen der Eintraege, keine Werte', () => {
  const cmd = d.remoteCommands.configCheck();
  assert.match(cmd, /^cd public_html\/SKM\/api && \S+ -r '/);
  assert.equal((d.configCheckPhp().match(/'/g) || []).length, 0, 'kein einfaches Anfuehrungszeichen im PHP-Code (Shell)');
  for (const k of [...d.CONFIG_REQUIRED_KEYS, ...d.CONFIG_OPTIONAL_KEYS]) assert.ok(cmd.includes(`"${k}"`), k);
  assert.ok(!/echo \$c\[/.test(d.configCheckPhp()), 'gibt keine Werte aus');
});

const php = spawnSync('php', ['-v'], { encoding: 'utf8' });
const hasPhp = !php.error && php.status === 0;

test('PHP-Pruefung gegen echte Dateien', { skip: !hasPhp && 'keine PHP-CLI' }, () => {
  const run = (content) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-config-check-'));
    try {
      if (content !== null) fs.writeFileSync(path.join(dir, '_config.php'), content);
      const r = spawnSync('php', ['-r', d.configCheckPhp()], { cwd: dir, encoding: 'utf8' });
      return { out: r.stdout, parsed: d.parseConfigCheck(r.stdout) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const full = "<?php return ['DB_DSN' => 'mysql:x', 'DB_USER' => 'u', 'DB_PASS' => 'geheim-pass', 'BUGTRACKER_ADMIN_SECRET' => 'abc', 'COINGECKO_DEMO_API_KEY' => 'CG-geheim'];";
  const ok = run(full);
  assert.deepEqual(ok.parsed, { status: 'ok', missingRequired: [], missingOptional: [] });
  assert.ok(!ok.out.includes('geheim'), 'keine Werte in der Ausgabe');
  assert.deepEqual(run(full.replace(", 'COINGECKO_DEMO_API_KEY' => 'CG-geheim'", '')).parsed.missingOptional, ['COINGECKO_DEMO_API_KEY']);
  assert.deepEqual(run(full.replace("'DB_PASS' => 'geheim-pass'", "'DB_PASS' => '  '")).parsed.missingRequired, ['DB_PASS']);
  assert.equal(run(null).parsed.status, 'missing_file');
  assert.equal(run('<?php return 5;').parsed.status, 'invalid');
});
