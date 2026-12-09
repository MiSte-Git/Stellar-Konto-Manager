import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

function readRequired(dir, file) {
  const fullPath = join(dir, file);
  const stat = statSync(fullPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size === 0) {
    throw new Error(`${file} fehlt oder ist leer.`);
  }
  return readFileSync(fullPath, "utf8");
}

function checkHashes(dir, manifest) {
  const expected = new Map();
  for (const line of manifest.trimEnd().split(/\r?\n/)) {
    const entry = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!entry || expected.has(entry[2])) throw new Error("SHA256SUMS enthält einen ungültigen Eintrag.");
    expected.set(entry[2], entry[1]);
  }
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const fullPath = join(entry.parentPath, entry.name);
    const file = relative(dir, fullPath).split(sep).join("/");
    if (!entry.isFile()) throw new Error(`${file} ist keine reguläre Build-Datei.`);
    if (file === "SHA256SUMS") continue;
    const hash = createHash("sha256").update(readFileSync(fullPath)).digest("hex");
    if (expected.get(file) !== hash) throw new Error(`SHA256SUMS stimmt für ${file} nicht.`);
    expected.delete(file);
  }
  if (expected.size) throw new Error(`Dateien aus SHA256SUMS fehlen: ${[...expected.keys()].join(", ")}`);
}

function verify(dir) {
  if (!dir || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Build-Verzeichnis fehlt.");
  }
  const html = readRequired(dir, "index.html");
  if (/__[A-Z_]+__/.test(readRequired(dir, ".htaccess"))) {
    throw new Error("Platzhalter in .htaccess nicht ersetzt.");
  }
  const origin = "https://skm.invalid";
  const scripts = Array.from(html.matchAll(/<script\b[^>]*\ssrc=["']([^"']+)["']/gi), ([, src]) => new URL(src, origin));
  const assets = scripts
    .filter((url) => url.origin === origin)
    .map((url) => /(?:^|\/)(assets\/.+\.js)$/.exec(url.pathname)?.[1])
    .filter(Boolean);
  if (!assets.length) throw new Error("index.html verweist auf kein lokales JS unter assets/.");
  for (const file of assets) readRequired(dir, file);
  checkHashes(dir, readRequired(dir, "SHA256SUMS"));
  console.log(`[cyon] Web-Build geprüft: ${dir} (index.html, JS, .htaccess und SHA256SUMS).`);
}

try {
  verify(process.argv[2]);
} catch (error) {
  console.error(`[cyon] ${error.message}`);
  process.exitCode = 1;
}
