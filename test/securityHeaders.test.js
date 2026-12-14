// Regression guards for the security headers (Backlog P1.2): the shared
// module, the .htaccess template it renders, the Vite/Node wiring, the
// workflows, and Node/PHP parity of the API headers. Like
// test/serverCorsRegression.test.js, wiring that can't be exercised over
// HTTP here is checked in the source directly to catch a silent revert.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const sh = require('../services/securityHeaders.js');

const template = read('frontend/.htaccess.template');
const serverSource = read('server.js');
const viteConfig = read('frontend/vite.config.js');
const phpHeaders = read('api/securityHeaders.php');
const corsPhp = read('api/cors.php');
const apiHtaccess = read('api/.htaccess');
const deployWorkflow = read('.github/workflows/deploy.yml');

function directives(csp) {
  const map = new Map();
  for (const part of csp.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name, values);
  }
  return map;
}

test('frontend CSP contains exactly the expected directives', () => {
  const d = directives(sh.buildFrontendCsp());
  assert.deepEqual(d.get('default-src'), ["'self'"]);
  assert.deepEqual(d.get('script-src'), ["'self'"]);
  assert.deepEqual(d.get('style-src'), ["'self'"]);
  assert.deepEqual(d.get('img-src'), ["'self'", 'data:']);
  assert.deepEqual(d.get('font-src'), ["'self'"]);
  assert.deepEqual(d.get('worker-src'), ["'self'", 'blob:']);
  assert.deepEqual(d.get('object-src'), ["'none'"]);
  assert.deepEqual(d.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(d.get('base-uri'), ["'self'"]);
  assert.deepEqual(d.get('form-action'), ["'self'"]);
  assert.deepEqual(d.get('connect-src'), [
    "'self'",
    'https://horizon.stellar.org',
    'https://horizon-testnet.stellar.org',
    'https://friendbot.stellar.org',
    'https://api.coingecko.com',
  ]);
});

test('frontend CSP never allows unsafe-inline, unsafe-eval, wildcards or a bare https: scheme', () => {
  const csp = sh.buildFrontendCsp();
  assert.equal(/unsafe-inline|unsafe-eval|wasm-unsafe-eval/.test(csp), false);
  assert.equal(/(^|\s)\*(\s|;|$)/.test(csp), false);
  for (const [name, values] of directives(csp)) {
    assert.equal(values.includes('https:'), false, `${name} must not allow https:`);
    assert.equal(values.includes('http:'), false, `${name} must not allow http:`);
  }
});

test('extra connect-src: absolute env URLs become origins, localhost only when asked for', () => {
  const env = { VITE_BACKEND_URL: 'https://api.example.org/base/api' };
  assert.deepEqual(sh.extraConnectSrcFromEnv(env), ['https://api.example.org']);
  assert.deepEqual(sh.extraConnectSrcFromEnv({ VITE_BACKEND_URL: 'http://localhost:8000/' }), []);
  assert.deepEqual(sh.extraConnectSrcFromEnv({ VITE_BACKEND_URL: 'http://localhost:8000/' }, { includeLocal: true }), ['http://localhost:8000']);
  assert.deepEqual(sh.extraConnectSrcFromEnv({ VITE_BACKEND_URL: '/api' }), []);
  assert.deepEqual(sh.extraConnectSrcFromEnv({ VITE_BACKEND_URL: 'javascript:alert(1)' }), []);
  // Netz-Konsistenz Teil 3: VITE_HORIZON_URL erweitert connect-src nicht mehr
  assert.deepEqual(sh.extraConnectSrcFromEnv({ VITE_HORIZON_URL: 'https://horizon.staging.example' }), []);
  const d = directives(sh.buildFrontendCsp({ extraConnectSrc: ['https://horizon.stellar.org', 'https://api.example.org'] }));
  assert.equal(d.get('connect-src').filter((v) => v === 'https://horizon.stellar.org').length, 1, 'deduplicated');
  assert.ok(d.get('connect-src').includes('https://api.example.org'));
});

test('other frontend headers: Referrer-Policy, nosniff, X-Frame-Options, Permissions-Policy', () => {
  const h = sh.frontendHeaders();
  assert.equal(h['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.equal(h['Permissions-Policy'], 'camera=(self), microphone=(), geolocation=()');
  assert.ok(h['Content-Security-Policy']);
  assert.equal(h['Content-Security-Policy-Report-Only'], undefined);
  const ro = sh.frontendHeaders({ reportOnly: true });
  assert.ok(ro['Content-Security-Policy-Report-Only']);
  assert.equal(ro['Content-Security-Policy'], undefined);
});

test('the P2.1 camera note sits next to the Permissions-Policy value', () => {
  assert.match(read('services/securityHeaders.js'), /P2\.1[\s\S]{0,80}camera=\(self\)/);
  assert.match(template, /P2\.1[\s\S]{0,80}camera=\(self\)/);
});

test('HSTS: one year, no includeSubDomains, no preload', () => {
  assert.equal(sh.HSTS, 'max-age=31536000');
});

test('.htaccess template renders all placeholders for a root deploy', () => {
  const out = sh.renderHtaccess(template, { base: '' });
  assert.equal(/__[A-Z_]+__/.test(out), false);
  assert.match(out, /^RewriteBase \/$/m);
  assert.match(out, /^RewriteRule \^ \/index\.html \[L\]$/m);
  assert.ok(out.includes(`Header always set Content-Security-Policy "${sh.buildFrontendCsp()}"`));
  assert.ok(out.includes('Header always set X-Content-Type-Options "nosniff"'));
  assert.ok(out.includes('Header always set X-Frame-Options "DENY"'));
  assert.ok(out.includes('Header always set Referrer-Policy "strict-origin-when-cross-origin"'));
  assert.ok(out.includes('Header always set Permissions-Policy "camera=(self), microphone=(), geolocation=()"'));
  assert.ok(out.includes(`Header always set Strict-Transport-Security "max-age=31536000" "expr=%{HTTPS} == 'on'"`));
  assert.equal(/SAMEORIGIN/.test(out), false);
});

test('.htaccess template: HTML headers exclude /api, HSTS does not', () => {
  const out = sh.renderHtaccess(template, { base: '' });
  const ifStart = out.indexOf('<If "%{REQUEST_URI} !~ m#^/api(/|$)#">');
  const ifEnd = out.indexOf('</If>');
  const cspAt = out.indexOf('Header always set Content-Security-Policy');
  const hstsAt = out.indexOf('Strict-Transport-Security');
  assert.ok(ifStart > -1 && ifEnd > ifStart);
  assert.ok(cspAt > ifStart && cspAt < ifEnd, 'CSP inside the /api exclusion');
  assert.ok(hstsAt > ifEnd, 'HSTS outside, so api/ keeps it');
});

test('.htaccess template renders a subfolder base and Report-Only mode for the canary', () => {
  const out = sh.renderHtaccess(template, { base: '/SKM_Canary/', reportOnly: true });
  assert.match(out, /^RewriteBase \/SKM_Canary\/$/m);
  assert.match(out, /^RewriteRule \^ \/SKM_Canary\/index\.html \[L\]$/m);
  assert.ok(out.includes('<If "%{REQUEST_URI} !~ m#^/SKM_Canary/api(/|$)#">'));
  assert.ok(out.includes('Header always set Content-Security-Policy-Report-Only "'));
  assert.equal(/Header always set Content-Security-Policy "/.test(out), false);
});

test('renderHtaccess refuses to leave an unknown placeholder behind', () => {
  assert.throws(() => sh.renderHtaccess('Header set X "__UNKNOWN__"'), /unresolved placeholder __UNKNOWN__/);
});

test('API headers: JSON-only CSP, nosniff, Referrer-Policy', () => {
  assert.deepEqual(sh.apiHeaders(), {
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
});

test('Node middleware sets the API headers, HSTS only on secure requests', () => {
  const mw = sh.createApiSecurityHeadersMiddleware();
  const run = (secure) => {
    const headers = {};
    let nextCalled = false;
    mw({ secure }, { setHeader: (k, v) => { headers[k] = v; } }, () => { nextCalled = true; });
    assert.ok(nextCalled);
    return headers;
  };
  const plain = run(false);
  assert.equal(plain['Content-Security-Policy'], sh.API_CSP);
  assert.equal(plain['X-Content-Type-Options'], 'nosniff');
  assert.equal(plain['Strict-Transport-Security'], undefined);
  assert.equal(run(true)['Strict-Transport-Security'], 'max-age=31536000');
});

test('server.js registers the security header middleware before any CORS middleware or route', () => {
  const mwAt = serverSource.indexOf('app.use(createApiSecurityHeadersMiddleware())');
  const firstCors = serverSource.indexOf('app.use(\'/api/multisig\', createCorsMiddleware(');
  const firstRoute = serverSource.search(/app\.(get|post|put|patch|delete)\(/);
  assert.ok(mwAt > -1, 'middleware is wired up');
  assert.ok(firstCors > mwAt, 'before the CORS middlewares');
  assert.ok(firstRoute > mwAt, 'before the first route');
});

test('PHP API headers are identical to the Node ones (parity)', () => {
  const constant = (name) => {
    const m = phpHeaders.match(new RegExp(`const ${name} = (["'])(.*?)\\1;`));
    assert.ok(m, `${name} defined in api/securityHeaders.php`);
    return m[2];
  };
  assert.equal(constant('SKM_API_CSP'), sh.API_CSP);
  assert.equal(constant('SKM_API_REFERRER_POLICY'), sh.REFERRER_POLICY);
  assert.match(phpHeaders, /'Content-Security-Policy' => SKM_API_CSP/);
  assert.match(phpHeaders, /'X-Content-Type-Options' => 'nosniff'/);
  assert.match(phpHeaders, /'Referrer-Policy' => SKM_API_REFERRER_POLICY/);
  assert.equal(Object.keys(sh.apiHeaders()).length, 3, 'update the PHP twin when adding an API header');
});

test('api/cors.php (required by every endpoint) applies the API security headers', () => {
  assert.match(corsPhp, /require_once __DIR__ \. '\/securityHeaders\.php';\s*apply_api_security_headers\(\);/);
  for (const file of fs.readdirSync(path.join(root, 'api')).filter((f) => f.endsWith('.php'))) {
    const src = read(`api/${file}`);
    if (file === 'cors.php' || file === 'securityHeaders.php') continue;
    if (/^\s*(header\(|echo |http_response_code\()/m.test(src)) {
      assert.match(src, /require(_once)? __DIR__ \. '\/cors\.php'/, `${file} responds over HTTP and must require cors.php`);
    }
  }
});

test('api/.htaccess does not unset headers (would drop PHP-FPM headers too)', () => {
  assert.equal(/^\s*Header\s+(always\s+)?unset/m.test(apiHtaccess), false);
});

test('Vite: build emits .htaccess via the shared module, preview gets the production headers', async (t) => {
  assert.match(viteConfig, /require\('\.\.\/services\/securityHeaders\.js'\)/);
  assert.match(viteConfig, /fileName: '\.htaccess'/);
  assert.match(viteConfig, /apply: 'build'/);

  const backendOrigin = 'http://localhost:8000';
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, VITE_BACKEND_URL: backendOrigin };
  const { default: createConfig } = await import('../frontend/vite.config.js');
  for (const reportOnly of [false, true]) {
    process.env.VITE_CSP_REPORT_ONLY = reportOnly ? '1' : '0';
    const { preview } = createConfig({ command: 'serve', mode: 'production', isPreview: true });
    assert.deepEqual(preview.headers, sh.frontendHeaders({ extraConnectSrc: [backendOrigin], reportOnly }));
    const { server } = createConfig({ command: 'serve', mode: 'development', isPreview: false });
    assert.equal(server.headers, undefined, 'dev server stays without CSP (HMR)');
  }
});

test('workflows: deploy is manual and never ships to cyon, no canary workflow', () => {
  assert.match(deployWorkflow, /on:\s*\n\s*workflow_dispatch:/);
  assert.equal(/^\s*(push|pull_request):/m.test(deployWorkflow), false);
  // Review SF-4: Produktion nur ueber npm run deploy (Tests, Testnet-Freigabe), kein zweiter Weg ohne Gates.
  assert.doesNotMatch(deployWorkflow, /cyon|SFTP|CYON_/i);
  // Canary entfernt (Michael 13.12.2026): kein Deploy-Weg ausser npm run deploy.
  assert.equal(fs.existsSync(path.join(root, '.github/workflows/deploy-canary.yml')), false);
});

// Review SFR-13: Jede Workflow-Datei loest diese Pruefung aus, und nur bekannte Workflows ohne Weg zum Webserver sind
// erlaubt, auch unter anderem Namen.
// Review SFX-17: Eine Wortliste erkennt nicht jeden neuen Weg (z. B. einen Schritt mit npm run deploy). Deshalb sind die
// Schritte jedes Jobs explizit festgehalten: uses woertlich, einzeilige run-Befehle woertlich, mehrzeilige run-Bloecke
// ueber sha256 (bei einer gewollten Aenderung den neuen Wert aus der Fehlermeldung uebernehmen und den Block pruefen).
// Dazu die Pfade je Trigger, damit beide Trigger der CI jede Workflow-Aenderung beobachten.
const crypto = require('crypto');

// Kleiner Leser fuer die Form dieser Workflows (kein YAML-Paket im Projekt): Jobs unter jobs: (2 Leerzeichen),
// Schritte als Listeneintraege (6), Schluessel eines Schritts (8), run einzeilig oder als Block (|).
function workflowSteps(text) {
  const lines = text.split(/\r?\n/);
  const jobs = {};
  let inJobs = false;
  let job = null;
  let step = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line)) { inJobs = /^jobs:\s*$/.test(line); job = null; step = null; continue; }
    if (!inJobs) continue;
    const jobMatch = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (jobMatch) { job = jobMatch[1]; jobs[job] = []; step = null; continue; }
    if (!job) continue;
    const stepStart = line.match(/^      - (.*)$/);
    if (stepStart) { step = []; jobs[job].push(step); }
    if (!step) continue;
    const keyLine = stepStart ? `        ${stepStart[1]}` : line;
    const uses = keyLine.match(/^        uses:\s*(\S+)\s*$/);
    if (uses) step.push(`uses ${uses[1]}`);
    const run = keyLine.match(/^        run:\s*(.*)$/);
    if (run) {
      if (run[1].trim() === '|') {
        const block = [];
        while (i + 1 < lines.length && (/^          /.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
          i += 1;
          block.push(lines[i].replace(/^          /, '').replace(/\s+$/, ''));
        }
        while (block.length && block[block.length - 1] === '') block.pop();
        step.push(`run-block sha256:${crypto.createHash('sha256').update(block.join('\n')).digest('hex').slice(0, 16)}`);
      } else {
        step.push(`run ${run[1].trim()}`);
      }
    }
  }
  return Object.fromEntries(Object.entries(jobs).map(([name, steps]) => [name, steps.map((parts) => parts.join(' + '))]));
}

// Pfade je Trigger unter on: (Trigger mit 2, paths mit 4, Eintraege mit 6 Leerzeichen).
function workflowTriggerPaths(text) {
  const out = {};
  let inOn = false;
  let trigger = null;
  let inPaths = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) { inOn = /^on:\s*$/.test(line); trigger = null; continue; }
    if (!inOn) continue;
    const t = line.match(/^  ([a-z_]+):\s*$/);
    if (t) { trigger = t[1]; out[trigger] = []; inPaths = false; continue; }
    if (/^    [a-z_-]+:/.test(line)) { inPaths = /^    paths:\s*$/.test(line); continue; }
    const item = line.match(/^      - '?([^']+?)'?\s*$/);
    if (trigger && inPaths && item) out[trigger].push(item[1]);
  }
  return out;
}

// Review SFY-14 (Entscheidung Michael 14.12.2026): Der eigene Leser erfasst nur bestimmte Zeilenformen (ein Job in
// einer Zeile, eine Negation in den Pfaden oder eine falsche if-Bedingung blieben unbemerkt). Deshalb sind beide
// freigegebenen Dateien vollstaendig per sha256 festgehalten (Zeilenenden normalisiert). Jede Aenderung, auch an einem
// Kommentar, macht den Test rot: Datei pruefen, dann den neuen Hash aus der Meldung hier eintragen. Leser und
// Schrittliste bleiben fuer eine verstaendliche Meldung.
const EXPECTED_WORKFLOW_SHA256 = {
  'deploy.yml': '3493f6a0e52cf7af8dd105e3ef03ed7bdc5d13beaf96019bb690666e8dd5273e',
  'i18n-and-lint.yml': '69341c57cd075226edb8ac812251b6af4e571bdf1d65d9578fda7609760ea1f2',
};
const workflowSha256 = (text) => crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex');

const EXPECTED_WORKFLOW_STEPS = {
  'deploy.yml': {
    build: [
      'uses actions/checkout@v4',
      'uses actions/setup-node@v4',
      'run-block sha256:85e1d18eca23faa1',
      'run-block sha256:c377840eae50c526',
      'uses actions/upload-pages-artifact@v3',
    ],
    deploy_pages: ['uses actions/deploy-pages@v4'],
  },
  'i18n-and-lint.yml': {
    'lint-and-i18n': [
      'uses actions/checkout@v4',
      'uses actions/setup-node@v4',
      'run npm ci',
      'run node --test test/securityHeaders.test.js',
      'run node --test test/localeBackupWorkflow.test.js',
      'run npm run lint',
      'run node scripts/i18n_ci_check.js',
      'run node scripts/i18n_stale_check.mjs',
      'run node scripts/i18n_phase2_ack.mjs',
      'uses actions/upload-artifact@v4',
    ],
    'locales-valid': [
      'uses actions/checkout@v4',
      'uses actions/setup-node@v4',
      'run node scripts/check_locales_json.mjs',
    ],
    'backup-locales': [
      'uses actions/checkout@v4',
      'run-block sha256:25b029b1ca1953a2',
      'uses actions/upload-artifact@v4',
    ],
  },
};
const CI_PATHS_REQUIRED = ['.github/workflows/**', 'test/securityHeaders.test.js', 'test/localeBackupWorkflow.test.js', 'scripts/**'];

// Liste der Abweichungen; leer heisst in Ordnung. files: { Dateiname: Inhalt }.
function workflowProblems(files) {
  const problems = [];
  const names = Object.keys(files).sort();
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(EXPECTED_WORKFLOW_STEPS).sort())) problems.push(`Dateien: ${names.join(', ')}`);
  for (const [name, text] of Object.entries(files)) {
    const expectedHash = EXPECTED_WORKFLOW_SHA256[name];
    if (expectedHash && workflowSha256(text) !== expectedHash) {
      problems.push(`${name}: Inhalt geaendert, sha256 jetzt ${workflowSha256(text)} (Datei pruefen, dann Hash eintragen)`);
    }
    if (/cyon|SFTP|CYON_|rsync|scp |ssh /i.test(text)) problems.push(`${name}: Weg zum Webserver`);
    const code = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    if (/npm\s+run\s+deploy|deploy-cyon/i.test(code)) problems.push(`${name}: Produktions-Deploy`);
    const expected = EXPECTED_WORKFLOW_STEPS[name];
    if (expected) {
      const actual = workflowSteps(text);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) problems.push(`${name}: Schritte ${JSON.stringify(actual)}`);
    }
  }
  const ci = files['i18n-and-lint.yml'];
  if (ci) {
    const triggers = workflowTriggerPaths(ci);
    for (const trigger of ['pull_request', 'push']) {
      for (const required of CI_PATHS_REQUIRED) {
        if (!(triggers[trigger] || []).includes(required)) problems.push(`i18n-and-lint.yml: ${trigger} beobachtet ${required} nicht`);
      }
    }
  }
  return problems;
}

