// Namen der beiden Pool-Assets fuer die ganze Pool-Ansicht (Titel, Fakten, Position, Gebuehren, Kursverlauf; Review
// LG-9, LG-10). Nur natives XLM heisst XLM. Ein Token mit einem Code wie XLM (XLM, LUMEN, LUMENS, STELLAR; nativeLookalike.js) und zwei Seiten
// mit gleichem Code (ebenso) tragen den Issuer in der Schreibweise der Reserven (formatAssetLabelWithIssuer,
// CODE:GABCDEFG...STUVWXYZ, 8+8 Zeichen). Sind die beiden Namen dann noch gleich (absichtlich aehnliche Issuer), steht
// der volle Issuer da. Keine Bewertung, nur eindeutige Namen.
import { formatAssetLabelWithIssuer, getAssetCode, getAssetIssuer } from '../trading/assetSearchUtils.js';
import { isNativeLookalike } from '../../utils/stellar/nativeLookalike.js';

function isNative(asset) {
  return !asset || asset.isNative?.() || asset.asset_type === 'native';
}

/**
 * { labelA, labelB } fuer zwei Assets (SDK oder Horizon-Form); symmetrisch. nativeLabel: Name fuer natives XLM, wenn
 * die andere Seite ein Lookalike ist (XLM (nativ), Text aus i18n); sonst heisst natives XLM schlicht XLM.
 */
export function poolAssetLabels(assetA, assetB, { nativeLabel = 'XLM' } = {}) {
  const codeA = isNative(assetA) ? '' : getAssetCode(assetA);
  const codeB = isNative(assetB) ? '' : getAssetCode(assetB);
  const sameCode = !!codeA && !!codeB && codeA.toUpperCase() === codeB.toUpperCase();
  const label = (asset, code, other) => {
    if (!code) return isNativeLookalike(other) ? nativeLabel : 'XLM';
    return sameCode || isNativeLookalike(asset) ? formatAssetLabelWithIssuer(asset) : code;
  };
  let labelA = label(assetA, codeA, assetB);
  let labelB = label(assetB, codeB, assetA);
  if (labelA === labelB && codeA && codeB) {
    labelA = `${codeA}:${getAssetIssuer(assetA)}`;
    labelB = `${codeB}:${getAssetIssuer(assetB)}`;
  }
  return { labelA, labelB };
}
