import { buildMemo, federationMemoToLocal, formatMemoValue, hasLoneSurrogate, isBlankTextMemo, memoHasInvisibleChars } from '../paymentMemo.js';

// Review SF-1 und SFR-4: Text-Memo ohne sichtbares Zeichen gilt nicht als Memo (Memo-Pflicht SEP-29),
// alle anderen Werte bleiben bytegenau; die Anzeige macht unsichtbare Zeichen eindeutig sichtbar.
describe('paymentMemo', () => {
  it.each([' ', '   ', ' ', '\t', ' 　 ', '\u0085', '​', '﻿', '⁠', '⠀', 'ㅤ', '​ ⠀'])(
    'lehnt ein Text-Memo ohne sichtbares Zeichen ab (%j)', (blank) => {
      expect(isBlankTextMemo(blank)).toBe(true);
      expect(() => buildMemo('text', blank)).toThrow('memoBlank');
    },
  );

  it('leeres Feld und Typ none ergeben kein Memo', () => {
    expect(buildMemo('text', '')).toBeUndefined();
    expect(buildMemo('none', ' x ')).toBeUndefined();
    expect(isBlankTextMemo('')).toBe(false);
  });

  it('behaelt unsichtbare Zeichen neben sichtbaren bytegenau', () => {
    expect(buildMemo('text', ' 12345 ').value).toBe(' 12345 ');
    expect(buildMemo('text', 'A​').value).toBe('A​');
  });

  it('Federation-Memo ohne sichtbares Zeichen ist nicht uebernehmbar, sonst bytegenau', () => {
    expect(federationMemoToLocal('text', '  ')).toBeNull();
    expect(federationMemoToLocal('text', '​')).toBeNull();
    expect(federationMemoToLocal('text', ' A ')).toEqual({ memoType: 'text', memoVal: ' A ' });
  });

  it('zeigt Leerraum am Rand und unsichtbare Zeichen als Code, eindeutig je Zeichen', () => {
    const shown = [' A ', ' A ', '\tA\t', '␠A␠'].map((v) => formatMemoValue('text', v));
    expect(shown).toEqual(['⟨U+0020⟩A⟨U+0020⟩', '⟨U+00A0⟩A⟨U+00A0⟩', '⟨U+0009⟩A⟨U+0009⟩', '␠A␠']);
    expect(new Set(shown).size).toBe(4);
    expect(formatMemoValue('text', 'A​B')).toBe('A⟨U+200B⟩B');
    expect(formatMemoValue('text', 'A B')).toBe('A B');
    expect(formatMemoValue('text', 'A B')).toBe('A⟨U+00A0⟩B');
    // Ein echtes Markierungszeichen wird selbst als Code gezeigt.
    expect(formatMemoValue('text', '⟨U+0020⟩')).toBe('⟨U+27E8⟩U+0020⟩');
    expect(formatMemoValue('id', ' 42 ')).toBe('42');
  });

  it('Hinweis am Feld nur bei Leerraum am Rand oder unsichtbaren Zeichen', () => {
    expect(memoHasInvisibleChars('text', ' A')).toBe(true);
    expect(memoHasInvisibleChars('text', 'A​')).toBe(true);
    expect(memoHasInvisibleChars('text', 'A B')).toBe(false);
    expect(memoHasInvisibleChars('text', '⟨x')).toBe(false);
    expect(memoHasInvisibleChars('text', '  ')).toBe(false);
    expect(memoHasInvisibleChars('id', ' 1')).toBe(false);
  });
});

// Review SFX-4: Default_Ignorable-Zeichen (U+034F, Variation Selectors) zaehlen als unsichtbar. Nur ganz unsichtbare
// Werte sind kein Memo; Mischungen mit sichtbaren Zeichen bleiben bytegenau und werden in der Anzeige markiert.
describe('paymentMemo: Default_Ignorable (SFX-4)', () => {
  it.each(['͏', '️', '\u{E0100}', '͏️ ', '឴', '᠋'])('ganz unsichtbar (%j): memoBlank', (blank) => {
    expect(isBlankTextMemo(blank)).toBe(true);
    expect(() => buildMemo('text', blank)).toThrow('memoBlank');
  });

  it('A mit angehaengtem U+034F bleibt gueltig, bytegenau, und ist in der Anzeige markiert', () => {
    const value = 'A͏';
    expect(buildMemo('text', value).value.toString('utf8')).toBe(value);
    expect(formatMemoValue('text', value)).toBe('A⟨U+034F⟩');
    expect(memoHasInvisibleChars('text', value)).toBe(true);
  });

  it.each([
    ['Emoji mit Variation Selector', '❤️', '❤⟨U+FE0F⟩'],
    ['Emoji-Folge mit ZWJ', '\u{1F469}‍\u{1F4BB}', '\u{1F469}⟨U+200D⟩\u{1F4BB}'],
    ['Akzent kombinierend', 'Á', 'Á'],
    ['Akzent vorkomponiert', 'Á', 'Á'],
  ])('%s: gueltig, Bytes erhalten', (_n, value, shown) => {
    expect(isBlankTextMemo(value)).toBe(false);
    expect(buildMemo('text', value).value.toString('utf8')).toBe(value);
    expect(formatMemoValue('text', value)).toBe(shown);
  });

  it('Federation-Vorgabe nur aus U+FE0F wird nicht uebernommen', () => {
    expect(federationMemoToLocal('text', '️')).toBeNull();
  });
});

// Review SFX-8: Mehrere Leerzeichen hintereinander sind in jeder Anzeige eindeutig, ein einzelnes bleibt.
describe('paymentMemo: innere Leerzeichen (SFX-8)', () => {
  it('A B und A  B werden verschieden angezeigt', () => {
    expect(formatMemoValue('text', 'A B')).toBe('A B');
    expect(formatMemoValue('text', 'A  B')).toBe('A⟨U+0020⟩⟨U+0020⟩B');
    expect(formatMemoValue('text', 'A   B')).toBe('A⟨U+0020⟩⟨U+0020⟩⟨U+0020⟩B');
    expect(memoHasInvisibleChars('text', 'A  B')).toBe(true);
    expect(memoHasInvisibleChars('text', 'A B C')).toBe(false);
  });
});

// Review SFX-9: Ein einzelnes Surrogat wuerde als UTF-8 zu U+FFFD und ergaebe dasselbe Memo-XDR wie U+FFFD selbst.
describe('paymentMemo: einzelnes Surrogat (SFX-9)', () => {
  it.each(['\uD800', '\uDC00', 'A\uD800B', '\uDBFF'])('ungueltiges UTF-16 (%j): memoInvalid, kein Verlauf', (value) => {
    expect(hasLoneSurrogate(value)).toBe(true);
    expect(() => buildMemo('text', value)).toThrow('memoInvalid');
    expect(federationMemoToLocal('text', value)).toBeNull();
  });

  it('gueltiges Paar und U+FFFD bleiben gueltig', () => {
    expect(hasLoneSurrogate('\u{1F600}')).toBe(false);
    expect(buildMemo('text', '\u{1F600}').value.toString('utf8')).toBe('\u{1F600}');
    expect(hasLoneSurrogate('�')).toBe(false);
    expect(buildMemo('text', '�').value.toString('utf8')).toBe('�');
  });
});
