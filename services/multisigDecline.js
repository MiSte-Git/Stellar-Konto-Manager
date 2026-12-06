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

const { StrKey } = require('@stellar/stellar-sdk');

const DECLINE_REASON_MIN = 3;
const DECLINE_REASON_MAX = 200;
// Vor jeder weiteren Pruefung: mehr Codepoints als das gelten nie als Grund (auch nicht nach trim).
const DECLINE_REASON_RAW_MAX = 1000;
// trim: ASCII-Leerraum (Tab, LF, VT, FF, CR) und Leerzeichen (Zs) an den Enden. Alles andere bleibt und wird unten
// geprueft. In PHP steht dafuer \x0B statt \v, weil \v in PCRE jeden vertikalen Leerraum meint (Review J-4).
const TRIM_RE = /^[\t\n\v\f\r\p{Zs}]+|[\t\n\v\f\r\p{Zs}]+$/gu;
// Verboten (Review J-3): Steuerzeichen (Cc, auch Zeilenumbruch und Tab), Formatzeichen (Cf: Bidi-Steuerzeichen
// U+202A bis U+202E und U+2066 bis U+2069, U+061C, U+200B bis U+200F, U+2060 bis U+2064, U+FEFF), Zeilen- und
// Absatztrenner (Zl, Zp), einzelne Surrogate (Cs), Private Use (Co), nicht vergebene Codepoints (Cn), alles mit
// Default_Ignorable_Code_Point (unsichtbar dargestellt: U+034F, U+115F, U+1160, U+3164, U+FFA0, Variation Selectors
// U+FE00 bis U+FE0F und U+E0100 bis U+E01EF u. a.) und das leere Braille-Zeichen U+2800.
const FORBIDDEN_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/u;
// Hoechstens drei Kombinationszeichen hintereinander: laengere Stapel ragen ueber die Zeile und koennen die
// Kennzeichnung im Job-Detail ueberdecken (Review J-3).
const MARK_RUN_RE = /\p{M}{4}/u;
// Secret Key zusammenhaengend (S plus 55 Zeichen Base32, gross, auch mit Leerzeichen dazwischen), ohne Pruefsumme:
// fail-closed auch fuer einen Key mit einem Tippfehler, der sich sonst durchprobieren liesse.
const SECRET_LIKE_RE = /S[A-Z2-7]{55}/;
const SPACES_RE = /[ \p{Zs}]/gu;
// Wie containsSecretKey (frontend/src/utils/secretKeyDetection.js, Review J-1): G- und M-Adressen, dann alles ausser
// Base32 entfernen, jeder Kandidat S plus 55 mit Pruefsumme. Findet Keys mit Trennzeichen, klein oder in Vollbreite.
const PUBLIC_KEY_RE = /[GM][A-Z2-7]{55,68}/g;
const SECRET_LENGTH = 56;

function isPaymentDestination(t) {
  return StrKey.isValidEd25519PublicKey(t) || StrKey.isValidMed25519PublicKey(t);
}

function stripPublicKeys(text) {
  return text.replace(PUBLIC_KEY_RE, (t) => {
    if (isPaymentDestination(t)) return ' ';
    // Laengerer Treffer (Adresse plus angehaengte Buchstaben): gueltige G-Adresse am Anfang?
    return StrKey.isValidEd25519PublicKey(t.slice(0, 56)) ? ` ${t.slice(56)}` : t;
  });
}

/** Steckt ein Secret Key (mit gueltiger Pruefsumme) im Text, auch getrennt, klein oder in Vollbreite? */
function containsSecretKey(value) {
  const raw = String(value ?? '').normalize('NFKC');
  if (!raw.trim()) return false;
  const cleaned = stripPublicKeys(raw.toUpperCase()).replace(/[^A-Z2-7]/g, '');
  for (let i = cleaned.indexOf('S'); i !== -1 && i + SECRET_LENGTH <= cleaned.length; i = cleaned.indexOf('S', i + 1)) {
    if (StrKey.isValidEd25519SecretSeed(cleaned.slice(i, i + SECRET_LENGTH))) return true;
  }
  return false;
}

/**
 * Gepruefter Freitext eines Fremden (NFC, getrimmt, eine Zeile) oder null. Die Regeln von Grund und createdBy sind
 * dieselben, nur die Laenge unterscheidet sich (Buendel 2, Punkt 4): min bis max Codepoints, keine Steuer-, Bidi- und
 * unsichtbaren Zeichen, Kombinationszeichen begrenzt, kein Secret Key (auch getrennt, klein, Vollbreite).
 */
function normalizeFreeText(value, min, max) {
  if (typeof value !== 'string') return null;
  if (Array.from(value).length > DECLINE_REASON_RAW_MAX) return null;
  if (/\p{Cs}/u.test(value)) return null;
  const text = value.normalize('NFC').replace(TRIM_RE, '');
  const length = Array.from(text).length;
  if (length < min || length > max) return null;
  if (FORBIDDEN_RE.test(text) || MARK_RUN_RE.test(text)) return null;
  if (SECRET_LIKE_RE.test(text.replace(SPACES_RE, '')) || containsSecretKey(text)) return null;
  return text;
}

/** Gepruefter Grund (NFC, getrimmt) oder null, wenn er nicht gueltig ist. */
function normalizeDeclineReason(value) {
  return normalizeFreeText(value, DECLINE_REASON_MIN, DECLINE_REASON_MAX);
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
  containsSecretKey,
  dropDeclinesOfCollected,
  normalizeDeclineReason,
  normalizeFreeText,
  sanitizeDeclinedSigners,
  withSanitizedDeclines,
};
