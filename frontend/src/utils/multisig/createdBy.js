import { normalizeFreeText } from './declineReason.js';

// createdBy eines Multisig-Jobs (Buendel 2, Punkt 4): Angabe des Anlegers, von SKM nie geprueft, kann von einem
// Angreifer stammen. Gleiche Pruefung wie normalizeCreatedBy in services/multisigCreatedBy.js und
// skm_normalize_created_by in api/multisigCreatedBy.php (gemeinsame Faelle in test/assets/created-by.json): wie der
// Ablehnungsgrund, aber 1 bis 64 Zeichen. Das Backend prueft selbst; hier gilt sie fuer die Anzeige: ein Wert, der sie
// nicht besteht, wird nicht gezeigt, und es gibt keinen Ersatzwert. `local` war frueher der Standard jedes Clients
// und sagt nichts aus, es gilt als nicht gesetzt.
export const CREATED_BY_MIN = 1;
export const CREATED_BY_MAX = 64;
const LEGACY_CREATED_BY = 'local';

/** Gepruefter Wert (NFC, getrimmt) oder null, wenn er fehlt, ungueltig oder der alte Standardwert ist. */
export function normalizeCreatedBy(value) {
  const text = normalizeFreeText(value, CREATED_BY_MIN, CREATED_BY_MAX);
  return text === null || text === LEGACY_CREATED_BY ? null : text;
}
