import { useEffect, useMemo, useRef, useState } from 'react';
import { getHorizonServerForNetwork } from '../../../utils/stellar/stellarUtils.js';
import {
  isPoolStatsRateLimited, loadPoolTrades, POOL_STATS_REFRESH_MS, POOL_TRADES_MAX_PAGES, POOL_TRADES_PAGE_LIMIT, summarizePoolTrades,
} from '../../../utils/stellar/poolStats.js';

const IDLE = { key: '', status: 'idle', error: '', pages: 0, data: null };
// Nach 429 erst nach dieser Zeit erneut versuchen (Review PV-6).
export const POOL_STATS_RETRY_DELAY_MS = 10 * 1000;

/**
 * Gebuehren und Tauschvolumen eines Pools fuer 7 und 30 Tage (utils/stellar/poolStats.js).
 * Laedt beim Oeffnen aus dem Cache (5 Minuten) und bei jedem neuen reloadToken neu, wenn der Stand
 * aelter als eine Minute ist (Aktualisieren, erneuter Versuch). Netz- oder Poolwechsel und Unmount
 * brechen den Lauf ab; eine spaete Antwort wird verworfen.
 *
 * Der Zustand gehoert zu Netz und Pool (key): nach einem Wechsel zeigt der Hook sofort "laedt", nie
 * kurz den alten Stand (Review PV-3).
 *
 * status: 'idle' | 'loading' | 'done' | 'error'; error: '' | 'rateLimited' | 'loadFailed'
 * periods: Kennzahlen je Zeitraum zu den Reserven des uebergebenen Pools, at: Zeitanker (Ledger-Zeit),
 * clock: 'ledger' | 'device', interrupted: Laden nach einigen Seiten abgebrochen, retryAt: frueheste
 * Zeit fuer einen erneuten Versuch nach 429.
 */
export default function usePoolFeeStats(network, pool, reloadToken = 0) {
  const poolId = pool?.poolId || '';
  const key = poolId ? `${network}:${poolId}` : '';
  const [state, setState] = useState(IDLE);
  const [selfRetry, setSelfRetry] = useState(0);
  const firstRef = useRef({ key: '', token: reloadToken });

  useEffect(() => {
    if (!key) { setState(IDLE); return undefined; }
    let cancelled = false;
    // Erstes Laden fuer diesen Pool aus dem Cache, jedes weitere (reloadToken) mit kurzer Frist.
    const isReload = firstRef.current.key === key && firstRef.current.token !== reloadToken;
    firstRef.current = { key, token: reloadToken };
    setState({ key, status: 'loading', error: '', pages: 0, data: null });
    loadPoolTrades({
      server: getHorizonServerForNetwork(network),
      poolId,
      maxAgeMs: isReload ? POOL_STATS_REFRESH_MS : undefined,
      isCancelled: () => cancelled,
      onProgress: (pages) => { if (!cancelled) setState((s) => (s.key === key && s.status === 'loading' ? { ...s, pages } : s)); },
    })
      .then((data) => {
        if (cancelled) return;
        // Geteilter Lauf, den alle anderen Wartenden abgebrochen haben: selbst neu laden.
        if (data?.cancelled) { setSelfRetry((v) => v + 1); return; }
        setState({ key, status: 'done', error: '', pages: data.pages, data });
      })
      .catch((err) => {
        if (cancelled) return;
        const rateLimited = isPoolStatsRateLimited(err);
        setState({ key, status: 'error', error: rateLimited ? 'rateLimited' : 'loadFailed', pages: 0, data: null, retryAt: rateLimited ? Date.now() + POOL_STATS_RETRY_DELAY_MS : 0 });
      });
    return () => { cancelled = true; };
  }, [network, poolId, key, reloadToken, selfRetry]);

  const current = state.key === key ? state : { ...IDLE, key, status: key ? 'loading' : 'idle' };
  const periods = useMemo(() => {
    if (!current.data || !pool) return [];
    return summarizePoolTrades({
      records: current.data.records,
      pool,
      now: current.data.at,
      reachedEnd: current.data.reachedEnd,
      projectionAllowed: current.data.clock === 'ledger',
    });
  }, [current.data, pool]);

  return {
    status: current.status,
    error: current.error,
    pages: current.pages,
    maxPages: POOL_TRADES_MAX_PAGES,
    pageLimit: POOL_TRADES_PAGE_LIMIT,
    periods,
    at: current.data?.at ?? null,
    clock: current.data?.clock ?? null,
    interrupted: !!current.data?.interrupted,
    interruptedRateLimited: !!current.data?.rateLimited,
    loadedTrades: current.data?.records?.length ?? 0,
    retryAt: current.retryAt || 0,
  };
}
