#!/usr/bin/env node
// Startet Playwright und protokolliert volle Testnet- und Offline-Läufe getrennt.
//
//   npm run test:e2e                 alle Specs
//   npm run test:e2e -- sendLock     nur passende Specs (Argumente gehen an Playwright)
const { spawnSync, execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const resultFile = path.join(root, "e2e", ".last-run.json");
const resultsDir = path.join(root, "e2e", ".results");
const jsonFile = path.join(resultsDir, "results.json");
const historyFile = path.join(resultsDir, "history.log");

function git(args) {
  try {
    return execSync(`git ${args}`, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}


// Liest den JSON-Bericht von Playwright und liefert eine Zeile je Test (letzter Versuch zaehlt).
function collectTests(node, out) {
  for (const spec of node.specs || []) {
    for (const t of spec.tests || []) {
      const results = t.results || [];
      const last = results[results.length - 1] || {};
      const seconds = results.reduce((sum, r) => sum + (r.duration || 0), 0) / 1000;
      const raw = last.error && (last.error.message || last.error.value);
      const errorLine = raw ? String(raw).replace(/\u001b\[[0-9;]*m/g, "").split("\n").find((l) => l.trim()) : "";
      out.push({
        file: spec.file,
        name: spec.title,
        status: t.status === "expected" ? "ok" : t.status === "flaky" ? "flaky" : t.status === "skipped" ? "skipped" : "FEHLER",
        passed: t.expectedStatus === "passed" && last.status === "passed" && ["expected", "flaky"].includes(t.status),
        seconds,
        attempts: results.length,
        errorLine,
      });
    }
  }
  for (const child of node.suites || []) collectTests(child, out);
}

function readReport(file) {
  try {
    const report = JSON.parse(fs.readFileSync(file, "utf8"));
    const tests = [];
    for (const suite of report.suites) collectTests(suite, tests);
    return { tests, hasErrors: report.errors.length !== 0 };
  } catch {
    return null;
  }
}

function missingSpecs(specs) {
  const expected = fs.globSync("**/*.spec.mjs", { cwd: path.join(root, "e2e", "specs") });
  return expected.map((file) => file.split(path.sep).join("/")).filter((file) => !specs.includes(file));
}

function summarize(tests, ok, mode, commit, startedAt) {
  const stamp = new Date().toISOString();
  const lines = tests.map((t) =>
    `${stamp}\t${commit || "?"}\t${t.status}\t${t.seconds.toFixed(1)}s\t${t.attempts}x\t${t.file}\t${t.name}${t.errorLine ? `\t${t.errorLine}` : ""}`
  );
  fs.appendFileSync(historyFile, lines.join("\n") + (lines.length ? "\n" : ""));

  const failed = tests.filter((t) => t.status === "FEHLER");
  const flaky = tests.filter((t) => t.status === "flaky");
  const skipped = tests.filter((t) => t.status === "skipped");
  const total = Math.round((Date.now() - startedAt) / 1000);
  console.log(`\n[e2e] ===== Zusammenfassung (${mode}) =====`);
  console.log(`[e2e] ${ok ? "GRUEN" : "ROT"}: ${tests.filter((t) => t.passed).length} von ${tests.length} Tests bestanden` +
    `${skipped.length ? `, ${skipped.length} uebersprungen` : ""}` +
    `${flaky.length ? `, ${flaky.length} erst im zweiten Versuch (flaky)` : ""}, Gesamtdauer ${Math.floor(total / 60)} min ${total % 60} s.`);
  const slowest = [...tests].sort((a, b) => b.seconds - a.seconds).slice(0, 3);
  if (slowest.length) {
    console.log("[e2e] Langsamste Tests:");
    slowest.forEach((t) => console.log(`[e2e]   ${t.seconds.toFixed(1)} s  ${t.name}`));
  }
  if (failed.length) {
    console.log("[e2e] Fehlgeschlagen:");
    failed.forEach((t) => console.log(`[e2e]   ${t.name}\n[e2e]     ${t.errorLine || "(keine Meldung)"}`));
  }
  if (flaky.length) {
    console.log("[e2e] Flaky (Netz/Friendbot pruefen):");
    flaky.forEach((t) => console.log(`[e2e]   ${t.name}`));
  }
  console.log("[e2e] Bericht: npx playwright show-report e2e/.results/report");
  console.log("[e2e] Verlauf: e2e/.results/history.log");
}

function main() {
  const extra = process.argv.slice(2);
  const requireTestnet = extra[0] === "--require-testnet";
  if (requireTestnet) extra.shift();
  const mode = process.env.E2E_OFFLINE ? "offline" : "testnet";
  if (requireTestnet && (mode !== "testnet" || extra.length)) {
    console.error("[e2e] Der Deploy verlangt die volle Testnet-Suite. E2E_OFFLINE und Playwright-Filter müssen dafür entfallen.");
    return 1;
  }
  const fullTestnet = mode === "testnet" && extra.length === 0;
  const started = Date.now();
  fs.mkdirSync(resultsDir, { recursive: true });
  const runDir = fs.mkdtempSync(path.join(resultsDir, "run-"));
  const reportFile = path.join(runDir, "results.json");
  // Der Deploy (start-build.js --deploy) setzt VITE_BACKEND_URL auf das Produktions-Backend. Geerbt wuerde der
  // Vite-Dev-Server der E2E-Tests jede API-Anfrage an Produktion schicken. Die Tests laufen immer gegen das
  // lokale Backend bzw. den Dev-Proxy.
  const env = { ...process.env, SKM_E2E_JSON_FILE: reportFile };
  delete env.VITE_BACKEND_URL;
  const args = ["playwright", "test", "-c", "e2e/playwright.config.mjs"];
  if (fullTestnet) args.push("--forbid-only");
  const windows = process.platform === "win32";
  try {
    fs.rmSync(jsonFile, { force: true });
    const res = spawnSync(windows ? "npx.cmd" : "npx", [...args, ...extra], {
      cwd: root, env, stdio: "inherit", shell: windows,
    });
    if (res.error) console.error(`[e2e] Playwright konnte nicht starten: ${res.error.message}`);
    const report = readReport(reportFile);
    const tests = report?.tests || [];
    const specs = [...new Set(tests.map((test) => test.file))].sort();
    let ok = !res.error && res.status === 0;
    if (fullTestnet) {
      const missing = missingSpecs(specs);
      ok = ok && report !== null && !report.hasErrors && tests.length > 0 &&
        missing.length === 0 && tests.every((test) => test.passed);
      if (missing.length) console.error(`[e2e] Fehlende Testnet-Specs: ${missing.join(", ")}`);
    }
    const commit = git("rev-parse --short HEAD");
    if (report) {
      fs.renameSync(reportFile, jsonFile);
      summarize(tests, ok, mode, commit, started);
    } else {
      console.error("[e2e] Kein auswertbarer JSON-Bericht aus diesem Lauf.");
    }
    if (extra.length === 0) {
      const dirty = git("status --porcelain -- frontend/src api e2e").length > 0;
      const statusFile = mode === "offline" ? path.join(resultsDir, "last-offline-run.json") : resultFile;
      const seconds = Math.round((Date.now() - started) / 1000);
      fs.writeFileSync(statusFile, JSON.stringify({ mode, ok, specs, at: new Date().toISOString(), commit, dirty, seconds }, null, 2));
    }
    return ok ? 0 : res.status || 1;
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
}

process.exitCode = main();
