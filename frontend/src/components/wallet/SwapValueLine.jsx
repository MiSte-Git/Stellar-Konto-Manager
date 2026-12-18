import React from 'react';
import { useTranslation } from 'react-i18next';
import { swapValueText } from './swapValueText.js';

/** Zeile unter einem Token in der Assets-Liste. */
export default function SwapValueLine({ value, fmt, fiat }) {
  const { t } = useTranslation(['wallet']);
  const text = swapValueText(t, value, { fmt: (v) => fmt(v, { min: 0, max: 7 }), fiat });
  if (!text) return null;
  return <div className="text-xs tabular-nums text-gray-600 dark:text-gray-300" data-testid="wallet-home-swap-value">{text}</div>;
}
