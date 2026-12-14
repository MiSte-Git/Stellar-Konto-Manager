<?php
declare(strict_types=1);

// SFX-11: Mehrfach gesetzte oder nicht skalare Filter der Jobliste (GET /api/multisig/jobs) sind ein Fehler, kein
// geratener Wert. PHP behaelt in $_GET nur den letzten Wert und macht aus key[]= ein Array, Express macht aus
// Wiederholungen ein Array. Beide Backends werten deshalb den rohen Query-String nach derselben Regel aus und nehmen
// die Werte nur daraus (SFY-12). Gleich wie services/jobListQuery.js, Faelle in test/assets/job-list-filter.json
// (rawQuery, keyCases).
const SKM_JOB_LIST_QUERY_KEYS = ['status', 'accountId', 'signer', 'network', 'limit', 'offset'];

// Schluessel wie PHP ihn in $_GET ablegt: am ersten Nullbyte gekuerzt (SFY-12), fuehrende Leerzeichen weg, im Namen
// vor dem ersten '[' werden Leerzeichen und Punkte zu '_'. Ergebnis: Name und ob danach ein '[' folgt.
function skm_normalize_query_key(string $rawKey): array {
    $decoded = urldecode($rawKey);
    $nul = strpos($decoded, "\0");
    $key = ltrim($nul === false ? $decoded : substr($decoded, 0, $nul), ' ');
    $bracket = strpos($key, '[');
    $base = $bracket === false ? $key : substr($key, 0, $bracket);
    return ['name' => strtr($base, [' ' => '_', '.' => '_']), 'nested' => $bracket !== false];
}

// SFY-12: Eine Auswertung fuer Pruefung und Werte. Ergebnis ['ok' => true, 'values' => [...]] mit den geprueften
// Filtern als Strings (fehlende fehlen) oder ['ok' => false] fuer 400 invalid_query. Ein Teil zaehlt als Filter, wenn
// sein Name wie in $_GET einer der Filter ist. Abgelehnt: Klammer danach, Name nicht woertlich der Filtername (Alias mit
// fuehrendem Plus oder Leerzeichen, Nullbyte mit oder ohne Suffix) oder Filter schon gesehen. Der Wert wird wie bisher
// in $_GET dekodiert (urldecode). Die Route liest diese Filter nicht mehr aus $_GET. Andere Schluessel zaehlen nicht.
// Gleich wie parseJobListQuery in services/jobListQuery.js.
function skm_parse_job_list_query(?string $rawQueryString): array {
    $values = [];
    foreach (explode('&', (string)$rawQueryString) as $part) {
        if ($part === '') continue;
        $eq = strpos($part, '=');
        $rawName = $eq === false ? $part : substr($part, 0, $eq);
        $k = skm_normalize_query_key($rawName);
        if (!in_array($k['name'], SKM_JOB_LIST_QUERY_KEYS, true)) continue;
        if ($k['nested'] || urldecode($rawName) !== $k['name'] || array_key_exists($k['name'], $values)) return ['ok' => false];
        $values[$k['name']] = $eq === false ? '' : urldecode(substr($part, $eq + 1));
    }
    return ['ok' => true, 'values' => $values];
}

// Zusatz zu SGA-16: network fuer die toleranten Routen (trade.php, federation.php) aus dem rohen Query-String statt
// aus $_GET (dort gewann bei network=a&network=b der letzte Wert, Node bekam per qs ein Array). Gilt nur genau ein
// Parameter mit woertlichem Namen network und skalarem Wert; sonst null, also fehlend (skm_network_from_query: public).
// Gleich wie networkParamFromQuery in services/jobListQuery.js, Faelle in test/assets/network-names.json.
function skm_network_param_from_query(?string $rawQueryString): ?string {
    $value = null;
    foreach (explode('&', (string)$rawQueryString) as $part) {
        if ($part === '') continue;
        $eq = strpos($part, '=');
        $rawName = $eq === false ? $part : substr($part, 0, $eq);
        $k = skm_normalize_query_key($rawName);
        if ($k['name'] !== 'network') continue;
        if ($k['nested'] || urldecode($rawName) !== $k['name'] || $value !== null) return null;
        $value = $eq === false ? '' : urldecode(substr($part, $eq + 1));
    }
    return $value;
}
