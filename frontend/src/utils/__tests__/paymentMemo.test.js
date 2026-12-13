import { buildMemo, federationMemoToLocal, formatMemoValue, memoHasEdgeWhitespace } from '../paymentMemo.js';

// Review SF-1: Text-Memo nur aus Leerraum gilt nicht als Memo (Memo-Pflicht SEP-29), Rand-Leerraum bleibt erhalten.
describe('paymentMemo', () => {
  it.each([' ', '   ', ' ', '\t', ' 　 '])('lehnt ein Text-Memo nur aus Leerraum ab (%j)', (blank) => {
    expect(() => buildMemo('text', blank)).toThrow('memoBlank');
  });

  it('leeres Feld und Typ none ergeben kein Memo', () => {
    expect(buildMemo('text', '')).toBeUndefined();
    expect(buildMemo('none', ' x ')).toBeUndefined();
  });

  it('behaelt Rand-Leerraum bytegenau', () => {
    expect(buildMemo('text', ' 12345 ').value).toBe(' 12345 ');
  });

  it('Federation-Memo nur aus Leerraum ist nicht uebernehmbar, mit Rand-Leerraum bytegenau', () => {
    expect(federationMemoToLocal('text', '  ')).toBeNull();
    expect(federationMemoToLocal('text', ' A ')).toEqual({ memoType: 'text', memoVal: ' A ' });
  });

  it('zeigt Rand-Leerraum sichtbar an, nur bei Text', () => {
    expect(formatMemoValue('text', ' A  ')).toBe('␠A␠␠');
    expect(formatMemoValue('text', 'A B')).toBe('A B');
    expect(formatMemoValue('id', ' 42 ')).toBe('42');
    expect(memoHasEdgeWhitespace('text', ' A')).toBe(true);
    expect(memoHasEdgeWhitespace('text', 'A B')).toBe(false);
    expect(memoHasEdgeWhitespace('text', '  ')).toBe(false);
    expect(memoHasEdgeWhitespace('id', ' 1')).toBe(false);
  });
});
