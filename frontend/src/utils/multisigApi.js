import { Buffer } from 'buffer';
import { apiUrl } from './apiBase.js';
import { backendErrorMessage } from './multisigErrors.js';
import { submitReasonText } from './multisig/submitReason.js';
import { JOB_CREATE_TIMEOUT_MS } from './multisig/jobCreateTimeout.js';
import { readCreatedJobId } from './multisig/jobId.js';
import { keypairFromSecret, signChallengeMessage } from './signers/keyMaterial.js';
import { INVALID_RESPONSE, parseAccessToken, readJsonResponse } from './multisig/jobResponse.js';

// Review SGB-8: Antwort mit Status 2xx, deren JSON nicht lesbar ist. Nie Erfolg und nie "nicht gesendet"; beim Merge
// kann die Signatur schon angekommen sein (mayBeSent).
export { INVALID_RESPONSE };
function invalidResponseError(message, extra = {}) {
  return Object.assign(new Error(message), { code: INVALID_RESPONSE, ...extra });
}

function ensureOk(res) {
  if (res.ok) return;
  // Review SGD-13: Fehler beim Abruf heisst get_failed (vorher create_failed).
  const err = new Error('multisig.jobs.get_failed');
  err.status = res.status;
  throw err;
}

// Load a pending multisig job by id. `accessToken` is the per-job token returned
// when the job was created/listed (B3) - required by the backend to view the job.
export async function getPendingMultisigJob(id, accessToken) {
  try {
    const r = await fetch(apiUrl(`multisig/jobs/${encodeURIComponent(id)}`), {
      headers: accessToken ? { 'x-job-token': accessToken } : undefined,
    });
    const body = await readJsonResponse(r);
    ensureOk(r);
    if (!body.ok) throw invalidResponseError('multisig.jobs.get_failed');
    return body.data;
  } catch (e) {
    // Review SGC-16: HTTP-Status und Code bleiben erhalten (etwa 403 fuer ein abgelehntes geholtes Token).
    const msg = e?.message || 'multisig.jobs.get_failed';
    throw Object.assign(new Error(msg), e?.code ? { code: e.code } : {}, e?.status ? { status: e.status } : {});
  }
}

// Requests a short-lived (60s), single-use nonce for (jobId, signerPublicKey) -
// the first half of the possession proof the /token endpoint requires (H1
// fix): the caller must sign this nonce with the matching private key before
// a token is issued, so merely naming an active signer's public key is no
// longer sufficient on its own.
export async function getMultisigJobChallenge(jobId, signerPublicKey) {
  try {
    const r = await fetch(apiUrl(`multisig/jobs/${encodeURIComponent(jobId)}/challenge`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signer: signerPublicKey || '' }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(data?.error || 'multisig.jobs.challenge_failed');
      err.status = r.status;
      // 429 too_many_requests (C2): Wartezeit fuer die Meldung im Job-Detail und das Loeschen mehrerer Jobs.
      if (Number.isFinite(data?.retryAfter)) err.retryAfter = data.retryAfter;
      throw err;
    }
    return data; // { challenge, expiresAt }
  } catch (e) {
    if (e?.status) throw e;
    throw new Error(e?.message || 'multisig.jobs.challenge_failed');
  }
}

// Erlaubte Zwecke einer Challenge-Signatur, muessen zu den Backend-Endpunkten passen.
export const CHALLENGE_PURPOSES = Object.freeze(['token', 'decline', 'delete']);

