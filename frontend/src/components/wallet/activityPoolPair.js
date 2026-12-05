// Paar eines Pools im Verlauf (poolAmounts aus activity.js, je { asset: { code, issuer, isNative } }) mit Namen wie in
// der Pool-Ansicht: XLM (nativ) neben einem Lookalike, Token mit einem Code wie XLM mit Herausgeber (Review NL-6).
import { poolAssetLabels } from '../liquidity/poolAssetLabels.js';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';

export function activityPoolPair(poolAmounts, t) {
  const list = Array.isArray(poolAmounts) ? poolAmounts : [];
  if (list.length !== 2) return list.map((p) => p?.asset?.code || '–').join(' / ');
  const { labelA, labelB } = poolAssetLabels(list[0].asset, list[1].asset, { nativeLabel: nativeXlmText(t) });
  return `${labelA} / ${labelB}`;
}
