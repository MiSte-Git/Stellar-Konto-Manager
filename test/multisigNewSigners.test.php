<?php
// SGF-7 (PHP): POST /api/multisig/jobs/{id}/merge-signed-xdr gibt in der 200-Antwort newSigners zurueck, die Keys, deren
// gueltige Signatur nach dem Merge unter dem Lock zaehlt und im gespeicherten XDR davor nicht zaehlte. Nie gespeichert,
// nie in GET oder 409. Gemeinsame Fixture test/assets/merge-new-signers.json (Pendant: test/multisigNewSigners.test.js).
// Je Fall ein eigener Job aus storedSigners; Horizon-Stub fuer GET /accounts/{id} (horizonSigners, thresholds,
// accountSequence) und POST /transactions (Erfolg mit dem echten Hash, gezaehlt). Nach den Schritten wie Node: GET 200
// mit id ohne Feld, Liste 200 mit genau einem Eintrag je Fall ohne Feld (SGG-15). Nur PHP: unlesbares gespeichertes XDR
// ergibt 200 ohne Feld.
//
// Run with: php test/multisigNewSigners.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';

use Soneso\StellarSDK\AbstractTransaction;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\Network;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
}

const TEST_PORT = 3996;
const STUB_PORT = 3997;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function request(string $method, string $url, array $headers = [], ?array $body = null): array {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
        $headers[] = 'Content-Type: application/json';
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true) ?? []];
}

function waitFor(int $port): bool {
    for ($i = 0; $i < 100; $i++) {
        $socket = @fsockopen('127.0.0.1', $port);
        if ($socket) { fclose($socket); return true; }
        usleep(100000);
    }
    return false;
}

$fx = json_decode((string)file_get_contents(__DIR__ . '/assets/merge-new-signers.json'), true);
$pub = fn(string $name): string => $fx['keys'][$name]['publicKey'];
$sorted = function (array $list): array { sort($list); return array_values($list); };
$asKeys = fn(array $names): array => $sorted(array_map($pub, $names));

// Fall mit tx: foreign (ADR 0013, fremde op.source) nutzt txForeign statt txXdr, txHashHex und signedXdr der obersten
// Ebene. Gleich wie txOf in test/multisigNewSigners.test.js.
$txOf = fn(array $c): array => ($c['tx'] ?? null) === 'foreign' ? $fx['txForeign'] : $fx;
foreach (['oben' => $fx, 'txForeign' => $fx['txForeign']] as $label => $t) {
    check("sanity: Fixture-Hash passt zum XDR ({$label})",
        bin2hex(AbstractTransaction::fromEnvelopeBase64XdrString($t['txXdr'])->hash(Network::testnet())) === $t['txHashHex']);
}

// Gespeichertes XDR: txXdr, per Secret von den genannten Keys signiert (Ed25519 ist deterministisch, wie Node signedBy).
$xdrWith = function (array $names, array $t) use ($fx): string {
    $tx = AbstractTransaction::fromEnvelopeBase64XdrString($t['txXdr']);
    foreach ($names as $n) $tx->sign(KeyPair::fromSeed($fx['keys'][$n]['secret']), Network::testnet());
    return $tx->toEnvelopeXdrBase64();
};
check('sanity: Secret-Signatur gleich der Fixture-Signatur (A, oben)', $xdrWith(['A'], $fx) === $fx['signedXdr']['A']);
check('sanity: Secret-Signatur gleich der Fixture-Signatur (C, txForeign)', $xdrWith(['C'], $fx['txForeign']) === $fx['txForeign']['signedXdr']['C']);
$horizonSigners = array_map(fn($s) => ['publicKey' => $pub($s['key']), 'weight' => (int)$s['weight']], $fx['horizonSigners']);
$thr = ['low' => $fx['thresholds']['low_threshold'], 'med' => $fx['thresholds']['med_threshold'], 'high' => $fx['thresholds']['high_threshold']];
$seedJob = function (string $id, array $storedNames, string $status, array $t, ?string $xdrCurrent = null) use ($fx, $pub, $xdrWith, $horizonSigners, $thr): array {
    $collected = array_map(fn($n) => ['publicKey' => $pub($n), 'weight' => 1], $storedNames);
    return [
        'id' => $id, 'accessToken' => 'tok-' . $id, 'network' => $fx['network'], 'accountId' => $fx['accountId'],
        'txHash' => $t['txHashHex'], 'txXdrOriginal' => $xdrCurrent ?? $t['txXdr'], 'txXdrCurrent' => $xdrCurrent ?? $xdrWith($storedNames, $t),
        'status' => $status, 'createdAt' => gmdate('c'), 'maxTimeUnix' => 0,
        'signers' => $horizonSigners, 'thresholds' => $thr, 'requiredWeight' => $thr['med'],
        'collectedSigners' => $collected, 'collectedWeight' => count($collected),
    ] + ($status === 'submitted_success'
        ? ['submittedAt' => gmdate('c'), 'submittedResult' => ['hash' => $t['txHashHex'], 'ledger' => 1]] : []);
};

