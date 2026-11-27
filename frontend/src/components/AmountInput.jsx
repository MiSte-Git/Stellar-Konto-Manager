import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale, numberSeparators } from '../utils/amountFormat.js';
import {
  applyAmountEdit, applyAmountPaste, applyAmountReplace, canonicalAmount, caretInDisplay, displayFromRaw, rawFromValue,
} from '../utils/amountInput.js';

/**
 * Betragsfeld mit Tausendertrennern live beim Tippen (Regeln in utils/amountInput.js).
 * value und onChange arbeiten mit dem rohen Wert ('1234.5'); angezeigt wird nach numberLocale.
 * Beim Verlassen und bei Werten von aussen (Altbestand, Verlauf) meldet das Feld den kanonischen Wert
 * nach oben, damit Anzeige und Elternzustand gleich sind (AI-7, AI-8). Abgelehnte Eingaben aendern den
 * Wert nicht und zeigen den Grund. showHint false: der Elternteil zeigt den Hinweis selbst unter hintId
 * (onErrorChange liefert den Fehler). Weitere Props gehen ans input (className, aria-label, ...).
 */
export default function AmountInput({
  value, onChange, locale: localeProp, hintClassName = '', showHint = true, hintId: hintIdProp, onErrorChange,
  'aria-describedby': describedBy, onBlur, onPaste, onDrop, ...rest
}) {
  const { t, i18n } = useTranslation(['common']);
  const locale = localeProp || numberLocale(i18n);
  const raw = rawFromValue(value);
  const display = displayFromRaw(raw, locale);
  const inputRef = useRef(null);
  const pendingCaret = useRef(null);
  // null: auch der erste Wert (Entwurf, Altbestand) wird geprueft
  const lastEmitted = useRef(null);
  const [error, setErrorState] = useState('');
  const [errorSeq, setErrorSeq] = useState(0);
  const [, force] = useState(0);
  const ownHintId = useId();
  const hintId = hintIdProp || ownHintId;

  const setError = (next) => {
    setErrorState(next);
    if (next) setErrorSeq((n) => n + 1); // gleicher Fehler erneut: neu ansagen (AI-11)
    onErrorChange?.(next);
  };

  const emit = (next) => {
    lastEmitted.current = next;
    onChange?.(next);
  };

  // Wert von aussen (Loeschen-X, Verlauf, Zuruecksetzen, Altbestand): Hinweis weg (AI-10) und, wenn das
  // Feld nicht bearbeitet wird, den kanonischen Wert nach oben melden (AI-8). Unlesbares wird leer, mit Hinweis.
  useEffect(() => {
    const current = String(value ?? '');
    if (current === lastEmitted.current) return;
    lastEmitted.current = current;
    if (error) setError('');
    if (inputRef.current && document.activeElement === inputRef.current) return;
    const canon = canonicalAmount(current);
    if (canon !== current) {
      if (!canon && current.trim()) setError('invalid');
      emit(canon);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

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
    if (error) setError('');
    pendingCaret.current = caretInDisplay(displayFromRaw(result.raw, locale), result.caretRaw, locale);
    if (result.raw !== raw) emit(result.raw);
    else force((n) => n + 1);
  };

  // Einfuegen selbst behandeln: Der eingefuegte Text wird fuer sich gelesen (1.000 ist mehrdeutig).
  const handlePaste = (e) => {
    onPaste?.(e);
    const text = e.clipboardData?.getData('text');
    if (text == null || e.defaultPrevented) return;
    e.preventDefault();
    const el = e.target;
    apply(applyAmountPaste({ prevRaw: raw, start: el.selectionStart, end: el.selectionEnd, text, locale }), el.selectionStart ?? display.length);
  };

  // Ablegen per Ziehen gesperrt: Herkunft und Lesart unklar (AI-3). Einfuegen geht.
  const handleDrop = (e) => {
    onDrop?.(e);
    e.preventDefault();
  };

  const handleChange = (e) => {
    const nextText = e.target.value;
    const inputType = e.nativeEvent?.inputType || '';
    const data = e.nativeEvent?.data;
    const caret = e.target.selectionStart ?? null;
    // Ganzer Inhalt auf einmal: Ausfuellen (ohne inputType), Ersatztext, Playwright fill
    const replaceAll = !inputType || inputType === 'insertReplacementText'
      || (inputType === 'insertText' && typeof data === 'string' && data.length > 1 && data === nextText);
    if (inputType === 'insertFromDrop') { apply({ error: 'invalid', raw }, display.length); return; }
    const result = replaceAll
      ? applyAmountReplace({ prevRaw: raw, text: nextText })
      : applyAmountEdit({ prevRaw: raw, nextText, locale, inputType, caret });
    // Abgelehnt: Cursor dorthin, wo er vor der Eingabe stand.
    const caretBefore = Math.max(0, (caret ?? display.length) - Math.max(0, nextText.length - display.length));
    apply(result, caretBefore);
  };

  // Beim Verlassen kanonisch: '1234,' -> 1234, ',5' -> 0,5, '000.5' -> 0,5 (AI-4, AI-7).
  const handleBlur = (e) => {
    const canon = canonicalAmount(raw);
    if (canon !== raw) emit(canon);
    onBlur?.(e);
  };

  const { decimal } = numberSeparators(locale);
  const hintText = error ? t(`common:amountInput.${error}`, { decimal }) : '';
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
        onDrop={handleDrop}
        onBlur={handleBlur}
        aria-invalid={error ? true : rest['aria-invalid']}
        aria-describedby={[describedBy, error ? hintId : null].filter(Boolean).join(' ') || undefined}
      />
      {showHint && (
        // Live-Region steht immer im DOM, damit Screenreader die Meldung ansagen (AI-11)
        <span id={hintId} role="status" className={hintText ? `mt-1 block text-xs text-red-700 dark:text-red-300 ${hintClassName}` : 'sr-only'} data-testid={hintText ? 'amount-input-error' : undefined}>
          {hintText && <span key={errorSeq}>{hintText}</span>}
        </span>
      )}
    </>
  );
}
