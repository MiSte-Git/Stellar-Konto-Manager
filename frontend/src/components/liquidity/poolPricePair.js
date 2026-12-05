// Richtung des Kursverlaufs fuer ein Pool-Paar (LP-Graph 05.12.). Ist XLM eine Seite, steht der Kurs wie auf der
// Token-Seite als XLM je 1 Token (gleiche Abfrage, gleicher Cache, Volumen in XLM). Sonst B je 1 A in der Reihenfolge
// des Pools, umkehrbar. Tragen beide Seiten denselben Code (z. B. zwei USDC verschiedener Issuer oder ein Token
// namens XLM), steht der gekuerzte Issuer dabei, damit die Beschriftung eindeutig bleibt.
import { getAssetCode } from '../trading/assetSearchUtils.js';
import { shortenAddress } from '../../utils/stellar/walletSummary.js';

function isNative(asset) {
  return !!asset && (asset.isNative?.() || asset.asset_type === 'native');
}

function identity(asset) {
  const code = asset.getCode?.() || asset.code || asset.asset_code || '';
  const issuer = asset.getIssuer?.() || asset.issuer || asset.asset_issuer || '';
  return code && issuer ? { code, issuer } : null;
}

/**
 * { base, counter, baseLabel, counterLabel } oder null. base: { code, issuer } (nie XLM), counter: { code, issuer }
 * oder null fuer XLM. nativeLabel: Name fuer natives XLM, wenn das andere Asset auch XLM heisst (Text aus i18n).
 */
export function poolPricePair(pool, nativeLabel = 'XLM') {
  const a = pool?.assetA;
  const b = pool?.assetB;
  if (!a || !b) return null;
  if (isNative(a) && isNative(b)) return null;
  let baseAsset;
  let counterAsset;
  if (isNative(a)) { baseAsset = b; counterAsset = a; }
  else if (isNative(b)) { baseAsset = a; counterAsset = b; }
  else { baseAsset = a; counterAsset = b; }
  const base = identity(baseAsset);
  if (!base) return null;
  const counter = isNative(counterAsset) ? null : identity(counterAsset);
  if (!isNative(counterAsset) && !counter) return null;
  let baseLabel = getAssetCode(baseAsset);
  let counterLabel = getAssetCode(counterAsset);
  if (baseLabel === counterLabel) {
    baseLabel = `${baseLabel} (${shortenAddress(base.issuer, 4, 4)})`;
    counterLabel = counter ? `${counterLabel} (${shortenAddress(counter.issuer, 4, 4)})` : nativeLabel;
  }
  return { base, counter, baseLabel, counterLabel };
}
