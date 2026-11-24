// Route der Pool-Ansicht: /trading/pools/<Pool-ID> (verlinkbar, auch ohne Konto).
// Die Liste bleibt unter /trading/pools (dort waehlt ?pool= weiterhin einen Pool im Finder vor).
import { buildPath, getBasePath } from './basePath.js';
import { isValidPoolId } from './stellar/liquidityPools.js';

/** Unterpfad ohne Basis (fuer navigateToPath). */
export function liquidityPoolDetailSubpath(poolId) {
  return `trading/pools/${encodeURIComponent(String(poolId || ''))}`;
}

/** Voller Pfad mit Basis (fuer href). */
export function liquidityPoolDetailPath(poolId) {
  return buildPath(liquidityPoolDetailSubpath(poolId));
}

/**
 * Liest die Pool-ID aus dem Pfad. null, wenn der Pfad keine Pool-Ansicht ist.
 * { poolId } bei gueltiger ID (Grossbuchstaben werden klein geschrieben, wie in der Pool-Suche),
 * { poolId: '', invalid: true }, wenn der Pfad passt, die ID aber ungueltig ist (die Seite zeigt
 * dann einen Hinweis statt still zur Startseite zu springen).
 */
export function parseLiquidityPoolDetailPath(pathname) {
  const current = typeof pathname === 'string'
    ? pathname
    : (typeof window !== 'undefined' ? window.location.pathname : '');
  const base = getBasePath();
  let rest = current.startsWith(base) ? current.slice(base.length) : current.replace(/^\/+/, '');
  rest = rest.replace(/\/+$/, '');
  const m = /^trading\/pools\/([^/]+)$/.exec(rest);
  if (!m) return null;
  let raw;
  try { raw = decodeURIComponent(m[1]); } catch { return { poolId: '', invalid: true }; }
  const id = String(raw).trim().toLowerCase();
  return isValidPoolId(id) ? { poolId: id } : { poolId: '', invalid: true };
}

export function isLiquidityPoolDetailPath(pathname) {
  return parseLiquidityPoolDetailPath(pathname) !== null;
}
