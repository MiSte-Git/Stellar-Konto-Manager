import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../utils/amountFormat.js';
import { applyAmountEdit, applyAmountPaste, applyAmountReplace, caretInDisplay, displayFromRaw, rawFromValue } from '../utils/amountInput.js';

/**
 * Betragsfeld mit Tausendertrennern live beim Tippen (Regeln in utils/amountInput.js).
 * value und onChange arbeiten mit dem rohen Wert ('1234.5'); angezeigt wird nach numberLocale.
 * Abgelehnte Eingaben (mehrdeutig, mehr als 7 Nachkommastellen, ungueltige Zeichen) aendern den Wert
 * nicht und zeigen den Grund unter dem Feld. Weitere Props gehen ans input (className, aria-label, ...).
 */
export default function AmountInput({ value, onChange, locale: localeProp, hintClassName = '', showHint = true, onErrorChange, 'aria-describedby': describedBy, ...rest }) {
  const { t, i18n } = useTranslation(['common']);
  const locale = localeProp || numberLocale(i18n);
  const raw = rawFromValue(value);
  const display = displayFromRaw(raw, locale);
  const inputRef = useRef(null);
  const pendingCaret = useRef(null);
  const [error, setErrorState] = useState('');
  // onErrorChange: fuer Felder, die den Hinweis selbst anzeigen (showHint false), z. B. mit Vorschlagsliste.
  const setError = (next) => {
    setErrorState(next);
    if (next !== error) onErrorChange?.(next);
  };
  const [, force] = useState(0);
  const hintId = useId();

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (pendingCaret.current == null || !el || document.activeElement !== el) return;
    const pos = Math.min(pendingCaret.current, el.value.length);
    pendingCaret.current = null;
    try { el.setSelectionRange(pos, pos); } catch { /* noop */ }
  });

  const apply = (result, caretOnError) => {
    if (result.error) {
      pendingCaret.current = caretOnError;
      setError(result.error);
      force((n) => n + 1);
      return;
    }
    setError('');
    pendingCaret.current = caretInDisplay(displayFromRaw(result.raw, locale), result.caretRaw, locale);
    if (result.raw !== raw) onChange?.(result.raw);
    else force((n) => n + 1);
  };

  // Einfuegen selbst behandeln: Der eingefuegte Text wird fuer sich gelesen (1.000 ist mehrdeutig),
  // nicht als Teil des neuen Feldinhalts.
  const handlePaste = (e) => {
    const text = e.clipboardData?.getData('text');
    rest.onPaste?.(e);
    if (text == null || e.defaultPrevented) return;
    e.preventDefault();
    const el = e.target;
    apply(applyAmountPaste({ prevRaw: raw, start: el.selectionStart, end: el.selectionEnd, text, locale }), el.selectionStart ?? display.length);
  };

  const handleChange = (e) => {
    const nextText = e.target.value;
    const inputType = e.nativeEvent?.inputType || '';
    const data = e.nativeEvent?.data;
    // Ganzer Inhalt auf einmal: Ausfuellen (ohne inputType), Ersatztext, Playwright fill
    const replaceAll = !inputType || inputType === 'insertReplacementText'
      || (inputType === 'insertText' && typeof data === 'string' && data.length > 1 && data === nextText);
    const result = replaceAll
      ? applyAmountReplace({ prevRaw: raw, text: nextText })
      : applyAmountEdit({ prevRaw: raw, nextText, locale, inputType });
    if (result.error) {
      // Alter Wert bleibt; Cursor dorthin, wo er vor der Eingabe stand.
      const caret = e.target.selectionStart ?? display.length;
      pendingCaret.current = Math.max(0, caret - Math.max(0, nextText.length - display.length));
      setError(result.error);
      force((n) => n + 1);
      return;
    }
    setError('');
    pendingCaret.current = caretInDisplay(displayFromRaw(result.raw, locale), result.caretRaw, locale);
    if (result.raw !== raw) onChange?.(result.raw);
    else force((n) => n + 1);
  };

  return (
    <>
      <input
        {...rest}
        ref={inputRef}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={display}
        onChange={handleChange}
        onPaste={handlePaste}
        aria-invalid={error ? true : rest['aria-invalid']}
        aria-describedby={[describedBy, error && showHint ? hintId : null].filter(Boolean).join(' ') || undefined}
      />
      {error && showHint && (
        <span id={hintId} role="status" className={`mt-1 block text-xs text-red-700 dark:text-red-300 ${hintClassName}`} data-testid="amount-input-error">
          {t(`common:amountInput.${error}`)}
        </span>
      )}
    </>
  );
}
