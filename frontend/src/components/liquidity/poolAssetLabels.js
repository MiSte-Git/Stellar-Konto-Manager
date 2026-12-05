// Namen der beiden Pool-Assets fuer die ganze Pool-Ansicht (Titel, Fakten, Position, Gebuehren, Kursverlauf; Review
// LG-9, LG-10). Nur natives XLM heisst XLM. Ein Token mit einem Code wie XLM (XLM, LUMEN, LUMENS, STELLAR; nativeLookalike.js) und zwei Seiten
// mit gleichem Code (ebenso) tragen den Issuer in der Schreibweise der Reserven (formatAssetLabelWithIssuer,
// CODE:GABCDEFG...STUVWXYZ, 8+8 Zeichen). Sind die beiden Namen dann noch gleich (absichtlich aehnliche Issuer), steht
// der volle Issuer da. Keine Bewertung, nur eindeutige Namen.
// Nimmt alle Asset-Formen (SDK, Horizon, eigene Objekte mit isNative als Wert, z. B. aus dem Verlauf; Review NL-6).
import { shortenKey } from '../trading/assetSearchUtils.js';
import { assetCodeOf, assetIssuerOf, isNativeAsset, isNativeLookalike } from '../../utils/stellar/nativeLookalike.js';

const withIssuer = (code, issuer) => (issuer ? `${code}:${shortenKey(issuer)}` : code);

/**
 * { labelA, labelB } fuer zwei Assets (SDK oder Horizon-Form); symmetrisch. nativeLabel: Name fuer natives XLM, wenn
 * die andere Seite ein Lookalike ist (XLM (nativ), Text aus i18n); sonst heisst natives XLM schlicht XLM.
 */
export function poolAssetLabels(assetA, assetB, { nativeLabel = 'XLM' } = {}) {
  const native = (a) => !!a && typeof a === 'object' && isNativeAsset(a);
  const codeA = !assetA || native(assetA) ? '' : assetCodeOf(assetA);
  const codeB = !assetB || native(assetB) ? '' : assetCodeOf(assetB);
  const sameCode = !!codeA && !!codeB && codeA.toUpperCase() === codeB.toUpperCase();
  const label = (asset, code, other) => {
    // Fehlendes oder unlesbares Asset heisst nicht XLM; natives XLM nur an der Identitaet (Review NL-5, NL-11)
    if (!asset) return '–';
    if (native(asset)) return isNativeLookalike(other) ? nativeLabel : 'XLM';
    if (!code) return '–';
    return sameCode || isNativeLookalike(asset) ? withIssuer(code, assetIssuerOf(asset)) : code;
  };
  let labelA = label(assetA, codeA, assetB);
  let labelB = label(assetB, codeB, assetA);
  if (labelA === labelB && codeA && codeB) {
    labelA = `${codeA}:${assetIssuerOf(assetA)}`;
    labelB = `${codeB}:${assetIssuerOf(assetB)}`;
  }
  return { labelA, labelB };
}
