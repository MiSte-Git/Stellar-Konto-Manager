// Integritaet der Sprachdateien fuer das Locale-Backup (Review SF-5, SFR-12). Geprueft wird, was die App laedt:
// - Sollsprachen aus frontend/src/config/languages.js (oder --languages de,en), jede als Ordner vorhanden,
// - je Sprache die direkt darin liegenden .json-Dateien (wie import.meta.glob('./locales/*/*.json')),
// - jede Datei strikt gueltiges UTF-8 und JSON mit einem Objekt als Wurzel,
// - de nicht leer und mit common.json, jede Sprache mit genau denselben Dateinamen wie de,
// - keine Unterordner oder Links in Sprachordnern,
// - auf der obersten Ebene keine Links und kein Ordner ausser den konfigurierten Sprachen, unabhaengig vom Namen
//   (Review SFX-16: das Glob der App laedt jeden Ordner ohne Punkt am Anfang, das Backup kopiert den ganzen Baum).
//   Erlaubt bleiben Hilfsdateien, Ordner mit Punkt am Anfang (laedt Vite ohne exhaustive nicht) und __pycache__
//   ohne JSON-Dateien und ohne Links in jeder Tiefe (Review SFY-15).
// Die Sprachliste kommt aus dem Export languages von frontend/src/config/languages.js (per import, nicht per Regex,
// Review SFX-16); jeder Code muss gueltig (de, de-CH) und eindeutig sein, de muss dabei sein.
// Fehlende Uebersetzungen einzelner Schluessel sind hier kein Fehler, die meldet i18n_ci_check.js.
// Aufruf: node scripts/check_locales_json.mjs [Locale-Ordner] [--languages de,en] [--languages-file Pfad]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const optionValue = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? String(args[i + 1] || '') : null;
};
const OPTIONS = ['--languages', '--languages-file'];
const explicitRaw = optionValue('--languages');
const explicit = explicitRaw === null ? null : explicitRaw.split(',').map((s) => s.trim()).filter(Boolean);
const positional = args.filter((a, i) => !OPTIONS.includes(a) && !OPTIONS.includes(args[i - 1]));
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(positional[0] || path.join(repoRoot, 'frontend/src/locales'));
const languagesFile = path.resolve(optionValue('--languages-file') || path.join(repoRoot, 'frontend/src/config/languages.js'));
const REQUIRED_DE = ['common.json'];
const LANGUAGE_CODE_RE = /^[a-z]{2}(-[A-Z]{2})?$/;
const HELPER_DIRS = new Set(['__pycache__']);
const errors = [];

// Sprachliste: --languages oder der Export languages der Konfigurationsdatei. Jeder Eintrag braucht einen gueltigen,
// eindeutigen Code; sonst ist die Liste selbst ein Fehler (nicht still kuerzer).
async function expectedLanguages() {
  let codes;
  if (explicit) {
    codes = explicit;
  } else {
    let mod;
    try {
      mod = await import(pathToFileURL(languagesFile).href);
    } catch (e) {
      errors.push(`Sprachliste nicht lesbar (${path.basename(languagesFile)}): ${e.message}`);
      return [];
    }
    if (!Array.isArray(mod.languages)) {
      errors.push(`Sprachliste: ${path.basename(languagesFile)} exportiert kein Array languages`);
      return [];
    }
    codes = mod.languages.map((entry) => entry?.code);
  }
  const seen = new Set();
  for (const code of codes) {
    if (typeof code !== 'string' || !LANGUAGE_CODE_RE.test(code)) errors.push(`Sprachliste: ungueltiger Code ${JSON.stringify(code)}`);
    else if (seen.has(code)) errors.push(`Sprachliste: Code ${code} doppelt`);
    seen.add(code);
  }
  return [...seen].filter((code) => typeof code === 'string' && LANGUAGE_CODE_RE.test(code));
}

const decoder = new TextDecoder('utf-8', { fatal: true });
function loadableFiles(lang) {
  const dir = path.join(root, lang);
  const files = [];
  let stat;
  try { stat = fs.lstatSync(dir); } catch { errors.push(`${lang}: Sprachordner fehlt`); return null; }
  if (!stat.isDirectory()) { errors.push(`${lang}: kein Ordner`); return null; }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${lang}/${entry.name}`;
    if (entry.isSymbolicLink()) { errors.push(`${rel}: Link nicht erlaubt`); continue; }
    if (entry.isDirectory()) { errors.push(`${rel}: Unterordner nicht erlaubt (die App laedt ihn nicht)`); continue; }
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    files.push(entry.name);
    let text;
    try { text = decoder.decode(fs.readFileSync(path.join(dir, entry.name))); } catch { errors.push(`${rel}: kein gueltiges UTF-8`); continue; }
    try {
      const data = JSON.parse(text);
      if (!data || typeof data !== 'object' || Array.isArray(data)) errors.push(`${rel}: Wurzel ist kein Objekt`);
    } catch (e) {
      errors.push(`${rel}: ${e.message}`);
    }
  }
  return files.sort();
}

// Hilfsordner (z. B. __pycache__): keine JSON-Datei und kein Link in irgendeiner Tiefe.
function helperDirProblems(dir, rel) {
  const problems = [];
  const stack = [[dir, rel]];
  while (stack.length) {
    const [current, currentRel] = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryRel = `${currentRel}/${entry.name}`;
      if (entry.isSymbolicLink()) problems.push(`${entryRel}: Link in einem Hilfsordner nicht erlaubt`);
      else if (entry.isDirectory()) stack.push([path.join(current, entry.name), entryRel]);
      else if (entry.name.endsWith('.json')) problems.push(`${entryRel}: JSON-Datei in einem Hilfsordner nicht erlaubt`);
    }
  }
  return problems;
}

const languages = await expectedLanguages();
if (!languages.includes('de')) errors.push('Sprachliste ohne de');
if (!fs.existsSync(root)) errors.push(`Locale-Ordner fehlt: ${root}`);
else {
  // Oberste Ebene unabhaengig vom Namensmuster (Review SFX-16).
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) { errors.push(`${entry.name}: Link auf oberster Ebene nicht erlaubt`); continue; }
    if (!entry.isDirectory() || languages.includes(entry.name) || entry.name.startsWith('.')) continue;
    if (HELPER_DIRS.has(entry.name)) {
      // Review SFY-15: in jeder Tiefe, ohne Links zu folgen (das Backup kopiert den ganzen Baum).
      for (const problem of helperDirProblems(path.join(root, entry.name), entry.name)) errors.push(problem);
      continue;
    }
    errors.push(`${entry.name}: Ordner nicht in der Sprachliste (die App wuerde ihn laden)`);
  }
  const byLang = Object.fromEntries(languages.map((lang) => [lang, loadableFiles(lang)]));
  const de = byLang.de || [];
  if (byLang.de && !de.length) errors.push('de: keine Sprachdateien');
  for (const req of REQUIRED_DE) if (byLang.de && !de.includes(req)) errors.push(`de/${req}: Pflichtdatei fehlt`);
  for (const lang of languages) {
    const files = byLang[lang];
    if (lang === 'de' || !files) continue;
    const have = new Set(files);
    const want = new Set(de);
    for (const f of de) if (!have.has(f)) errors.push(`${lang}/${f}: Datei fehlt`);
    for (const f of files) if (!want.has(f)) errors.push(`${lang}/${f}: Datei ohne Gegenstueck in de`);
  }
  if (!errors.length) console.log(`Sprachdateien gueltig: ${languages.length} Sprachen, ${de.length} Dateien je Sprache.`);
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
