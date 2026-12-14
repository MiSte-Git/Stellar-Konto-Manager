<?php
declare(strict_types=1);

// SFX-11: Mehrfach gesetzte oder nicht skalare Filter der Jobliste (GET /api/multisig/jobs) sind ein Fehler, kein
// geratener Wert. PHP behaelt in $_GET nur den letzten Wert und macht aus key[]= ein Array, Express macht aus
// Wiederholungen ein Array. Beide Backends pruefen deshalb den rohen Query-String nach derselben Regel. Gleich wie
// services/jobListQuery.js, Faelle in test/assets/job-list-filter.json (rawQuery).
const SKM_JOB_LIST_QUERY_KEYS = ['status', 'accountId', 'signer', 'network', 'limit', 'offset'];

// Schluessel wie PHP ihn in $_GET ablegt: fuehrende Leerzeichen weg, im Namen vor dem ersten '[' werden Leerzeichen
// und Punkte zu '_'. Ergebnis: Name und ob danach ein '[' folgt (Liste oder Objekt).
function skm_normalize_query_key(string $rawKey): array {
    $key = ltrim(urldecode($rawKey), ' ');
    $bracket = strpos($key, '[');
    $base = $bracket === false ? $key : substr($key, 0, $bracket);
    return ['name' => strtr($base, [' ' => '_', '.' => '_']), 'nested' => $bracket !== false];
}

// true: jeder gepruefte Filter kommt hoechstens einmal und ohne '[' vor. Andere Schluessel zaehlen nicht.
function skm_job_list_query_is_scalar(?string $rawQueryString): bool {
    $seen = [];
    foreach (explode('&', (string)$rawQueryString) as $part) {
        if ($part === '') continue;
        $eq = strpos($part, '=');
        $k = skm_normalize_query_key($eq === false ? $part : substr($part, 0, $eq));
        if (!in_array($k['name'], SKM_JOB_LIST_QUERY_KEYS, true)) continue;
        if ($k['nested'] || isset($seen[$k['name']])) return false;
        $seen[$k['name']] = true;
    }
    return true;
}
