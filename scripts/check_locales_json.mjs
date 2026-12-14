// Integritaet der Sprachdateien fuer das Locale-Backup (Review SF-5, SFR-12). Geprueft wird, was die App laedt:
// - Sollsprachen aus frontend/src/config/languages.js (oder --languages de,en), jede als Ordner vorhanden,
// - je Sprache die direkt darin liegenden .json-Dateien (wie import.meta.glob('./locales/*/*.json')),
// - jede Datei strikt gueltiges UTF-8 und JSON mit einem Objekt als Wurzel,
// - de nicht leer und mit common.json, jede Sprache mit genau denselben Dateinamen wie de,
// - keine Unterordner oder Links in Sprachordnern und keine weiteren Sprachordner (zwei Buchstaben).
// Fehlende Uebersetzungen einzelner Schluessel sind hier kein Fehler, die meldet i18n_ci_check.js.
// Aufruf: node scripts/check_locales_json.mjs [Locale-Ordner] [--languages de,en]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const langArg = args.indexOf('--languages');
const explicit = langArg >= 0 ? String(args[langArg + 1] || '').split(',').map((s) => s.trim()).filter(Boolean) : null;
const positional = args.filter((a, i) => !(langArg >= 0 && (i === langArg || i === langArg + 1)));
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(positional[0] || path.join(repoRoot, 'frontend/src/locales'));
const REQUIRED_DE = ['common.json'];
const errors = [];

function expectedLanguages() {
  if (explicit) return explicit;
  const src = fs.readFileSync(path.join(repoRoot, 'frontend/src/config/languages.js'), 'utf8');
  return [...src.matchAll(/code:\s*'([a-z]{2}(?:-[A-Z]{2})?)'/g)].map((m) => m[1]);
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

const languages = expectedLanguages();
if (!languages.includes('de')) errors.push('Sprachliste ohne de');
if (!fs.existsSync(root)) errors.push(`Locale-Ordner fehlt: ${root}`);
else {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (/^[a-z]{2}(-[A-Z]{2})?$/.test(entry.name) && !languages.includes(entry.name)) errors.push(`${entry.name}: Sprachordner nicht in der Sprachliste`);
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
