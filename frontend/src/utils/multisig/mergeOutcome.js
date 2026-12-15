// Ausgang einer Signatur fuer einen angelegten Job ("Jetzt signieren" im Ergebnisdialog), Review SGB Baustein 3.
//
// Zustaende eines Vorgangs: posting (Merge unterwegs) -> ended (Antwort oder Fehler da). Waehrend posting fuehren
// Zurueck, X, Escape, Sperre, Zeitfreigabe und Netzwechsel nie zurueck zum Stand "noch nicht gesendet", sondern zum
// offenen Ausgang (interrupted). Ein offener Ausgang wird nur durch eine gepruefte Antwort geklaert: passende Job-ID,
// passender lokaler Hash, bekannter Status, und ein offener Status nur, wenn die eigene Signatur darin steht.
import { OPEN_JOB_STATUSES, SENT_JOB_STATUSES, parseJob } from './jobResponse.js';

let nextOperationId = 0;

/** Neuer Vorgang fuer den Ergebnisdialog jobToSign; hash ist der lokal bekannte Hash (expectedJob.txHash). */
export function startMergeOutcome(jobToSign, signerKeys = []) {
  nextOperationId += 1;
  return {
    id: nextOperationId,
    jobId: jobToSign?.jobId || '',
    hash: jobToSign?.expectedJob?.txHash || '',
    job: jobToSign,
    signerKeys: signerKeys.filter(Boolean),
    phase: 'posting',
    interrupted: false,
    dismissed: false,
  };
}

/** Unterbrechung waehrend posting: true heisst, der Aufrufer zeigt den offenen Ausgang statt seines Rueckwegs. */
export function interruptMergeOutcome(op) {
  if (!op || op.phase !== 'posting') return false;
  op.interrupted = true;
  return true;
}

// Eindeutige Ablehnung vor der Annahme der Signatur. Alles andere (unlesbare 2xx-Antwort, 409, Serverfehler, keine
// Antwort, 500 save_failed_after_submit) laesst den Ausgang offen (Review SGB-8).
const REJECTED_BEFORE_ACCEPT = new Set([400, 401, 403, 404, 422]);
export function classifyMergeError(e, integrityCode) {
  if (integrityCode && e?.code === integrityCode) return 'rejected';
  return REJECTED_BEFORE_ACCEPT.has(Number(e?.status || 0)) ? 'rejected' : 'unknown';
}

/** Merge-Antwort dieses Vorgangs als Job oder null (falsche ID, falscher Hash, unbekannter Status). */
export function acceptMergeResponse(op, data) {
  if (!op?.jobId || !op?.hash) return null;
  const parsed = parseJob(data, { expectedId: op.jobId, expectedHash: op.hash });
  return parsed.ok ? parsed.job : null;
}

const keyOf = (x) => x?.publicKey || x?.public_key || x?.key || '';

/**
 * Klaert ein nachgeladener Job (schon mit parseJob gegen ID und lokalen Hash geprueft) den offenen Ausgang? Ausstehende
 * oder unvollstaendige Pruefung: nein. Gesendet, fehlgeschlagen oder unklar gesendet: ja. Offen (Signaturen fehlen):
 * nur, wenn die eigene Signatur darin steht; ein alter offener Stand widerlegt keinen moeglichen Versand (SGB-7).
 * Andere Endzustaende (abgelaufen, Sequence verbraucht, abgelehnt): ja, signierbar ist der Job dann nicht mehr.
 */
export function clarifiesOpenOutcome(job, signerKeys = []) {
  if (!job || job.ledgerCheckPending === true || job.liveCheckIncomplete === true) return false;
  if (SENT_JOB_STATUSES.has(job.status)) return true;
  if (OPEN_JOB_STATUSES.has(job.status)) {
    const signed = new Set((Array.isArray(job.collectedSigners) ? job.collectedSigners : []).map(keyOf).filter(Boolean));
    return signerKeys.length > 0 && signerKeys.every((k) => signed.has(k));
  }
  return true;
}

/** Darf fuer einen Job mit diesem Stand "Jetzt signieren" angeboten werden? Nur offene Jobs ohne ausstehende Pruefung. */
export function jobIsSignable(dialog) {
  const status = dialog?.status || 'pending_signatures';
  return OPEN_JOB_STATUSES.has(status) && dialog?.ledgerCheckPending !== true && !dialog?.outcomeOpen;
}
