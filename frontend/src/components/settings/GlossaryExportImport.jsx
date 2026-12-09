import React from 'react';
import { useTranslation } from 'react-i18next';
import ExcelJS from 'exceljs';
import { loadLanguageResources } from '../../i18n.js';
import { glossaryGroups } from '../../utils/glossary.ts';

const LANGS = ['de', 'en', 'es', 'fi', 'fr', 'hr', 'it', 'nl', 'ru'];

// Metadata keys that are not glossary entries
const META_KEYS = ['pageTitle', 'pageIntro', 'searchLabel', 'searchPlaceholder', 'searchHint', 'noResults', 'groups', 'missingKey'];

// Build slug→group lookup from glossaryGroups
const slugToGroup = {};
for (const group of glossaryGroups) {
  for (const slug of group.slugs) {
    slugToGroup[slug] = group.id;
  }
}

/** Check if a row object has all values empty or whitespace-only. */
function isEmptyRow(row) {
  return Object.values(row).every(v => !String(v ?? '').trim());
}

/**
 * Compare imported rows against the existing i18n bundle.
 * Returns { updated, added } counts.
 */
function classifyImportedRows(rows, bundle) {
  let updated = 0;
  let added = 0;
  for (const row of rows) {
    const slug = String(row.Slug || '').trim();
    if (bundle?.[slug]) {
      updated++;
    } else {
      added++;
    }
  }
  return { updated, added };
}

/** Convert an ExcelJS worksheet to an array of objects (like XLSX.utils.sheet_to_json). */
function sheetToObjects(ws) {
  const rows = [];
  const headers = [];
  ws.eachRow((row, rowNumber) => {
    const values = row.values; // 1-indexed, values[0] is undefined
    if (rowNumber === 1) {
      for (let i = 1; i < values.length; i++) {
        headers.push(String(values[i] ?? ''));
      }
      return;
    }
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = values[i + 1] != null ? String(values[i + 1]) : '';
    }
    rows.push(obj);
  });
  return rows;
}