const workflowDir = path.join(root, '.github/workflows');
const currentWorkflows = () => Object.fromEntries(fs.readdirSync(workflowDir).sort()
  .map((file) => [file, fs.readFileSync(path.join(workflowDir, file), 'utf8')]));

test('workflows: nur bekannte Workflow-Dateien und genau die festgehaltenen Schritte, jede Aenderung startet die CI', () => {
  assert.deepEqual(workflowProblems(currentWorkflows()), []);
});

// Review SFZ-14: Varianten aus dem wie beim Hash normalisierten Text (LF), damit eine Arbeitskopie mit CRLF keinen
// Fehlalarm beim Erzeugen gibt.
const lfText = (text) => String(text).replace(/\r\n/g, '\n');

test('workflows SFX-17: zusaetzlicher Deploy-Schritt, geaenderter Block oder fehlender Trigger-Pfad fallen auf', () => {
  const base = currentWorkflows();
  const ci = lfText(base['i18n-and-lint.yml']);
  const withDeploy = ci.replace('      - name: ESLint\n', '      - name: Ausliefern\n        run: npm run deploy\n\n      - name: ESLint\n');
  assert.notEqual(withDeploy, ci);
  assert.notDeepEqual(workflowProblems({ ...base, 'i18n-and-lint.yml': withDeploy }), []);
  // Derselbe Schritt unter anderem Namen und ohne das Wort deploy: nur die festgehaltenen Schritte fangen ihn.
  const otherCommand = ci.replace('      - name: ESLint\n', '      - name: Pruefen\n        run: node scripts/upload.mjs\n\n      - name: ESLint\n');
  assert.ok(workflowProblems({ ...base, 'i18n-and-lint.yml': otherCommand }).some((p) => p.includes('Schritte')));
  const changedBlock = ci.replace('bash scripts/backup_locales.sh', 'bash scripts/backup_locales.sh && curl -T x https://example.org');
  assert.notEqual(changedBlock, ci);
  assert.ok(workflowProblems({ ...base, 'i18n-and-lint.yml': changedBlock }).some((p) => p.includes('Schritte')));
  // Pfad nur noch unter pull_request (zweimal), unter push fehlt er: die fruehere Zaehlung (2 Treffer) hielt das fuer gut.
  const lines = ci.split('\n');
  const pushAt = lines.findIndex((l) => l === '  push:');
  const wfAfterPush = lines.findIndex((l, i) => i > pushAt && l === "      - '.github/workflows/**'");
  const prAt = lines.findIndex((l) => l === '  pull_request:');
  const wfAfterPr = lines.findIndex((l, i) => i > prAt && l === "      - '.github/workflows/**'");
  const moved = [...lines];
  moved.splice(wfAfterPush, 1);
  moved.splice(wfAfterPr, 0, "      - '.github/workflows/**'");
  const movedText = moved.join('\n');
  assert.equal(movedText.match(/^      - '\.github\/workflows\/\*\*'$/gm)?.length, 2);
  assert.ok(workflowProblems({ ...base, 'i18n-and-lint.yml': movedText }).includes('i18n-and-lint.yml: push beobachtet .github/workflows/** nicht'));
  // Zusaetzliche Workflow-Datei unter anderem Namen.
  assert.ok(workflowProblems({ ...base, 'release.yml': 'name: x\n' }).some((p) => p.startsWith('Dateien:')));
});