// Signs a base64 challenge nonce with the given secret key, raw ed25519 (not a
// Stellar transaction - there is no XDR/network/sequence number involved,
// just a possession proof over server-issued random bytes). Returns the
// signature as base64, ready for getMultisigJobAccessToken()/declineMultisigJob()/
// deleteMultisigJob().
// purpose ist Pflicht und bindet die Signatur an eine Aktion: signiert wird immer
// `skm:<purpose>:` plus Nonce, nie die Nonce allein. Eine rohe 32-Byte-Nonce waere gleich
// lang wie ein Transaktions-Hash, ein manipuliertes Backend koennte sonst einen Tx-Hash
// als Challenge schicken und so eine gueltige Transaktions-Signatur erhalten.
// Gleich wie challengeMessage in services/challengeStore.js und api/challengeStore.php.
// F-6 (Review Fable): Laenge der Nonce, wie sie das Backend erzeugt (32 Zufallsbytes).
export const CHALLENGE_NONCE_BYTES = 32;

/**
 * Nonce aus der Challenge des Servers, nur als strikte base64 mit genau 32 Byte (gleiche Strenge wie K5 im
 * Backend, decodeStrictBase64 in services/signerAuth.js: Laenge durch 4 teilbar, nur Standardalphabet,
 * Padding nur am Ende, kanonische Form). Sonst Fehler multisig.jobs.invalid_challenge, es wird nichts signiert.
 * Grund: ADR 0004 sagt, keine signierte Nachricht sei 32 Byte lang. Das haengt sonst am Server: Mit einer
 * 22-Byte-Nonce waere skm:token: plus Nonce genau 32 Byte, so lang wie ein Transaktions-Hash.
 */
export function decodeChallengeNonce(challengeB64) {
  const invalid = () => new Error('multisig.jobs.invalid_challenge');
  if (typeof challengeB64 !== 'string' || challengeB64.length === 0 || challengeB64.length % 4 !== 0) throw invalid();
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(challengeB64)) throw invalid();
  const bytes = Buffer.from(challengeB64, 'base64');
  if (bytes.toString('base64') !== challengeB64 || bytes.length !== CHALLENGE_NONCE_BYTES) throw invalid();
  return bytes;
}

export function signMultisigJobChallenge(secret, challengeB64, purpose) {
  if (!CHALLENGE_PURPOSES.includes(purpose)) {
    throw new Error(`multisig.jobs.invalid_challenge_purpose: ${purpose || '-'}`);
  }
  // Erst die Nonce pruefen, dann den Key: bei ungueltiger Challenge wird nichts signiert.
  const nonceBytes = decodeChallengeNonce(challengeB64);
  const keypair = keypairFromSecret(secret);
  const data = Buffer.concat([Buffer.from(`skm:${purpose}:`, 'utf8'), nonceBytes]);
  const signature = signChallengeMessage(keypair, data);
  return Buffer.from(signature).toString('base64');
}

// Fetches the per-job access token for a caller who proves BOTH that they
// hold the private key for signerPublicKey (a valid `signature` over a
// getMultisigJobChallenge() nonce, H1 fix) AND is verified server-side as an
// active signer (weight > 0) of the job's account - checked against the
// account's live Horizon signer list, never trusted from client input. This is
// the only way to obtain a job's token, since the job list response no longer
// includes it (it used to, which let anyone who knew a public accountId read
// every pending job's token straight out of the list).
// challenge ist die Nonce aus getMultisigJobChallenge(), ueber die signiert wurde: Das Backend
// verbraucht nur genau diese, andere offene Challenges desselben Signers bleiben.
export async function getMultisigJobAccessToken(jobId, signerPublicKey, signature, challenge) {
  try {
    const r = await fetch(apiUrl(`multisig/jobs/${encodeURIComponent(jobId)}/token`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ signer: signerPublicKey || '', signature: signature || '', challenge: challenge || '' }),
    });
    const body = await readJsonResponse(r);
    const data = body.data;
    if (!r.ok) {
      const err = new Error(data?.error || 'multisig.jobs.token_failed');
      err.status = r.status;
      if (typeof data?.error === 'string') err.code = data.error;
      throw err;
    }
    // Review SGB-2: Nur ein gueltig geformtes Token zaehlt. Fehlend, leer, Leerraum oder falscher Typ ist ein Fehler,
    // nie null als Erfolg: Ohne Token wird nichts signiert und nichts gecacht.
    const token = body.ok ? parseAccessToken(data?.accessToken) : null;
    if (!token) throw invalidResponseError('multisig.jobs.token_failed');
    return token;
  } catch (e) {
    if (e?.status || e?.code === INVALID_RESPONSE) throw e;
    const err = new Error(e?.message || 'multisig.jobs.token_failed');
    throw err;
  }
}

