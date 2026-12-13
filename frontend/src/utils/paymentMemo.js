// Formulare und SEP-2 verwenden für Hashes unterschiedliche Kodierungen.
// Das SDK-Memo hält Typ und Bytes bis zum XDR-Bau zusammen.
import { Memo } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

export function memoInputValue(type, raw) {
  const value = String(raw ?? '');
  return type === 'text' ? value : value.trim();
}

// Leerraum am Rand eines Text-Memos geht mit in die Transaktion. Damit er nicht unsichtbar mitgeht, zeigen
// Hinweis und Pruefdialog ihn an (Review SF-1).
export function memoHasEdgeWhitespace(type, raw) {
  if (type !== 'text') return false;
  const value = String(raw ?? '');
  return value.trim() !== '' && value !== value.trim();
}

// Anzeige eines Memo-Werts: Leerraum am Rand eines Text-Memos als sichtbares Zeichen (U+2420).
export function formatMemoValue(type, raw) {
  const value = memoInputValue(type, raw);
  if (type !== 'text') return value;
  const start = value.length - value.trimStart().length;
  const end = value.length - value.trimEnd().length;
  if (!start && !end) return value;
  if (value.trim() === '') return '\u2420'.repeat(value.length);
  return '\u2420'.repeat(start) + value.trim() + '\u2420'.repeat(end);
}

// Text-Memos behalten ihre Bytes (Federation-Vorgaben bytegenau, SKM-09). Ein Text nur aus Leerraum ist aber kein
// Memo, sonst gilt die Memo-Pflicht (SEP-29) als erfuellt (Review SF-1): ungueltig, nicht leer und nicht gueltig.
export function buildMemo(type, raw) {
  const value = memoInputValue(type, raw);
  if (type === 'none' || value === '') return undefined;
  if (type === 'text') {
    if (value.trim() === '') throw new Error('memoBlank');
    return Memo.text(value);
  }
  if (type === 'id' && /^\d+$/.test(value) && BigInt(value) <= 0xffffffffffffffffn) {
    return Memo.id(BigInt(value).toString());
  }
  const hex = value.replace(/^0x/i, '');
  if (/^[0-9a-f]{64}$/i.test(hex)) {
    if (type === 'hash') return Memo.hash(hex);
    if (type === 'return') return Memo.return(hex);
  }
  throw new Error('memoInvalid');
}

export function federationMemoToLocal(memoType, value) {
  if (typeof value !== 'string' || !value) return null;
  let memoVal = value;
  if (memoType === 'hash') {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return null;
    memoVal = Buffer.from(value, 'base64').toString('hex');
  } else if (memoType !== 'text' && memoType !== 'id') return null;
  try {
    if (!buildMemo(memoType, memoVal)) return null;
    return { memoType, memoVal };
  } catch {
    return null;
  }
}

export function memoMatches(memo, expected) {
  if (!memo || memo.type !== expected?.memoType) return false;
  const other = buildMemo(expected.memoType, expected.memoVal);
  return memo.toXDRObject().toXDR('base64') === other.toXDRObject().toXDR('base64');
}
