// Betragseingabe mit Tausendertrennern live beim Tippen (Michael 26.11., Plan freigegeben 17:54;
// Review lokal/reviews/review_amountinput_opus.md AI-1 bis AI-13 eingearbeitet 27.11.).
// Der Wert im Zustand ist roh: Ziffern, hoechstens ein Punkt als Dezimalzeichen, hoechstens
// 7 Nachkommastellen (Stellar), waehrend des Tippens auch '1234.' oder mit fuehrenden Nullen.
// Angezeigt wird er mit den Trennern von numberLocale. Beim Verlassen des Felds wird er kanonisch
// (canonicalAmount), gespeichert und gesendet wird weiter der Betrag mit Punkt.
//
// Regeln:
// - Tippen: Ziffern; nur das Dezimalzeichen der Sprache ist die Dezimaltaste (de ',', de-CH und en '.',
//   Entscheidung Michael 27.11., AI-6). Die andere Taste ('.' in de, ',' in en) aendert nichts und zeigt
//   einen Hinweis. Tausendertrenner setzt nur SKM, getippte werden uebergangen.
// - Fuehrende Nullen bleiben waehrend der Bearbeitung stehen (AI-4: 1.000.000, erste Ziffer loeschen,
//   ergibt 000.000 und nicht 0). Nur eine einzelne 0 vor einer getippten Ziffer faellt weg (0 -> 5).
// - Einfuegen (Zwischenablage, Ausfuellen, mehrere Zeichen auf einmal): nach Inhalt gelesen. Mehrere
//   gleiche Trenner sind Tausendertrenner (12.345.678), beide Arten zusammen: der letzte ist das
//   Dezimalzeichen (1.234,5 oder 1,234.5). Leerzeichen und Apostroph nur als Tausendertrenner mit
//   gueltigen Dreiergruppen, Tab und Zeilenumbruch sind ungueltig (AI-2). Genau ein '.' oder ',' mit
//   genau drei Ziffern danach und 1 bis 3 Ziffern davor (1.000, 1,250) ist mehrdeutig und wird
//   abgelehnt. Eingefuegte Stuecke behalten ihre Nullen (AI-1: 1 + 000 = 1000).
// - Rueckgaengig und Wiederholen stellen eigene Anzeigen wieder her und werden nach den Trennern der
//   Anzeige gelesen, nicht nach Inhalt (AI-3). Ablegen per Ziehen sperrt die Komponente.
// - Abgelehnte Eingaben aendern den Wert nicht, die Komponente zeigt den Grund.

import { numberSeparators } from './amountFormat.js';

export const MAX_FRACTION_DIGITS = 7;

const SPACE_CHARS = ' \u00a0\u202f';
const APOSTROPHE_CHARS = "'\u2019";
const isSpaceGroup = (ch) => SPACE_CHARS.includes(ch);
const isApostropheGroup = (ch) => APOSTROPHE_CHARS.includes(ch);

function isGroupingValid(intText, sep) {
  const parts = intText.split(sep);
  if (!/^\d{1,3}$/.test(parts[0])) return false;
  return parts.slice(1).every((p) => /^\d{3}$/.test(p));
}

/** Fuehrende Nullen kuerzen ('007' -> '7', '00.5' -> '0.5') und '.5' -> '0.5'. */
function normalizeRaw(raw) {
  if (!raw) return raw;
  const [i, f] = raw.split('.');
  const intClean = (i || '0').replace(/^0+(?=\d)/, '');
  return f === undefined ? intClean : `${intClean}.${f}`;
}

function checkRaw(raw) {
  if ((raw.match(/\./g) || []).length > 1) return 'invalid';
  const [, frac = ''] = raw.split('.');
  if (frac.length > MAX_FRACTION_DIGITS) return 'tooManyDecimals';
  return null;
}

/**
 * Liest eingefuegten Text. Ergebnis { value } mit rohem Wert oder
 * { error: 'ambiguous' | 'invalid' | 'tooManyDecimals' }. Leerer Text ergibt { value: '' }.
 * normalize: false laesst fuehrende Nullen stehen (Stueck, das in einen Betrag eingefuegt wird, AI-1).
 */
