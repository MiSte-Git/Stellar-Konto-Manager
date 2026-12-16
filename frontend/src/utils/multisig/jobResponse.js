// Strenger Parser fuer Antworten der Multisig-Backends (Review SGB, Baustein 2). Was nicht genau passt, gilt als
// ungueltig: nie als Erfolg, nie als "nicht gesendet". Die Aufrufer behandeln ungueltig als unklar.

// Review SGB-8, SGC-16: Code fuer eine 2xx-Antwort ohne verlaesslichen Inhalt (hier, damit Seiten ihn ohne die API-Hülle
// importieren koennen; multisigApi.js exportiert ihn weiter).
export const INVALID_RESPONSE = 'invalid_response';

// Zugriffstoken beider Backends: Node base64url aus 32 Byte (43 Zeichen), PHP hex aus 32 Byte (64 Zeichen).
const ACCESS_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

/** Gueltiges Zugriffstoken oder null (fehlend, leer, Leerraum, falscher Typ, falsches Format). Review SGB-2. */
export function parseAccessToken(value) {
  return typeof value === 'string' && ACCESS_TOKEN_RE.test(value) ? value : null;
}

export const OPEN_JOB_STATUSES = new Set(['pending_signatures', 'ready_to_submit']);
export const SENT_JOB_STATUSES = new Set(['submitted_success', 'submitted_failed', 'submit_unclear']);
export const KNOWN_JOB_STATUSES = new Set([
  ...OPEN_JOB_STATUSES, ...SENT_JOB_STATUSES, 'expired', 'obsolete_seq', 'rejected',
]);
// Endzustaende, die eine Klaerung eines unklaren Submits ergeben kann, ohne dass er im Ledger steht.
export const CLARIFIED_UNSENT_STATUSES = new Set(['expired', 'obsolete_seq']);
// Endzustaende ohne Ledger-Ergebnis: nicht mehr signierbar, aber kein Beleg, dass nichts gesendet wurde (ADR 0014).
export const END_JOB_STATUSES = new Set(['expired', 'obsolete_seq', 'rejected']);

// Transaktionshash beider Server: 64 Hexzeichen, klein (Node Buffer hex, PHP bin2hex). Review SGC-14.
const TX_HASH_RE = /^[0-9a-f]{64}$/;
export function isTxHash(value) {
  return typeof value === 'string' && TX_HASH_RE.test(value);
}

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Zeitpunkt aus einem der beiden Serverformate (Node toISOString: 2026-12-14T10:00:00.000Z, PHP gmdate('c'):
 * 2026-12-14T10:00:00+00:00) in Millisekunden, sonst null. Kalendertag und Uhrzeit werden zurueckgerechnet, damit
 * weder '0' noch der 30. Februar als Datum gelten. Review SGB-12.
 */
export function parseServerTimestamp(value) {
  if (typeof value !== 'string') return null;
  const m = TS_RE.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac = '', zone] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  let offsetMin = 0;
  if (zone !== 'Z') {
    const zh = Number(zone.slice(1, 3));
    const zm = Number(zone.slice(4, 6));
    if (zh > 23 || zm > 59) return null;
    offsetMin = (zone[0] === '-' ? -1 : 1) * (zh * 60 + zm);
  }
  const ms = frac ? Math.floor(Number(`0${frac}`) * 1000) : 0;
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMin * 60000;
}

/**
 * Pruefflag aus einer Antwort: fehlend heisst nicht gesetzt, nur false heisst ausdruecklich nicht gesetzt; jeder
 * andere mitgelieferte Wert (auch null oder "false") gilt als gesetzt. Review SGA-3, SGB-12.
 */
export function readCheckFlag(job, name) {
  if (!job || !Object.prototype.hasOwnProperty.call(job, name) || job[name] === undefined) return false;
  return job[name] !== false;
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const SIGNER_LIST_FIELDS = ['signers', 'collectedSigners', 'missingSigners', 'declinedSigners'];
const isSignerEntry = (entry) => !!entry && typeof entry === 'object' && !Array.isArray(entry)
  && (entry.publicKey === undefined || typeof entry.publicKey === 'string');

/**
 * Job aus einer Antwort pruefen. expectedId und expectedHash sind Pflicht, wenn angegeben: Die Antwort muss genau
 * diese ID (id oder jobId) und genau diesen Transaktionshash tragen. status muss bekannt sein. Gibt
 * { ok: true, job } mit normalisierten Pruefflags oder { ok: false, reason } zurueck.
 */
export function parseJob(data, { expectedId, expectedHash } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not_object' };
  // Review SGC-9: ausdruecklicher Misserfolg und widerspruechliche IDs sind nie ein Job.
  if (Object.prototype.hasOwnProperty.call(data, 'ok') && data.ok !== true) return { ok: false, reason: 'not_ok' };
  if (data.id != null && data.jobId != null && data.id !== data.jobId) return { ok: false, reason: 'id' };
  const id = data.id ?? data.jobId;
  if (expectedId !== undefined) {
    if (!isNonEmptyString(id) || id !== expectedId) return { ok: false, reason: 'id' };
  } else if (id != null && !isNonEmptyString(id)) {
    return { ok: false, reason: 'id' };
  }
  if (expectedHash !== undefined) {
    if (!isNonEmptyString(expectedHash) || !isNonEmptyString(data.txHash) || data.txHash !== expectedHash) {
      return { ok: false, reason: 'hash' };
    }
  }
  if (typeof data.status !== 'string' || !KNOWN_JOB_STATUSES.has(data.status)) return { ok: false, reason: 'status' };
  // Review SGC-6, SGD-8: mitgelieferte Signerlisten muessen Listen sein, jeder Eintrag ein Objekt, publicKey (falls
  // vorhanden) ein Text. Altjobs ohne Liste oder ohne publicKey im Eintrag bleiben lesbar.
  for (const key of SIGNER_LIST_FIELDS) {
    const list = data[key];
    if (list == null) continue;
    if (!Array.isArray(list) || !list.every(isSignerEntry)) return { ok: false, reason: 'signers' };
  }
  return {
    ok: true,
    job: {
      ...data,
      ledgerCheckPending: readCheckFlag(data, 'ledgerCheckPending'),
      liveCheckIncomplete: readCheckFlag(data, 'liveCheckIncomplete'),
    },
  };
}

// Review SGC-22: Als Beleg zaehlen nur die beiden Formen, die die Server schreiben: Node toISOString
// (2026-12-15T10:00:00.000Z) und PHP gmdate('c') (2026-12-15T10:00:00+00:00), also UTC. Andere Offsets liest
// parseServerTimestamp weiter, als Klaerungsbeleg gelten sie nicht.
// Review SGD-17: genau diese zwei Formen (Node mit Millisekunden und Z, PHP mit +00:00), kein nacktes Z.
const UTC_STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3}Z|\+00:00)$/;

