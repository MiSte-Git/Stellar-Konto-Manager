// Ablehnen eines Multisig-Jobs durch einen Signer. Gleiche Logik in api/multisigDecline.php.
//
// Eine Ablehnung ist zunaechst eine Information fuer die anderen Signer: Auf dem Netz
// stoppt sie die Transaktion nicht (dafuer gibt es den Widerruf per bumpSequence). Der
// Job selbst wird aber abgelehnt (Status rejected, nimmt keine Signaturen mehr an),
// sobald die Signer, die nicht abgelehnt haben, das noetige Gewicht nicht mehr
// erreichen koennen. Das Gewicht kommt aus den aktuellen Signern des Kontos (Horizon),
// nie aus der Anfrage.
//
// J2: Ablehnen nur mit Grund. Der Grund ist Text eines Signers, den andere Signer lesen (auch Signer eines anderen
// Kontos). normalizeDeclineReason prueft ihn wie api/multisigDecline.php (gemeinsame Faelle in
// test/assets/decline-reason.json) und wie das Frontend (frontend/src/utils/multisig/declineReason.js).
'use strict';

const DECLINE_REASON_MIN = 3;
const DECLINE_REASON_MAX = 200;
// Vor jeder weiteren Pruefung: mehr Codepoints als das gelten nie als Grund (auch nicht nach trim).
const DECLINE_REASON_RAW_MAX = 1000;
// trim: ASCII-Leerraum und Leerzeichen (Zs) an den Enden. Alles andere bleibt und wird unten geprueft.
const TRIM_RE = /^[\t\n\v\f\r\p{Zs}]+|[\t\n\v\f\r\p{Zs}]+$/gu;
// Steuerzeichen (Cc, auch Zeilenumbruch und Tab), Formatzeichen (Cf: Bidi-Steuerzeichen U+202A bis U+202E und
// U+2066 bis U+2069, U+061C, unsichtbare Zeichen U+200B bis U+200F, U+2060 bis U+2064, U+FEFF), Zeilen- und
// Absatztrenner (Zl, Zp), einzelne Surrogate (Cs).
const FORBIDDEN_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;
// Secret Key: S plus 55 Zeichen Base32 (gross), auch mit Leerzeichen dazwischen. Ohne Pruefsumme (fail-closed).
const SECRET_LIKE_RE = /S[A-Z2-7]{55}/;
const SPACES_RE = /[ \p{Zs}]/gu;

/** Gepruefter Grund (NFC, getrimmt) oder null, wenn er nicht gueltig ist. */
function normalizeDeclineReason(value) {
  if (typeof value !== 'string') return null;
  if (Array.from(value).length > DECLINE_REASON_RAW_MAX) return null;
  if (/\p{Cs}/u.test(value)) return null;
  const text = value.normalize('NFC').replace(TRIM_RE, '');
  const length = Array.from(text).length;
  if (length < DECLINE_REASON_MIN || length > DECLINE_REASON_MAX) return null;
  if (FORBIDDEN_RE.test(text)) return null;
  if (SECRET_LIKE_RE.test(text.replace(SPACES_RE, ''))) return null;
  return text;
}

/**
 * Ablehnungen beim Lesen und Schreiben der Jobdatei: ein ungueltiger oder nicht normalisierter Grund (Altwert,
 * von Hand geaendert) faellt weg, die Ablehnung selbst bleibt. Gueltige Gruende bleiben unveraendert.
 */
function sanitizeDeclinedSigners(list) {
  if (!Array.isArray(list)) return list;
  return list.map((d) => {
    if (!d || typeof d !== 'object' || !('reason' in d)) return d;
    if (normalizeDeclineReason(d.reason) === d.reason) return d;
    const { reason, ...rest } = d; // eslint-disable-line no-unused-vars
    return rest;
  });
}

/** Job mit bereinigten Ablehnungen (siehe sanitizeDeclinedSigners). */
function withSanitizedDeclines(job) {
  if (!job || typeof job !== 'object' || !Array.isArray(job.declinedSigners)) return job;
  return { ...job, declinedSigners: sanitizeDeclinedSigners(job.declinedSigners) };
}

/**
 * @param {object} job
 * @param {string} signerPk - der ablehnende Signer (Besitz per Challenge geprueft)
 * @param {Array<{publicKey: string, weight: number}>} liveSigners
 * @param {string} nowIso
 * @param {string} reason - geprueft (normalizeDeclineReason); erneutes Ablehnen ersetzt den Grund
 * @returns {{ declinedSigners: Array<{publicKey: string, at: string, reason: string}>, status: string, possibleWeight: number }}
 */
function applyDecline(job, signerPk, liveSigners, nowIso, reason) {
  const previous = Array.isArray(job?.declinedSigners) ? job.declinedSigners : [];
  const declinedSigners = previous.filter((d) => d && d.publicKey && d.publicKey !== signerPk);
  declinedSigners.push({ publicKey: signerPk, at: nowIso, reason });
  const declinedKeys = new Set(declinedSigners.map((d) => d.publicKey));
  const possibleWeight = (Array.isArray(liveSigners) ? liveSigners : [])
    .filter((s) => s && Number(s.weight || 0) > 0 && !declinedKeys.has(s.publicKey))
    .reduce((sum, s) => sum + Number(s.weight || 0), 0);
  const required = Number(job?.requiredWeight || 0);
  const status = required > 0 && possibleWeight < required ? 'rejected' : String(job?.status || 'pending_signatures');
  return { declinedSigners, status, possibleWeight };
}

// Wer doch noch signiert hat, gilt nicht mehr als ablehnend; der Grund faellt mit der Ablehnung weg.
function dropDeclinesOfCollected(declinedSigners, collectedSigners) {
  const collected = new Set((Array.isArray(collectedSigners) ? collectedSigners : []).map((c) => c?.publicKey));
  return (Array.isArray(declinedSigners) ? declinedSigners : []).filter((d) => d && !collected.has(d.publicKey));
}

module.exports = {
  DECLINE_REASON_MAX,
  DECLINE_REASON_MIN,
  applyDecline,
  dropDeclinesOfCollected,
  normalizeDeclineReason,
  sanitizeDeclinedSigners,
  withSanitizedDeclines,
};
