// Betragseingabe mit Tausendertrennern live beim Tippen (Michael 26.11., Plan freigegeben 17:54).
// Der Wert im Zustand ist immer roh: Ziffern, hoechstens ein Punkt als Dezimalzeichen, hoechstens
// 7 Nachkommastellen (Stellar), z. B. '1234.5' oder waehrend des Tippens '1234.'. Angezeigt wird er
// mit den Trennern von numberLocale. Gespeichert und gesendet wird weiter der rohe Wert.
//
// Regeln:
// - Tippen: Ziffern; eine getippte '.' oder ',' ist immer die Dezimaltaste (hoechstens einmal).
//   Tausendertrenner setzt nur SKM.
// - Einfuegen (mehr als ein Zeichen auf einmal, auch Ausfuellen durch Browser oder Tests): nach Inhalt
//   gelesen. Mehrere gleiche Trenner sind Tausendertrenner (12.345.678), beide Arten zusammen: der
//   letzte ist das Dezimalzeichen (1.234,5 oder 1,234.5). Genau ein Trenner mit genau drei Ziffern
//   danach und 1 bis 3 Ziffern davor (1.000, 1,250) ist mehrdeutig und wird abgelehnt, weil er in
//   der Anzeige gleich aussieht, egal ob tausend oder eins gemeint war.
// - Abgelehnte Eingaben aendern den Wert nicht, die Komponente zeigt den Grund.

import { numberSeparators } from './amountFormat.js';

export const MAX_FRACTION_DIGITS = 7;

