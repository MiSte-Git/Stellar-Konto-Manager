// Integritaet der Sprachdateien fuer das Locale-Backup (Review SF-5): jede .json unter den Sprachordnern ist gueltiges
// JSON mit einem Objekt als Wurzel, und jede Sprache hat dieselben Dateinamen wie de (fehlende Uebersetzungen einzelner
// Schluessel sind hier kein Fehler, die meldet i18n_ci_check.js).
// Aufruf: node scripts/check_locales_json.mjs [Locale-Ordner], Standard frontend/src/locales.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'frontend/src/locales');
const errors = [];

function jsonFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsonFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

if (!fs.existsSync(path.join(root, 'de'))) {
  console.error(`Locale-Ordner ohne de: ${root}`);
  process.exit(1);
}

const languages = fs.readdirSync(root, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^[a-z]{2}(-[A-Z]{2})?$/.test(e.name))
  .map((e) => e.name);
const filesOf = (lang) => jsonFiles(path.join(root, lang)).map((f) => path.relative(path.join(root, lang), f)).sort();
const deFiles = filesOf('de');

for (const lang of languages) {
  for (const rel of filesOf(lang)) {
    const file = path.join(root, lang, rel);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) errors.push(`${lang}/${rel}: Wurzel ist kein Objekt`);
    } catch (e) {
      errors.push(`${lang}/${rel}: ${e.message}`);
    }
  }
  if (lang !== 'de') {
    const have = new Set(filesOf(lang));
    for (const rel of deFiles) if (!have.has(rel)) errors.push(`${lang}/${rel}: Datei fehlt`);
  }
}

if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log(`Sprachdateien gueltig: ${languages.length} Sprachen, ${deFiles.length} Dateien je Sprache.`);
