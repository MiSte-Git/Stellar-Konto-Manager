// Richtung des Kursverlaufs fuer ein Pool-Paar (LP-Graph 05.12.). Ist XLM eine Seite, steht der Kurs wie auf der
// Token-Seite als XLM je 1 Token (gleiche Abfrage, gleicher Cache, Volumen in XLM). Sonst B je 1 A in der Reihenfolge
// des Pools, umkehrbar.
// Beschriftung (Review LG-1, LG-3, LG-9, LG-10): Namen aus poolAssetLabels, dieselben wie im Rest der Pool-Ansicht.
// Ob der Gegenwert natives XLM ist, entscheidet counter === null, nie der Text. Ein Asset, das das SDK nicht annimmt,
// ergibt null (Abschnitt fehlt, wie im Trading; Review LG-8).
import { isValidAssetIdentity } from '../../utils/assetDetailRoute.js';
import { poolAssetLabels } from './poolAssetLabels.js';

function isNative(asset) {
  return !!asset && (asset.isNative?.() || asset.asset_type === 'native');
}

function identity(asset) {
  const code = asset.getCode?.() || asset.code || asset.asset_code || '';
  const issuer = asset.getIssuer?.() || asset.issuer || asset.asset_issuer || '';
  return isValidAssetIdentity(code, issuer) ? { code, issuer } : null;
}

/** Schluessel eines Paars fuer React und Hooks: Basis und Gegenwert (native fuer XLM). */
export function pairKey(base, counter) {
  return `${base.code}:${base.issuer}|${counter ? `${counter.code}:${counter.issuer}` : 'native'}`;
}

/**
 * { base, counter, baseLabel, counterLabel, labelA, labelB } oder null. base: { code, issuer } (nie XLM),
 * counter: { code, issuer } oder null fuer natives XLM. labelA/labelB: Namen in der Reihenfolge des Pools (neutrale
 * Kopfzeile, Review LG-2).
 */
export function poolPricePair(pool, { nativeLabel = 'XLM' } = {}) {
  const a = pool?.assetA;
  const b = pool?.assetB;
  if (!a || !b) return null;
  if (isNative(a) && isNative(b)) return null;
  const idA = isNative(a) ? null : identity(a);
  const idB = isNative(b) ? null : identity(b);
  if ((!isNative(a) && !idA) || (!isNative(b) && !idB)) return null;

  // Kopfzeile mit XLM (nativ) neben einem Lookalike; als Einheit im Verlauf bleibt natives XLM schlicht XLM, die
  // Texte dafuer haengen an counterNative (sonst geschachtelte Klammern in Spaltenkoepfen, Review LG-3)
  const { labelA, labelB } = poolAssetLabels(a, b, { nativeLabel });
  const plainA = idA ? labelA : 'XLM';
  const plainB = idB ? labelB : 'XLM';

  // Mit XLM: Token als Basis, XLM als Gegenwert; sonst A als Basis, B als Gegenwert
  if (!idA) return { base: idB, counter: null, baseLabel: labelB, counterLabel: plainA, labelA, labelB };
  if (!idB) return { base: idA, counter: null, baseLabel: labelA, counterLabel: plainB, labelA, labelB };
  return { base: idA, counter: idB, baseLabel: labelA, counterLabel: labelB, labelA, labelB };
}
