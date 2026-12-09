const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const verifier = path.join(__dirname, "../scripts/verify-cyon-artifact.mjs");
const hashDist = require.resolve("../scripts/hash-dist.mjs");

function artifact(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skm-cyon-artifact-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const build = path.join(root, "frontend/dist");
  const source = path.join(root, "dist");
  const js = "assets/index-test.js";
  fs.mkdirSync(path.join(build, "assets"), { recursive: true });
  fs.writeFileSync(path.join(build, "index.html"), `<script type="module" crossorigin src="/${js}"></script>`);
  fs.writeFileSync(path.join(build, js), "console.log('built');");
  fs.writeFileSync(path.join(build, ".htaccess"), "RewriteEngine On\n");
  const hash = spawnSync(process.execPath, [hashDist], { cwd: root, encoding: "utf8" });
  assert.equal(hash.status, 0, hash.stderr);
  fs.cpSync(build, source, { recursive: true });
  return {
    source,
    js,
    verify: () => spawnSync(process.execPath, [verifier, source], { encoding: "utf8" }),
  };
}

test("cyon-Quelle enthält index.html, referenziertes JS, .htaccess und gültige SHA256SUMS", (t) => {
  const { verify } = artifact(t);
  const result = verify();
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("cyon-Quelle fehlt, ist leer oder enthält nur das Pages-Archiv", (t) => {
  const { source, verify } = artifact(t);
  fs.rmSync(source, { recursive: true });
  assert.match(verify().stderr, /Build-Verzeichnis fehlt/);
  fs.mkdirSync(source);
  assert.match(verify().stderr, /index\.html/);
  fs.writeFileSync(path.join(source, "artifact.tar"), "Pages-Archiv");
  assert.match(verify().stderr, /index\.html/);
});

for (const file of ["index.html", ".htaccess", "SHA256SUMS", "assets/index-test.js"]) {
  test(`fehlende Datei ${file} stoppt den manuellen cyon-Deploy`, (t) => {
    const { source, verify } = artifact(t);
    fs.rmSync(path.join(source, file));
    const result = verify();
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(file), result.stderr);
  });
}

test("abweichender JS-Inhalt stoppt den manuellen cyon-Deploy", (t) => {
  const { source, js, verify } = artifact(t);
  fs.appendFileSync(path.join(source, js), "\n// geändert");
  assert.match(verify().stderr, /SHA256SUMS.*assets\/index-test\.js/);
});
