// Grund aus submittedResult.error eines Multisig-Jobs: ein String (beide Backends seit F-3); ein Objekt
// ist das alte Node-Format. Gemeinsam fuer Job-Detail und Ergebnisdialog.
export function submitReasonText(submittedResult) {
  const err = submittedResult?.error;
  if (!err) return '';
  if (typeof err === 'string') return err;
  return String(err.title || err.detail || err.message || 'submit_failed');
}

// R-2: Status, in denen das Backend schon gesendet hat (Anlegen oder Merge). Der Ergebnisdialog zeigt
// dann den Ausgang statt "noch nicht gesendet" und bietet kein weiteres Signieren an.
export const BACKEND_SENT_STATUSES = new Set(['submitted_success', 'submitted_failed', 'submit_unclear']);

export function isBackendSentStatus(jobStatus) {
  return BACKEND_SENT_STATUSES.has(String(jobStatus || '').toLowerCase());
}

// Review SGD-11: "Sendeversuch abgelehnt (zu spaet bzw. Sequence verbraucht)" nur, wenn der Ablehnungscode der
// Transaktion genau das belegt (F-3: submittedResult.detail.extras.result_codes.transaction, altes Node-Format unter
// error.extras). Ein frueherer unklarer Versuch (Timeout) mit spaeterer Klaerung ist kein solcher Beleg.
const ATTEMPT_CODE_BY_STATUS = { expired: 'tx_too_late', obsolete_seq: 'tx_bad_seq' };
export function isRejectedSendAttempt(jobStatus, submittedResult) {
  const expected = ATTEMPT_CODE_BY_STATUS[String(jobStatus || '')];
  if (!expected) return false;
  const codes = submittedResult?.detail?.extras?.result_codes ?? submittedResult?.error?.extras?.result_codes;
  return !!codes && typeof codes === 'object' && codes.transaction === expected;
}
