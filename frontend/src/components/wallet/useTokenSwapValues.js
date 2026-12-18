import React from 'react';
import { getHorizonServerForNetwork } from '../../utils/stellar/stellarUtils.js';
import { cachedSwapValue, swapValueKey, SWAP_VALUE_CONCURRENCY, SWAP_VALUE_MAX_ROWS } from '../../utils/stellar/tokenSwapValue.js';

/**
 * Tauschwerte (utils/stellar/tokenSwapValue.js) fuer die sichtbaren Token-Zeilen, hoechstens SWAP_VALUE_MAX_ROWS,
 * SWAP_VALUE_CONCURRENCY gleichzeitig. Ergebnis je swapValueKey: { status: 'loading' | 'ok' | 'noMarket' | 'none' |
 * 'unavailable', xlm? }. Bei Netz- oder Zeilenwechsel werden spaete Antworten eines alten Laufs verworfen.
 */
export default function useTokenSwapValues(network, tokens, enabled = true) {
  const [values, setValues] = React.useState({});
  const list = enabled ? (tokens || []).filter((a) => a && !a.isPool).slice(0, SWAP_VALUE_MAX_ROWS) : [];
  const signature = list.map((a) => swapValueKey(network, a)).join(',');
  React.useEffect(() => {
    if (!signature) return undefined;
    let alive = true;
    const pending = list.map((a) => ({ asset: a, key: swapValueKey(network, a) }));
    setValues((prev) => {
      const next = { ...prev };
      for (const { key } of pending) if (!next[key] || next[key].status === 'unavailable') next[key] = { status: 'loading' };
      return next;
    });
    let server;
    try { server = getHorizonServerForNetwork(network); } catch { server = null; }
    let index = 0;
    const worker = async () => {
      while (alive && index < pending.length) {
        const { asset, key } = pending[index];
        index += 1;
        const value = server ? await cachedSwapValue(server, network, asset) : { status: 'unavailable' };
        if (alive) setValues((prev) => ({ ...prev, [key]: value }));
      }
    };
    for (let i = 0; i < Math.min(SWAP_VALUE_CONCURRENCY, pending.length); i += 1) worker();
    return () => { alive = false; };
    // signature fasst Netz und Zeilen zusammen; list selbst ist je Render neu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  return values;
}
