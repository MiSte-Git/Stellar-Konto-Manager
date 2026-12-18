// Review SGH-14: checkBuildOutput in scripts/deploy-cyon.js prueft vor dem Upload, dass index.html ein lokales Skript
// unter /assets/ laedt und jedes lokale Skript existiert und nicht leer ist (vorher nur in CI, verify-cyon-artifact.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkBuildOutput } = require('../scripts/deploy-cyon.js');

const build = ({ html, files = {} }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skm-dist-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, '.htaccess'), 'RewriteEngine On\n');
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return dir;
};
const page = (head) => `<!doctype html><html><head>${head}<link rel="stylesheet" href="/assets/app.css"></head><body></body></html>`;
const cases = [
  ['gueltiger Build', page('<script type="module" crossorigin src="/assets/index-a.js"></script>'), { 'assets/index-a.js': 'x', 'assets/app.css': 'y' }, null],
  ['nur CSS', page(''), { 'assets/app.css': 'y' }, /kein lokales Skript/],
  ['Skript fehlt', page('<script type="module" src="/assets/index-a.js"></script>'), { 'assets/app.css': 'y' }, /Skript fehlt/],
  ['Skript leer', page('<script type="module" src="/assets/index-a.js"></script>'), { 'assets/index-a.js': '', 'assets/app.css': 'y' }, /Skript ist leer/],
  ['nur externes Skript', page('<script src="https://cdn.example/app.js"></script>'), { 'assets/app.css': 'y' }, /kein lokales Skript/],
  ['zweites lokales Skript fehlt', page('<script type="module" src="/assets/index-a.js"></script><script src="/assets/b.js"></script>'), { 'assets/index-a.js': 'x', 'assets/app.css': 'y' }, /Skript fehlt im Build: \/assets\/b\.js/],
];

for (const [name, html, files, error] of cases) {
  test(`SGH-14: ${name}`, () => {
    const dir = build({ html, files });
    try {
      if (error) assert.throws(() => checkBuildOutput(dir), error);
      else assert.doesNotThrow(() => checkBuildOutput(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('SGH-14: aktueller Build besteht, falls vorhanden', { skip: !fs.existsSync(path.join(__dirname, '..', 'frontend', 'dist', 'index.html')) && 'kein Build' }, () => {
  assert.doesNotThrow(() => checkBuildOutput(path.join(__dirname, '..', 'frontend', 'dist')));
});
