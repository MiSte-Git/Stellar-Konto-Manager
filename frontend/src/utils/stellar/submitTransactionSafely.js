// Shared helper for submitting a signed transaction to Horizon while handling
// ambiguous network failures (timeout / 5xx) that leave the actual outcome
// unknown - the transaction may have been applied even though the request
// itself failed. Used by SendPaymentPage.jsx and AssetSearch.jsx so both
// treat "we don't know if this went through" the same way instead of letting
// the caller resubmit blindly and risk a duplicate operation.

import { xdr } from '@stellar/stellar-sdk';
import { txHashHex } from './txHash.js';
import { feeBumpHashOf, recordMatchesHash } from '../submitGuard/ambiguousResolve.js';
import { isNotFoundError, makeMemoRequiredError, memoRequirement } from './memoRequired.js';
import { isTransientLoadError, loadWithBackoff } from './retryLoad.js';

import { hasUsableResultCodes, matchesSubmitHash } from './submitEvidence.js';

export { hasUsableResultCodes };

export function isAmbiguousSubmitError(err) {
  if (hasUsableResultCodes(err?.response?.data?.extras?.result_codes)) return false;
  const status = err?.response?.status;
  if (typeof status !== 'number' || status === 0) return true;
  return status === 408 || status === 429 || status >= 500;
}

// Kurze Beschreibung eines Fehlers fuer die Diagnose: Name, Meldung, HTTP-Status oder
// "keine lesbare Antwort" (fetch ohne Response: Netzfehler, CORS, Blocker). Keine Bodies.
export function describeRequestError(err) {
  const status = Number(err?.response?.status) || null;
  return {
    name: String(err?.name || 'Error').slice(0, 60),
    message: String(err?.message || err || '').slice(0, 200),
    status,
    statusText: status ? String(err?.response?.statusText || '').slice(0, 60) : '',
    readable: !!status,
  };
}

// Methode und URL (nur Origin und Pfad, ohne Query und Zugangsdaten) der Anfrage, die gescheitert
// ist, soweit der Fehler sie traegt (axios: config, beim SDK auch unter cause). Kein Body, keine
// Header. null, wenn nichts bekannt ist.
export function requestTargetOf(err) {
  const cfg = err?.config || err?.cause?.config;
  if (!cfg?.url) return null;
  try {
    const u = new URL(String(cfg.url), cfg.baseURL ? String(cfg.baseURL) : undefined);
    return { method: String(cfg.method || 'get').toUpperCase(), url: `${u.origin}${u.pathname}` };
  } catch {
    return null;
  }
}

// URL eines Horizon-Endpunkts ohne Query (nur Origin und Pfad), '' wenn unbekannt.
function horizonEndpointUrl(server, path) {
  try {
    const base = new URL(String(server?.serverURL || ''));
    const pathname = `${base.pathname.replace(/\/+$/, '')}/${path}`;
    return `${base.origin}${pathname}`;
  } catch {
    return '';
  }
}

