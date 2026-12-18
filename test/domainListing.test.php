<?php
// GET /api/trade/domain (api/domainListing.php) gegen die gemeinsame Fixture test/assets/domain-listing.json:
// Eingabe der Domain, Lesen der stellar.toml, Ablauf mit Stub, Fehlerklassen, Rate-Limit-Budget. Die Route
// (400 ohne Abruf, 429 danach) prueft test/rateLimitRoutes.test.php. Pendant: test/domainListing.test.js.
//
// Run with: php test/domainListing.test.php

declare(strict_types=1);

require __DIR__ . '/../api/domainListing.php';

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n";
    } else {
        $failed++; $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n";
    }
}

$fx = json_decode((string)file_get_contents(__DIR__ . '/assets/domain-listing.json'), true);
$limits = json_decode((string)file_get_contents(__DIR__ . '/assets/rate-limits.json'), true);
$pass = fn(string $net) => skm_network_config($net)['passphrase'];

check('Grenzen wie in der Fixture', DOMAIN_LISTING_MAX_ITEMS === $fx['maxItems']
    && DOMAIN_LISTING_RATE_LIMIT_MAX === $fx['rateLimit']['max']
    && DOMAIN_LISTING_RATE_LIMIT_WINDOW_SECONDS === $fx['rateLimit']['windowSeconds']
    && $limits['areas']['domainListing']['max'] === $fx['rateLimit']['max']);

foreach ($fx['inputs'] as [$raw, $expected]) {
    $got = skm_normalize_domain_input($raw);
    check('Eingabe ' . substr(json_encode($raw), 0, 60) . ' -> ' . json_encode($expected), $got === $expected);
    if ($got !== $expected) echo '   erhalten: ' . json_encode($got) . "\n";
}
check('Eingabe: kein Text ist ungueltig', skm_normalize_domain_input(['circle.com']) === null && skm_normalize_domain_input(null) === null);

foreach ($fx['toml'] as $c) {
    if (!empty($c['expectError'])) {
        $threw = false;
        try { skm_parse_domain_listing_toml($c['text'], $pass($c['network'])); } catch (Throwable $e) { $threw = true; }
        check("TOML: {$c['name']}", $threw);
        continue;
    }
    $got = skm_parse_domain_listing_toml($c['text'], $pass($c['network']));
    if (isset($c['expectCount'])) {
        check("TOML: {$c['name']}", count($got['currencies']) === $c['expectCount']['currencies']
            && $got['truncated']['currencies'] === $c['expectCount']['truncatedCurrencies']);
        continue;
    }
    // Gleiche JSON-Ausgabe wie Node
    $ok = json_encode($got) === json_encode($c['expect']);
    check("TOML: {$c['name']}", $ok);
    if (!$ok) echo '   erhalten: ' . json_encode($got) . "\n   erwartet: " . json_encode($c['expect']) . "\n";
}

// Strukturgrenzen mit Gegenprobe knapp unter der Grenze (Review HD-13)
foreach ($fx['limits'] as $c) {
    if ($c['kind'] === 'depth') $text = '[' . implode('.', array_fill(0, $c['n'], 'a')) . "]\nx=1\n";
    elseif ($c['kind'] === 'nodes') $text = 'ACCOUNTS=[' . implode(',', array_fill(0, $c['n'], '1')) . "]\n";
    else { $keys = []; for ($i = 0; $i < $c['n']; $i++) $keys[] = "k{$i}=1"; $text = "[t]\n" . implode("\n", $keys) . "\n"; }
    $threw = false;
    try { skm_parse_domain_listing_toml($text, $pass('public')); } catch (Throwable $e) { $threw = true; }
    check("Grenze: {$c['name']} " . ($c['valid'] ? 'gueltig' : 'ungueltig'), $threw === !$c['valid']);
}

foreach ($fx['toml'] as $c) {
    if (strpos($c['name'], 'HD-1') !== 0) continue;
    $res = skm_fetch_domain_listing('example.org', 'public', fn() => $c['text']);
    check('Antwort enthaelt nie den Text der Passphrase (Review HD-1)', $res['fileNetwork'] === 'unknown'
        && strpos(json_encode($res), 'geprueft') === false && !array_key_exists('networkPassphrase', $res));
}
check('HTML mit Leerraum davor ist ungueltig', skm_fetch_domain_listing('example.org', 'public', fn() => "  \n <html><body>x")['error'] === 'invalidFormat');

// Review HD-14: mehrfaches domain= in der Query
check('Query: ein domain= bleibt', skm_domain_param_from_query('domain=a.com&network=public', 'a.com') === 'a.com');
check('Query: zweimal domain= ist ungueltig', skm_domain_param_from_query('domain=a.com&domain=b.com', 'b.com') === null);
check('Query: domain[]= zaehlt mit', skm_domain_param_from_query('domain=a.com&domain%5B%5D=b.com', 'a.com') === null);

$calls = [];
$ok = skm_fetch_domain_listing('https://Example.org/x', 'testnet', function (string $url) use (&$calls, $fx) { $calls[] = $url; return $fx['toml'][4]['text']; });
check('Ablauf: URL nur https unter .well-known, Netz der Anfrage', $calls === ['https://example.org/.well-known/stellar.toml']
    && $ok['status'] === 'loaded' && $ok['domain'] === 'example.org' && $ok['networkMatches'] === true);
$none = skm_fetch_domain_listing('localhost', 'public', function () use (&$calls) { $calls[] = 'x'; return ''; });
check('Ablauf: ungueltige Eingabe ohne Abruf', $none === null && count($calls) === 1);

$run = fn(callable $f) => skm_fetch_domain_listing('example.org', 'public', $f);
$nf = $run(function () { throw new RuntimeException('HTTP 404'); });
check('Fehler: 404 -> notFound, keine Liste', $nf['status'] === 'failed' && $nf['error'] === 'notFound' && $nf['currencies'] === []);
check('Fehler: HTML -> invalidFormat', $run(fn() => '<!doctype html><p>x')['error'] === 'invalidFormat');
check('Fehler: Syntax -> invalidFormat', $run(fn() => "[[CURRENCIES]\n")['error'] === 'invalidFormat');
$deep = '[a' . str_repeat('.a', 1100) . "]\nx=1\n";
check('Fehler: Strukturgrenze -> invalidFormat', $run(fn() => $deep)['error'] === 'invalidFormat');

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
