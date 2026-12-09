import { detectDelimiter, downloadCsvText, parseCsv } from './csv.js';
import { csvLine, needsFormulaEscape } from './csvEscape.js';

const DELIMITER = ';';

export function buildMaintenanceCsv(columns, rows) {
  // csvLine schützt Formelanfänge mit einem Apostroph. Vorhandene Apostrophe
  // am Zellenanfang verdoppeln, damit beim Lesen beide Fälle umkehrbar sind.
  const records = rows.map((row) => columns.map((key) => {
    const value = String(row[key] ?? '');
    return value.startsWith("'") ? "'" + value : value;
  }));
  return '\uFEFF' + [columns, ...records].map((row) => csvLine(row, DELIMITER)).join('\r\n') + '\r\n';
}

function decodeCell(cell) {
  if (!cell.startsWith("'")) return cell;
  const rest = cell.slice(1);
  return rest.startsWith("'") || needsFormulaEscape(rest) ? rest : cell;
}

export function parseMaintenanceCsv(bytes, columns, requiredColumns) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const data = [];
  let skippedEmpty = 0;
  if (!text.trim()) return { data, skippedEmpty };
  const { records, error } = parseCsv(text, detectDelimiter(text.split(/[\r\n]/, 1)[0]));
  if (error || !records.length) return null;
  const [header, ...rows] = records;
  const keys = header.cells.map((cell) => cell.trim());
  const keySet = new Set(keys);
  if (keySet.size !== keys.length || keys.some((key) => !columns.includes(key))
    || requiredColumns.some((key) => !keySet.has(key))) return null;
  for (const { line, cells } of rows) {
    if (cells.every((cell) => !cell.trim())) {
      skippedEmpty += 1;
      continue;
    }
    if (cells.slice(keys.length).some((cell) => cell.trim())) return null;
    const row = Object.fromEntries(keys.map((key, index) => [key, decodeCell(cells[index] ?? '')]));
    data.push({ row, line });
  }
  return { data, skippedEmpty };
}

export function downloadMaintenanceCsv(filename, columns, rows) {
  return downloadCsvText(filename, buildMaintenanceCsv(columns, rows));
}
