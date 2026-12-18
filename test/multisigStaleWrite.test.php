<?php
// Review Buendel 2, N2-4 (PHP): Der Waechter (expireStalePendingJobs) laeuft beim Merge auf den frisch gelesenen Stand,
// bevor gearbeitet oder gesendet wird. Ein Altjob ohne Zeitgrenze, aelter als 7 Tage, endet als expired (409) und wird
// nicht gesendet. Vorher lief der Waechter erst nach dem Mutator und liess den Write-ahead submit_unclear aus, der Job
// wurde gesendet. Gegenprobe: derselbe Job, aber frisch angelegt, wird gesendet. Pendant: test/multisigStaleWrite.test.js
// (dort zusaetzlich der Wettlauf, den es in PHP nicht gibt: Merge und Ablehnen entscheiden unter dem Dateilock).
//
// Horizon ist ein lokaler Stub (POST /transactions, zaehlt in submit.log), die URL steht nur in der Testkopie von
// api/stellarNetworks.php. Signer und Schwelle 1 kommen aus dem vorbelegten Signer-Cache.
//
// Run with: php test/multisigStaleWrite.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\Asset;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\Network;
use Soneso\StellarSDK\PaymentOperationBuilder;
use Soneso\StellarSDK\TransactionBuilder;
use phpseclib3\Math\BigInteger;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
}

const TEST_PORT = 3988;
const STUB_PORT = 3989;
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

$owner = KeyPair::random();
// Ohne Zeitgrenze (keine TimeBounds): nur Altjobs, das Anlegen verlangt seit G5 eine Zeitgrenze.
$jobs = [];
foreach (['old-unbounded' => 8 * 86400, 'fresh-unbounded' => 0] as $id => $age) {
    $t = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->build();
    $unsigned = $t->toEnvelopeXdrBase64();
    $hash = bin2hex($t->hash(Network::testnet()));
    $t->sign($owner, Network::testnet());
    $jobs[$id] = ['unsigned' => $unsigned, 'signed' => $t->toEnvelopeXdrBase64(), 'hash' => $hash, 'createdAt' => gmdate('c', time() - $age)];
}

$apiDir = sys_get_temp_dir() . '/skm-stalewrite-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-stalewrite-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patched = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patched !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patched);
file_put_contents($sideDir . '/stub.php', "<?php file_put_contents(__DIR__ . '/submit.log', \"submit\\n\", FILE_APPEND);\n"
    . "header('Content-Type: application/json'); echo json_encode(['hash' => '{$jobs['fresh-unbounded']['hash']}', 'ledger' => 1]);");

file_put_contents($apiDir . '/data/multisig_jobs.json', json_encode(['items' => array_map(fn($id) => [
    'id' => $id, 'accessToken' => 'tok-' . $id, 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
    'txHash' => $jobs[$id]['hash'], 'txXdrOriginal' => $jobs[$id]['unsigned'], 'txXdrCurrent' => $jobs[$id]['unsigned'],
    'status' => 'pending_signatures', 'createdAt' => $jobs[$id]['createdAt'], 'maxTimeUnix' => 0,
    'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
], array_keys($jobs))]));
file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode([
    'testnet:' . $owner->getAccountId() => [
        'data' => ['ok' => true, 'signers' => [['publicKey' => $owner->getAccountId(), 'weight' => 1]],
            'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1], 'sequence' => '100'],
        'fetchedAt' => time() + 3600,
    ],
]));
$submits = fn() => file_exists($sideDir . '/submit.log') ? count(array_filter(explode("\n", (string)file_get_contents($sideDir . '/submit.log')))) : 0;
$storedJob = function (string $id) use ($apiDir): ?array {
    clearstatcache();
    foreach (json_decode((string)file_get_contents($apiDir . '/data/multisig_jobs.json'), true)['items'] ?? [] as $j) {
        if (($j['id'] ?? '') === $id) return $j;
    }
    return null;
};
$merge = fn(string $id) => request('POST', BASE_URL . '/' . $id . '/merge-signed-xdr', ['x-job-token: tok-' . $id], ['signedXdr' => $jobs[$id]['signed']]);

$env = array_merge(getenv(), [
    'CHALLENGES_FILE_PATH' => $sideDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $sideDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $sideDir . '/job_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir);
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));

    $res = $merge('old-unbounded');
    check('N2-4: Altjob ohne Zeitgrenze, aelter als 7 Tage: Merge 409 expired (wie Node)',
        $res['status'] === 409 && ($res['body']['error'] ?? '') === 'expired');
    check('N2-4: Altjob ohne Zeitgrenze: nichts gesendet', $submits() === 0);
    $old = $storedJob('old-unbounded');
    check('N2-4: Altjob ohne Zeitgrenze: gespeichert expired, keine Signatur uebernommen',
        ($old['status'] ?? '') === 'expired' && ($old['txXdrCurrent'] ?? '') === $jobs['old-unbounded']['unsigned']);

    $res = $merge('fresh-unbounded');
    check('Gegenprobe: derselbe Fall frisch angelegt wird gesendet (submitted_success, ein POST)',
        $res['status'] === 200 && ($res['body']['status'] ?? '') === 'submitted_success' && $submits() === 1);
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