// lookups (optional): Array, in das jede Abfrage ihr Ergebnis schreibt
// ({ at, result: 'found' | 'notFound' | 'status' | 'network', status?, name?, message? }).
export async function findSubmittedTransaction(server, hash, { attempts = 8, delayMs = 1500, lookups = null } = {}) {
  if (!hash) return null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const at = new Date().toISOString();
    try {
      const record = await server.transactions().transaction(hash).call();
      // Nur ein Datensatz mit genau diesem Hash zaehlt (nicht jede 200-Antwort), auch als
      // innere Transaktion eines Fee-Bumps.
      if (recordMatchesHash(record, hash)) {
        lookups?.push({ at, result: 'found' });
        return record;
      }
      lookups?.push({ at, result: 'empty' });
    } catch (lookupErr) {
      const status = lookupErr?.response?.status;
      if (status && status !== 404) {
        console.debug?.('transaction confirmation lookup failed', lookupErr);
      }
      if (status === 404) lookups?.push({ at, result: 'notFound', status: 404 });
      else {
        const d = describeRequestError(lookupErr);
        lookups?.push({ at, result: status ? 'status' : 'network', status: d.status, name: d.name, message: d.message });
      }
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return null;
}

// Thrown instead of the original network error when a submit failed
// ambiguously and the follow-up hash lookup could not confirm either
// outcome. Callers should surface this distinctly (not as a generic
// failure) and block immediate resubmission until the user has checked
// the transaction hash manually.
// diagnostics (optional): { request: { method, url, at, durationMs, error, online, visibility },
// lookups: [...] } ohne Body, XDR oder Secrets (siehe submitTransactionSafely).
// Thrown BEFORE anything was sent: the pre-submit memo check (SEP-29, loads the destination
// account with GET) failed for a network or server reason. Nothing was posted, the outcome is
// not unclear; the user can simply try again. request: { method, url } of the failed GET.
// reason: 'unreachable' (Laden gescheitert) oder 'unknown' (Kontodaten unvollstaendig oder beschaedigt, Review SFX-3).
// Die Meldung bleibt fuer bestehende Aufrufer gleich; "Zahlung senden" waehlt den Text ueber reason.
export class PreSubmitCheckError extends Error {
  constructor(cause, reason = 'unreachable') {
    super('submitTransaction.failed:memoCheck.unreachable');
    this.name = 'PreSubmitCheckError';
    this.reason = reason === 'unknown' ? 'unknown' : 'unreachable';
    this.cause = cause;
    this.request = requestTargetOf(cause);
  }
}

export class AmbiguousSubmitResultError extends Error {
  constructor(hash, cause, diagnostics = null) {
    super('submitTransaction.ambiguousResult');
    this.name = 'AmbiguousSubmitResultError';
    this.hash = hash;
    this.cause = cause;
    this.diagnostics = diagnostics;
  }
}

// Ursache eines unklaren Ausgangs, wenn Horizon (oder ein Vermittler) mit Erfolg antwortet, der Hash aber fehlt oder
// nicht zu unserer Transaktion passt (SKM-03). Nicht als Netzwerkfehler anzeigen (Review SF-8).
export class UnverifiedSubmitResponseError extends Error {
  constructor(receivedHash) {
    super('submitTransaction.unverifiedResponse');
    this.name = 'UnverifiedSubmitResponseError';
    this.receivedHash = typeof receivedHash === 'string' && /^[0-9a-f]{64}$/i.test(receivedHash) ? receivedHash.toLowerCase() : '';
  }
}

// Kurzform eines empfangenen Hashs fuer die Anzeige, leer ohne gueltigen Hash.
export function shortReceivedHash(err) {
  const h = err?.receivedHash || '';
  return h ? `${h.slice(0, 8)}…${h.slice(-8)}` : '';
}

// Horizon fuehrt auch fehlgeschlagene Transaktionen im Ledger (Gebuehr bezahlt, Operationen
// nicht ausgefuehrt, successful === false). Wird eine solche Transaktion nach einem
// mehrdeutigen Submit-Fehler gefunden, ist das Ergebnis eindeutig: fehlgeschlagen.
// Der Fehler bildet die Form einer normalen Horizon-Ablehnung nach (response.data.extras.
// result_codes), damit die bestehenden Fehleranzeigen ihn ohne Sonderfall darstellen.
export class SubmittedTransactionFailedError extends Error {
  constructor(hash, record) {
    super('submitTransaction.ledgerFailed');
    this.name = 'SubmittedTransactionFailedError';
    this.hash = hash;
    this.feeBumpHash = feeBumpHashOf(record, hash);
    this.record = record;
    this.response = {
      status: 400,
      data: { extras: { result_codes: { transaction: txResultCodeFromXdr(record?.result_xdr) } } },
    };
  }
}

// result_xdr -> Horizon-Schreibweise, z. B. txFailed -> tx_failed
// Bei einem Fee-Bump-Datensatz zaehlt das Ergebnis der inneren Transaktion (unsere), nicht
// txFeeBumpInnerFailed/-Success der aeusseren.
const xdrField = (o, k) => (typeof o?.[k] === 'function' ? o[k]() : o?.[k]);
const xdrUnionName = (u) => (typeof u?.switch === 'function' ? u.switch().name : u?.type);
const xdrUnionValue = (u) => (typeof u?.value === 'function' ? u.value() : u?.value);

export function txResultCodeFromXdr(resultXdr) {
  try {
    // v16: Feld-Getter result() und Union-Diskriminante switch().name;
    // ab v17 (js-xdr v5) Felder als Properties und Diskriminante als .type.
    const decoded = xdr.TransactionResult.fromXDR(resultXdr, 'base64');
    const inner = xdrField(decoded, 'result');
    let name = xdrUnionName(inner);
    if (name === 'txFeeBumpInnerFailed' || name === 'txFeeBumpInnerSuccess') {
      const pair = xdrUnionValue(inner);
      const innerName = xdrUnionName(xdrField(xdrField(pair, 'result'), 'result'));
      if (typeof innerName === 'string' && innerName) name = innerName;
    }
    if (typeof name !== 'string' || !name) return 'tx_failed';
    return name.replace(/([A-Z])/g, '_$1').toLowerCase();
  } catch {
    return 'tx_failed';
  }
}

const KNOWN_MEMO_TYPES = new Set(['none', 'text', 'id', 'hash', 'return']);
// Operationen mit Ziel, die SEP-29 betrifft (wie checkMemoRequired des SDK).
const MEMO_CHECK_OPERATIONS = new Set(['payment', 'pathPaymentStrictReceive', 'pathPaymentStrictSend', 'accountMerge']);

/**
 * Memo-Pflicht (SEP-29) der FERTIG GEBAUTEN Transaktion pruefen: Ziel jeder payment-, pathPayment- und
 * accountMerge-Operation, nur ohne Memo, nicht fuer M-Adressen, bei Fee-Bump die innere Transaktion (wie
 * checkMemoRequired des SDK). Anders als das SDK, das nur mit MQ== vergleicht und alles andere durchlaesst,
 * gilt die Dreizustandspruefung memoRequirement (Review SFX-3): Pflicht ist AccountRequiresMemoError (Klasse des
 * SDK), unbekannte oder beschaedigte Kontodaten sind PreSubmitCheckError, also "nichts gesendet". Ein echter 404
 * (Konto gibt es nicht) ist keine Pflicht (Aktivierung). Ein Ladefehler (Netz, Server) oder ein Server ohne
 * loadAccount ist PreSubmitCheckError. Wiederholt wird nur das Laden (GET). sleep: nur fuer Tests.
 */
// isAborted (optional): Abbruch des Aufrufers, vor jedem Laden und nach jeder Antwort geprueft (Review SFY-7); wirft
// dann einen Fehler mit code flow_cancelled, ohne weitere Anfrage.
export async function verifyMemoRequired(server, tx, { sleep, isAborted } = {}) {
  const checkAborted = () => {
    if (typeof isAborted === 'function' && isAborted()) throw Object.assign(new Error('flow_cancelled'), { code: 'flow_cancelled' });
  };
  if (typeof server?.loadAccount !== 'function') {
    throw new PreSubmitCheckError(new Error('loadAccount unavailable'));
  }
  const inner = tx?.innerTransaction || tx;
  if (!inner || !Array.isArray(inner.operations)) throw new PreSubmitCheckError(new Error('transaction unreadable'));
  // Nur ein lesbarer Memo-Typ entscheidet: gesetztes Memo heisst keine Pruefung, kein Memo heisst pruefen, alles andere
  // (fehlend, unbekannt) ist nicht pruefbar (Review SFY-8).
  const memoType = inner.memo?.type;
  if (!KNOWN_MEMO_TYPES.has(memoType)) throw new PreSubmitCheckError(new Error('memo type unreadable'));
  if (memoType !== 'none') return;
  const checked = new Set();
  for (let index = 0; index < inner.operations.length; index += 1) {
    const op = inner.operations[index];
    if (!MEMO_CHECK_OPERATIONS.has(op?.type)) continue;
    const destination = op.destination;
    if (checked.has(destination)) continue;
    checked.add(destination);
    if (typeof destination === 'string' && destination.startsWith('M')) continue;
    checkAborted();
    let account;
    try {
      account = await loadWithBackoff(() => { checkAborted(); return server.loadAccount(destination); }, {
        ...(sleep ? { sleep } : {}),
        // Abbruch nie wiederholen, sondern sofort weitergeben.
        isRetryable: (err) => err?.code !== 'flow_cancelled' && isTransientLoadError(err),
      });
    } catch (loadErr) {
      if (loadErr?.code === 'flow_cancelled') throw loadErr;
      checkAborted();
      if (isNotFoundError(loadErr)) continue;
      throw new PreSubmitCheckError(loadErr);
    }
    checkAborted();
    const requirement = memoRequirement(account);
    if (requirement === 'required') throw makeMemoRequiredError(destination, index);
    if (requirement !== 'none') throw new PreSubmitCheckError(new Error('memo_requirement_unknown'), 'unknown');
  }
}

/**
 * skipMemoRequiredCheck: Der Aufrufer hat die Memo-Pruefung (SEP-29) selbst gemacht oder sie ist
 * nicht noetig. Sonst laeuft sie hier VOR dem Senden, getrennt vom POST: ein Fehler dabei (Netz,
 * Server) ist PreSubmitCheckError, also eindeutig "nichts gesendet", nie "unklar". Nur das Laden
 * der Empfaengerkonten wird mit Wartezeit wiederholt (GET), der POST nie.
 * sleep: nur fuer Tests.
 */
export async function submitTransactionSafely(server, tx, { skipMemoRequiredCheck = false, sleep } = {}) {
  const hash = txHashHex(tx);
  const startedAt = Date.now();
  let opts;
  // Ohne ausdrueckliches skip immer die eigene Pruefung, unabhaengig davon, ob der Server die alte SDK-Methode hat;
  // ein Server ohne loadAccount ist dann PreSubmitCheckError, nichts gesendet (Review SFY-8).
  if (!skipMemoRequiredCheck) await verifyMemoRequired(server, tx, { sleep });
  opts = { skipMemoRequiredCheck: true };
  let result;
  try {
    result = await (opts ? server.submitTransaction(tx, opts) : server.submitTransaction(tx));
  } catch (err) {
    if (!isAmbiguousSubmitError(err)) throw err;
    // Zustand zum Zeitpunkt des Fehlers, bevor die Nachfragen laufen.
    // Echte Methode und URL der gescheiterten Anfrage, falls der Fehler sie traegt.
    const target = requestTargetOf(err);
    const request = {
      method: target?.method || 'POST',
      url: target?.url || horizonEndpointUrl(server, 'transactions'),
      at: new Date(startedAt).toISOString(),
      durationMs: Date.now() - startedAt,
      error: describeRequestError(err),
      online: typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : null,
      visibility: typeof document !== 'undefined' ? document.visibilityState || '' : '',
    };
    const lookups = [];
    const confirmed = await findSubmittedTransaction(server, hash, { lookups });
    // Erfolg nur mit successful === true; ohne eindeutiges Feld bleibt der Ausgang offen.
    if (confirmed?.successful === false) throw new SubmittedTransactionFailedError(hash, confirmed);
    if (confirmed?.successful === true) return withSubmittedHash(confirmed, hash);
    throw new AmbiguousSubmitResultError(hash, err, { request, lookups });
  }
  // Der vorhandene Sendeeintrag bleibt bis zur Klärung über seinen eigenen Hash gesperrt.
  if (!matchesSubmitHash(result, hash)) throw new AmbiguousSubmitResultError(hash, new UnverifiedSubmitResponseError(result?.hash));
  return result.hash === hash ? result : { ...result, hash };
}

/**
 * Ergebnis eines gefundenen Datensatzes mit dem Hash, den wir gesendet haben (hash, id).
 * War es ein Fee-Bump einer anderen Partei um unsere Transaktion, steht dessen Hash
 * zusaetzlich in feeBumpHash (fuer Details).
 */
export function withSubmittedHash(record, hash) {
  const feeBumpHash = feeBumpHashOf(record, hash);
  if (!feeBumpHash && String(record?.hash || '').toLowerCase() === String(hash).toLowerCase()) return record;
  return { ...record, hash, id: hash, ...(feeBumpHash ? { feeBumpHash } : {}) };
}
