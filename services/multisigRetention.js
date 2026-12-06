'use strict';

// J1: Aufbewahrung gesendeter Multisig-Jobs. Ein gesendeter Job (submitted_success, submitted_failed, auch
// submittedExternally; submitted_failed kann auch eine Ablehnung vor dem Ledger sein, Review J-5), ist erst
// MULTISIG_SENT_RETENTION_DAYS Tage nach dem Senden loeschbar.
// Massgeblich ist die Serveruhr. Zeitpunkt: submittedAt, fehlt er oder ist er nicht lesbar, createdAt. Ist auch der
// nicht lesbar, ist der Job ueber SKM nicht loeschbar (fail-closed), nur ueber den Admin-Endpunkt.
// deletableAt wird nur berechnet und nur in Antworten geliefert, nie gespeichert.
// Gleiche Regeln in api/multisigRetention.php, gemeinsame Faelle in test/assets/delete-retention.json.

const MULTISIG_SENT_RETENTION_DAYS = 90;
const RETENTION_SECONDS = MULTISIG_SENT_RETENTION_DAYS * 86400;
const SENT_STATUSES = new Set(['submitted_success', 'submitted_failed']);

// Strenges ISO 8601 mit Zeitzone, wie es beide Backends schreiben (Node toISOString, PHP gmdate('c')).
// Bruchteile von Sekunden werden abgeschnitten, damit Node und PHP auf die Sekunde gleich rechnen. Jahre vor 1970 und
// nach 9000 gelten als nicht lesbar (Review J-10: ab dem Jahr 10000 formatieren Node und PHP deletableAt verschieden).
const MAX_YEAR = 9000;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** Unix-Sekunden aus einem strengen ISO-Zeitstempel, sonst null. */
function parseIsoSeconds(value) {
  if (typeof value !== 'string') return null;
  const m = ISO_RE.exec(value);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  if (year < 1970 || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  let offset = 0;
  if (m[7] !== 'Z') {
    const sign = m[7][0] === '-' ? -1 : 1;
    const oh = Number(m[7].slice(1, 3));
    const om = Number(m[7].slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offset = sign * (oh * 3600 + om * 60);
  }
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000 - offset;
}

/** ISO ohne Bruchteile, UTC mit Z, gleich wie gmdate('Y-m-d\TH:i:s\Z') in PHP. */
function formatIsoSeconds(seconds) {
  return new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Aufbewahrung eines Jobs mit dem aktuellen (neu berechneten) Status.
 * @returns {{ applies: boolean, deletableAt: string|null, deletable: boolean }}
 *   applies false: Frist gilt nicht (nicht gesendet), sofort loeschbar.
 *   applies true, deletableAt null: kein lesbarer Zeitpunkt, nicht loeschbar.
 */
function sentJobRetention(job, nowSeconds) {
  if (!SENT_STATUSES.has(String(job?.status || ''))) return { applies: false, deletableAt: null, deletable: true };
  const base = parseIsoSeconds(job?.submittedAt) ?? parseIsoSeconds(job?.createdAt);
  if (base === null) return { applies: true, deletableAt: null, deletable: false };
  const at = base + RETENTION_SECONDS;
  return { applies: true, deletableAt: formatIsoSeconds(at), deletable: nowSeconds >= at };
}

/** Antwortfeld: deletableAt nur bei gesendeten Jobs (String oder null), sonst unveraendert. */
function withDeletableAt(job, nowSeconds) {
  const r = sentJobRetention(job, nowSeconds);
  return r.applies ? { ...job, deletableAt: r.deletableAt } : job;
}

module.exports = {
  MULTISIG_SENT_RETENTION_DAYS,
  parseIsoSeconds,
  sentJobRetention,
  withDeletableAt,
};
