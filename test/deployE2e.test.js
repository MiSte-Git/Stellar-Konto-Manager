const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const runner = require.resolve("../scripts/run-e2e.js");
const deploy = require.resolve("../scripts/deploy-cyon.js");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skm-deploy-e2e-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "e2e/specs", "e2e/.results", "bin"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.copyFileSync(runner, path.join(root, "scripts/run-e2e.js"));
  const specs = ["accountGuards.spec.mjs", "settings.spec.mjs", "sendLock.spec.mjs"];
  for (const spec of specs) fs.writeFileSync(path.join(root, "e2e/specs", spec), "");

  const fakeNpx = path.join(root, "bin/npx");
  fs.writeFileSync(fakeNpx, `#!/usr/bin/env node
const fs = require("node:fs");
const kind = process.env.SKM_TEST_RESULT;
fs.writeFileSync("playwright-args.json", JSON.stringify(process.argv.slice(2)));
if (kind === "setup-failure") process.exit(1);
if (kind === "missing-report") process.exit(0);
const files = ${JSON.stringify(specs)};
if (process.env.E2E_OFFLINE || kind === "missing-spec") files.pop();
const suites = files.map((file) => {
  const skipped = kind === "skipped" && file === "sendLock.spec.mjs";
  return { title: file, file, specs: [{
    title: "Test", file, tests: [{
      status: skipped ? "skipped" : "expected",
      expectedStatus: skipped ? "skipped" : "passed",
      results: skipped ? [] : [{ status: "passed", duration: 1 }],
    }],
  }] };
});
fs.writeFileSync(process.env.SKM_E2E_JSON_FILE || "e2e/.results/results.json", JSON.stringify({ suites, errors: [] }));
`, { mode: 0o755 });
  fs.writeFileSync(`${fakeNpx}.cmd`, '@node "%~dp0npx" %*\r\n');

  const env = { ...process.env };
  delete env.E2E_OFFLINE;
  delete env.SKIP_E2E;
  delete env.NODE_TEST_CONTEXT;
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") || "PATH";
  env[pathKey] = [path.join(root, "bin"), env[pathKey]].join(path.delimiter);
  const run = (args, overrides) => spawnSync(process.execPath, args, {
    cwd: root, env: { ...env, ...overrides }, encoding: "utf8",
  });
  return {
    read: (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8")),
    exists: (file) => fs.existsSync(path.join(root, file)),
    write: (file, data) => fs.writeFileSync(path.join(root, file), JSON.stringify(data)),
    standalone: (overrides, ...args) => run(["scripts/run-e2e.js", ...args], overrides),
    gate: (overrides) => run(["-e", `const { requireTestnetE2e } = require(${JSON.stringify(deploy)});
      console.log(requireTestnetE2e(process.cwd()));`], overrides),
  };
}

test("reguläre Deploy-Freigabe stoppt bei E2E_OFFLINE vor Playwright, auch mit altem grünen Nachweis", (t) => {
  const run = fixture(t);
  const old = { mode: "testnet", ok: true };
  run.write("e2e/.last-run.json", old);
  const result = run.gate({ E2E_OFFLINE: "1" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /E2E_OFFLINE/);
  assert.equal(run.exists("playwright-args.json"), false);
  assert.deepEqual(run.read("e2e/.last-run.json"), old);
});

test("eigenständiger Offline-Lauf protokolliert seine Auswahl getrennt", (t) => {
  const run = fixture(t);
  const old = { mode: "testnet", ok: true };
  run.write("e2e/.last-run.json", old);
  const result = run.standalone({ E2E_OFFLINE: "1" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const offline = run.read("e2e/.results/last-offline-run.json");
  assert.equal(offline.mode, "offline");
  assert.equal(offline.ok, true);
  assert.deepEqual(offline.specs, ["accountGuards.spec.mjs", "settings.spec.mjs"]);
  assert.deepEqual(run.read("e2e/.last-run.json"), old);
});

test("reguläre Deploy-Freigabe akzeptiert eine vollständig bestandene Testnet-Suite", (t) => {
  const run = fixture(t);
  const result = run.gate({});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\bpassed\b/);
  assert.ok(run.read("playwright-args.json").includes("--forbid-only"));
  const last = run.read("e2e/.last-run.json");
  assert.equal(last.mode, "testnet");
  assert.equal(last.ok, true);
  assert.deepEqual(last.specs, ["accountGuards.spec.mjs", "sendLock.spec.mjs", "settings.spec.mjs"]);
});

for (const kind of ["setup-failure", "skipped", "missing-spec", "missing-report"]) {
  test(`reguläre Deploy-Freigabe stoppt bei ${kind}`, (t) => {
    const run = fixture(t);
    // Ein früherer Bericht darf nach Abbruch oder fehlender Ausgabe nicht zählen.
    assert.equal(run.standalone({}).status, 0);
    const result = run.gate({ SKM_TEST_RESULT: kind });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Testnet-Freigabe fehlgeschlagen/);
    assert.equal(run.read("e2e/.last-run.json").ok, false);
  });
}

test("bewusster Deploy-Bypass meldet den Ausnahmefall ohne neuen Testnachweis", (t) => {
  const run = fixture(t);
  const result = run.gate({ SKIP_E2E: "1", E2E_OFFLINE: "1" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /SKIP_E2E=1.*ohne Testnet-Freigabe/);
  assert.match(result.stdout, /\bbypassed\b/);
  assert.equal(run.exists("playwright-args.json"), false);
  assert.equal(run.exists("e2e/.last-run.json"), false);
});
