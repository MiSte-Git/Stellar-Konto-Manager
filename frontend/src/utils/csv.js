/** Trennzeichen aus der Kopfzeile: das haeufigste von ; , Tab ausserhalb von Anfuehrungszeichen. */
export function detectDelimiter(headerLine) {
  const counts = { ';': 0, ',': 0, '\t': 0 };
  let quoted = false;
  for (const ch of headerLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch] += 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

/** RFC-4180-Parser. Liefert { records: [{ line, cells }], error }. line = Zeilennummer des Datensatzbeginns. */
export function parseCsv(text, delimiter) {
  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  let afterQuote = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; afterQuote = true; }
      } else {
        if (ch === '\n') line += 1;
        cell += ch;
      }
      continue;
    }
    // Leerzeichen vor einem oeffnenden Anfuehrungszeichen tolerieren (Review CI-12).
    if (ch === '"' && cell.trim() === '' && !afterQuote) { quoted = true; cell = ''; continue; }
    if (afterQuote && ch === ' ') continue;
    if (ch === delimiter) { cells.push(cell); cell = ''; afterQuote = false; continue; }
    if (ch === '\r' && text[i + 1] === '\n') continue;
    if (ch === '\n' || ch === '\r') {
      cells.push(cell);
      records.push({ line: startLine, cells });
      cells = []; cell = ''; afterQuote = false;
      line += 1; startLine = line;
      continue;
    }
    if (afterQuote) return { records, error: { code: 'importBadQuotes', line } };
    cell += ch;
  }
  if (quoted) return { records, error: { code: 'importBadQuotes', line: startLine } };
  if (cell !== '' || cells.length) { cells.push(cell); records.push({ line: startLine, cells }); }
  return { records, error: null };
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
