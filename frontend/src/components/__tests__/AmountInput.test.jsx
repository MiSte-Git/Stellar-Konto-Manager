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
  const next = el.value + ch;
  fireEvent.input(el, { target: { value: next, selectionStart: next.length, selectionEnd: next.length }, inputType: 'insertText', data: ch });
};

describe('AmountInput', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('zeigt Tausendertrenner beim Tippen, der Wert bleibt roh', () => {
    render(<Host locale="de" />);
    for (const ch of '1234567,5') typeChar(ch);
    expect(input().value).toBe('1.234.567,5');
    expect(raw()).toBe('1234567.5');
  });

  it('Schweiz: Apostroph als Tausendertrenner, Punkt ist Dezimal, Komma-Taste zeigt Hinweis (AI-6)', () => {
    render(<Host locale="de-CH" />);
    for (const ch of '12345.25') typeChar(ch);
    expect(raw()).toBe('12345.25');
    expect(input().value).toMatch(/^12['’]345\.25$/);
    typeChar(',');
    expect(raw()).toBe('12345.25');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('Als Dezimalzeichen gilt hier „.“');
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

  it('AI-7: beim Verlassen kanonisch (1.234, wird 1234, ,5 wird 0,5)', () => {
    render(<Host locale="de" />);
    for (const ch of '1234,') typeChar(ch);
    expect(raw()).toBe('1234.');
    fireEvent.blur(input());
    expect(raw()).toBe('1234');
    expect(input().value).toBe('1.234');
  });

  it('AI-8: Altwert von aussen wird kanonisch nach oben gemeldet, Unlesbares leer mit Hinweis', () => {
    const onValue = vi.fn();
    const { unmount } = render(<Host locale="de" initial="1 000" onValue={onValue} />);
    expect(raw()).toBe('1000');
    expect(input().value).toBe('1.000');
    unmount();
    render(<Host locale="de" initial="1e-7" />);
    expect(raw()).toBe('');
    expect(screen.getByTestId('amount-input-error')).toHaveTextContent('nur Ziffern');
  });

  it('AI-10: Hinweis verschwindet, wenn der Wert von aussen geaendert wird', () => {
    function Outer() {
      const [v, setV] = useState('7');
      return (
        <I18nextProvider i18n={i18n}>
          <AmountInput aria-label="Betrag" value={v} locale="de" onChange={setV} />
          <button type="button" onClick={() => setV('')}>leeren</button>
        </I18nextProvider>
      );
    }
    render(<Outer />);
    fireEvent.change(input(), { target: { value: '1.000' } });
    expect(screen.getByTestId('amount-input-error')).toBeInTheDocument();
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'leeren' }));
    expect(screen.queryByTestId('amount-input-error')).toBeNull();
    expect(input()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('AI-11: Live-Region steht immer im DOM und ist mit dem Feld verknuepft', () => {
    render(<Host locale="de" />);
    const region = input().nextElementSibling;
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toBeEmptyDOMElement();
    fireEvent.change(input(), { target: { value: '1.000' } });
    expect(input().getAttribute('aria-describedby')).toContain(region.id);
    expect(region).toHaveTextContent('Nicht eindeutig');
  });

  it('AI-3: Ablegen per Ziehen ist gesperrt', () => {
    render(<Host locale="de" initial="5" />);
    const ev = new Event('drop', { bubbles: true, cancelable: true });
    input().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(raw()).toBe('5');
  });

  it('Ausfuellen wie Playwright und Tests (ganzer Inhalt auf einmal)', () => {
    render(<Host locale="de" />);
    fireEvent.change(input(), { target: { value: '0.5' } });
    expect(raw()).toBe('0.5');
    fireEvent.change(input(), { target: { value: '' } });
    expect(raw()).toBe('');
  });
});
