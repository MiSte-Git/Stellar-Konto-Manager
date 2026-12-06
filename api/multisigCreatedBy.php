<?php
// createdBy eines Multisig-Jobs (Buendel 2, Punkt 4): eine Angabe des Anlegers, die SKM nie prueft. Der Text kann von
// einem Angreifer stammen, den Signer (auch anderer Konten) lesen. Gleiche Pruefung wie der Ablehnungsgrund
// (skm_normalize_free_text in multisigDecline.php), aber 1 bis 64 Zeichen. Gleiche Logik in
// services/multisigCreatedBy.js und frontend/src/utils/multisig/createdBy.js, gemeinsame Faelle in
// test/assets/created-by.json.
//
// Ungueltig oder leer: das Feld wird nicht gespeichert, das Anlegen gelingt trotzdem (fail-closed hiess hier: nichts
// Ungeprueftes anzeigen). Der alte Wert `local` (frueher Standard in Node und von jedem Client geschickt, sagt nichts
// aus) gilt als nicht gesetzt.

declare(strict_types=1);

require_once __DIR__ . '/multisigDecline.php';

const CREATED_BY_MIN = 1;
const CREATED_BY_MAX = 64;
const LEGACY_CREATED_BY = 'local';

/** Gepruefter Wert (NFC, getrimmt) oder null, wenn er fehlt, ungueltig oder der alte Standardwert ist. */
function skm_normalize_created_by($value): ?string {
    $text = skm_normalize_free_text($value, CREATED_BY_MIN, CREATED_BY_MAX);
    return ($text === null || $text === LEGACY_CREATED_BY) ? null : $text;
}

/** Job mit gepruefter createdBy: ein ungueltiger oder nicht normalisierter Altwert faellt weg (Lesen und Schreiben). */
function skm_with_sanitized_created_by(array $job): array {
    if (!array_key_exists('createdBy', $job)) return $job;
    if (skm_normalize_created_by($job['createdBy']) !== $job['createdBy']) unset($job['createdBy']);
    return $job;
}
