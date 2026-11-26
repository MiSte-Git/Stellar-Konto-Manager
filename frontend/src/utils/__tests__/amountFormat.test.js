import { formatAmount, formatAmountUnit, numberSeparators } from '../amountFormat.js';

describe('formatAmount: Tausendertrenner nach App-Sprache, exakt', () => {
  it('gruppiert grosse Betraege in de und en', () => {
    expect(formatAmount('12345678901.23', 'de')).toBe('12.345.678.901,23');
    expect(formatAmount('12345678901.23', 'en')).toBe('12,345,678,901.23');
  });

  it('rundet lange Betraege nicht ueber Gleitkomma', () => {
    // als Zahl waere das 12345678901.123457 (17 Stellen)
    expect(formatAmount('12345678901.1234567', 'de')).toBe('12.345.678.901,1234567');
    expect(formatAmount('922337203685.4775807', 'en')).toBe('922,337,203,685.4775807');
  });

  it('Horizon-Text ohne Nullen am Ende, kleine Betraege bleiben sichtbar', () => {
    expect(formatAmount('100.0000000', 'de')).toBe('100');
    expect(formatAmount('0.0000001', 'de')).toBe('0,0000001');
    expect(formatAmount('1000.5000000', 'de')).toBe('1.000,5');
  });

  it('minFractionDigits und Rundung bei weniger Stellen', () => {
    expect(formatAmount('5', 'de', { minFractionDigits: 2 })).toBe('5,00');
    expect(formatAmount('1.005', 'de', { maxFractionDigits: 2 })).toBe('1,01');
    expect(formatAmount('9.999', 'de', { maxFractionDigits: 2 })).toBe('10');
    expect(formatAmount('999999.996', 'en', { maxFractionDigits: 2 })).toBe('1,000,000');
  });

  it('Zahlen und BigInt', () => {
    expect(formatAmount(1234.5, 'de')).toBe('1.234,5');
    expect(formatAmount(1e-7, 'de')).toBe('0,0000001');
    expect(formatAmount(10n ** 12n, 'de')).toBe('1.000.000.000.000');
  });

  it('Vorzeichen, aber kein -0', () => {
    expect(formatAmount('-1234.5', 'de')).toBe('-1.234,5');
    expect(formatAmount('-0.00000001', 'de')).toBe('0');
  });

  it('Gegenprobe: ungueltige Eingaben ergeben den Fallback, nie eine erfundene Zahl', () => {
    expect(formatAmount('abc', 'de')).toBe('—');
    expect(formatAmount('1e5', 'de')).toBe('—');
    expect(formatAmount('1.000,5', 'de')).toBe('—');
    expect(formatAmount(NaN, 'de')).toBe('—');
    expect(formatAmount(null, 'de', { fallback: '' })).toBe('');
    expect(formatAmountUnit('x', 'XLM', 'de')).toBe('—');
  });

  it('mit Einheit und Trennzeichen je Sprache', () => {
    expect(formatAmountUnit('2500', 'XLM', 'de')).toBe('2.500 XLM');
    expect(numberSeparators('de')).toEqual({ group: '.', decimal: ',' });
    expect(numberSeparators('en')).toEqual({ group: ',', decimal: '.' });
  });
});
