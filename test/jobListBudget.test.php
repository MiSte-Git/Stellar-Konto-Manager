<?php
// SFR-11 (PHP): Ein gemeinsames Zeitbudget je Listenanfrage begrenzt alle Horizon-Abrufe (Signer, Klaerung,
// Ledger-Zeit). Jeder Abruf startet nur bei freiem Budget und endet spaetestens mit ihm. Ist es erschoepft, gilt fuer
// offene Jobs der gespeicherte Stand, Klaerungen entfallen; betroffene Jobs tragen liveCheckIncomplete, die Antwort
// den Header X-Skm-List-Partial. Gespeichert wird dabei nichts. Testkopie von api/ mit Budget aus der Fixture statt
// 40 s und Horizon als lokalem Stub, der erst nach slowSeconds antwortet; schnelle Konten aus vorbelegtem
// signers_cache_v2.json. Faelle: test/assets/job-list-budget.json. Pendant: test/jobListBudget.test.js.
//
// Run with: php test/jobListBudget.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/../api/horizonBudget.php';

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
    global $passed, $failed;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; echo "\xE2\x9C\x98 {$description}\n"; }
}

const TEST_PORT = 3993;
const STUB_PORT = 3994;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function getList(string $url, array $headers = []): array {
    $out = [];
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 60);
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($ch, string $line) use (&$out): int {
        $parts = explode(':', $line, 2);
        if (count($parts) === 2) $out[strtolower(trim($parts[0]))] = trim($parts[1]);
        return strlen($line);
    });
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true), 'headers' => $out];
}

function waitFor(int $port): bool {
    for ($i = 0; $i < 100; $i++) {
        $socket = @fsockopen('127.0.0.1', $port);
        if ($socket) { fclose($socket); return true; }
        usleep(100000);
    }
    return false;
}

// --- Budget als Einheit ---
$t = 0.0;
$budget = new SkmHorizonBudget(3.0, function () use (&$t): float { return $t; });
check('Budget: Frist hoechstens der Rest', $budget->callTimeout(10.0) === 3.0);
$t = 1.5;
check('Budget: Frist hoechstens die Obergrenze des Abrufs', $budget->callTimeout(0.2) === 0.2 && $budget->callTimeout(10.0) === 1.5);
$t = 3.0 - SKM_LIST_BUDGET_MIN_CALL_SECONDS + 0.001;
check('Budget: Rest unter 1 s startet keinen Abruf', $budget->callTimeout(10.0) === null);
$t = 0.0;
check('Budget: einmal erschoepft, bleibt es erschoepft', $budget->callTimeout(10.0) === null);
check('Budget: 40 s ohne max_execution_time, sonst 10 s darunter',
    skm_list_budget_seconds('0') === 40.0 && skm_list_budget_seconds('30') === 20.0 && skm_list_budget_seconds('120') === 40.0);

// --- Szenarien aus der Fixture ---
$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/job-list-budget.json'), true);
$now = time();
$sig = fn(KeyPair $kp): array => ['publicKey' => $kp->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key'];
$items = [];
$cache = [];
$scenarios = [];
foreach ($fixture['scenarios'] as $s) {
    $s['signer'] = KeyPair::random();
    $s['keys'] = [];
    foreach ($s['accounts'] as $name => $kind) {
        $kp = KeyPair::random();
        $s['keys'][$name] = $kp;
        if ($kind === 'slow') continue;
        $cache['testnet:' . $kp->getAccountId()] = [
            'data' => ['ok' => true, 'signers' => [$sig($kp)], 'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1],
                'sequence' => $kind === 'fastConsumed' ? '101' : '100'],
            'fetchedAt' => time() + 3600,
        ];
    }
    foreach ($s['jobs'] as $j) {
        $kp = $s['keys'][$j['account']];
        $tx = (new TransactionBuilder(new Account($kp->getAccountId(), new BigInteger(100))))
            ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
            ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp($now + 3600)))
            ->build();
        $xdr = $tx->toEnvelopeXdrBase64();
        $hash = bin2hex($tx->hash(Network::testnet()));
        $items[] = [
            'id' => $j['id'], 'accessToken' => 'tok-' . $j['id'], 'network' => 'testnet', 'accountId' => $kp->getAccountId(),
            'status' => $j['status'], 'txHash' => $hash, 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
            'createdAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
            'signers' => [$sig($kp), $sig($s['signer'])],
            'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1], 'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
        ] + (str_starts_with($j['status'], 'submit') ? ['submittedAt' => gmdate('c')] : [])
          + (isset($j['ledgerCheckedAt']) ? ['ledgerCheckedAt' => $j['ledgerCheckedAt']] : []);
    }
    $scenarios[] = $s;
}

