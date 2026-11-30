// Reserve-Pruefung fuer Multisig verwalten (Buendel 5 Teil D): Jeder neue Signer ist ein Subentry und erhoeht das
// Mindestguthaben um eine Base Reserve. Reicht das verfuegbare XLM (Saldo minus Verkaufsauftraege minus bisherige
// Reserve) nicht fuer die neuen Signer plus Fee, lehnt das Netz die Transaktion ab (op_low_reserve bzw.
// tx_insufficient_balance). SKM sperrt dann vorher und nennt den fehlenden Betrag. Fehlen oder sind Kontodaten
// unlesbar, wird gesperrt (fail-closed). Die Pruefung ist eine Vorabpruefung: Verbindlich entscheidet das Netz, und
// zwischen Pruefung und Einreichen (bei Jobs bis zu Tagen) kann sich der Stand aendern.
//
// Neu sind Signer mit Gewicht ueber 0, die das Konto noch nicht hat (gleich wie buildSetOptionsTx: nur dann entsteht
// eine Operation). Entfernte Signer werden nicht gegengerechnet: Die Transaktion fuegt zuerst hinzu und entfernt
// danach (planSetOptionsOps), die Reserve muss also zwischendurch fuer alle reichen. Aendert sich die Reihenfolge
// in planSetOptionsOps, muss diese Pruefung mit.
import { BASE_RESERVE_STROOPS, availableXlmStroops } from '../stellar/liquidityChecks.js';
import { toStroops } from '../stellar/liquidityPools.js';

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

/**
 * Die setOptions-Operationen der Aenderung, in der Reihenfolge, in der buildSetOptionsTx sie sendet (Review D5-4:
 * Anzeige und Bau zaehlen gleich). Rueckgabe: Liste der Optionen fuer Operation.setOptions.
 * - plannedSigners: Map oder Liste [key, weight] der geplanten Signer ohne Master
 * - currentSigners: Map key -> weight der bestehenden interaktiven Signer ohne Master
 */
export function planSetOptionsOps({ currentMaster, plannedMaster, currentSigners, plannedSigners, currentThresholds, plannedThresholds }) {
  const ops = [];
  const cur = currentSigners instanceof Map ? currentSigners : new Map(currentSigners || []);
  const plan = plannedSigners instanceof Map ? plannedSigners : new Map(plannedSigners || []);
  if (plannedMaster > currentMaster) ops.push({ masterWeight: plannedMaster });
  for (const [k, wPlanned] of plan.entries()) {
    const wCur = cur.get(k) || 0;
    if (wPlanned > wCur) ops.push({ signer: { ed25519PublicKey: k, weight: wPlanned } });
  }
  for (const [k, wCur] of cur.entries()) {
    const has = plan.has(k);
    const wPlanned = plan.get(k) || 0;
    if (!has || wPlanned < wCur) ops.push({ signer: { ed25519PublicKey: k, weight: has ? wPlanned : 0 } });
  }
  const curTh = currentThresholds || { low_threshold: 1, med_threshold: 2, high_threshold: 2 };
  const clamp = (v, d) => Math.max(0, Math.min(255, Math.trunc(Number(v ?? d) || 0)));
  if (
    plannedThresholds.low !== clamp(curTh.low_threshold, 1)
    || plannedThresholds.med !== clamp(curTh.med_threshold, 2)
    || plannedThresholds.high !== clamp(curTh.high_threshold, 2)
  ) {
    ops.push({ lowThreshold: plannedThresholds.low, medThreshold: plannedThresholds.med, highThreshold: plannedThresholds.high });
  }
  if (plannedMaster < currentMaster) ops.push({ masterWeight: plannedMaster });
  return ops;
}

function readable(value) {
  if (typeof value !== 'string') return false;
  try {
    toStroops(value);
    return true;
  } catch {
    return false;
  }
}

function optionalCount(value) {
  return value === undefined || value === null || (Number.isInteger(Number(value)) && Number(value) >= 0 && value !== '');
}

/**
 * Sind die Kontodaten fuer die Reserve lesbar? Saldo und Verkaufsauftraege des XLM-Saldos parsebar, subentry_count
 * eine ganze Zahl, num_sponsoring/num_sponsored fehlend oder ganze Zahlen (Review D5-7: sonst wuerde mit 0 gerechnet).
 */
export function hasReadableReserveData(account) {
  if (!account || !Array.isArray(account.balances)) return false;
  const native = account.balances.find((b) => b?.asset_type === 'native');
  if (!native || !readable(native.balance)) return false;
  if (native.selling_liabilities !== undefined && native.selling_liabilities !== null && !readable(native.selling_liabilities)) return false;
  const sub = Number(account.subentry_count);
  if (account.subentry_count === undefined || account.subentry_count === null || !Number.isInteger(sub) || sub < 0) return false;
  return optionalCount(account.num_sponsoring) && optionalCount(account.num_sponsored);
}

/**
 * Ergebnis: status 'ok' | 'insufficient' | 'unknown', dazu in Stroops: reserve (fuer die neuen Signer), fee,
 * available (frei vor der Aenderung), missing (fehlt, nur bei insufficient).
 * Ohne neue Signer: ok, ausser requireFee ist gesetzt (Bau-Pfad, Review D5-3), dann muss auch die Fee aus dem frei
 * verfuegbaren XLM bezahlbar sein. feeStroops muss ein BigInt >= 0 sein, sonst unknown (Review D5-8).
 */
export function checkSignerReserve(account, { newSigners = 0, feeStroops = 0n, baseReserve = BASE_RESERVE_STROOPS, requireFee = false } = {}) {
  const count = BigInt(Math.max(0, Math.trunc(Number(newSigners) || 0)));
  const feeValid = typeof feeStroops === 'bigint' && feeStroops >= 0n;
  const reserveValid = typeof baseReserve === 'bigint' && baseReserve > 0n;
  const fee = feeValid ? feeStroops : 0n;
  const base = { newSigners: Number(count), reserve: reserveValid ? count * baseReserve : 0n, fee, available: null, missing: 0n };
  if (count === 0n && !requireFee) return { status: 'ok', ...base };
  if (!feeValid || !reserveValid || !hasReadableReserveData(account)) return { status: 'unknown', ...base };
  const available = availableXlmStroops(account, { baseReserve });
  const after = availableXlmStroops(account, { extraSubentries: count, feeStroops: fee, baseReserve });
  return {
    ...base,
    status: after >= 0n ? 'ok' : 'insufficient',
    available,
    missing: after >= 0n ? 0n : -after,
  };
}

/**
 * Base Reserve des Netzes aus dem letzten Ledger (Review D5-2). Wirft, wenn sie nicht lesbar ist: Der Bau-Pfad
 * sperrt dann (fail-closed), statt mit einem festen Wert zu rechnen.
 */
export async function loadBaseReserveStroops(server) {
  const page = await server.ledgers().order('desc').limit(1).call();
  const raw = page?.records?.[0]?.base_reserve_in_stroops;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error('base reserve unreadable');
  return BigInt(n);
}
