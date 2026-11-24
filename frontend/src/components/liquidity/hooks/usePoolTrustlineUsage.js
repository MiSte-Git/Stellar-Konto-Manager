import { useCallback, useEffect, useState } from 'react';
import { getHorizonServerForNetwork } from '../../../utils/stellar/stellarUtils.js';
import { loadPoolTrustlineUsage } from '../../../utils/stellar/poolTrustlineUsage.js';

const IDLE = { key: '', status: 'idle', pools: [], bound: new Map() };

/**
 * Pool-Share-Trustlines eines Kontos und die daran gebundenen Asset-Trustlines (LP Stufe 3),
 * fuer "Meine Trustlines". status: 'idle' | 'loading' | 'ready' | 'error'.
 * Nur bei 'ready' ist bekannt, welche Asset-Trustlines gebunden sind; sonst darf der Aufrufer keine
 * Asset-Trustline zum Loeschen anbieten (fail-closed). Der Zustand gehoert zu Konto und Netz (key):
 * nach einem Wechsel sofort 'loading', nie der alte Stand. reloadToken oder reload() laden neu.
 */
export default function usePoolTrustlineUsage(publicKey, network, reloadToken = 0) {
  const key = publicKey ? `${network}:${publicKey}` : '';
  const [state, setState] = useState(IDLE);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!key) { setState(IDLE); return undefined; }
    let cancelled = false;
    setState((s) => ({ ...(s.key === key ? s : IDLE), key, status: 'loading' }));
    loadPoolTrustlineUsage(getHorizonServerForNetwork(network), publicKey, { isCancelled: () => cancelled })
      .then((res) => { if (!cancelled) setState({ key, status: 'ready', pools: res.pools, bound: res.bound }); })
      .catch(() => { if (!cancelled) setState({ key, status: 'error', pools: [], bound: new Map() }); });
    return () => { cancelled = true; };
  }, [key, network, publicKey, reloadToken, retry]);

  const reload = useCallback(() => setRetry((v) => v + 1), []);
  const current = state.key === key ? state : { ...IDLE, key, status: key ? 'loading' : 'idle' };
  return { ...current, reload };
}
