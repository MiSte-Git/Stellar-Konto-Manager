// J1: Aufbewahrung gesendeter Multisig-Jobs. Das Backend liefert deletableAt (ISO) nur bei Jobs, deren Transaktion
// an das Netz gesendet wurde (submitted_success, submitted_failed; Review J-5: nicht immer im Ledger); null heisst:
// kein lesbarer Zeitpunkt, ueber SKM nicht loeschbar. Massgeblich ist die Serveruhr; die Liste nutzt die Angabe nur,
// um solche Jobs nicht zur Auswahl anzubieten. Fehlt das Feld (Job ohne Frist oder aelteres Backend), entscheidet wie
// bisher das Backend.

const SENT_STATUSES = new Set(['submitted_success', 'submitted_failed']);

/**
 * Haelt die Frist den Job noch? { held: false } oder { held: true, date: Date|null } (date null: kein lesbarer
 * Zeitpunkt). Ein nicht lesbares deletableAt gilt als gehalten (fail-closed).
 */
export function retentionHold(job, nowMs = Date.now()) {
  if (!job || !SENT_STATUSES.has(String(job.status || '')) || !Object.prototype.hasOwnProperty.call(job, 'deletableAt')) {
    return { held: false, date: null };
  }
  const at = typeof job.deletableAt === 'string' ? Date.parse(job.deletableAt) : NaN;
  if (!Number.isFinite(at)) return { held: true, date: null };
  return at > nowMs ? { held: true, date: new Date(at) } : { held: false, date: null };
}

/** Datum fuer Hinweise, TT.MM.JJJJ in Deutsch, sonst im Format der Sprache. */
export function formatRetentionDate(date, language) {
  try {
    return new Intl.DateTimeFormat(language || 'de', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
