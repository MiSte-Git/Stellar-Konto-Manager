<?php
// SFZ-12: Netznamen in PHP gegen die gemeinsame Fixture test/assets/network-names.json, dieselbe wie
// test/stellarNetworks.test.js. Auch Prototyp-Schluessel (constructor, __proto__, toString), die in Node vorher einen
// TypeError ausloesten, und der Netzfilter der Jobliste (ohne trim, nur ASCII A-Z gefaltet).
//
// Run with: php test/stellarNetworks.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require_once __DIR__ . '/../api/stellarNetworks.php';

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n"; // ✔
    } else {
        $failed++;
        echo "\xE2\x9C\x98 {$description}\n"; // ✘
    }
}

$names = json_decode(file_get_contents(__DIR__ . '/assets/network-names.json'), true, 512, JSON_THROW_ON_ERROR);
foreach ($names['cases'] as $c) {
    $label = json_encode($c['raw'], JSON_UNESCAPED_UNICODE);
    check("SFZ-12 Netzname {$label}: skm_normalize_network", skm_normalize_network($c['raw']) === $c['normalize']);
    check("SFZ-12 Netzname {$label}: skm_network_from_query", skm_network_from_query($c['raw']) === $c['fromQuery']);
    check("SFZ-12 Netzname {$label}: skm_network_id_for_list_filter", skm_network_id_for_list_filter($c['raw']) === $c['listFilter']);
}
foreach ($names['configThrows'] as $raw) {
    $thrown = false;
    try {
        skm_network_config($raw);
    } catch (InvalidArgumentException $e) {
        $thrown = str_starts_with($e->getMessage(), 'unknown_network:');
    }
    check("SFZ-12 skm_network_config wirft fuer {$raw} unknown_network", $thrown);
}
check('SFZ-12 Netzfilter: kein String ist kein Netz', skm_network_id_for_list_filter(['testnet']) === null && skm_network_id_for_list_filter(null) === null);

echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