$items = [];
foreach ($fx['cases'] as $i => $c) {
    $items[] = $seedJob("case-{$i}", $c['storedSigners'], $c['storedStatus'] ?? 'pending_signatures', $txOf($c));
}
// Nur PHP: gespeichertes XDR unlesbar (txXdrCurrent und txXdrOriginal).
$items[] = $seedJob('unreadable', [], 'pending_signatures', $fx, 'kein-xdr');

$apiDir = sys_get_temp_dir() . '/skm-newsigners-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-newsigners-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patched = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patched !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patched);

file_put_contents($sideDir . '/account.json', json_encode([
    'id' => $fx['accountId'], 'account_id' => $fx['accountId'], 'sequence' => $fx['accountSequence'],
    'thresholds' => $fx['thresholds'],
    'signers' => array_map(fn($s) => ['key' => $pub($s['key']), 'weight' => (int)$s['weight'], 'type' => 'ed25519_public_key'], $fx['horizonSigners']),
    'balances' => [], 'flags' => ['auth_required' => false, 'auth_revocable' => false, 'auth_immutable' => false, 'auth_clawback_enabled' => false],
]));
file_put_contents($sideDir . '/hash.txt', $fx['txHashHex']);
file_put_contents($sideDir . '/stub.php', <<<'PHP'
<?php
$side = __DIR__;
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && $path === '/transactions') {
    file_put_contents($side . '/submit.log', "submit\n", FILE_APPEND);
    echo json_encode(['hash' => trim((string)file_get_contents($side . '/hash.txt')), 'ledger' => 4242, 'successful' => true]);
    return;
}
$account = json_decode((string)file_get_contents($side . '/account.json'), true);
if ($path === '/accounts/' . $account['account_id']) {
    echo json_encode($account);
    return;
}
http_response_code(404);
echo '{}';
PHP);