/**
 * Zeitpunkt eines Belegs (resolvedAt oder ledgerCheckedAt) in Millisekunden, sonst null. Review SGE-2: gemeinsam fuer
 * beide Felder. Nur die beiden UTC-Formen der Server, und nicht vor der Anlage des Jobs. Review SGE-14: Ist createdAt
 * mitgeliefert (auch null oder leer), muss es lesbar sein; nur ein fehlendes Feld (Altjob) laesst die Form allein gelten.
 */
function evidenceTime(job, field) {
  const value = job?.[field];
  if (typeof value !== 'string' || !UTC_STAMP_RE.test(value)) return null;
  const at = parseServerTimestamp(value);
  if (at === null) return null;
  if (Object.prototype.hasOwnProperty.call(job, 'createdAt') && job.createdAt !== undefined) {
    const created = parseServerTimestamp(job.createdAt);
    if (created === null || at < created) return null;
  }
  return at;
}

/**
 * Belastbare Klaerung ohne Ledger-Treffer (Review SFZ-10, SGA-3, SGB-12, SGC-22, SGD-17): resolvedAt in einer der beiden
 * UTC-Formen der Server und nicht vor createdAt, Status expired oder obsolete_seq (nicht rejected), vollstaendige
 * Pruefung. Gemeinsam fuer Jobliste und Ergebnisdialog (Review SGC-2). Klaert einen offenen Ausgang.
 */
export function isResolvedClarification(job) {
  return evidenceTime(job, 'resolvedAt') !== null
    && CLARIFIED_UNSENT_STATUSES.has(String(job?.status || ''))
    && job?.ledgerCheckPending !== true && job?.liveCheckIncomplete !== true;
}

/**
 * ADR 0014 (Review SGD-1, SGE-1, SGE-2): Hat das Backend die Ledger-Pruefung dieses Stands belegt abgeschlossen?
 * ledgerCheckedAt in einer der beiden UTC-Formen und nicht vor createdAt, keine ausstehende und keine unvollstaendige
 * Pruefung (jeder mitgelieferte Wert ausser false gilt als gesetzt). Erst dann darf ein Endzustand ohne Ledger-Ergebnis
 * (abgelaufen, Sequence verbraucht) zur Neuanlage raten. Gilt fuer einen geladenen Job und fuer den Stand aus der Liste.
 * Getrennt von isResolvedClarification: resolvedAt klaert einen offenen Ausgang, ledgerCheckedAt die Neuanlage.
 */
export function hasLedgerClarification(job) {
  if (!job || typeof job !== 'object') return false;
  return evidenceTime(job, 'ledgerCheckedAt') !== null
    && !readCheckFlag(job, 'ledgerCheckPending') && !readCheckFlag(job, 'liveCheckIncomplete');
}

const LEDGER_JOB_STATUSES = new Set(['submitted_success', 'submitted_failed']);
const ENDED_JOB_STATUSES = new Set([...LEDGER_JOB_STATUSES, ...END_JOB_STATUSES]);
/**
 * Beweiskraft eines Status (Review SFY-5, SFZ-10): Ledger-Ergebnis 3, belastbare Klaerung 2.5, unklarer Submit 2,
 * anderer Endzustand 1, offen 0. Gemeinsam fuer Jobliste und Job-Detail (Review SGC-11).
 */
export function jobEvidenceRank(job) {
  const status = String(job?.status || '');
  if (LEDGER_JOB_STATUSES.has(status)) return 3;
  if (isResolvedClarification(job)) return 2.5;
  if (status === 'submit_unclear') return 2;
  if (ENDED_JOB_STATUSES.has(status)) return 1;
  return 0;
}

/** Antwort einer Anfrage als JSON; bei 2xx ist unlesbares JSON ein eigener Fehler (code invalid_response). */
export async function readJsonResponse(r) {
  try {
    return { ok: true, data: await r.json() };
  } catch {
    return { ok: false, data: {} };
  }
}
