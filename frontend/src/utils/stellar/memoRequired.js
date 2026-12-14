// SEP-29: Ein Konto signalisiert ueber den Data-Entry config.memo_required = "1",
// dass eingehende Zahlungen ein Memo brauchen (typisch: Boersen und Custodians,
// die viele Kunden auf einem Konto fuehren). Ohne Memo kann der Empfaenger die
// Zahlung keinem Kunden zuordnen.
//
// Gleiche Pruefung wie Horizon.Server.checkMemoRequired() im stellar-sdk:
// Horizon liefert Data-Entries base64-kodiert in data_attr, "1" ist "MQ==".

import { AccountRequiresMemoError, NotFoundError } from '@stellar/stellar-sdk';

export const MEMO_REQUIRED_DATA_KEY = 'config.memo_required';
const MEMO_REQUIRED_VALUE_B64 = 'MQ==';
// Strenges Base64 wie von Horizon geliefert (Data-Werte 1 bis 64 Bytes, also nie leer).
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_DATA_VALUE_BYTES = 64;

// Kanonisches Base64 eines Data-Werts (Review SFY-4): Form, Laenge 1 bis 64 Bytes und exakt dasselbe beim erneuten
// Kodieren. MR== und Mf== ergeben dasselbe Byte wie MQ==, sind aber nicht kanonisch (gesetzte Fuellbits).
function isCanonicalDataValue(value) {
  if (typeof value !== 'string' || value === '' || !STRICT_BASE64_RE.test(value)) return false;
  let bytes;
  try {
    bytes = atob(value);
  } catch {
    return false;
  }
  if (bytes.length < 1 || bytes.length > MAX_DATA_VALUE_BYTES) return false;
  return btoa(bytes) === value;
}

// Memo-Pflicht eines geladenen Kontos: 'required', 'none' oder 'unknown'. Horizon liefert data_attr fuer
// jedes Konto als Objekt (leer, wenn es keine Data-Entries gibt). Fehlt es, ist es kein Objekt oder ist der
// Eintrag kein Text, laesst sich die Pflicht nicht feststellen: 'unknown', die Aufrufer sperren dann
// (fail-closed, Review SFR-8). Vorher galt das als keine Pflicht. Ein Eintrag, der kein gueltiges Base64 ist
// (auch leer), ist eine beschaedigte Darstellung, kein anderer Wert: ebenfalls 'unknown' (Review SFX-3).
// Ein gueltiger anderer Wert (z. B. MA==) ist keine Pflicht, wie im SDK und nach SEP-29. Gueltig heisst kanonisch:
// Form, 1 bis 64 Bytes und unveraendert beim erneuten Kodieren (Review SFY-4).
export function memoRequirement(account) {
  const data = account?.data_attr;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'unknown';
  if (!Object.prototype.hasOwnProperty.call(data, MEMO_REQUIRED_DATA_KEY)) return 'none';
  const value = data[MEMO_REQUIRED_DATA_KEY];
  if (!isCanonicalDataValue(value)) return 'unknown';
  return value === MEMO_REQUIRED_VALUE_B64 ? 'required' : 'none';
}

// Nur fuer Hinweise: true, wenn die Pflicht sicher besteht.
export function accountRequiresMemo(account) {
  return memoRequirement(account) === 'required';
}

// stellar-sdk wirft in checkMemoRequired() einen AccountRequiresMemoError, wenn ein Ziel ein Memo
// verlangt und keins gesetzt ist. Die SDK-Klasse setzt keinen eigenen name (er bleibt 'Error'),
// deshalb Erkennung ueber die Klasse selbst (instanceof). Der Name bleibt als Rueckfall fuer
// Fehler, die SKM selbst mit diesem Namen wirft (isAccountRequiresMemoError, makeMemoRequiredError).
export function isAccountRequiresMemoError(err) {
  return err instanceof AccountRequiresMemoError || err?.name === 'AccountRequiresMemoError';
}

/** Fehler "Konto verlangt ein Memo" fuer die eigene Pruefung von SKM (wie der des SDK). */
export function makeMemoRequiredError(accountId = '', operationIndex = 0) {
  return new AccountRequiresMemoError('account requires memo', accountId, operationIndex);
}

/**
 * Horizon kennt das Konto nicht (404). Erkennung ueber die Klasse des SDK (wie checkMemoRequired()
 * im SDK selbst), nicht ueber err.response.status: Bei NotFoundError ist response der Body der
 * Antwort, und der traegt "status" nur bei Horizon selbst (ein Proxy liefert anderen Inhalt).
 */
export function isNotFoundError(err) {
  return err instanceof NotFoundError;
}
