import { useEffect, useState } from 'react';
import { getHorizonServerForNetwork } from '../../../utils/stellar/stellarUtils.js';
import { isHorizonNotFound } from './poolErrors.js';

const NONE = { key: '', status: 'none', balance: null };

/**
 * Pool-Share-Saldo eines Kontos fuer genau einen Pool (Pool-Ansicht).
 * status: 'none' (kein Konto) | 'loading' | 'found' | 'noTrustline' | 'accountNotFound' | 'error'
 * Der Zustand gehoert zu Konto, Netz und Pool (key): nach einem Wechsel zeigt der Hook sofort
 * "laedt", nie kurz die Position des alten Kontos (Review PV-3). Spaete Antworten werden verworfen;
 * reloadToken laedt neu.
 */
export default function usePoolPosition(publicKey, network, poolId, reloadToken = 0) {
  const key = publicKey && poolId ? `${network}:${publicKey}:${poolId}` : '';
  const [state, setState] = useState(NONE);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!key) { setState(NONE); return undefined; }
    let cancelled = false;
    setState({ key, status: 'loading', balance: null });
    getHorizonServerForNetwork(network).accounts().accountId(publicKey).call()
      .then((account) => {
        if (cancelled) return;
        const balance = (Array.isArray(account?.balances) ? account.balances : [])
          .find((b) => b.asset_type === 'liquidity_pool_shares' && String(b.liquidity_pool_id || '') === poolId) || null;
        setState({ key, status: balance ? 'found' : 'noTrustline', balance });
      })
      .catch((err) => {
        if (cancelled) return;
        setState({ key, status: isHorizonNotFound(err) ? 'accountNotFound' : 'error', balance: null });
      });
    return () => { cancelled = true; };
  }, [key, publicKey, network, poolId, reloadToken, retry]);

  let current;
  if (!key) current = NONE;
  else if (state.key === key) current = state;
  else current = { key, status: 'loading', balance: null };
  return { status: current.status, balance: current.balance, reload: () => setRetry((v) => v + 1) };
}
