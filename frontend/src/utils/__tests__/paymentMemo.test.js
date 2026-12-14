import { buildMemo, federationMemoToLocal, formatMemoValue, isBlankTextMemo, memoHasInvisibleChars } from '../paymentMemo.js';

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
