import { toStroops } from '../../utils/stellar/liquidityPools.js';
import { findPoolShareLine } from '../../utils/stellar/liquidityChecks.js';

// Vorschau der eigenen Pool Shares (Michael 26.11.): vorhanden, erhalten bzw. abgegeben, danach.
// Nur Anzeige, die Transaktion haengt nicht davon ab. Alles in Stroops (BigInt).

/** Pool Shares des Kontos in diesem Pool; 0n ohne Pool-Trustline, null wenn der Saldo unlesbar ist. */
export function ownPoolShares(account, poolId) {
  if (!account) return null;
  const line = findPoolShareLine(account, poolId);
  if (!line) return 0n;
  try {
    const v = toStroops(String(line.balance));
    return v >= 0n ? v : null;
  } catch {
    return null;
  }
}

/**
 * Einzahlen: { current, after, shareAfter } oder null. shareAfter ist der Anteil am Pool danach
 * (0.0123 = 1,23 %), bezogen auf die Total Pool Shares plus die neuen.
 */
export function depositSharePreview({ current, expectedShares, totalShares }) {
  if (current == null || expectedShares == null || totalShares == null) return null;
  if (current < 0n || expectedShares <= 0n || totalShares < 0n) return null;
  const after = current + expectedShares;
  const total = totalShares + expectedShares;
  const SCALE = 1_000_000_000_000n;
  return { current, after, shareAfter: Number((after * SCALE) / total) / Number(SCALE) };
}

/** Abheben: { current, after } oder null (unlesbar, ungueltig oder mehr als vorhanden). */
export function withdrawSharePreview({ current, shares }) {
  if (current == null || shares == null || shares <= 0n || shares > current) return null;
  return { current, after: current - shares };
}