// Review SFY-14: Formen, die der Leser nicht erfasst, fallen ueber den Hash der ganzen Datei auf.
test('workflows SFY-14: Job in einer Zeile, Negation des Workflow-Pfads und falsche Bedingung fallen auf', () => {
  const base = currentWorkflows();
  const ci = lfText(base['i18n-and-lint.yml']);
  const variants = {
    extraJob: `${ci.replace(/\n*$/, '\n')}  extra: { runs-on: ubuntu-latest, steps: [ { run: echo hallo } ] }\n`,
    negatedPath: ci.replace("      - '.github/workflows/**'\n  push:", "      - '.github/workflows/**'\n      - '!.github/workflows/**'\n  push:"),
    wrongCondition: ci.replace('  locales-valid:\n    name: Sprachdateien gueltig\n', "  locales-valid:\n    name: Sprachdateien gueltig\n    if: false\n"),
    commentOnly: ci.replace('name: i18n and Lint', 'name: i18n and Lint # geaendert'),
  };
  // Review SFZ-14: mit LF und mit CRLF; die unveraenderte Datei ist in beiden Formen gueltig.
  for (const eol of ['\n', '\r\n']) {
    const asEol = (text) => text.replace(/\n/g, eol);
    assert.deepEqual(workflowProblems({ ...base, 'i18n-and-lint.yml': asEol(ci) }), [], `unveraendert mit ${JSON.stringify(eol)}`);
    for (const [name, variant] of Object.entries(variants)) {
      assert.notEqual(variant, ci, `${name}: Variante muss sich unterscheiden`);
      const text = asEol(variant);
      const problems = workflowProblems({ ...base, 'i18n-and-lint.yml': text });
      assert.ok(problems.some((p) => p.startsWith('i18n-and-lint.yml: Inhalt geaendert')), `${name} ${JSON.stringify(eol)}: ${problems.join(' | ')}`);
    }
  }
});