// Merge a signed XDR into an existing job. `payload.accessToken` is the per-job
// token (B3) - required by the backend to merge a signature into the job.
export async function mergeSignedXdr(payload) {
  try {
    const r = await fetch(apiUrl(`multisig/jobs/${encodeURIComponent(payload.jobId)}/merge-signed-xdr`), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(payload.accessToken ? { 'x-job-token': payload.accessToken } : {}),
      },
      body: JSON.stringify({
        signedXdr: payload.signedXdr,
        clientCollected: payload.clientCollected,
        signers: payload.signers,
      }),
    });
    const body = await readJsonResponse(r);
    const data = body.data;
    if (!r.ok) {
      const err = new Error(backendErrorMessage(data?.error, 'multisig.jobs.merge_failed'));
      err.status = r.status;
      // Review SGB-8: maschinenlesbarer Code neben dem uebersetzten Text (z. B. save_failed_after_submit).
      if (typeof data?.error === 'string') err.code = data.error;
      throw err;
    }
    // 2xx ohne lesbares JSON: Die Signatur kann angekommen und der Job gesendet sein (Review SGB-8).
    if (!body.ok) throw invalidResponseError('multisig.jobs.merge_failed', { status: r.status, mayBeSent: true });
    return data;
  } catch (e) {
    if (e?.status || e?.code === INVALID_RESPONSE) throw e;
    const msg = e?.message || 'multisig.jobs.merge_failed';
    throw new Error(msg);
  }
}

// Legt einen Multisig-Job aus einem unsignierten XDR an (gleicher Request wie in
// ListTrustlines/SendPaymentPage). network: 'testnet' | 'public'.
// Mit Zeitlimit (Review DD-2, DD-3): ohne Antwort Fehler mit Code job_create_timeout und dem Text-Schluessel
// multisig:errors.jobCreateTimeout als message (formatErrorForUi uebersetzt ihn), Ausgang offen.
export async function createMultisigJobFromXdr({ network, accountId, txXdr }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JOB_CREATE_TIMEOUT_MS);
  let r;
  let data;
  try {
    r = await fetch(apiUrl('multisig/jobs'), {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ network, accountId, txXdr }),
    });
    data = await r.json().catch(() => ({}));
  } catch (e) {
    if (controller.signal.aborted) throw Object.assign(new Error('multisig:errors.jobCreateTimeout'), { code: 'job_create_timeout' });
    throw e;
  } finally {
    clearTimeout(timer);
  }
  if (!r.ok) throw new Error(backendErrorMessage(data?.error, 'multisig.jobs.create_failed'));
  // Review SGG-10: 2xx ohne gueltige, eindeutige Job-ID (leer, kaputt, widerspruechlich, nicht verwendbar): der Job kann
  // angelegt sein. Kein Fehler create_failed (sonst legt man ihn erneut an), sondern offener Anlageausgang ohne ID,
  // Token und Antwortwerte; Hash und XDR setzt der Aufrufer lokal.
  const id = readCreatedJobId(data);
  if (!id) {
    return {
      id: '', outcomeOpen: true, hash: '', xdr: txXdr, requiredWeight: null, collectedSigners: [], accessToken: '',
      status: '', submitReason: '',
    };
  }
  return {
    id,
    hash: data?.txHash || data?.tx_hash || '',
    xdr: data?.txXdrCurrent || data?.tx_xdr_current || txXdr,
    // Signaturstand und Zugriffstoken, soweit das Backend sie liefert (Ergebnisdialog, "Zum Job")
    requiredWeight: Number(data?.requiredWeight || 0) || null,
    collectedSigners: Array.isArray(data?.collectedSigners) ? data.collectedSigners : [],
    accessToken: data?.accessToken || '',
    // R-2: Status und Grund aus der Antwort (sendet das Backend beim Anlegen, steht hier der Ausgang).
    status: typeof data?.status === 'string' ? data.status : '',
    submitReason: submitReasonText(data?.submittedResult),
  };
}

