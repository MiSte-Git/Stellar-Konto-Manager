import React from 'react';
import { rateLines } from './rateFormat.js';

// Zwei Zeilen 1 A = x B und 1 B = y A, Logik in rateFormat.js.
export default function RatePair({ base, quote, rate, inverse, locale, format, className = '', secondClassName = '', testId }) {
  const [first, second] = rateLines({ base, quote, rate, inverse, locale, format });
  return (
    <span className={`block ${className}`} data-testid={testId}>
      <span className="block">{first}</span>
      <span className={`block ${secondClassName}`}>{second}</span>
    </span>
  );
}
