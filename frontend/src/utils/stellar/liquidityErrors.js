// Horizon-Ergebniscodes von Liquidity-Pool-Transaktionen auf das bestehende
// Fehlerschema 'submitTransaction.failed:<detail>' abbilden. formatErrorForUi
// uebersetzt <detail> dann ueber errors:submitTransaction.failed.<detail>.
export const LIQUIDITY_OP_CODES = Object.freeze([
  'op_underfunded',
  'op_bad_price',
  'op_line_full',
  'op_no_trust',
  'op_not_authorized',
  'op_low_reserve',
  // CHANGE_TRUST_CANNOT_DELETE (Horizon-Schreibweise)
  'op_cannot_delete',
  // Withdraw: Mindestbetrag nicht erreicht
  'op_under_minimum',
  'op_pool_full',
  'op_malformed',
  // changeTrust(poolAsset): CHANGE_TRUST_TRUST_LINE_MISSING
  'op_trust_line_missing',
  // changeTrust(poolAsset): CHANGE_TRUST_NOT_AUTH_MAINTAIN_LIABILITIES. Horizon
  // schreibt diesen Code tatsaechlich ohne "h" (internal/codes/main.go).
  'op_not_aut_maintain_liabilities',
  // CAP-77: LIQUIDITY_POOL_DEPOSIT/WITHDRAW_TRUSTLINE_FROZEN, Horizon liefert fuer
  // beide denselben Code
  'op_trustline_frozen',
]);

/** true fuer liquidityPoolDeposit/-Withdraw und changeTrust auf ein Pool-Share-Asset. */
export function isLiquidityRelatedOperation(op) {
  if (op?.type === 'liquidityPoolDeposit' || op?.type === 'liquidityPoolWithdraw') return true;
  const line = op?.type === 'changeTrust' ? op.line : null;
  return !!line && typeof line.getAssetType === 'function' && line.getAssetType() === 'liquidity_pool_shares';
}

/**
 * Wie liquidityErrorKey, aber direkt fuer ein Horizon-result_codes-Objekt.
 * operations (optional, dekodierte Ops der Transaktion): result_codes.operations
 * ist positional; dann gilt der LP-Text nur, wenn der erste fehlgeschlagene Op
 * tatsaechlich ein LP-Op bzw. changeTrust auf ein Pool-Asset ist.
 */
export function liquidityErrorKeyFromResultCodes(codes, operations) {
  if (!codes || typeof codes !== 'object') return null;
  const ops = Array.isArray(codes.operations) ? codes.operations : [];
  const index = ops.findIndex((code) => code && code !== 'op_success');
  const op = index >= 0 ? ops[index] : null;
  const relevant = !Array.isArray(operations) || isLiquidityRelatedOperation(operations[index]);
  if (op && relevant && LIQUIDITY_OP_CODES.includes(op)) return `submitTransaction.failed:liquidity.${op}`;
  if (codes.transaction === 'tx_bad_auth') return 'submitTransaction.failed:tx_bad_auth';
  return null;
}

/** 'submitTransaction.failed:liquidity.<code>' fuer bekannte Codes, sonst null. */
export function liquidityErrorKey(err) {
  return liquidityErrorKeyFromResultCodes(err?.response?.data?.extras?.result_codes);
}

/**
 * Horizon-result_codes aus dem submittedResult eines Multisig-Jobs. Beide Backends
 * legen sie unter detail.extras ab (F-3, services/submitResult.js); error.extras ist
 * das alte Node-Format (error war die ganze Horizon-Antwort) und bleibt lesbar.
 * Liefert null, wenn keine Codes vorliegen.
 */
export function jobSubmitResultCodes(submittedResult) {
  const codes = submittedResult?.detail?.extras?.result_codes ?? submittedResult?.error?.extras?.result_codes;
  return codes && typeof codes === 'object' ? codes : null;
}

/**
 * D5-13: Position des ersten fehlgeschlagenen Ops eines Job-Submits, wenn er op_low_reserve ist, sonst -1. Gilt fuer
 * jede Op-Art; LP-Ops bekommen vorher ihren eigenen Text (liquidityErrorKeyFromResultCodes), createAccount einen
 * eigenen Text im Job-Detail (Startguthaben, Review B1-4).
 */
export function lowReserveFailureIndex(codes) {
  if (!codes || typeof codes !== 'object') return -1;
  const ops = Array.isArray(codes.operations) ? codes.operations : [];
  const index = ops.findIndex((code) => code && code !== 'op_success');
  return index >= 0 && ops[index] === 'op_low_reserve' ? index : -1;
}
