import { applyAmountEdit, applyAmountPaste, applyAmountReplace, canonicalAmount, caretInDisplay, displayFromRaw, parsePastedAmount, rawFromValue } from '../amountInput.js';

const DE = 'de';
const EN = 'en';
const CH = 'de-CH';

describe('parsePastedAmount: Einfuegen', () => {
  it('liest eindeutige Formen', () => {
    expect(parsePastedAmount('1.234,5')).toEqual({ value: '1234.5' });
    expect(parsePastedAmount('1,234.5')).toEqual({ value: '1234.5' });
    expect(parsePastedAmount('12.345.678')).toEqual({ value: '12345678' });
    expect(parsePastedAmount('12,345,678')).toEqual({ value: '12345678' });
    expect(parsePastedAmount("1'000'000.25")).toEqual({ value: '1000000.25' });
    expect(parsePastedAmount('1’000.5')).toEqual({ value: '1000.5' });
    expect(parsePastedAmount('1 000,5')).toEqual({ value: '1000.5' });
    expect(parsePastedAmount('1.5')).toEqual({ value: '1.5' });
    expect(parsePastedAmount('1,25')).toEqual({ value: '1.25' });
    expect(parsePastedAmount('1234.567')).toEqual({ value: '1234.567' });
    expect(parsePastedAmount('0.500')).toEqual({ value: '0.500' });
    expect(parsePastedAmount('100.0000000')).toEqual({ value: '100.0000000' });
    expect(parsePastedAmount('20')).toEqual({ value: '20' });
  });

  it('lehnt genau einen Trenner mit drei Ziffern danach ab (tausend oder eins?)', () => {
    expect(parsePastedAmount('1.000')).toEqual({ error: 'ambiguous' });
    expect(parsePastedAmount('1,250')).toEqual({ error: 'ambiguous' });
    expect(parsePastedAmount('999.999')).toEqual({ error: 'ambiguous' });
  });

  it('Gegenprobe: ungueltige Formen und zu viele Nachkommastellen', () => {
    expect(parsePastedAmount('1.0000001')).toEqual({ value: '1.0000001' });
    expect(parsePastedAmount('1.00000001')).toEqual({ error: 'tooManyDecimals' });
    expect(parsePastedAmount('1.2.3')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('12.34.567')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('1,234,5.6')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('1.234.5,6')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('1e5')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('-5')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('S...secret')).toEqual({ error: 'invalid' });
  });
});

describe('Anzeige und Altbestand', () => {
  it('gruppiert beim Bearbeiten und laesst Nullen und Dezimalzeichen am Ende stehen', () => {
    expect(displayFromRaw('1234567.50', DE)).toBe('1.234.567,50');
    expect(displayFromRaw('1234.', DE)).toBe('1.234,');
    expect(displayFromRaw('1234.5', EN)).toBe('1,234.5');
    expect(displayFromRaw('', DE)).toBe('');
  });

  it('liest gespeicherte Werte, auch alte mit Komma', () => {
    expect(rawFromValue('12.5')).toBe('12.5');
    expect(rawFromValue('12,5')).toBe('12.5');
    expect(rawFromValue('abc')).toBe('');
  });
});

