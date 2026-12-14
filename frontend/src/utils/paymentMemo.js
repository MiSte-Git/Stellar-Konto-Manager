// Formulare und SEP-2 verwenden für Hashes unterschiedliche Kodierungen.
// Das SDK-Memo hält Typ und Bytes bis zum XDR-Bau zusammen.
import { Memo } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

export function memoInputValue(type, raw) {
  const value = String(raw ?? '');
  return type === 'text' ? value : value.trim();
}

// Zeichen ohne sichtbare Form: Leerraum jeder Art (auch U+0085), Steuer- und Formatzeichen (z. B. U+200B, U+FEFF,
// U+2060), Fuellzeichen, die als leer erscheinen (Braille-Leerzeichen U+2800, Hangul-Fueller), und alle
// Default_Ignorable-Zeichen (z. B. U+034F, Variation Selectors U+FE0F und U+E0100). Review SFR-4, SFX-4.
// Kombinierende Akzente (z. B. U+0301) sind sichtbar und gehoeren nicht dazu.
const INVISIBLE_CLASS = '\\p{White_Space}\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\u2800\\u115F\\u1160\\u3164\\uFFA0\\u180E';
const INVISIBLE_RE = new RegExp(`[${INVISIBLE_CLASS}]`, 'u');
const ALL_INVISIBLE_RE = new RegExp(`^[${INVISIBLE_CLASS}]*$`, 'u');
// Einzelnes Surrogat (ungueltiges UTF-16): In einem u-Regex treffen Paare als ein Codepoint, also nur einzelne.
const LONE_SURROGATE_RE = /\p{Cs}/u;

// Text mit einzelnem Surrogat (Review SFX-9): beim Kodieren als UTF-8 wird es zu U+FFFD, zwei verschiedene Werte
// ergaeben dasselbe Memo-XDR. Solcher Text ist kein gueltiges Memo und kommt nicht in den Verlauf.
export function hasLoneSurrogate(value) {
  return LONE_SURROGATE_RE.test(String(value ?? ''));
}
// Markierung in der Anzeige: U+27E8 und U+27E9. Steht U+27E8 selbst im Memo, wird es ebenfalls als Code gezeigt,
// damit die Anzeige eindeutig bleibt.
const MARK_OPEN = '\u27E8';
const MARK_CLOSE = '\u27E9';

const codeOf = (ch) => `${MARK_OPEN}U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}${MARK_CLOSE}`;

// Text-Memo ohne ein einziges sichtbares Zeichen (nicht leer): gilt nicht als Memo (Review SF-1, SFR-4).
export function isBlankTextMemo(value) {
  const v = String(value ?? '');
  return v !== '' && ALL_INVISIBLE_RE.test(v);
}

// Hinweis am Feld noetig: Text-Memo mit Leerraum am Rand oder mit unsichtbaren Zeichen (ausser gewoehnlichen
// Leerzeichen zwischen sichtbaren Zeichen). Diese Zeichen gehen bytegenau mit in die Transaktion.
export function memoHasInvisibleChars(type, raw) {
  if (type !== 'text') return false;
  const value = String(raw ?? '');
  if (value === '' || isBlankTextMemo(value)) return false;
  return formatMemoValue(type, value.split(MARK_OPEN).join('')) !== value.split(MARK_OPEN).join('');
}

// Eindeutige Anzeige eines Memo-Werts (Pruefdialog, Abweichungsdialog, Sammelzahlung, Verlauf): Bei Text-Memos erscheinen
// Leerraum am Rand, jedes unsichtbare Zeichen und U+27E8 als Code, z. B. \u27E8U+0020\u27E9A\u27E8U+200B\u27E9.
// Ein einzelnes gewoehnliches Leerzeichen zwischen sichtbaren Zeichen bleibt; mehrere hintereinander erscheinen als
// Codes, sonst fallen A B und A  B in jeder Anzeige ohne Leerraumerhaltung zusammen (Review SFX-8). Nur Anzeige: nie in Transaktion, Vergleich oder
// Eingabe-Historie verwenden. Andere Typen wie bisher.
export function formatMemoValue(type, raw) {
  const value = memoInputValue(type, raw);
  if (type !== 'text') return value;
  const chars = Array.from(value);
  let first = chars.findIndex((ch) => !INVISIBLE_RE.test(ch));
  let last = chars.length - 1;
  while (last >= 0 && INVISIBLE_RE.test(chars[last])) last -= 1;
  if (first === -1) first = chars.length;
  return chars.map((ch, i) => {
    if (ch === MARK_OPEN) return codeOf(ch);
    if (!INVISIBLE_RE.test(ch)) return ch;
    if (ch === ' ' && i > first && i < last && chars[i - 1] !== ' ' && chars[i + 1] !== ' ') return ch;
    return codeOf(ch);
  }).join('');
}

// Text-Memos behalten ihre Bytes (Federation-Vorgaben bytegenau, SKM-09). Ein Text nur aus Leerraum ist aber kein
// Memo, sonst gilt die Memo-Pflicht (SEP-29) als erfuellt (Review SF-1): ungueltig, nicht leer und nicht gueltig.
export function buildMemo(type, raw) {
  const value = memoInputValue(type, raw);
  if (type === 'none' || value === '') return undefined;
  if (type === 'text') {
    if (hasLoneSurrogate(value)) throw new Error('memoInvalid');
    if (isBlankTextMemo(value)) throw new Error('memoBlank');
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