export function parsePastedAmount(text, { normalize = true } = {}) {
  const s0 = String(text ?? '').replace(/^[\s\u00a0\u202f]+|[\s\u00a0\u202f]+$/g, '');
  if (!s0) return { value: '' };
  if (!/^[\d.,'\u2019 \u00a0\u202f]+$/.test(s0)) return { error: 'invalid' };
  const finish = (intText, frac) => {
    if (frac !== null && !/^\d*$/.test(frac)) return { error: 'invalid' };
    if (frac !== null && frac.length > MAX_FRACTION_DIGITS) return { error: 'tooManyDecimals' };
    const raw = frac === null ? intText : `${intText}.${frac}`;
    return { value: normalize ? normalizeRaw(raw) : raw };
  };

  const hasSpace = [...s0].some(isSpaceGroup);
  const hasApostrophe = [...s0].some(isApostropheGroup);
  if (hasSpace || hasApostrophe) {
    // Leerzeichen oder Apostroph als Tausendertrenner: nur eine Art, nur mit Dreiergruppen (AI-2).
    if (hasSpace && hasApostrophe) return { error: 'invalid' };
    const marks = (s0.match(/[.,]/g) || []).length;
    if (marks > 1) return { error: 'invalid' };
    const at = s0.search(/[.,]/);
    const intRaw = at < 0 ? s0 : s0.slice(0, at);
    const frac = at < 0 ? null : s0.slice(at + 1);
    const unified = [...intRaw].map((ch) => (isSpaceGroup(ch) || isApostropheGroup(ch) ? ' ' : ch)).join('');
    if (!isGroupingValid(unified, ' ')) return { error: 'invalid' };
    return finish(unified.split(' ').join(''), frac);
  }

  const dots = (s0.match(/\./g) || []).length;
  const commas = (s0.match(/,/g) || []).length;
  if (dots && commas) {
    const decSep = s0.lastIndexOf('.') > s0.lastIndexOf(',') ? '.' : ',';
    const groupSep = decSep === '.' ? ',' : '.';
    if ((decSep === '.' ? dots : commas) !== 1) return { error: 'invalid' };
    const at = s0.lastIndexOf(decSep);
    const intText = s0.slice(0, at);
    const frac = s0.slice(at + 1);
    if (frac.includes(groupSep) || !isGroupingValid(intText, groupSep)) return { error: 'invalid' };
    return finish(intText.split(groupSep).join(''), frac);
  }
  if (dots + commas > 1) {
    const sep = dots ? '.' : ',';
    if (!isGroupingValid(s0, sep)) return { error: 'invalid' };
    return finish(s0.split(sep).join(''), null);
  }
  if (dots + commas === 1) {
    const sep = dots ? '.' : ',';
    const [a, b] = s0.split(sep);
    // 1.000 oder 1,250: tausend oder eins? Bei 0 oder leerem Ganzzahlteil kann es kein Tausender sein.
    if (b.length === 3 && /^[1-9]\d{0,2}$/.test(a)) return { error: 'ambiguous' };
    return finish(a, b);
  }
  return finish(s0, null);
}

/** Ein gespeicherter Wert (auch Altbestand mit Komma oder Trennern) als roher Wert; ungueltig: ''. */
export function rawFromValue(value) {
  const s = String(value ?? '').trim();
  if (/^\d*\.?\d*$/.test(s)) return s;
  if (/^\d*,\d*$/.test(s)) return s.replace(',', '.');
  const pasted = parsePastedAmount(s);
  return pasted.value ?? '';
}

/**
 * Kanonischer Betrag fuer Eltern, Verlauf und Speicher: ohne Trenner, ohne fuehrende Nullen, ohne
 * Punkt am Ende, '.5' -> '0.5' (AI-7, AI-13). '' bleibt ''; ungueltig ergibt ''.
 */
export function canonicalAmount(value) {
  const raw = normalizeRaw(rawFromValue(value));
  if (!raw) return '';
  const out = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  return /^\d+(\.\d{1,7})?$/.test(out) ? out : '';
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
  return ch === group || isSpaceGroup(ch) || isApostropheGroup(ch);
}

// '.5' am Anfang -> '0.5', Cursor eins weiter.
function leadingDot(raw, caret) {
  return raw.startsWith('.') ? { raw: `0${raw}`, caret: caret + 1 } : { raw, caret };
}

/**
 * Verarbeitet eine Aenderung im Feld. prevRaw ist der bisherige rohe Wert, nextText der neue Feldinhalt,
 * inputType die Art der Eingabe, caret die Cursorposition nach der Eingabe (selectionStart). Ergebnis:
 * { raw, caretRaw } mit neuem rohem Wert und Cursor als Anzahl roher Zeichen davor, oder
 * { error, raw: prevRaw } wenn abgelehnt.
 */
export function applyAmountEdit({ prevRaw, nextText, locale, inputType = '', caret = null }) {
  const { decimal } = numberSeparators(locale);

  // Rueckgaengig/Wiederholen: eigener frueherer Feldinhalt, nach den Trennern der Anzeige lesen (AI-3).
  if (inputType === 'historyUndo' || inputType === 'historyRedo') {
    const raw = rawFromDisplayPart(nextText, locale);
    const error = checkRaw(raw);
    if (error) return { error, raw: prevRaw };
    const caretRaw = caret == null ? raw.length : rawFromDisplayPart(nextText.slice(0, caret), locale).length;
    return { raw, caretRaw };
  }

  const prevText = displayFromRaw(prevRaw, locale);
  // Gemeinsamen Anfang und gemeinsames Ende suchen, dazwischen liegt die Aenderung. Mit bekanntem Cursor
  // endet die Einfuegung am Cursor (AI-9: bei gleichen Ziffern sonst falsche Stelle).
  let p = 0;
  let sfx = 0;
  const anchored = caret != null && caret >= 0 && caret <= nextText.length
    && nextText.length - caret <= prevText.length
    && prevText.slice(prevText.length - (nextText.length - caret)) === nextText.slice(caret);
  if (anchored) {
    sfx = nextText.length - caret;
    const maxP = Math.min(caret, prevText.length - sfx);
    while (p < maxP && prevText[p] === nextText[p]) p += 1;
  } else {
    while (p < prevText.length && p < nextText.length && prevText[p] === nextText[p]) p += 1;
    while (sfx < prevText.length - p && sfx < nextText.length - p
      && prevText[prevText.length - 1 - sfx] === nextText[nextText.length - 1 - sfx]) sfx += 1;
  }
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
    else if (inserted === decimal) insertedRaw = '.';
    else if (inserted === '.' || inserted === ',') return { error: 'decimalKey', raw: prevRaw };
    else if (isGroupChar(inserted, locale)) insertedRaw = '';
    else return { error: 'invalid', raw: prevRaw };
  } else if (inserted.length > 1) {
    const pasted = parsePastedAmount(inserted, { normalize: false });
    if (pasted.error) return { error: pasted.error, raw: prevRaw };
    insertedRaw = pasted.value;
  }

  // Einzelne 0 vor einer getippten Ziffer faellt weg (0 -> 5), andere fuehrende Nullen bleiben (AI-4).
  if (/^\d$/.test(insertedRaw) && rawBefore === '0') rawBefore = '';

  // Dezimaltaste, obwohl schon ein Dezimalzeichen da ist: nichts aendern (kein Fehler, wie ueblich).
  if (insertedRaw === '.' && (rawBefore + rawAfter).includes('.')) {
    return { raw: prevRaw, caretRaw: rawBefore.length };
  }
  const { raw, caret: caretRaw } = leadingDot(rawBefore + insertedRaw + rawAfter, (rawBefore + insertedRaw).length);
  const error = checkRaw(raw);
  if (error) return { error, raw: prevRaw };
  return { raw, caretRaw };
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
 * Text wird fuer sich nach den Einfuegeregeln gelesen und behaelt seine Nullen (AI-1).
 */
export function applyAmountPaste({ prevRaw, start, end, text, locale }) {
  const prevText = displayFromRaw(prevRaw, locale);
  const a = Math.max(0, Math.min(start ?? prevText.length, prevText.length));
  const b = Math.max(a, Math.min(end ?? a, prevText.length));
  const rawBefore = rawFromDisplayPart(prevText.slice(0, a), locale);
  const rawAfter = rawFromDisplayPart(prevText.slice(b), locale);
  const whole = !rawBefore && !rawAfter;
  const pasted = parsePastedAmount(text, { normalize: whole });
  if (pasted.error) return { error: pasted.error, raw: prevRaw };
  const { raw, caret } = leadingDot(rawBefore + pasted.value + rawAfter, (rawBefore + pasted.value).length);
  const error = checkRaw(raw);
  if (error) return { error, raw: prevRaw };
  return { raw, caretRaw: caret };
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