describe('applyAmountEdit: Tippen', () => {
  const type = (prevRaw, ch, locale, pos) => {
    const prev = displayFromRaw(prevRaw, locale);
    const at = pos ?? prev.length;
    return applyAmountEdit({ prevRaw, nextText: prev.slice(0, at) + ch + prev.slice(at), locale, inputType: 'insertText' });
  };

  it('setzt Tausendertrenner selbst und der Cursor bleibt hinter derselben Ziffer', () => {
    let r = { raw: '' };
    for (const ch of '1234567') r = type(r.raw, ch, DE);
    expect(r.raw).toBe('1234567');
    expect(displayFromRaw(r.raw, DE)).toBe('1.234.567');
    // Ziffer in der Mitte: 1.2|34 + 9 ergibt 12.934, Cursor hinter der 9 (Anzeigeposition 4)
    const mid = type('1234', '9', DE, 3);
    expect(mid.raw).toBe('12934');
    const display = displayFromRaw(mid.raw, DE);
    expect(display).toBe('12.934');
    expect(caretInDisplay(display, mid.caretRaw, DE)).toBe(4);
  });

  it('nur das Dezimalzeichen der Sprache ist die Dezimaltaste (Entscheidung Michael 27.11., AI-6)', () => {
    expect(type('1234', ',', DE).raw).toBe('1234.');
    expect(type('1234', '.', EN).raw).toBe('1234.');
    expect(type('1234', '.', CH).raw).toBe('1234.');
    expect(displayFromRaw('1234.', DE)).toBe('1.234,');
  });

  it('Gegenprobe AI-6: die andere Taste aendert nichts und meldet decimalKey (en 1,000 wird nicht eins)', () => {
    expect(type('1', ',', EN)).toEqual({ error: 'decimalKey', raw: '1' });
    expect(type('1234', '.', DE)).toEqual({ error: 'decimalKey', raw: '1234' });
    expect(type('1234', ',', CH)).toEqual({ error: 'decimalKey', raw: '1234' });
  });

  it('zweite Dezimaltaste aendert nichts, mehr als 7 Nachkommastellen werden abgelehnt', () => {
    expect(type('1.5', ',', DE)).toEqual({ raw: '1.5', caretRaw: 3 });
    expect(type('1.1234567', '8', DE)).toEqual({ error: 'tooManyDecimals', raw: '1.1234567' });
  });

  it('Gegenprobe: Buchstaben und Minus aendern nichts', () => {
    expect(type('12', 'a', DE)).toEqual({ error: 'invalid', raw: '12' });
    expect(type('12', '-', DE)).toEqual({ error: 'invalid', raw: '12' });
  });

  it('einzelne 0 vor einer getippten Ziffer faellt weg, 0,5 bleibt, Dezimaltaste am Anfang ergibt 0,', () => {
    expect(type('0', '5', DE).raw).toBe('5');
    expect(type('0.', '5', DE).raw).toBe('0.5');
    expect(type('', ',', DE)).toEqual({ raw: '0.', caretRaw: 2 });
  });
});

describe('applyAmountEdit: Loeschen', () => {
  it('Ruecktaste hinter einem Tausendertrenner loescht die Ziffer davor', () => {
    // 1.|234 -> Ruecktaste entfernt den Punkt -> die 1 wird geloescht
    const r = applyAmountEdit({ prevRaw: '1234', nextText: '1234', locale: DE, inputType: 'deleteContentBackward' });
    expect(r.raw).toBe('234');
  });

  it('Entf vor einem Tausendertrenner loescht die Ziffer danach', () => {
    const r = applyAmountEdit({ prevRaw: '1234', nextText: '1234', locale: DE, inputType: 'deleteContentForward' });
    expect(r.raw).toBe('134');
  });

  it('normale Ziffer loeschen und alles leeren', () => {
    expect(applyAmountEdit({ prevRaw: '1234', nextText: '1.23', locale: DE, inputType: 'deleteContentBackward' }).raw).toBe('123');
    expect(applyAmountEdit({ prevRaw: '1234', nextText: '', locale: DE }).raw).toBe('');
  });
});

describe('applyAmountEdit: Einfuegen und Ausfuellen', () => {
  it('ersetzt den ganzen Inhalt (Ausfuellen, Tests) nach den Einfuegeregeln', () => {
    expect(applyAmountEdit({ prevRaw: '', nextText: '0,75', locale: DE }).raw).toBe('0.75');
    expect(applyAmountEdit({ prevRaw: '5', nextText: '12.345.678,9', locale: DE }).raw).toBe('12345678.9');
    expect(applyAmountEdit({ prevRaw: '', nextText: '1’000.5', locale: CH }).raw).toBe('1000.5');
  });

  it('lehnt mehrdeutiges Einfuegen ab und behaelt den alten Wert', () => {
    expect(applyAmountEdit({ prevRaw: '7', nextText: '1.000', locale: DE })).toEqual({ error: 'ambiguous', raw: '7' });
    expect(applyAmountEdit({ prevRaw: '', nextText: '1.000', locale: CH })).toEqual({ error: 'ambiguous', raw: '' });
  });

  it('fuegt mitten in einen Betrag ein', () => {
    // 1.2|34 + "56" -> 125634
    const prev = displayFromRaw('1234', DE);
    expect(applyAmountEdit({ prevRaw: '1234', nextText: `${prev.slice(0, 3)}56${prev.slice(3)}`, locale: DE }).raw).toBe('125634');
  });

  it('Gegenprobe: zweites Dezimalzeichen durch Einfuegen wird abgelehnt', () => {
    expect(applyAmountEdit({ prevRaw: '1.5', nextText: '1,50,5', locale: DE }).error).toBeTruthy();
  });
});

