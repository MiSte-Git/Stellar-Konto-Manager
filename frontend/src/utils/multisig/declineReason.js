import { containsSecretKey } from '../secretKeyDetection.js';

// J2: Grund beim Ablehnen eines Multisig-Jobs. Gleiche Pruefung wie normalizeDeclineReason in
// services/multisigDecline.js und skm_normalize_decline_reason in api/multisigDecline.php (gemeinsame Faelle in
// test/assets/decline-reason.json). Das Backend prueft selbst; hier dient sie dem Formular (Knopf erst mit gueltigem
// Grund, Zaehler) und der Anzeige (ein Grund, der sie nicht besteht, wird nicht gezeigt).

export const DECLINE_REASON_MIN = 3;
export const DECLINE_REASON_MAX = 200;
const DECLINE_REASON_RAW_MAX = 1000;
const TRIM_RE = /^[\t\n\v\f\r\p{Zs}]+|[\t\n\v\f\r\p{Zs}]+$/gu;
// Cc (auch Zeilenumbruch, Tab), Cf (Bidi-Steuerzeichen, unsichtbare Zeichen, U+FEFF), Zl, Zp, Cs, Co, Cn,
// Default_Ignorable_Code_Point (unsichtbar dargestellt, z. B. U+3164, Variation Selectors) und U+2800 (Review J-3)
const FORBIDDEN_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800]/u;
// hoechstens drei Kombinationszeichen hintereinander (Review J-3)
const MARK_RUN_RE = /\p{M}{4}/u;
// zusammenhaengend auch ohne Pruefsumme (ein Key mit Tippfehler liesse sich durchprobieren); mit Pruefsumme
// zusaetzlich containsSecretKey: getrennt, klein, Vollbreite (Review J-1)
const SECRET_LIKE_RE = /S[A-Z2-7]{55}/;
const SPACES_RE = /[ \p{Zs}]/gu;

function looksLikeSecret(text) {
  return SECRET_LIKE_RE.test(text.replace(SPACES_RE, '')) || containsSecretKey(text);
}

/**
 * Gepruefter Freitext eines Fremden (NFC, getrimmt, eine Zeile) oder null: min bis max Codepoints, gleiche Regeln wie
 * normalizeFreeText in services/multisigDecline.js. Gemeinsam fuer den Grund (3 bis 200) und createdBy (1 bis 64,
 * utils/multisig/createdBy.js).
 */
export function normalizeFreeText(value, min, max) {
  if (typeof value !== 'string') return null;
  if (Array.from(value).length > DECLINE_REASON_RAW_MAX) return null;
  if (/\p{Cs}/u.test(value)) return null;
  const text = value.normalize('NFC').replace(TRIM_RE, '');
  const length = Array.from(text).length;
  if (length < min || length > max) return null;
  if (FORBIDDEN_RE.test(text) || MARK_RUN_RE.test(text)) return null;
  if (looksLikeSecret(text)) return null;
  return text;
}

/** Gepruefter Grund (NFC, getrimmt) oder null. */
export function normalizeDeclineReason(value) {
  return normalizeFreeText(value, DECLINE_REASON_MIN, DECLINE_REASON_MAX);
}

/**
 * Stand der Eingabe fuer das Formular: Laenge in Codepoints (nach NFC und trim) und der Grund, warum sie nicht
 * gilt: 'short', 'long', 'chars' (Steuer-, Bidi- oder unsichtbare Zeichen, Zeilenumbruch), 'secret' oder null.
 */
export function declineReasonState(value) {
  const raw = typeof value === 'string' ? value : '';
  const text = raw.normalize('NFC').replace(TRIM_RE, '');
  const length = Array.from(text).length;
  let problem = null;
  if (FORBIDDEN_RE.test(text) || MARK_RUN_RE.test(text) || /\p{Cs}/u.test(raw)) problem = 'chars';
  else if (looksLikeSecret(text)) problem = 'secret';
  else if (length > DECLINE_REASON_MAX || Array.from(raw).length > DECLINE_REASON_RAW_MAX) problem = 'long';
  else if (length < DECLINE_REASON_MIN) problem = 'short';
  return { length, problem, reason: problem ? null : normalizeDeclineReason(raw) };
}

/** Zeitpunkt einer Ablehnung (ISO aus dem Backend) als Datum und Uhrzeit; nicht lesbar: der Rohwert oder '-'. */
export function formatDeclineTime(at, language) {
  const ms = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return typeof at === 'string' && at ? at : '-';
  try {
    return new Intl.DateTimeFormat(language || 'de', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}
