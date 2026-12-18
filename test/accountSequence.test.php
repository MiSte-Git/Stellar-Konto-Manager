<?php
// Review SGH-5: Regel der Konto-Sequence direkt, gemeinsame Faelle mit services/accountSequence.js
// (test/assets/account-sequence-routes.json, Teil parse). Der Rohwert kommt als JSON-Text und wird zuerst dekodiert wie
// die Horizon-Antwort (json_decode); jede unquotierte JSON-Zahl ist unbekannt. Pendant: test/accountSequence.test.js.
//
// Run with: php test/accountSequence.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/../api/accountSequence.php';

use phpseclib3\Math\BigInteger;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
}

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/account-sequence-routes.json'), true);
$cases = $fixture['parse'] ?? [];
check('sanity: Fixture hat Faelle im Teil parse', count($cases) > 0);

foreach ($cases as $c) {
    $raw = json_decode($c['json'], true, 512, JSON_THROW_ON_ERROR);
    $got = skm_parse_account_sequence($raw);
    check("SGH-5: {$c['json']} -> " . json_encode($c['expected']), $got === $c['expected']);
}

// Wie Node: Zahl, Bruch und Exponent als JSON-Zahl sind in der Fixture und dort unbekannt.
foreach (['100', '100.0', '1e2'] as $token) {
    $hit = array_filter($cases, fn($c) => $c['json'] === $token && $c['expected'] === null);
    check("SGH-5: Fixture deckt die JSON-Zahl {$token} ab (unbekannt)", count($hit) === 1);
}
// Die drei Tokens kommen in PHP als int bzw. float an (in Node alle als Zahl 100); beide Typen sind abgedeckt.
check('SGH-5: json_decode liefert int und float fuer die Zahl-Faelle',
    is_int(json_decode('100')) && is_float(json_decode('100.0')) && is_float(json_decode('1e2')));

// Interner BigInteger bleibt gueltig (wie bigint in Node).
check('SGH-5: BigInteger 100 gueltig', skm_parse_account_sequence(new BigInteger('100')) === '100');
check('SGH-5: BigInteger 0 ungueltig', skm_parse_account_sequence(new BigInteger('0')) === null);

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed === 0 ? 0 : 1);
