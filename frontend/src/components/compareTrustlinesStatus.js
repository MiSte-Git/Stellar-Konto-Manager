import { trustlineAssetKey } from '../utils/stellar/poolTrustlineUsage.js';

// Status einer gemeinsamen Trustline in "Trustlines vergleichen" (TO-8). Geloescht wird nur in "Meine Trustlines";
// hier wird nur vorgewaehlt, was dort loeschbar ist. Fail-closed: ohne bekannte Pool-Nutzung ist nichts loeschbar.
//   hasBalance: Bestand ungleich 0 (gleiche Regel wie Meine Trustlines: parseFloat(assetBalance) !== 0)
//   checking:   Pool-Nutzung wird noch geladen
//   unknown:    Pool-Nutzung liess sich nicht laden
//   bound:      an eine Pool-Share-Trustline gebunden
//   deletable:  Bestand 0, nicht gebunden
export function compareStatus(tl, usage) {
  if (parseFloat(tl.assetBalance) !== 0) return 'hasBalance';
  if (usage?.status === 'error') return 'unknown';
  if (usage?.status !== 'ready') return 'checking';
  return usage.bound?.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)) ? 'bound' : 'deletable';
}

/** Gemeinsame Trustlines: die des Quellkontos, die das Zielkonto mit gleichem Code und Issuer auch hat. */
export function commonTrustlines(source, destination) {
  const keys = new Set(destination.map((tl) => trustlineAssetKey(tl.assetCode, tl.assetIssuer)));
  return source.filter((tl) => keys.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)));
}
