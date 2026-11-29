// Reserve-Pruefung fuer Multisig verwalten (Buendel 5 Teil D): Jeder neue Signer ist ein Subentry und erhoeht das
// Mindestguthaben um eine Base Reserve (derzeit 0,5 XLM). Reicht das verfuegbare XLM (Saldo minus Verkaufsauftraege
// minus bisherige Reserve) nicht fuer die neuen Signer plus Fee, lehnt das Netz die Transaktion ab (op_low_reserve).
// SKM sperrt dann vorher und nennt den fehlenden Betrag. Fehlen Kontodaten, wird gesperrt (fail-closed).
//
// Neu sind Signer mit Gewicht ueber 0, die das Konto noch nicht hat (gleich wie buildSetOptionsTx: nur dann entsteht
// eine Operation). Entfernte Signer werden nicht gegengerechnet: Die Transaktion fuegt zuerst hinzu und entfernt
// danach, die Reserve muss also zwischendurch fuer alle reichen.
import { BASE_RESERVE_STROOPS, availableXlmStroops } from '../stellar/liquidityChecks.js';

/** Fee-Schaetzung je Operation fuer die Anzeige vor dem Bauen (Mindestgebuehr). Beim Bauen zaehlt die echte Fee. */
export const ESTIMATED_FEE_PER_OP_STROOPS = 100n;

/**
 * Schluessel der neuen Signer: geplante Eintraege { key, weight } mit Gewicht > 0, die in account.signers fehlen.
 * Ohne Konto gelten alle als neu.
 */
export function newSignerKeys(account, planned) {
  const existing = new Set((Array.isArray(account?.signers) ? account.signers : []).map((s) => s?.key).filter(Boolean));
  const out = [];
  for (const p of Array.isArray(planned) ? planned : []) {
    const key = typeof p?.key === 'string' ? p.key.trim() : '';
    const weight = Number(p?.weight) || 0;
    if (!key || weight <= 0 || existing.has(key) || out.includes(key)) continue;
    out.push(key);
  }
  return out;
}

function hasNativeBalance(account) {
  return Array.isArray(account?.balances) && account.balances.some((b) => b?.asset_type === 'native' && typeof b.balance === 'string');
}

/**
 * Ergebnis: status 'ok' | 'insufficient' | 'unknown', dazu in Stroops: reserve (fuer die neuen Signer), fee,
 * available (frei vor der Aenderung), missing (fehlt, nur bei insufficient). Ohne neue Signer immer ok.
 */
export function checkSignerReserve(account, { newSigners = 0, feeStroops = 0n, baseReserve = BASE_RESERVE_STROOPS } = {}) {
  const count = BigInt(Math.max(0, Math.trunc(Number(newSigners) || 0)));
  const fee = typeof feeStroops === 'bigint' && feeStroops > 0n ? feeStroops : 0n;
  if (count === 0n) return { status: 'ok', newSigners: 0, reserve: 0n, fee, available: null, missing: 0n };
  if (!account || !hasNativeBalance(account)) return { status: 'unknown', newSigners: Number(count), reserve: count * baseReserve, fee, available: null, missing: 0n };
  const available = availableXlmStroops(account, { baseReserve });
  const after = availableXlmStroops(account, { extraSubentries: count, feeStroops: fee, baseReserve });
  return {
    status: after >= 0n ? 'ok' : 'insufficient',
    newSigners: Number(count),
    reserve: count * baseReserve,
    fee,
    available,
    missing: after >= 0n ? 0n : -after,
  };
}
