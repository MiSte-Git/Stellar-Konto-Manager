// CSV-Export fuer die Sammelzahlung. Zwei getrennte Dateien (Entscheidung Michael 23.11.):
// - Liste: genau das Importformat (batchCsvImport.js), damit eine gesicherte Liste wieder geladen werden kann.
//   Exportiert wird, was eingegeben ist, ohne Pruefung (auch Entwuerfe mit Fehlern).
// - Ergebnis: Bericht nach dem Senden mit Status, Status-Code, Hinweis, Hash und Meldung. Absichtlich NICHT
//   importierbar, doppelt gesperrt (Review CE-3): Sender, Empfaenger und Betrag heissen anders als jeder
//   Import-Alias (Pflichtspalten fehlen), und die Status-Spalten sind fuer den Import unbekannte Spalten mit
//   Inhalt (CI-2). So wird ein Bericht nie versehentlich als neue Liste geladen und doppelt gesendet.
//
// Beide: Semikolon, UTF-8 mit BOM, CRLF. Jede Zelle laeuft durch csvLine (Formelschutz mit '). Ein Memo wie =abc
// steht deshalb als '=abc in der Datei; der Import lehnt diese Zeile ab (importMemoFormulaPrefix), statt den
// Apostroph still mitzusenden.
// Fail-closed: Steht in irgendeiner Zeile etwas wie ein Secret Key (auch ueber Zellen verteilt, wie beim Import),
// entsteht keine Datei. Die Laenge wird vorher geprueft (wie beim Import, CI-7/CE-4): In der Liste darf keine Zelle
// laenger sein, als der Import annimmt, sonst gaebe es eine Datei, die sich nicht wieder laden laesst.
// Die Datei verlaesst den Browser nur als Download.
import { csvLine } from '../csvEscape.js';
import { containsSecretKey } from '../secretKeyDetection.js';
import { MAX_FIELD_LENGTH } from './batchCsvImport.js';

export const EXPORT_DELIMITER = ';';
export const LIST_HEADER = ['Sender', 'Empfaenger', 'Asset', 'Betrag', 'Memo Typ', 'Memo'];
// Spaltennamen bewusst ohne Import-Alias (CE-3). Hash: bei success der Beleg im Ledger, sonst nur der Versuch (CE-2).
export const RESULT_HEADER = [
  'Netz', 'Senderkonto', 'Empfaengerkonto', 'Federation', 'Asset', 'Zahlungsbetrag', 'Memo Typ', 'Memo',
  'Status', 'Status-Code', 'Hinweis', 'Hash (nur bei success bestaetigt)', 'Meldung', 'Stand (UTC)',
];
// Obergrenze je Zelle im Bericht: Werte stammen aus der geprueften Liste und bereinigten Meldungen, die Grenze
// schuetzt nur die Secret-Pruefung vor unerwartet langen Texten.
export const MAX_RESULT_FIELD_LENGTH = 2000;

const MEMO_TYPE_OUT = { none: 'kein', text: 'text', id: 'id', hash: 'hash', return: 'return' };
const str = (v) => String(v ?? '');

function memoCells(row) {
  const type = str(row.memoType);
  if (type === 'none') return ['kein', ''];
  // Unbekannter Typ (Altdaten) bleibt sichtbar; der Import lehnt ihn dann ab (importMemoTypeInvalid).
  return [MEMO_TYPE_OUT[type] || type, str(row.memoVal)];
}

function assetCell(assetKey) {
  const k = str(assetKey).trim();
  return !k || k === 'XLM' ? 'XLM' : k;
}

function tooLong(records, max) {
  return records.some((cells) => cells.some((c) => str(c).length > max));
}

function hasSecret(records) {
  return records.some((cells) => cells.some((c) => containsSecretKey(str(c))) || containsSecretKey(cells.map(str).join('')));
}

function toCsv(header, records) {
  return '﻿' + [header, ...records].map((cells) => csvLine(cells.map(str), EXPORT_DELIMITER)).join('\r\n') + '\r\n';
}

/**
 * Liste im Importformat. rows: Zeilen der Sammelzahlung ({ source, dest, assetKey, amount, memoType, memoVal }),
 * nur ausgefuellte. Ergebnis { ok: true, text, count } oder { ok: false, code } mit exportEmpty | fieldTooLong |
 * containsSecret.
 */
export function buildListCsv(rows) {
  const records = (rows || []).map((r) => [str(r.source).trim(), str(r.dest).trim(), assetCell(r.assetKey), str(r.amount).trim(), ...memoCells(r)]);
  if (!records.length) return { ok: false, code: 'exportEmpty' };
  if (tooLong(records, MAX_FIELD_LENGTH)) return { ok: false, code: 'fieldTooLong' };
  if (hasSecret(records)) return { ok: false, code: 'containsSecret' };
  return { ok: true, text: toCsv(LIST_HEADER, records), count: records.length };
}

/**
 * Ergebnisbericht. items: [{ source, dest, federation, assetKey, amount, memoType, memoVal, status, statusCode, hint,
 * hash, message }]. status ist der Anzeigetext (wie im Dialog), statusCode der technische Status (unterscheidet z. B.
 * skipped und notSent, CE-2), hint der Hinweis je Zeile (Zeilen werden einzeln kopiert), message bereits bereinigt
 * (safeDiagText). at: Zeitpunkt des Exports (Date oder ms), gilt fuer alle Zeilen. Ergebnis wie buildListCsv.
 */
export function buildResultCsv(items, { network, at } = {}) {
  const stamp = new Date(at ?? Date.now()).toISOString();
  const records = (items || []).map((i) => [
    str(network), str(i.source).trim(), str(i.dest).trim(), str(i.federation), assetCell(i.assetKey), str(i.amount).trim(),
    ...memoCells(i), str(i.status), str(i.statusCode), str(i.hint), str(i.hash), str(i.message), stamp,
  ]);
  if (!records.length) return { ok: false, code: 'exportEmpty' };
  if (tooLong(records, MAX_RESULT_FIELD_LENGTH)) return { ok: false, code: 'fieldTooLong' };
  if (hasSecret(records)) return { ok: false, code: 'containsSecret' };
  return { ok: true, text: toCsv(RESULT_HEADER, records), count: records.length };
}

/** Dateiname mit Netz und lokaler Uhrzeit, z. B. skm-sammelzahlung-testnet-2026-11-23-0953.csv. */
export function exportFileName(kind, network, at = Date.now()) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  const net = str(network).toLowerCase().replace(/[^a-z0-9]+/g, '') || 'netz';
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  return `skm-sammelzahlung-${kind === 'result' ? 'ergebnis-' : ''}${net}-${stamp}.csv`;
}

// Wartezeit bis zur Freigabe der Blob-URL: Manche Browser starten den Download erst nach dem Klick-Ereignis (CE-5).
export const REVOKE_DELAY_MS = 10000;

/** Download im Browser. Liefert false, wenn der Browser keinen Download anbietet; Link und URL werden immer aufgeraeumt. */
export function downloadCsvText(filename, text) {
  let url = null;
  let a = null;
  try {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    url = URL.createObjectURL(blob);
    a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    const done = url;
    url = null;
    setTimeout(() => { try { URL.revokeObjectURL(done); } catch { /* nichts zu tun */ } }, REVOKE_DELAY_MS);
    return true;
  } catch {
    return false;
  } finally {
    try { a?.remove(); } catch { /* nichts zu tun */ }
    if (url) { try { URL.revokeObjectURL(url); } catch { /* nichts zu tun */ } }
  }
}
