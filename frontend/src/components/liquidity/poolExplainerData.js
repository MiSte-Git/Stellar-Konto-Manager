import { LiquidityPoolFeeV18 } from '@stellar/stellar-sdk';

// Daten zur Erklaerung fuer Laien (PoolExplainer.jsx, LP Stufe 4): Abschnitte und Glossar-Links.
export const SECTIONS = ['deposit', 'shares', 'fees', 'impermanentLoss', 'priceRisk', 'withdraw'];
export const GLOSSARY_TERMS = ['liquidityPool', 'poolShares', 'trustline', 'impermanentLoss'];

// Nur eine ganze Zahl von 1 bis 10000 bps gilt; null, '', 0, negativ, Text oder Bruch -> Protokollwert (ST4-2).
export function explainerFeeBps(feeBps) {
  return Number.isInteger(feeBps) && feeBps > 0 && feeBps <= 10000 ? feeBps : LiquidityPoolFeeV18;
}
