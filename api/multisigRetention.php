<?php
// J1: Aufbewahrung gesendeter Multisig-Jobs. Ein gesendeter Job (submitted_success, submitted_failed, auch
// submittedExternally; submitted_failed kann auch eine Ablehnung vor dem Ledger sein, Review J-5), ist erst
// MULTISIG_SENT_RETENTION_DAYS Tage nach dem Senden loeschbar.
// Massgeblich ist die Serveruhr. Zeitpunkt: submittedAt, fehlt er oder ist er nicht lesbar, createdAt. Ist auch der
// nicht lesbar, ist der Job ueber SKM nicht loeschbar (fail-closed), nur ueber den Admin-Endpunkt.
// deletableAt wird nur berechnet und nur in Antworten geliefert, nie gespeichert.
// Gleiche Regeln in services/multisigRetention.js, gemeinsame Faelle in test/assets/delete-retention.json.

declare(strict_types=1);

const MULTISIG_SENT_RETENTION_DAYS = 90;
// Jahre nach 9000 gelten als nicht lesbar (Review J-10, gleich wie MAX_YEAR in Node).
const MULTISIG_RETENTION_MAX_YEAR = 9000;
const MULTISIG_SENT_STATUSES = ['submitted_success', 'submitted_failed'];

/**
 * Unix-Sekunden aus einem strengen ISO-8601-Zeitstempel mit Zeitzone (Node toISOString, PHP gmdate('c')), sonst null.
 * Bruchteile von Sekunden werden abgeschnitten, Jahre vor 1970 und nach 9000 gelten als nicht lesbar. Gleich wie parseIsoSeconds.
 */
function skm_parse_iso_seconds($value): ?int {
    if (!is_string($value)) return null;
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/D', $value, $m)) {
        return null;
    }
    [$year, $month, $day, $hour, $minute, $second] = array_map('intval', array_slice($m, 1, 6));
    if ($year < 1970 || $year > MULTISIG_RETENTION_MAX_YEAR || $month < 1 || $month > 12 || $day < 1 || $hour > 23 || $minute > 59 || $second > 59) return null;
    if (!checkdate($month, $day, $year)) return null;
    $offset = 0;
    if ($m[7] !== 'Z') {
        $sign = $m[7][0] === '-' ? -1 : 1;
        $oh = (int)substr($m[7], 1, 2);
        $om = (int)substr($m[7], 4, 2);
        if ($oh > 23 || $om > 59) return null;
        $offset = $sign * ($oh * 3600 + $om * 60);
    }
    return gmmktime($hour, $minute, $second, $month, $day, $year) - $offset;
}

/**
 * Aufbewahrung eines Jobs mit dem aktuellen (neu berechneten) Status.
 * applies false: Frist gilt nicht (nicht gesendet), sofort loeschbar.
 * applies true, deletableAt null: kein lesbarer Zeitpunkt, nicht loeschbar.
 *
 * @return array{applies: bool, deletableAt: ?string, deletable: bool}
 */
function skm_sent_job_retention(array $job, int $nowSeconds): array {
    if (!in_array((string)($job['status'] ?? ''), MULTISIG_SENT_STATUSES, true)) {
        return ['applies' => false, 'deletableAt' => null, 'deletable' => true];
    }
    $base = skm_parse_iso_seconds($job['submittedAt'] ?? null) ?? skm_parse_iso_seconds($job['createdAt'] ?? null);
    if ($base === null) return ['applies' => true, 'deletableAt' => null, 'deletable' => false];
    $at = $base + MULTISIG_SENT_RETENTION_DAYS * 86400;
    return ['applies' => true, 'deletableAt' => gmdate('Y-m-d\TH:i:s\Z', $at), 'deletable' => $nowSeconds >= $at];
}

/** Antwortfeld: deletableAt nur bei gesendeten Jobs (String oder null), sonst unveraendert. Gleich wie withDeletableAt. */
function skm_with_deletable_at(array $job, int $nowSeconds): array {
    $r = skm_sent_job_retention($job, $nowSeconds);
    if ($r['applies']) $job['deletableAt'] = $r['deletableAt'];
    return $job;
}