// Leerzeichen und Apostrophe gelten beim Einfuegen immer als Tausendertrenner (1 000, 1'000, 1’000).
const ALWAYS_GROUP = /[\s\u00a0\u202f'\u2019]/g;
const ALWAYS_GROUP_CHAR = /^[\s\u00a0\u202f'\u2019]$/;

function isGroupingValid(intText, sep) {
  const parts = intText.split(sep);
  if (!/^\d{1,3}$/.test(parts[0])) return false;
  return parts.slice(1).every((p) => /^\d{3}$/.test(p));
}

/**
 * Liest eingefuegten Text. Ergebnis { value } mit rohem Wert ('1234.5', '1234', '.5' moeglich) oder
 * { error: 'ambiguous' | 'invalid' | 'tooManyDecimals' }. Leerer Text ergibt { value: '' }.
 */
export function parsePastedAmount(text) {
  let s = String(text ?? '').trim().replace(ALWAYS_GROUP, '');
  if (!s) return { value: '' };
  if (!/^[\d.,]+$/.test(s)) return { error: 'invalid' };
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  let intText = s;
  let frac = null;
  if (dots && commas) {
    const decSep = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const groupSep = decSep === '.' ? ',' : '.';
    if ((decSep === '.' ? dots : commas) !== 1) return { error: 'invalid' };
    const at = s.lastIndexOf(decSep);
    intText = s.slice(0, at);
    frac = s.slice(at + 1);
    if (intText.includes(decSep) || frac.includes(groupSep)) return { error: 'invalid' };
    if (!isGroupingValid(intText, groupSep)) return { error: 'invalid' };
    intText = intText.split(groupSep).join('');
  } else if (dots + commas > 1) {
    const sep = dots ? '.' : ',';
    if (!isGroupingValid(s, sep)) return { error: 'invalid' };
    intText = s.split(sep).join('');
  } else if (dots + commas === 1) {
    const sep = dots ? '.' : ',';
    const [a, b] = s.split(sep);
    // 1.000 oder 1,250: tausend oder eins? Bei 0 oder leerem Ganzzahlteil kann es kein Tausender sein.
    if (b.length === 3 && /^[1-9]\d{0,2}$/.test(a)) return { error: 'ambiguous' };
    intText = a;
    frac = b;
  }
  if (frac !== null && frac.length > MAX_FRACTION_DIGITS) return { error: 'tooManyDecimals' };
  if (frac !== null && !/^\d*$/.test(frac)) return { error: 'invalid' };
  return { value: normalizeRaw(frac === null ? intText : `${intText}.${frac}`) };
}

// Fuehrende Nullen kuerzen ('007' -> '7', '00.5' -> '0.5'), sonst unveraendert.
function normalizeRaw(raw) {
  const [i, f] = raw.split('.');
  const intClean = i.replace(/^0+(?=\d)/, '');
  return f === undefined ? intClean : `${intClean}.${f}`;
}

/** Ein bisher gespeicherter Wert (auch Altbestand mit Komma) als roher Wert; ungueltig: ''. */
export function rawFromValue(value) {
  const s = String(value ?? '').trim();
  if (/^\d*\.?\d*$/.test(s)) return s;
  if (/^\d*,\d*$/.test(s)) return s.replace(',', '.');
  const pasted = parsePastedAmount(s);
  return pasted.value ?? '';
}

/** Roher Wert fuer die Anzeige beim Bearbeiten: '1234.50' -> de '1.234,50', '1234.' -> '1.234,'. */
export function displayFromRaw(raw, locale) {
  const s = String(raw ?? '');
  if (!s) return '';
  const { group, decimal } = numberSeparators(locale);
  const [i, f] = s.split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return f === undefined ? grouped : `${grouped}${decimal}${f}`;
}

// Anzeige -> roher Text: Tausendertrenner weg, Dezimalzeichen der Sprache -> Punkt.
function rawFromDisplayPart(text, locale) {
  const { decimal } = numberSeparators(locale);
  let out = '';
  for (const ch of String(text)) {
    if (/\d/.test(ch)) out += ch;
    else if (ch === decimal) out += '.';
    // Tausendertrenner und alles andere fallen weg
  }
  return out;
}

function isGroupChar(ch, locale) {
  const { group } = numberSeparators(locale);
  return ch === group || ALWAYS_GROUP_CHAR.test(ch);
}

/**
 * Verarbeitet eine Aenderung im Feld. prevRaw ist der bisherige rohe Wert, nextText der neue Feldinhalt,
 * inputType die Art der Eingabe (z. B. 'deleteContentBackward'). Ergebnis:
 * { raw, caretRaw } mit neuem rohem Wert und Cursor als Anzahl roher Zeichen davor, oder
 * { error, raw: prevRaw } wenn abgelehnt.
 */
export function applyAmountEdit({ prevRaw, nextText, locale, inputType = '' }) {
  const prevText = displayFromRaw(prevRaw, locale);
  // Gemeinsamen Anfang und gemeinsames Ende suchen, dazwischen liegt die Aenderung.
  let p = 0;
  while (p < prevText.length && p < nextText.length && prevText[p] === nextText[p]) p += 1;
  let sfx = 0;
  while (sfx < prevText.length - p && sfx < nextText.length - p
    && prevText[prevText.length - 1 - sfx] === nextText[nextText.length - 1 - sfx]) sfx += 1;
  const removed = prevText.slice(p, prevText.length - sfx);
  const inserted = nextText.slice(p, nextText.length - sfx);
  let rawBefore = rawFromDisplayPart(prevText.slice(0, p), locale);
  let rawAfter = rawFromDisplayPart(prevText.slice(prevText.length - sfx), locale);

  // Nur ein Tausendertrenner geloescht: die Ziffer daneben mitloeschen, sonst passiert nichts sichtbar.
  if (!inserted && removed && [...removed].every((ch) => isGroupChar(ch, locale))) {
    if (inputType === 'deleteContentForward') rawAfter = rawAfter.slice(1);
    else rawBefore = rawBefore.slice(0, -1);
  }

  let insertedRaw = '';
  if (inserted.length === 1) {
    if (/\d/.test(inserted)) insertedRaw = inserted;
    else if (inserted === '.' || inserted === ',') insertedRaw = '.';
    else if (isGroupChar(inserted, locale)) insertedRaw = '';
    else return { error: 'invalid', raw: prevRaw };
  } else if (inserted.length > 1) {
    const pasted = parsePastedAmount(inserted);
    if (pasted.error) return { error: pasted.error, raw: prevRaw };
    insertedRaw = pasted.value;
  }

  // Dezimaltaste, obwohl schon ein Dezimalzeichen da ist: nichts aendern (kein Fehler, wie ueblich).
  const combined = rawBefore + insertedRaw + rawAfter;
  if ((combined.match(/\./g) || []).length > 1) {
    if (inserted.length === 1 && insertedRaw === '.') return { raw: prevRaw, caretRaw: rawBefore.length };
    return { error: 'invalid', raw: prevRaw };
  }
  const [, frac = ''] = combined.split('.');
  if (frac.length > MAX_FRACTION_DIGITS) return { error: 'tooManyDecimals', raw: prevRaw };
  const caretBefore = rawBefore + insertedRaw;
  const raw = normalizeRaw(combined);
  // Gekuerzte fuehrende Nullen verschieben den Cursor nach links.
  const shift = combined.length - raw.length;
  return { raw, caretRaw: Math.max(0, caretBefore.length - shift) };
}

/** Cursorposition in der Anzeige nach caretRaw rohen Zeichen (Ziffern und Dezimalzeichen). */
export function caretInDisplay(display, caretRaw, locale) {
  if (caretRaw <= 0) return 0;
  let count = 0;
  for (let i = 0; i < display.length; i += 1) {
    if (!isGroupChar(display[i], locale)) count += 1;
    if (count === caretRaw) return i + 1;
  }
  return display.length;
}

/**
 * Ganzer Inhalt auf einmal ersetzt (Ausfuellen durch Browser, Playwright, Tests): nach den Einfuegeregeln.
 * Ohne diese Regel saehe "1.000" ueber "12.345,5" fuer den Vergleich mit dem alten Inhalt wie ".000"
 * hinter der 1 aus und wuerde nicht als mehrdeutig erkannt.
 */
export function applyAmountReplace({ prevRaw, text }) {
  const pasted = parsePastedAmount(text);
  if (pasted.error) return { error: pasted.error, raw: prevRaw };
  return { raw: pasted.value, caretRaw: pasted.value.length };
}

/**
 * Einfuegen aus der Zwischenablage an der Auswahl start..end (Positionen in der Anzeige). Der eingefuegte
 * Text wird fuer sich nach den Einfuegeregeln gelesen, dann an die rohe Position gesetzt.
 */
export function applyAmountPaste({ prevRaw, start, end, text, locale }) {
  const prevText = displayFromRaw(prevRaw, locale);
  const a = Math.max(0, Math.min(start ?? prevText.length, prevText.length));
  const b = Math.max(a, Math.min(end ?? a, prevText.length));
  const pasted = parsePastedAmount(text);
  if (pasted.error) return { error: pasted.error, raw: prevRaw };
  const rawBefore = rawFromDisplayPart(prevText.slice(0, a), locale);
  const rawAfter = rawFromDisplayPart(prevText.slice(b), locale);
  const combined = rawBefore + pasted.value + rawAfter;
  if ((combined.match(/\./g) || []).length > 1) return { error: 'invalid', raw: prevRaw };
  const [, frac = ''] = combined.split('.');
  if (frac.length > MAX_FRACTION_DIGITS) return { error: 'tooManyDecimals', raw: prevRaw };
  const raw = normalizeRaw(combined);
  const shift = combined.length - raw.length;
  return { raw, caretRaw: Math.max(0, rawBefore.length + pasted.value.length - shift) };
}