// Review SGC-16: Ein 2xx zaehlt nur mit lesbarem JSON, ok === true und den vereinbarten Feldern (isValid). Sonst ist der
// Ausgang offen: Fehler invalid_response mit mayBeDone, nie ein Erfolg (leere 204, kaputtes JSON, ok:false).
async function jobRequest(url, options, fallbackError, isValid = () => true) {
  try {
    const r = await fetch(url, options);
    if (r.ok) {
      const body = await readJsonResponse(r);
      if (!body.ok || !body.data || body.data.ok !== true || !isValid(body.data)) {
        throw invalidResponseError(fallbackError, { status: r.status, mayBeDone: true });
      }
      return body.data;
    }
    const data = await r.json().catch(() => ({}));
    const err = new Error(data?.error || fallbackError);
    err.status = r.status;
    // 429 too_many_requests: Wartezeit fuer einen automatischen neuen Versuch (Loeschen mehrerer Jobs).
    if (Number.isFinite(data?.retryAfter)) err.retryAfter = data.retryAfter;
    // J1: 409 retention_period, ab wann der Job loeschbar ist (ISO oder null).
    if (typeof data?.deletableAt === 'string') err.deletableAt = data.deletableAt;
    throw err;
  } catch (e) {
    if (e?.status) throw e;
    throw new Error(e?.message || fallbackError);
  }
}

// Folgestatus einer Ablehnung beider Server (applyDecline): weiter offen oder abgelehnt.
const DECLINE_RESULT_STATUSES = new Set(['pending_signatures', 'ready_to_submit', 'rejected']);

// Ablehnen: signature ist die mit dem Signer-Key signierte Challenge (wie beim Token),
// damit das Backend weiss, welcher Signer ablehnt; challenge ist deren Nonce. reason ist der Pflichtgrund (J2,
// 3 bis 200 Zeichen, siehe utils/multisig/declineReason.js); er ist nicht signiert. Antwort: { ok, status, declinedSigners }.
export async function declineMultisigJob(jobId, signerPublicKey, signature, challenge, reason) {
  return jobRequest(apiUrl(`multisig/jobs/${encodeURIComponent(jobId)}/decline`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signer: signerPublicKey || '', signature: signature || '', challenge: challenge || '', reason: reason || '' }),
  }, 'multisig.jobs.decline_failed', (data) => DECLINE_RESULT_STATUSES.has(data.status)
    && Array.isArray(data.declinedSigners)
    // Review SGD-12: die Ablehnung gilt nur, wenn der ablehnende Signer selbst eingetragen ist.
    && data.declinedSigners.some((d) => d && typeof d === 'object' && d.publicKey === signerPublicKey));
}

// Einzelnen Job im Endzustand loeschen (C1): signature ist die mit dem Signer-Key und Zweck
// `delete` signierte Challenge, wie beim Ablehnen, challenge deren Nonce. Das Backend loescht nur fuer aktuelle
// Signer des Job-Kontos (live geprueft), das Job-Token reicht dafuer nicht.
export async function deleteMultisigJob(jobId, signerPublicKey, signature, challenge) {
  return jobRequest(apiUrl(`multisig/jobs/${encodeURIComponent(jobId)}/delete`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ signer: signerPublicKey || '', signature: signature || '', challenge: challenge || '' }),
  }, 'multisig.jobs.delete_failed');
}