describe('applyAmountReplace und applyAmountPaste', () => {
  it('ganzer Inhalt ersetzt: 1.000 ueber 12.345,5 ist mehrdeutig, nicht ".000" hinter der 1', () => {
    expect(applyAmountReplace({ prevRaw: '12345.5', text: '1.000' })).toEqual({ error: 'ambiguous', raw: '12345.5' });
    expect(applyAmountReplace({ prevRaw: '12345.5', text: '1.000,5' })).toEqual({ raw: '1000.5', caretRaw: 6 });
    expect(applyAmountReplace({ prevRaw: '5', text: '' })).toEqual({ raw: '', caretRaw: 0 });
  });

  it('Einfuegen ueber die ganze Auswahl liest nur den eingefuegten Text', () => {
    const prev = displayFromRaw('12345.5', DE);
    expect(applyAmountPaste({ prevRaw: '12345.5', start: 0, end: prev.length, text: '1.000', locale: DE }).error).toBe('ambiguous');
    expect(applyAmountPaste({ prevRaw: '12345.5', start: 0, end: prev.length, text: '2.500,25', locale: DE }).raw).toBe('2500.25');
  });

  it('Einfuegen an der Cursorposition', () => {
    // 1.2|34 + "56"
    expect(applyAmountPaste({ prevRaw: '1234', start: 3, end: 3, text: '56', locale: DE })).toEqual({ raw: '125634', caretRaw: 4 });
  });

  it('Gegenprobe: zweites Dezimalzeichen und zu viele Stellen durch Einfuegen', () => {
    expect(applyAmountPaste({ prevRaw: '1.5', start: 3, end: 3, text: '0,5', locale: DE }).error).toBe('invalid');
    expect(applyAmountPaste({ prevRaw: '1.123456', start: 8, end: 8, text: '78', locale: DE }).error).toBe('tooManyDecimals');
  });
});

