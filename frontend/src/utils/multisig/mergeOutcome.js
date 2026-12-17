// Ausgang einer Signatur fuer einen angelegten Job ("Jetzt signieren" im Ergebnisdialog), Review SGB Baustein 3.
//
// Zustaende eines Vorgangs: posting (Merge unterwegs) -> ended (Antwort oder Fehler da). Waehrend posting fuehren
// Zurueck, X, Escape, Sperre, Zeitfreigabe und Netzwechsel nie zurueck zum Stand "noch nicht gesendet", sondern zum
// offenen Ausgang (interrupted). Ein offener Ausgang wird nur durch eine gepruefte Antwort geklaert: passende Job-ID,
// passender lokaler Hash, bekannter Status, und ein offener Status nur, wenn die eigene Signatur darin steht.
import { StrKey } from '@stellar/stellar-sdk';
import { OPEN_JOB_STATUSES, SENT_JOB_STATUSES, isResolvedClarification, parseAccessToken, parseJob } from './jobResponse.js';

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
// localCodes: Fehler, die vor dem Senden lokal entstehen (Integritaet, fehlender Zugriff): nichts kam beim Server an.
const REJECTED_BEFORE_ACCEPT = new Set([400, 401, 403, 404, 422]);
export function classifyMergeError(e, localCodes) {
  const codes = Array.isArray(localCodes) ? localCodes : [localCodes];
  if (e?.code && codes.includes(e.code)) return 'rejected';
  return REJECTED_BEFORE_ACCEPT.has(Number(e?.status || 0)) ? 'rejected' : 'unknown';
}

/** 409 submit_unclear: der Server hat ausdruecklich ein unklares Senden gemeldet (Review SGC-2). */
export function isSubmitUnclearError(e) {
  return e?.code === 'submit_unclear' || e?.message === 'submit_unclear';
}

/** Merge-Antwort dieses Vorgangs als Job oder null (falsche ID, falscher Hash, unbekannter Status). */
export function acceptMergeResponse(op, data) {
  if (!op?.jobId || !op?.hash) return null;
  const parsed = parseJob(data, { expectedId: op.jobId, expectedHash: op.hash });
  return parsed.ok ? parsed.job : null;
}

// Review SGE-19: Nach dem Vertrag beider Server traegt ein Eintrag den Key in publicKey. Aliase (public_key, key) und
// Eintraege ohne publicKey bleiben lesbar, belegen aber keine Uebernahme; Annahme, Klaerung, Anzeige, Ablehnen und
// Merken werten damit gleich.
// Review SGF-12: auch fuer den Signaturstand der Ergebnisdialoge (computeJobSigningState).
export const collectedSignerKey = (x) => (x && typeof x === 'object' && typeof x.publicKey === 'string' ? x.publicKey : '');
const keyOf = collectedSignerKey;
const signerKeySet = (list) => new Set((Array.isArray(list) ? list : []).map(keyOf).filter(Boolean));

/**
 * Review SGF-7: Signer, die dieser Merge unter dem Lock des Servers neu uebernommen hat (Feld newSigners der 200-Antwort
 * beider Server). Der Vergleich zweier Ansichten im Browser belegt das nicht: Hat ein anderer Signer inzwischen selbst
 * signiert, stuende er sonst als Ergebnis des Imports da (Ed25519 ist deterministisch, die Signaturen sind gleich).
 * Ergebnis: Liste der Keys (auch leer) oder null, wenn das Feld fehlt oder nicht stimmig ist (kein Array, Doppelte,
 * kein gueltiger G-Key, Key nicht in collectedSigners der Antwort). null heisst: neutral melden.
 */
export function readNewSigners(job) {
  const list = job?.newSigners;
  if (!Array.isArray(list)) return null;
  const collected = signerKeySet(job.collectedSigners);
  const seen = new Set();
  for (const k of list) {
    if (typeof k !== 'string' || seen.has(k) || !StrKey.isValidEd25519PublicKey(k) || !collected.has(k)) return null;
    seen.add(k);
  }
  return [...seen];
}

/**
 * Hat der Server die Signatur dieser Keys uebernommen? Review SGC-7: Ein 200 belegt nur die Jobidentitaet. accepted
 * heisst, jeder eigene Key steht danach in collectedSigners; newSignature, dass mindestens einer vorher fehlte.
 */
export function signerOutcome(beforeSigners, afterSigners, ownKeys = []) {
  const before = signerKeySet(beforeSigners);
  const after = signerKeySet(afterSigners);
  const keys = ownKeys.filter(Boolean);
  const accepted = keys.length > 0 && keys.every((k) => after.has(k));
  return { accepted, newSignature: accepted && keys.some((k) => !before.has(k)) };
}

/**
 * Klaert ein nachgeladener Job (schon mit parseJob gegen ID und lokalen Hash geprueft) den offenen Ausgang? Ausstehende
 * oder unvollstaendige Pruefung: nein. Gesendet, fehlgeschlagen oder unklar gesendet: ja. Offen (Signaturen fehlen):
 * nur, wenn die eigene Signatur darin steht; ein alter offener Stand widerlegt keinen moeglichen Versand (SGB-7).
 * Andere Endzustaende (abgelaufen, Sequence verbraucht, abgelehnt): ja, der Dialog zeigt dann diesen Stand. Review
 * SGC-2: Hat der Server ausdruecklich submit_unclear gemeldet, klaert ein solcher Endzustand nur als belastbare
 * Klaerung wie in der Liste (resolvedAt, expired oder obsolete_seq, vollstaendige Pruefung).
 * signerKeys null: kein eigener Key zu pruefen (Import eines fremd signierten XDR, Review SGC-5); dann klaert auch ein
 * offener Stand ohne ausstehende Pruefung.
 */
export function clarifiesOpenOutcome(job, signerKeys = [], { submitUnclear = false } = {}) {
  if (!job || job.ledgerCheckPending === true || job.liveCheckIncomplete === true) return false;
  if (SENT_JOB_STATUSES.has(job.status)) return true;
  // Review SGD-4: Nach ausdruecklichem submit_unclear klaert nur ein Ledger-Ergebnis, ein weiter unklarer Stand oder eine
  // belastbare Klaerung; ein offener Stand (auch mit eigener Signatur) widerlegt den Versand nicht.
  if (submitUnclear) return isResolvedClarification(job);
  if (OPEN_JOB_STATUSES.has(job.status)) {
    if (signerKeys === null) return true;
    const signed = signerKeySet(job.collectedSigners);
    return signerKeys.length > 0 && signerKeys.every((k) => signed.has(k));
  }
  return true;
}

/**
 * Darf fuer einen Job mit diesem Stand "Jetzt signieren" angeboten werden? Nur offene Jobs mit bekanntem Status, ohne
 * ausstehende oder unvollstaendige Pruefung und mit gueltigem Zugriffstoken (Review SGC-8, SGC-9).
 */
export function jobIsSignable(dialog) {
  return OPEN_JOB_STATUSES.has(dialog?.status)
    && dialog?.ledgerCheckPending !== true && dialog?.liveCheckIncomplete !== true
    && !dialog?.outcomeOpen && parseAccessToken(dialog?.accessToken) !== null;
}
