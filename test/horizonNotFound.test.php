<?php
// Review SGH-4 (PHP): "Konto unbekannt" haengt nur am HTTP-Status 404 des Kontoabrufs (fetchAccountSigners), nie am
// Antwortkoerper; 503 ist immer Ausfall, auch mit Statusfeld. Echter Kontoabruf gegen einen lokalen Horizon-Stub
// (GET /accounts/{id}), die URL steht nur in der Testkopie von api/stellarNetworks.php. Anlegen eines Jobs:
// 404 {} und 404 {"status":404} -> 400 account_not_found, 503 {} und 503 {"status":503} -> 503 horizon_unavailable,
// jeweils kein Job in der Datei und nie gesendet. Pendant: test/horizonTransport.test.js (Faelle SGH-4).
//
// Run with: php test/horizonNotFound.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\Asset;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\Network;
use Soneso\StellarSDK\PaymentOperationBuilder;
use Soneso\StellarSDK\TimeBounds;
use Soneso\StellarSDK\TransactionBuilder;
use phpseclib3\Math\BigInteger;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
}

const TEST_PORT = 3912;
const STUB_PORT = 3913;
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

// Gleiche Antworten wie horizonTransport.test.js: Status und Koerper je Fall.
$cases = [
    ['name' => '404 {}', 'status' => 404, 'body' => '{}', 'expectStatus' => 400, 'expectError' => 'account_not_found'],
    ['name' => '404 {"status":404}', 'status' => 404, 'body' => '{"status":404}', 'expectStatus' => 400, 'expectError' => 'account_not_found'],
    ['name' => '503 {}', 'status' => 503, 'body' => '{}', 'expectStatus' => 503, 'expectError' => 'horizon_unavailable'],
    ['name' => '503 {"status":503}', 'status' => 503, 'body' => '{"status":503}', 'expectStatus' => 503, 'expectError' => 'horizon_unavailable'],
];

$apiDir = sys_get_temp_dir() . '/skm-notfound-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-notfound-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patched = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patched !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patched);

// Stub: GET /accounts/{id} antwortet mit Status und Koerper aus account.json (je Abruf eine Zeile in account.log),
// POST /transactions nur gezaehlt.
file_put_contents($sideDir . '/stub.php', <<<'PHP'
<?php
$side = __DIR__;
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && $path === '/transactions') {
    file_put_contents($side . '/submit.log', "submit\n", FILE_APPEND);
    http_response_code(500);
    echo '{}';
    return;
}
if (preg_match('#^/accounts/(G[A-Z2-7]{55})$#', (string)$path, $m)) {
    file_put_contents($side . '/account.log', $m[1] . "\n", FILE_APPEND);
    $spec = json_decode((string)file_get_contents($side . '/account.json'), true);
    http_response_code((int)$spec['status']);
    echo $spec['body'];
    return;
}
http_response_code(404);
echo '{}';
PHP);
file_put_contents($sideDir . '/account.json', json_encode(['status' => 503, 'body' => '{}']));
$jobsFile = $apiDir . '/data/multisig_jobs.json';
$cacheFile = $apiDir . '/data/signers_cache_v2.json';
file_put_contents($jobsFile, json_encode(['items' => []]));

$env = array_merge(getenv(), [
    'CHALLENGES_FILE_PATH' => $sideDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $sideDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $sideDir . '/job_rl.json',
    'MULTISIG_JOB_LIST_RATE_LIMIT_PATH' => $sideDir . '/job_list_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir, getenv());
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

$lines = function (string $name) use ($sideDir): array {
    $f = $sideDir . '/' . $name;
    return file_exists($f) ? array_values(array_filter(explode("\n", (string)file_get_contents($f)))) : [];
};
$jobCount = fn(): int => count(json_decode((string)file_get_contents($jobsFile), true)['items'] ?? []);

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));

    foreach ($cases as $c) {
        $n = "SGH-4 Kontoabruf {$c['name']}";
        // Frischer Stand: kein Cache, keine Logs, Rate-Limits leer; eigenes Konto je Fall.
        @unlink($cacheFile);
        foreach (['account.log', 'submit.log', 'job_rl.json'] as $f) @unlink($sideDir . '/' . $f);
        file_put_contents($sideDir . '/account.json', json_encode(['status' => $c['status'], 'body' => $c['body']]));
        $owner = KeyPair::random();
        $tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
            ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
            ->setMaxOperationFee(1000)
            ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp(time() + 3600)))
            ->build();
        $tx->sign($owner, Network::testnet());
        $before = $jobCount();
        $res = request('POST', BASE_URL, [], ['network' => 'testnet', 'accountId' => $owner->getAccountId(), 'txXdr' => $tx->toEnvelopeXdrBase64()]);
        // Beleg, dass der echte Kontoabruf den Stub erreicht hat (nicht Cache oder Vorpruefung).
        check("{$n}: Kontoabruf beim Stub angekommen", in_array($owner->getAccountId(), $lines('account.log'), true));
        check("{$n}: Anlegen HTTP {$c['expectStatus']}", $res['status'] === $c['expectStatus']);
        check("{$n}: Fehlercode {$c['expectError']}", ($res['body']['error'] ?? null) === $c['expectError']);
        check("{$n}: kein Job in der Datei", $jobCount() === $before
            && array_filter(json_decode((string)file_get_contents($jobsFile), true)['items'] ?? [], fn($j) => ($j['accountId'] ?? '') === $owner->getAccountId()) === []);
        check("{$n}: nie gesendet", $lines('submit.log') === []);
    }
} finally {
    proc_terminate($server);
    proc_terminate($stub);
    proc_close($server);
    proc_close($stub);
    exec('rm -rf ' . escapeshellarg($apiDir) . ' ' . escapeshellarg($sideDir));
}

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed === 0 ? 0 : 1);
