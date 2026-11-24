// Welche Asset-Trustlines eines Kontos an eine Pool-Share-Trustline gebunden sind (LP Stufe 3).
//
// Eine Asset-Trustline laesst sich nicht loeschen, solange eine Pool-Share-Trustline sie nutzt
// (CHANGE_TRUST_CANNOT_DELETE, Horizon op_cannot_delete), auch bei 0 Shares. Horizon zeigt das an der
// Asset-Trustline nicht an; deshalb werden die Pools aller Pool-Share-Trustlines des Kontos geladen
// und ihre beiden Assets als gebunden gefuehrt.
//
// Fail-closed: laesst sich ein Pool nicht laden oder lesen, wirft loadPoolTrustlineUsage. Dann weiss
// niemand, welche Asset-Trustlines gebunden sind, und der Aufrufer loescht keine Asset-Trustline.
import { normalizeNativePool, toStroops } from './liquidityPools.js';
import { runLimited } from '../limitConcurrency.js';

/** Schluessel einer Asset-Trustline wie in loadTrustlines: CODE:ISSUER. */
export function trustlineAssetKey(code, issuer) {
  return `${String(code || '')}:${String(issuer || '')}`;
}

function assetKeyOf(asset) {
  return asset.isNative() ? '' : trustlineAssetKey(asset.getCode(), asset.getIssuer());
}

/**
 * Pool-Share-Zeilen eines Horizon-Kontos: [{ poolId, shares (Stroops) }]. Unlesbare Zeilen werfen, ebenso ein
 * Konto ohne balances-Liste: das hiesse sonst "nichts gebunden", die freizuegigste Auslegung (Review TO-1).
 */
export function poolShareLines(account) {
  if (!Array.isArray(account?.balances)) throw new Error('poolTrustlineUsage.invalidAccount');
  const balances = account.balances;
  return balances
    .filter((b) => b?.asset_type === 'liquidity_pool_shares')
    .map((b) => {
      const poolId = String(b.liquidity_pool_id || '');
      if (!poolId) throw new Error('poolTrustlineUsage.invalidLine');
      return { poolId, shares: toStroops(b.balance) };
    });
}

/**
 * Aus den Pools des Kontos ([{ poolId, shares, pool }]) die gebundenen Asset-Trustlines:
 * Map CODE:ISSUER -> [{ poolId, pool, shares }]. XLM bindet nichts (keine Trustline).
 */
export function boundAssetMap(pools) {
  const map = new Map();
  for (const entry of pools) {
    for (const asset of [entry.pool.assetA, entry.pool.assetB]) {
      const key = assetKeyOf(asset);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(entry);
    }
  }
  return map;
}

/**
 * Laedt das Konto frisch (server.loadAccount, ohne den Cache von loadTrustlines) und jeden Pool seiner Pool-Share-Trustlines, hoechstens 4
 * gleichzeitig. Ergebnis: { account, pools: [{ poolId, shares, pool }], bound: Map }.
 * Wirft bei jedem Fehler (Konto, Pool, Pool-ID passt nicht), siehe Kopf.
 */
export async function loadPoolTrustlineUsage(server, accountId, { isCancelled = () => false } = {}) {
  const account = await server.loadAccount(accountId);
  const lines = poolShareLines(account);
  const pools = [];
  let failure = null;
  await runLimited(lines, async (line) => {
    if (failure) return;
    try {
      const record = await server.liquidityPools().liquidityPoolId(line.poolId).call();
      pools.push({ ...line, pool: normalizeNativePool(record, line.poolId) });
    } catch (err) {
      failure = failure || err;
    }
  }, { limit: 4, isCancelled: () => isCancelled() || !!failure });
  if (failure) throw failure;
  if (pools.length !== lines.length) throw new Error('poolTrustlineUsage.incomplete');
  pools.sort((a, b) => a.poolId.localeCompare(b.poolId));
  return { account, pools, bound: boundAssetMap(pools) };
}
