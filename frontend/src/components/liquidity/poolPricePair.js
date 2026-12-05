// Richtung des Kursverlaufs fuer ein Pool-Paar (LP-Graph 05.12.). Ist XLM eine Seite, steht der Kurs wie auf der
// Token-Seite als XLM je 1 Token (gleiche Abfrage, gleicher Cache, Volumen in XLM). Sonst B je 1 A in der Reihenfolge
// des Pools, umkehrbar.
// Beschriftung (Review LG-1, LG-3): Nur natives XLM heisst XLM. Ein Token mit dem Code XLM (auch xlm) traegt immer
// den gekuerzten Issuer, egal was die andere Seite ist, damit sein Verlauf nicht wie der echte XLM-Kurs aussieht.
// Tragen beide Seiten denselben Code, bekommen beide den Issuer. Form CODE-GABC…WXYZ wie im Pfad der Detailseite,
// ohne Klammern, weil die Labels in Spaltenkoepfen selbst in Klammern stehen. Ob der Gegenwert natives XLM ist,
// entscheidet counter === null, nie der Text.
import { shortenAddress } from '../../utils/stellar/walletSummary.js';

function isNative(asset) {
  return !!asset && (asset.isNative?.() || asset.asset_type === 'native');
}

function identity(asset) {
  const code = asset.getCode?.() || asset.code || asset.asset_code || '';
  const issuer = asset.getIssuer?.() || asset.issuer || asset.asset_issuer || '';
  return code && issuer ? { code, issuer } : null;
}

const withIssuer = (id) => `${id.code}-${shortenAddress(id.issuer, 4, 4)}`;

/** Schluessel eines Paars fuer React und Hooks: Basis und Gegenwert (native fuer XLM). */
export function pairKey(base, counter) {
  return `${base.code}:${base.issuer}|${counter ? `${counter.code}:${counter.issuer}` : 'native'}`;
}

/**
 * { base, counter, baseLabel, counterLabel, labelA, labelB } oder null. base: { code, issuer } (nie XLM),
 * counter: { code, issuer } oder null fuer natives XLM. labelA/labelB: Namen in der Reihenfolge des Pools (neutrale
 * Kopfzeile, Review LG-2).
 */
export function poolPricePair(pool) {
  const a = pool?.assetA;
  const b = pool?.assetB;
  if (!a || !b) return null;
  if (isNative(a) && isNative(b)) return null;
  const idA = isNative(a) ? null : identity(a);
  const idB = isNative(b) ? null : identity(b);
  if ((!isNative(a) && !idA) || (!isNative(b) && !idB)) return null;

  const plain = (id) => (id ? id.code : 'XLM');
  const sameCode = !!idA && !!idB && idA.code === idB.code;
  const label = (id) => {
    if (!id) return 'XLM';
    if (sameCode || id.code.toUpperCase() === 'XLM') return withIssuer(id);
    return plain(id);
  };
  const labelA = label(idA);
  const labelB = label(idB);

  // Mit XLM: Token als Basis, XLM als Gegenwert; sonst A als Basis, B als Gegenwert
  if (!idA) return { base: idB, counter: null, baseLabel: labelB, counterLabel: labelA, labelA, labelB };
  if (!idB) return { base: idA, counter: null, baseLabel: labelA, counterLabel: labelB, labelA, labelB };
  return { base: idA, counter: idB, baseLabel: labelA, counterLabel: labelB, labelA, labelB };
}