describe('Review-Befunde AI-1 bis AI-4, AI-7, AI-9, AI-13', () => {
  it('AI-1: eingefuegte Stuecke behalten ihre Nullen', () => {
    expect(applyAmountPaste({ prevRaw: '1', start: 1, end: 1, text: '000', locale: DE }).raw).toBe('1000');
    expect(applyAmountPaste({ prevRaw: '12', start: 2, end: 2, text: '05', locale: DE }).raw).toBe('1205');
    // mehrere Zeichen auf einmal getippt (Mobil-Tastatur "000")
    expect(applyAmountEdit({ prevRaw: '1000', nextText: '1.000000', locale: DE, inputType: 'insertText', caret: 8 }).raw).toBe('1000000');
    // Gegenprobe: ganzes Feld ersetzt, dann gekuerzt
    expect(applyAmountPaste({ prevRaw: '', start: 0, end: 0, text: '000', locale: DE }).raw).toBe('0');
  });

  it('AI-2: Tab und Zeilenumbruch ungueltig, Leerzeichen und Apostroph nur mit Dreiergruppen', () => {
    expect(parsePastedAmount('100\t25')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('5\n10')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('1 5')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount('1\u20195')).toEqual({ error: 'invalid' });
    expect(parsePastedAmount("1'000'0")).toEqual({ error: 'invalid' });
    expect(parsePastedAmount("1 000'000")).toEqual({ error: 'invalid' });
    // Gegenprobe: gueltige Gruppen und aeusserer Leerraum
    expect(parsePastedAmount('  1 000 000,5\n')).toEqual({ value: '1000000.5' });
    expect(parsePastedAmount('1\u202f000,25')).toEqual({ value: '1000.25' });
    expect(parsePastedAmount("12'345.678")).toEqual({ value: '12345.678' });
  });

  it('AI-3: Rueckgaengig wird nach den Trennern der Anzeige gelesen, nicht als 1.234 = eins', () => {
    expect(applyAmountEdit({ prevRaw: '12345', nextText: '1.234', locale: DE, inputType: 'historyUndo' }).raw).toBe('1234');
    expect(applyAmountEdit({ prevRaw: '1234', nextText: '12.345', locale: DE, inputType: 'historyRedo' }).raw).toBe('12345');
    expect(applyAmountEdit({ prevRaw: '12345', nextText: '1,234', locale: EN, inputType: 'historyUndo' }).raw).toBe('1234');
    expect(applyAmountEdit({ prevRaw: '5', nextText: '1.234,5', locale: DE, inputType: 'historyUndo' }).raw).toBe('1234.5');
  });

  it('AI-4: erste Ziffer loeschen laesst die Nullen stehen, danach 2 ergibt 2.000.000', () => {
    const r = applyAmountEdit({ prevRaw: '1000000', nextText: '.000.000', locale: DE, inputType: 'deleteContentBackward', caret: 0 });
    expect(r.raw).toBe('000000');
    expect(displayFromRaw(r.raw, DE)).toBe('000.000');
    const r2 = applyAmountEdit({ prevRaw: '000000', nextText: '2000.000', locale: DE, inputType: 'insertText', caret: 1 });
    expect(r2.raw).toBe('2000000');
    expect(applyAmountEdit({ prevRaw: '10000.5', nextText: '0.000,5', locale: DE, inputType: 'deleteContentBackward', caret: 0 }).raw).toBe('0000.5');
  });

  it('AI-7/AI-13: canonicalAmount fuer Eltern, Verlauf und Verlassen des Felds', () => {
    expect(canonicalAmount('.5')).toBe('0.5');
    expect(canonicalAmount('1234.')).toBe('1234');
    expect(canonicalAmount('000.5')).toBe('0.5');
    expect(canonicalAmount('00012')).toBe('12');
    expect(canonicalAmount('1,5')).toBe('1.5');
    expect(canonicalAmount('1 000')).toBe('1000');
    expect(canonicalAmount('1.5000000')).toBe('1.5000000');
    expect(canonicalAmount('')).toBe('');
    // Gegenprobe: Unlesbares wird leer, nie eine erfundene Zahl
    expect(canonicalAmount('1e-7')).toBe('');
    expect(canonicalAmount('1.00000001')).toBe('');
  });

  it('AI-9: mit Cursor wird die Einfuegung an der echten Stelle erkannt, auch bei gleichen Ziffern', () => {
    // 1.|000, "0" tippen: Browser meldet "1.0000" mit Cursor 3
    const r = applyAmountEdit({ prevRaw: '1000', nextText: '1.0000', locale: DE, inputType: 'insertText', caret: 3 });
    expect(r.raw).toBe('10000');
    // Cursor hinter der neuen 0 (10|.000), nicht am Ende (Position 6)
    expect(caretInDisplay(displayFromRaw(r.raw, DE), r.caretRaw, DE)).toBe(2);
    // Gegenprobe ohne Cursor: der Textvergleich allein landet am Ende
    const blind = applyAmountEdit({ prevRaw: '1000', nextText: '1.0000', locale: DE, inputType: 'insertText' });
    expect(caretInDisplay(displayFromRaw(blind.raw, DE), blind.caretRaw, DE)).toBe(6);
  });

  it('NBSP-Sprachen (fr): Tippen, Ruecktaste am Trenner, Einfuegen mit normalem Leerzeichen', () => {
    const FR = 'fr';
    const prev = displayFromRaw('1234', FR);
    expect(prev).toMatch(/^1[\u00a0\u202f]234$/);
    expect(applyAmountEdit({ prevRaw: '1234', nextText: `${prev},`, locale: FR, inputType: 'insertText', caret: prev.length + 1 }).raw).toBe('1234.');
    expect(applyAmountEdit({ prevRaw: '1234', nextText: '1234', locale: FR, inputType: 'deleteContentBackward', caret: 1 }).raw).toBe('234');
    expect(applyAmountPaste({ prevRaw: '', start: 0, end: 0, text: '1 000,5', locale: FR }).raw).toBe('1000.5');
  });
});
