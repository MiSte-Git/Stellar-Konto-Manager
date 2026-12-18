<?php
// SFZ-12: Netznamen in PHP gegen die gemeinsame Fixture test/assets/network-names.json, dieselbe wie
// test/stellarNetworks.test.js. Auch Prototyp-Schluessel (constructor, __proto__, toString), die in Node vorher einen
// TypeError ausloesten, und der Netzfilter der Jobliste (ohne trim, nur ASCII A-Z gefaltet).
//
// Run with: php test/stellarNetworks.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require_once __DIR__ . '/../api/stellarNetworks.php';
require_once __DIR__ . '/../api/jobListQuery.php';

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n"; // ✔
    } else {
        $failed++; $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n"; // ✘
    }
}

$names = json_decode(file_get_contents(__DIR__ . '/assets/network-names.json'), true, 512, JSON_THROW_ON_ERROR);
foreach ($names['cases'] as $c) {
    $label = json_encode($c['raw'], JSON_UNESCAPED_UNICODE);
    check("SGA-16 Netzname {$label}: skm_normalize_network", skm_normalize_network($c['raw']) === $c['normalize']);
    check("SGA-16 Netzname {$label}: skm_network_from_query", skm_network_from_query($c['raw']) === $c['fromQuery']);
    check("SGA-16 Netzname {$label}: skm_network_id_for_list_filter", skm_network_id_for_list_filter($c['raw']) === $c['listFilter']);
    $config = null;
    try {
        $config = skm_network_config($c['raw'])['passphrase'];
    } catch (InvalidArgumentException $e) {
        $config = str_starts_with($e->getMessage(), 'unknown_network:') ? null : 'andere Ausnahme';
    }
    check("SGA-16 Netzname {$label}: skm_network_config",
        $config === ($c['config'] === null ? null : SKM_NETWORKS[$c['config']]['passphrase']));
}
foreach ($names['configThrows'] as $raw) {
    $thrown = false;
    try {
        skm_network_config($raw);
    } catch (InvalidArgumentException $e) {
        $thrown = str_starts_with($e->getMessage(), 'unknown_network:');
    }
    check('SFZ-12 skm_network_config wirft fuer ' . json_encode($raw) . ' unknown_network', $thrown);
}
foreach ($names['nonStringFromQuery'] as $c) {
    check('Nebenbefund SGA-16: Nicht-String ' . json_encode($c['raw']) . ' ergibt ' . $c['fromQuery'],
        skm_network_from_query($c['raw']) === $c['fromQuery']);
}
foreach ($names['queryCases'] as $c) {
    check('Zusatz SGA-16 Query ' . json_encode($c['query']) . ' -> ' . $c['fromQuery'],
        skm_network_from_query(skm_network_param_from_query($c['query'])) === $c['fromQuery']);
}
check('SFZ-12 Netzfilter: kein String ist kein Netz', skm_network_id_for_list_filter(['testnet']) === null && skm_network_id_for_list_filter(null) === null);

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
