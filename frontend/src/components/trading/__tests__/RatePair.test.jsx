import React from 'react';
import { render, screen } from '@testing-library/react';
import RatePair from '../RatePair.jsx';
import { formatRateValue, invertRate, rateLines, ratesFromOffer } from '../rateFormat.js';

describe('RatePair: Kurs in beide Richtungen', () => {
  it('zeigt beide Zeilen mit Einheiten, Kehrwert aus rate', () => {
    expect(rateLines({ base: 'XLM', quote: 'USDC', rate: 0.25, locale: 'de' })).toEqual(['1 XLM = 0,25 USDC', '1 USDC = 4 XLM']);
  });

  it('nutzt einen genaueren Kehrwert, wenn gegeben', () => {
    expect(rateLines({ base: 'A', quote: 'B', rate: 3, inverse: 0.3333334, locale: 'de' })[1]).toBe('1 B = 0,3333334 A');
  });

  it('gruppiert nach App-Sprache und rundet den Ganzzahlteil nicht', () => {
    expect(formatRateValue(1234567.126, 'de')).toBe('1.234.567,13');
    expect(formatRateValue(1234567.5, 'en')).toBe('1,234,567.5');
    expect(formatRateValue(12.12345678, 'de')).toBe('12,1234568');
  });

  it('kleine Kurse behalten 7 signifikante Stellen statt 0', () => {
    expect(formatRateValue(0.0000012345678, 'de')).toBe('0,000001234568');
  });

  it('Gegenprobe: ungueltig, 0 oder negativ ergibt einen Strich, keinen Kehrwert', () => {
    expect(invertRate(0)).toBeNull();
    expect(invertRate(-2)).toBeNull();
    expect(invertRate('x')).toBeNull();
    expect(rateLines({ base: 'A', quote: 'B', rate: 0, locale: 'de' })).toEqual(['1 A = —', '1 B = —']);
    expect(rateLines({ base: 'A', quote: 'B', rate: Infinity, locale: 'de' })).toEqual(['1 A = —', '1 B = —']);
  });

  it('nimmt eine eigene Formatierung, aber nie fuer ungueltige Werte', () => {
    const format = (v) => `#${v}`;
    expect(rateLines({ base: 'A', quote: 'B', rate: 2, format })).toEqual(['1 A = #2 B', '1 B = #0.5 A']);
    expect(rateLines({ base: 'A', quote: 'B', rate: 0, format })).toEqual(['1 A = —', '1 B = —']);
  });

  it('ratesFromOffer nimmt price_r exakt, sonst price', () => {
    expect(ratesFromOffer({ price: '0.3333333', price_r: { n: 1, d: 3 } })).toEqual({ rate: 1 / 3, inverse: 3 });
    expect(ratesFromOffer({ price: '2.5' })).toEqual({ rate: 2.5, inverse: undefined });
    expect(ratesFromOffer({ price: '2.5', price_r: { n: 0, d: 1 } })).toEqual({ rate: 2.5, inverse: undefined });
  });

  it('rendert zwei Zeilen', () => {
    render(<RatePair base="XLM" quote="EURC" rate={2} locale="de" testId="rp" />);
    const el = screen.getByTestId('rp');
    expect(el.children).toHaveLength(2);
    expect(el.children[0].textContent).toBe('1 XLM = 2 EURC');
    expect(el.children[1].textContent).toBe('1 EURC = 0,5 XLM');
  });
});
