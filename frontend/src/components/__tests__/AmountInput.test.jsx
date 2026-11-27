import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import AmountInput from '../AmountInput.jsx';

function Host({ initial = '', locale, onValue }) {
  const [v, setV] = useState(initial);
  return (
    <I18nextProvider i18n={i18n}>
      <AmountInput aria-label="Betrag" value={v} locale={locale} onChange={(next) => { setV(next); onValue?.(next); }} />
      <output data-testid="raw">{v}</output>
    </I18nextProvider>
  );
}

const input = () => screen.getByLabelText('Betrag');
const raw = () => screen.getByTestId('raw').textContent;
// Tippen eines Zeichens am Ende, wie der Browser es meldet
const typeChar = (ch) => {
  const el = input();
  fireEvent.input(el, { target: { value: el.value + ch }, inputType: 'insertText', data: ch });
};

describe('AmountInput', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('zeigt Tausendertrenner beim Tippen, der Wert bleibt roh', () => {
    render(<Host locale="de" />);
    for (const ch of '1234567,5') typeChar(ch);
    expect(input().value).toBe('1.234.567,5');
    expect(raw()).toBe('1234567.5');
  });

  it('Schweiz: Apostroph als Tausendertrenner, Komma-Taste wird Dezimalpunkt', () => {
    render(<Host locale="de-CH" />);
    for (const ch of '12345,25') typeChar(ch);
    expect(raw()).toBe('12345.25');
    expect(input().value).toMatch(/^12['’]345\.25$/);
  });

  it('gespeicherter Wert wird gruppiert angezeigt', () => {
    render(<Host locale="de" initial="9876543.21" />);
    expect(input().value).toBe('9.876.543,21');
  });

  it('mehrdeutiges Einfuegen: Hinweis, Wert bleibt; naechste gueltige Eingabe raeumt den Hinweis weg', () => {
    const onValue = vi.fn();
    render(<Host locale="de" initial="7" onValue={onValue} />);
    fireEvent.change(input(), { target: { value: '1.000' } });
    expect(raw()).toBe('7');
    expect(input().value).toBe('7');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('Nicht eindeutig');
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(onValue).not.toHaveBeenCalled();
    fireEvent.change(input(), { target: { value: '1.000,5' } });
    expect(raw()).toBe('1000.5');
    expect(screen.queryByTestId('amount-input-error')).toBeNull();
  });

  it('Gegenprobe: mehr als 7 Nachkommastellen und Buchstaben werden abgelehnt', () => {
    render(<Host locale="de" initial="1.1234567" />);
    typeChar('8');
    expect(raw()).toBe('1.1234567');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('7 Nachkommastellen');
    typeChar('x');
    expect(raw()).toBe('1.1234567');
  });

  it('Einfuegen aus der Zwischenablage ueber den ganzen Inhalt: mehrdeutig wird abgelehnt, eindeutig uebernommen', () => {
    render(<Host locale="de" initial="12345.5" />);
    const el = input();
    el.setSelectionRange(0, el.value.length);
    fireEvent.paste(el, { clipboardData: { getData: () => '1.000' } });
    expect(raw()).toBe('12345.5');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('Nicht eindeutig');
    el.setSelectionRange(0, el.value.length);
    fireEvent.paste(el, { clipboardData: { getData: () => '1.000,25' } });
    expect(raw()).toBe('1000.25');
    expect(input().value).toBe('1.000,25');
  });

  it('Ausfuellen wie Playwright und Tests (ganzer Inhalt auf einmal)', () => {
    render(<Host locale="de" />);
    fireEvent.change(input(), { target: { value: '0.5' } });
    expect(raw()).toBe('0.5');
    fireEvent.change(input(), { target: { value: '' } });
    expect(raw()).toBe('');
  });
});