export default function GlossaryExportImport() {
  const { t, i18n } = useTranslation(['settings', 'glossary']);
  const [lang, setLang] = React.useState(i18n.language?.split('-')[0] || 'de');
  const [importData, setImportData] = React.useState(null);
  const [importError, setImportError] = React.useState('');
  const [importPreview, setImportPreview] = React.useState(null);
  const fileRef = React.useRef(null);

  // ── EXPORT ──────────────────────────────────────────────────────────
  const handleExport = React.useCallback(async () => {
    try {
      await loadLanguageResources(lang);
      const bundle = i18n.getResourceBundle(lang, 'glossary');
      if (!bundle) { setImportError(t('settings:maintenance.noData')); return; }

      const rows = [];
      for (const [slug, entry] of Object.entries(bundle)) {
        if (META_KEYS.includes(slug)) continue;
        if (typeof entry !== 'object' || entry === null) continue;

        rows.push({
          Slug: slug,
          Titel: entry.title || '',
          Original: entry.original || '',
          Kurz: entry.short || '',
          Beschreibung: entry.desc || '',
          Kategorie: slugToGroup[slug] || '',
          Verwandte_Begriffe: Array.isArray(entry.seeAlso) ? entry.seeAlso.join(', ') : '',
        });
      }

      if (rows.length === 0) { setImportError(t('settings:maintenance.noData')); return; }

      // Sort by category then slug
      rows.sort((a, b) => (a.Kategorie || '').localeCompare(b.Kategorie || '') || a.Slug.localeCompare(b.Slug));

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Glossary');
      ws.columns = [
        { header: 'Slug', key: 'Slug', width: 25 },
        { header: 'Titel', key: 'Titel', width: 25 },
        { header: 'Original', key: 'Original', width: 25 },
        { header: 'Kurz', key: 'Kurz', width: 50 },
        { header: 'Beschreibung', key: 'Beschreibung', width: 60 },
        { header: 'Kategorie', key: 'Kategorie', width: 20 },
        { header: 'Verwandte_Begriffe', key: 'Verwandte_Begriffe', width: 30 },
      ];
      ws.addRows(rows);

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const today = new Date().toISOString().split('T')[0];
      a.download = `glossary_${lang}_${today}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      setImportError('');
    } catch (err) {
      setImportError(String(err?.message || err));
    }
  }, [lang, i18n, t]);

  // ── IMPORT ──────────────────────────────────────────────────────────
  const handleFile = React.useCallback((e) => {
    setImportError('');
    setImportData(null);
    setImportPreview(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext !== 'xlsx') {
      setImportError(t('settings:maintenance.invalidFile'));
      e.target.value = '';
      return;
    }

    // Reset so the same file can be re-selected (also works on error paths below)
    e.target.value = '';

    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(ev.target.result);
        const ws = wb.worksheets[0];
        if (!ws) { setImportError(t('settings:maintenance.noData')); return; }

        const allRows = sheetToObjects(ws);

        // Separate empty rows from data rows
        let skippedEmpty = 0;
        const dataRows = [];
        for (const row of allRows) {
          if (isEmptyRow(row)) {
            skippedEmpty++;
          } else {
            dataRows.push(row);
          }
        }

        if (dataRows.length === 0) {
          setImportError(t('settings:maintenance.noData'));
          return;
        }

        // Validate required fields on non-empty rows
        const errors = [];
        for (let i = 0; i < dataRows.length; i++) {
          const row = dataRows[i];
          const missing = [];
          if (!String(row.Slug || '').trim()) missing.push('Slug');
          if (!String(row.Titel || '').trim()) missing.push('Titel');
          if (!String(row.Kurz || '').trim()) missing.push('Kurz');
          if (!String(row.Beschreibung || '').trim()) missing.push('Beschreibung');
          if (missing.length > 0) {
            const originalIdx = allRows.indexOf(row);
            const excelRow = originalIdx + 2; // +1 header, +1 for 1-based
            errors.push(`${t('settings:maintenance.row', { row: excelRow })}: ${t('settings:maintenance.requiredFields', { fields: missing.join(', ') })}`);
          }
        }

        if (errors.length > 0) {
          setImportError(errors.join('\n'));
          return;
        }

        // Classify: updated vs new terms
        await loadLanguageResources(lang);
        const bundle = i18n.getResourceBundle(lang, 'glossary') || {};
        const { updated, added } = classifyImportedRows(dataRows, bundle);

        setImportData(dataRows);
        setImportPreview({
          terms: dataRows.length,
          updated,
          added,
          skippedEmpty,
        });
      } catch (err) {
        setImportError(String(err?.message || err));
      }
    };
    reader.readAsArrayBuffer(file);
  }, [t, lang, i18n]);

  // ── BUILD JSON & DOWNLOAD ──────────────────────────────────────────
  const handleDownloadJson = React.useCallback(async () => {
    if (!importData) return;
    try {
      await loadLanguageResources(lang);
      const bundle = i18n.getResourceBundle(lang, 'glossary') || {};
      const result = {};

      // Preserve metadata keys
      for (const key of META_KEYS) {
        if (bundle[key] !== undefined) result[key] = JSON.parse(JSON.stringify(bundle[key]));
      }

      // Preserve existing terms not in the import (only update/add, never delete)
      for (const [slug, entry] of Object.entries(bundle)) {
        if (META_KEYS.includes(slug)) continue;
        if (typeof entry !== 'object' || entry === null) continue;
        result[slug] = JSON.parse(JSON.stringify(entry));
      }

      // Apply imported rows (update existing or add new)
      for (const row of importData) {
        const slug = String(row.Slug || '').trim();
        if (!slug) continue;
        const entry = {
          title: row.Titel || '',
          original: row.Original || '',
          short: row.Kurz || '',
          desc: row.Beschreibung || '',
        };
        // Preserve seeAlso if present
        const related = String(row.Verwandte_Begriffe || '').trim();
        if (related) {
          entry.seeAlso = related.split(',').map(s => s.trim()).filter(Boolean);
        }
        // Preserve help sub-object from existing bundle if it exists
        if (bundle[slug]?.help) {
          entry.help = JSON.parse(JSON.stringify(bundle[slug].help));
        }
        result[slug] = entry;
      }

      const blob = new Blob([JSON.stringify(result, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `glossary_${lang}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setImportError(String(err?.message || err));
    }
  }, [importData, lang, i18n]);

  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        {t('settings:maintenance.title')}
      </h3>

      {/* Language selector */}
      <div className="flex items-center gap-3">
        <label htmlFor="glossary-export-lang" className="text-sm font-medium text-gray-700 dark:text-gray-300">
          {t('settings:maintenance.selectLanguage')}
        </label>
        <select
          id="glossary-export-lang"
          value={lang}
          onChange={(e) => setLang(e.target.value)}
          className="px-3 py-1.5 rounded-sm border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-900 dark:text-gray-100"
        >
          {LANGS.map(l => <option key={l} value={l}>{l.toUpperCase()}</option>)}
        </select>
      </div>

      {/* Export button */}
      <button
        type="button"
        onClick={handleExport}
        className="px-4 py-2 rounded-sm text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors"
      >
        {t('settings:maintenance.exportExcel')}
      </button>

      {/* Import section */}
      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          {t('settings:maintenance.importFile')}
        </label>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx"
          onChange={handleFile}
          className="block text-sm text-gray-600 dark:text-gray-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-sm file:border-0 file:text-sm file:font-medium file:bg-gray-200 file:text-gray-800 dark:file:bg-gray-700 dark:file:text-gray-200 hover:file:bg-gray-300 dark:hover:file:bg-gray-600"
        />
      </div>

      {/* Error display */}
      {importError && (
        <div className="p-3 rounded-sm bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300 whitespace-pre-wrap">
          {importError}
        </div>
      )}

      {/* Preview */}
      {importPreview && !importError && (
        <div className="p-3 rounded-sm bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-sm text-green-700 dark:text-green-300">
          <div className="font-semibold">{t('settings:maintenance.preview')}</div>
          <div>{t('settings:maintenance.termsFound', { count: importPreview.terms })}</div>
          <ul className="mt-1 text-xs list-disc list-inside space-y-0.5">
            {importPreview.updated > 0 && (
              <li>{t('settings:maintenance.termsUpdated', { count: importPreview.updated })}</li>
            )}
            {importPreview.added > 0 && (
              <li>{t('settings:maintenance.termsAdded', { count: importPreview.added })}</li>
            )}
            {importPreview.skippedEmpty > 0 && (
              <li>{t('settings:maintenance.rowsSkipped', { count: importPreview.skippedEmpty })}</li>
            )}
          </ul>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="mt-2 px-4 py-2 rounded-sm text-sm font-medium bg-green-600 hover:bg-green-700 text-white transition-colors"
          >
            {t('settings:maintenance.downloadJson')}
          </button>
          <div className="mt-2 text-xs text-gray-600 dark:text-gray-400">
            {t('settings:maintenance.replaceHint', { lang, file: 'glossary.json' })}
          </div>
        </div>
      )}
    </div>
  );
}
