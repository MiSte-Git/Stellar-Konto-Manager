import { liquidityPoolDetailPath } from '../../utils/liquidityPoolRoute.js';
import { isValidPoolId } from '../../utils/stellar/liquidityPools.js';

/**
 * Oeffnet die Ansicht eines einzelnen Pools (/trading/pools/<id>), ueber pushState + popstate,
 * damit main.jsx die Ansicht wie bei Vor/Zurueck aus der URL uebernimmt.
 */
export function openLiquidityPoolDetail(poolId) {
  try {
    window.history.pushState({}, '', liquidityPoolDetailPath(poolId));
    window.dispatchEvent(new PopStateEvent('popstate'));
  } catch { /* noop */ }
}

/**
 * ?pool= in der Liste /trading/pools nachfuehren (Buendel 2): gesetzt auf den gefundenen Pool, entfernt
 * mit ''. replaceState, damit Neuladen und Teilen denselben Pool zeigen, ohne neuen Verlaufseintrag.
 * Nur auf der Liste, nie auf der Pool-Ansicht oder anderen Seiten.
 */
export function syncPoolSearchParam(poolId) {
  try {
    const path = window.location.pathname.replace(/\/+$/, '');
    if (!path.endsWith('/trading/pools')) return;
    const params = new URLSearchParams(window.location.search);
    const current = params.get('pool') || '';
    if (poolId ? current === poolId : !params.has('pool')) return;
    if (poolId) params.set('pool', poolId);
    else params.delete('pool');
    const qs = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
  } catch { /* noop */ }
}

/** Pool-ID aus ?pool=..., nur wenn gueltig (64 Hex); sonst ''. */
export function readPoolIdFromSearch(search) {
  try {
    const qs = typeof search === 'string' ? search : (typeof window !== 'undefined' ? window.location.search : '');
    const value = String(new URLSearchParams(qs).get('pool') || '').trim().toLowerCase();
    return isValidPoolId(value) ? value : '';
  } catch {
    return '';
  }
}