$jobFile = $apiDir . '/data/multisig_jobs.json';
file_put_contents($jobFile, json_encode(['items' => $items]));
$env = array_merge(getenv(), [
    'CHALLENGES_FILE_PATH' => $sideDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $sideDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $sideDir . '/job_rl.json',
    'MULTISIG_JOB_LIST_RATE_LIMIT_PATH' => $sideDir . '/job_list_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir, getenv());
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

$submits = function () use ($sideDir): int {
    $log = $sideDir . '/submit.log';
    return file_exists($log) ? substr_count((string)file_get_contents($log), "submit\n") : 0;
};
$fileHasNewSigners = fn(): bool => str_contains((string)file_get_contents($jobFile), 'newSigners');
$collectedOf = fn(array $body): array => $sorted(array_map(fn($s) => (string)($s['publicKey'] ?? ''), is_array($body['collectedSigners'] ?? null) ? $body['collectedSigners'] : []));
$merge = fn(string $id, string $xdr) => request('POST', BASE_URL . "/{$id}/merge-signed-xdr", ['x-job-token: tok-' . $id], ['signedXdr' => $xdr]);

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));

    foreach ($fx['cases'] as $i => $c) {
        $id = "case-{$i}";
        foreach ($c['steps'] as $k => $step) {
            $n = "{$c['name']}, Schritt " . ($k + 1) . " ({$step['import']})";
            $submitsBefore = $submits();
            $res = $merge($id, $txOf($c)['signedXdr'][$step['import']]);
            $body = $res['body'];
            check("{$n}: HTTP {$step['status']}", $res['status'] === $step['status']);
            if ($step['newSigners'] === 'absent') {
                // Review SGH-9: auch die Fehlerantwort selbst pruefen, sonst bestuende ein leeres Objekt. Wie Node.
                if (isset($step['error'])) check("{$n}: Fehlercode {$step['error']}", ($body['error'] ?? null) === $step['error']);
                if (isset($step['jobStatus'])) check("{$n}: Job in der Antwort {$step['jobStatus']}", ($body['job']['status'] ?? null) === $step['jobStatus']);
                check("{$n}: newSigners fehlt", !array_key_exists('newSigners', $body)
                    && !array_key_exists('newSigners', is_array($body['job'] ?? null) ? $body['job'] : []));
            } else {
                $got = $body['newSigners'] ?? null;
                check("{$n}: newSigners als Menge " . json_encode($step['newSigners']),
                    is_array($got) && array_is_list($got) && count($got) === count(array_unique($got))
                    && $sorted($got) === $asKeys($step['newSigners']));
            }
            if (isset($step['jobStatus']) && $step['newSigners'] !== 'absent') check("{$n}: Status {$step['jobStatus']}", ($body['status'] ?? '') === $step['jobStatus']);
            if (isset($step['collected'])) check("{$n}: collected als Menge", $collectedOf($body) === $asKeys($step['collected']));
            if (isset($step['submits'])) check("{$n}: {$step['submits']} Submit(s)", $submits() - $submitsBefore === $step['submits']);
            elseif ($res['status'] === 200) check("{$n}: kein Submit", $submits() === $submitsBefore);
            check("{$n}: Jobdatei ohne newSigners", !$fileHasNewSigners());
        }
        // GET danach ohne Feld; Review SGG-15: Status und Identitaet wie Node, sonst bestuende eine leere Fehlerantwort
        // die Feldabwesenheit.
        $get = request('GET', BASE_URL . "/{$id}", ['x-job-token: tok-' . $id]);
        check("{$c['name']}: GET danach 200 ohne newSigners", $get['status'] === 200 && !array_key_exists('newSigners', $get['body']));
        check("{$c['name']}: GET danach id {$id}", ($get['body']['id'] ?? null) === $id);
    }

    // Liste ohne Feld; Review SGG-15: fuer jede Fall-ID genau ein Eintrag (wie Node je Fall).
    $list = request('GET', BASE_URL . '?network=testnet&accountId=' . $fx['accountId']);
    check('Liste: 200 ohne newSigners in allen Eintraegen', $list['status'] === 200 && is_array($list['body']) && $list['body'] !== []
        && array_filter($list['body'], fn($r) => is_array($r) && array_key_exists('newSigners', $r)) === []);
    $rows = $list['status'] === 200 && is_array($list['body']) ? $list['body'] : [];
    foreach ($fx['cases'] as $i => $c) {
        $hits = array_filter($rows, fn($r) => is_array($r) && ($r['id'] ?? null) === "case-{$i}");
        check("Liste: genau ein Eintrag case-{$i} ({$c['name']})", count($hits) === 1);
        check("Liste: Eintrag case-{$i} ohne newSigners", count($hits) === 1 && !array_key_exists('newSigners', reset($hits)));
    }

    // Nur PHP: gespeichertes XDR unlesbar. Der Merge faellt auf das eingehende XDR zurueck; ohne lesbaren Vorher-Stand
    // gibt es keine sichere Differenz, das Feld fehlt (Client meldet neutral).
    $res = $merge('unreadable', $fx['signedXdr']['A']);
    check('Unlesbares gespeichertes XDR: 200', $res['status'] === 200);
    check('Unlesbares gespeichertes XDR: newSigners fehlt', !array_key_exists('newSigners', $res['body']));
    check('Unlesbares gespeichertes XDR: Merge uebernommen (collected A)', $collectedOf($res['body']) === $asKeys(['A']));
    check('Unlesbares gespeichertes XDR: Jobdatei ohne newSigners', !$fileHasNewSigners());
} finally {
    proc_terminate($server);
    proc_close($server);
    proc_terminate($stub);
    proc_close($stub);
    @unlink($apiDir . '/vendor');
    foreach (glob($apiDir . '/data/{,.}*', GLOB_BRACE) as $file) { if (is_file($file)) unlink($file); }
    foreach (glob($sideDir . '/{,.}*', GLOB_BRACE) as $file) { if (is_file($file)) unlink($file); }
    foreach (glob($apiDir . '/*.php') as $file) unlink($file);
    @rmdir($apiDir . '/data');
    @rmdir($apiDir);
    @rmdir($sideDir);
}

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
