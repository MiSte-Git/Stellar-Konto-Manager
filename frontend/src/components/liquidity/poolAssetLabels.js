// Namen der beiden Pool-Assets fuer die ganze Pool-Ansicht (Titel, Fakten, Position, Gebuehren, Kursverlauf; Review
// LG-9, LG-10). Nur natives XLM heisst XLM. Ein Token mit dem Code XLM (Gross-/Kleinschreibung egal) und zwei Seiten
// mit gleichem Code (ebenso) tragen den Issuer in der Schreibweise der Reserven (formatAssetLabelWithIssuer,
// CODE:GABCDEFG...STUVWXYZ, 8+8 Zeichen). Sind die beiden Namen dann noch gleich (absichtlich aehnliche Issuer), steht
// der volle Issuer da. Keine Bewertung, nur eindeutige Namen.
import { formatAssetLabelWithIssuer, getAssetCode, getAssetIssuer } from '../trading/assetSearchUtils.js';

function isNative(asset) {
  return !asset || asset.isNative?.() || asset.asset_type === 'native';
}

/** { labelA, labelB } fuer zwei Assets (SDK oder Horizon-Form); symmetrisch. */
export function poolAssetLabels(assetA, assetB) {
  const codeA = isNative(assetA) ? '' : getAssetCode(assetA);
  const codeB = isNative(assetB) ? '' : getAssetCode(assetB);
  const sameCode = !!codeA && !!codeB && codeA.toUpperCase() === codeB.toUpperCase();
  const label = (asset, code) => {
    if (!code) return 'XLM';
    return sameCode || code.toUpperCase() === 'XLM' ? formatAssetLabelWithIssuer(asset) : code;
  };
  let labelA = label(assetA, codeA);
  let labelB = label(assetB, codeB);
  if (labelA === labelB && codeA && codeB) {
    labelA = `${codeA}:${getAssetIssuer(assetA)}`;
    labelB = `${codeB}:${getAssetIssuer(assetB)}`;
  }
  return { labelA, labelB };
}