test('no stale root .htaccess (old /StellarTrustlineManager/ base) is tracked', () => {
  assert.equal(fs.existsSync(path.join(root, '.htaccess')), false);
});

test('.htaccess: base is regex-escaped inside the /api exclusion, unsafe bases are refused', () => {
  const out = sh.renderHtaccess(template, { base: '/SKM.v2/' });
  assert.match(out, /^RewriteBase \/SKM\.v2\/$/m);
  assert.ok(out.includes('<If "%{REQUEST_URI} !~ m#^/SKM\\.v2/api(/|$)#">'));
  assert.throws(() => sh.renderHtaccess(template, { base: '/a#b' }), /unsupported base/);
  assert.throws(() => sh.renderHtaccess(template, { base: '/a"b' }), /unsupported base/);
});

test('.htaccess: security headers are not wrapped in IfModule (fail closed without mod_headers)', () => {
  const out = sh.renderHtaccess(template, { base: '' });
  const ifModuleBlocks = [...out.matchAll(/<IfModule mod_headers\.c>[\s\S]*?<\/IfModule>/g)].map((m) => m[0]);
  assert.equal(ifModuleBlocks.some((b) => /Content-Security-Policy|Strict-Transport-Security/.test(b)), false);
});

test('api/.htaccess adds nosniff for static non-PHP files only', () => {
  assert.match(apiHtaccess, /<If "%\{REQUEST_FILENAME\} !~ \/\\\.php\$\/">\s*Header always set X-Content-Type-Options "nosniff"\s*<\/If>/);
});