$apiDir = sys_get_temp_dir() . '/skm-list-budget-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-list-budget-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patchedNetworks = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patchedNetworks !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patchedNetworks);
$budgetSource = (string)file_get_contents($apiDir . '/horizonBudget.php');
$patchedBudget = str_replace('const SKM_LIST_BUDGET_SECONDS = 40.0;', 'const SKM_LIST_BUDGET_SECONDS = ' . number_format((float)$fixture['budgetSeconds'], 1, '.', '') . ';', $budgetSource);
check('sanity: Budget in der Testkopie ersetzt', $patchedBudget !== $budgetSource);
file_put_contents($apiDir . '/horizonBudget.php', $patchedBudget);

// Stub: Konten (nur langsame, die schnellen stehen im Cache) und Transaktionen (tx slow) antworten erst nach
// slowSeconds (dann 404), GET / sofort.
file_put_contents($sideDir . '/slow_seconds', (string)$fixture['slowSeconds']);
file_put_contents($sideDir . '/stub.php', <<<'PHP'
<?php
$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
file_put_contents(__DIR__ . '/requests.log', $path . "\n", FILE_APPEND);
if ($path === '/') {
    echo json_encode(['history_latest_ledger_closed_at' => gmdate('Y-m-d\TH:i:s\Z')]);
    return;
}
sleep((int)file_get_contents(__DIR__ . '/slow_seconds'));
http_response_code(404);
echo json_encode(['type' => 'https://stellar.org/horizon-errors/not_found', 'title' => 'Resource Missing', 'status' => 404]);
PHP);
$jobsFile = $apiDir . '/data/multisig_jobs.json';
file_put_contents($jobsFile, json_encode(['items' => $items]));
file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode($cache));

$env = array_merge(getenv(), [
    'PHP_CLI_SERVER_WORKERS' => '2',
    'CHALLENGES_FILE_PATH' => $sideDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $sideDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $sideDir . '/job_rl.json',
    'MULTISIG_JOB_LIST_RATE_LIMIT_PATH' => $sideDir . '/job_list_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir, array_merge(getenv(), ['PHP_CLI_SERVER_WORKERS' => '8']));
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

$stored = function () use ($jobsFile): array {
    $out = [];
    foreach ((json_decode((string)file_get_contents($jobsFile), true)['items'] ?? []) as $j) $out[$j['id']] = $j;
    return $out;
};

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));

    foreach ($scenarios as $s) {
        $name = $s['name'];
        $started = microtime(true);
        $r = getList(BASE_URL . '?network=testnet&signer=' . $s['signer']->getAccountId());
        $elapsed = microtime(true) - $started;
        $rows = [];
        foreach (($r['body'] ?? []) as $row) $rows[$row['id']] = $row;
        $ids = array_keys($rows);
        sort($ids);
        $expectedIds = array_column($s['jobs'], 'id');
        sort($expectedIds);
        check("SFR-11 {$name}: 200 mit allen Jobs", $r['status'] === 200 && $ids === $expectedIds);
        check("SFR-11 {$name}: Antwort nach hoechstens {$fixture['maxElapsedSeconds']} s (" . round($elapsed, 2) . ' s)', $elapsed <= $fixture['maxElapsedSeconds']);
        check("SFR-11 {$name}: X-Skm-List-Partial " . ($s['expect']['partial'] ? '1' : 'fehlt'),
            ($r['headers']['x-skm-list-partial'] ?? null) === ($s['expect']['partial'] ? '1' : null));
        check("SFR-11 {$name}: Expose-Header", ($r['headers']['access-control-expose-headers'] ?? null) === 'X-Total-Count, X-Skm-List-Partial');
        foreach ($rows as $id => $row) {
            check("SFR-11 {$name}: {$id} liveCheckIncomplete", ($row['liveCheckIncomplete'] ?? null) === in_array($id, $s['expect']['incomplete'], true));
            check("SFR-11 {$name}: {$id} Status {$s['expect']['status'][$id]}", ($row['status'] ?? null) === $s['expect']['status'][$id]);
        }
        $now = $stored();
        foreach ($s['jobs'] as $j) {
            check("SFR-11 {$name}: {$j['id']} gespeichert unveraendert, Feld nie gespeichert",
                ($now[$j['id']]['status'] ?? null) === $j['status'] && !array_key_exists('liveCheckIncomplete', $now[$j['id']] ?? []));
        }
    }

    $detailId = $scenarios[0]['jobs'][0]['id'];
    $detail = getList(BASE_URL . '/' . $detailId, ['x-job-token: tok-' . $detailId]);
    check('SFR-11 Detail traegt kein liveCheckIncomplete (Budget und Feld nur in der Liste)',
        $detail['status'] === 200 && !array_key_exists('liveCheckIncomplete', $detail['body'] ?? []));
} finally {
    proc_terminate($server);
    proc_terminate($stub);
    proc_close($server);
    proc_close($stub);
    exec('rm -rf ' . escapeshellarg($apiDir) . ' ' . escapeshellarg($sideDir));
}

echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
