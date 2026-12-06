// createdBy eines Multisig-Jobs (Buendel 2, Punkt 4): eine Angabe des Anlegers, die SKM nie prueft. Der Text kann von
// einem Angreifer stammen, den Signer (auch anderer Konten) lesen. Gleiche Pruefung wie der Ablehnungsgrund
// (normalizeFreeText in services/multisigDecline.js), aber 1 bis 64 Zeichen. Gleiche Logik in api/multisigCreatedBy.php
// und frontend/src/utils/multisig/createdBy.js, gemeinsame Faelle in test/assets/created-by.json.
//
// Ungueltig oder leer: das Feld wird nicht gespeichert, das Anlegen gelingt trotzdem (fail-closed hiess hier: nichts
// Ungeprueftes anzeigen). Der alte Wert `local` (frueher Standard und von jedem Client geschickt, sagt nichts aus)
// gilt als nicht gesetzt.
'use strict';

const { normalizeFreeText } = require('./multisigDecline.js');

const CREATED_BY_MIN = 1;
const CREATED_BY_MAX = 64;
const LEGACY_CREATED_BY = 'local';

/** Gepruefter Wert (NFC, getrimmt) oder null, wenn er fehlt, ungueltig oder der alte Standardwert ist. */
function normalizeCreatedBy(value) {
  const text = normalizeFreeText(value, CREATED_BY_MIN, CREATED_BY_MAX);
  return text === null || text === LEGACY_CREATED_BY ? null : text;
}

/** Job mit gepruefter createdBy: ein ungueltiger oder nicht normalisierter Altwert faellt weg (Lesen und Schreiben). */
function withSanitizedCreatedBy(job) {
  if (!job || typeof job !== 'object' || !('createdBy' in job)) return job;
  if (normalizeCreatedBy(job.createdBy) === job.createdBy) return job;
  const { createdBy, ...rest } = job; // eslint-disable-line no-unused-vars
  return rest;
}

module.exports = { CREATED_BY_MAX, CREATED_BY_MIN, normalizeCreatedBy, withSanitizedCreatedBy };
