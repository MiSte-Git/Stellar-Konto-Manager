<?php
// SFR-10 (PHP): Die Jobliste zaehlt X-Total-Count nach Netz, Konto und Signer, vor dem Statusfilter. Ein unbekannter
// Status ergibt 400 invalid_status (vorher eine leere Seite), leere oder nur aus Leerraum bestehende Werte fuer
// accountId und signer gelten als fehlend (400 accountId_or_signer_required). Sonst wird exakt verglichen. PHP teilt in
// Seiten (Spalte paged der Fixture). SFX-11: Mehrfach gesetzte oder nicht skalare Filter ergeben 400 invalid_query, aus
// dem rohen Query-String erkannt (rawQuery der Fixture; vorher letzter Wert gewonnen bzw. 500 bei network[]). Faelle: test/assets/job-list-filter.json. Pendant: test/jobListFilter.test.js.
//
// Run with: php test/jobListFilter.test.php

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

const TEST_PORT = 3992;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function getList(string $url): array {
    $headers = [];
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($ch, string $line) use (&$headers): int {
        $parts = explode(':', $line, 2);
        if (count($parts) === 2) $headers[strtolower(trim($parts[0]))] = trim($parts[1]);
        return strlen($line);
    });
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true), 'headers' => $headers];
}

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/job-list-filter.json'), true);
$owner = KeyPair::random();
$signer = KeyPair::random();
$now = time();
$items = [];
foreach ($fixture['jobs'] as $spec) {
    $tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp($now + 3600)))
        ->build();
    $xdr = $tx->toEnvelopeXdrBase64();
    $items[] = [
        'id' => $spec['id'], 'accessToken' => 'tok-' . $spec['id'], 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'status' => $spec['status'], 'txHash' => bin2hex($tx->hash(Network::testnet())), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'createdAt' => gmdate('c'), 'submittedAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
        'signers' => [
            ['publicKey' => $owner->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key'],
            ['publicKey' => $signer->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key'],
        ],
        'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
    ];
}
$fill = fn(string $v): string => str_replace(['$OWNER', '$SIGNER'], [$owner->getAccountId(), $signer->getAccountId()], $v);
$urlFor = function (array $c) use ($fill): string {
    // SFX-11: rawQuery unveraendert senden (Wiederholungen und Klammern bleiben erhalten).
    if (isset($c['rawQuery'])) {
        $n = (int)($c['padding'] ?? 0);
        $padding = $n > 0 ? implode('', array_map(fn(int $i): string => "p{$i}=1&", range(0, $n - 1))) : '';
        return BASE_URL . '?' . $padding . $fill($c['rawQuery']);
    }
    $pairs = ['network=testnet'];
    foreach (($c['scope'] ?? ['accountId' => '$OWNER']) as $k => $v) $pairs[] = rawurlencode($k) . '=' . rawurlencode($fill($v));
    foreach (($c['query'] ?? []) as $k => $v) $pairs[] = rawurlencode($k) . '=' . rawurlencode($v);
    return BASE_URL . '?' . implode('&', $pairs);
};

require_once __DIR__ . '/../api/jobListQuery.php';
foreach ($fixture['keyCases'] as $k) {
    check("SFX-11 Schluessel {$k['raw']} wie in \$_GET: {$k['name']}", skm_normalize_query_key($k['raw']) === ['name' => $k['name'], 'nested' => $k['nested']]);
    // Gegenprobe gegen PHP selbst: parse_str legt den Schluessel unter demselben Namen ab.
    if (!$k['nested']) {
        parse_str($k['raw'] . '=1', $parsed);
        check("SFX-11 Schluessel {$k['raw']}: PHP parse_str legt ihn als {$k['name']} ab", array_keys($parsed) === [$k['name']]);
    }
}

$apiDir = sys_get_temp_dir() . '/skm-list-filter-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$jobsFile = $apiDir . '/data/multisig_jobs.json';
file_put_contents($jobsFile, json_encode(['items' => $items]));

$env = array_merge(getenv(), [
    'CHALLENGES_FILE_PATH' => $apiDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $apiDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $apiDir . '/job_rl.json',
    'MULTISIG_JOB_LIST_RATE_LIMIT_PATH' => $apiDir . '/job_list_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $pipes, $apiDir, $env);

try {
    $up = false;
    for ($i = 0; $i < 100 && !$up; $i++) {
        $socket = @fsockopen('127.0.0.1', TEST_PORT);
        if ($socket) { fclose($socket); $up = true; } else usleep(100000);
    }
    check('sanity: PHP-Server laeuft', $up);

    foreach ($fixture['cases'] as $c) {
        // Neues Fenster des Listen-Limits (60 je Minute) je Fall: Es gibt mehr Faelle als das Limit erlaubt.
        @unlink($apiDir . '/job_list_rl.json');
        $r = getList($urlFor($c));
        if ($c['status'] !== 200) {
            check("SFR-10 {$c['name']}: {$c['status']} {$c['error']}", $r['status'] === $c['status'] && $r['body'] === ['ok' => false, 'error' => $c['error']]);
            continue;
        }
        check("SFR-10 {$c['name']}: IDs", $r['status'] === 200 && array_column($r['body'] ?? [], 'id') === $c['paged']);
        check("SFR-10 {$c['name']}: X-Total-Count {$c['total']}", ($r['headers']['x-total-count'] ?? null) === (string)$c['total']);
        check("SFR-10 {$c['name']}: Expose-Header", ($r['headers']['access-control-expose-headers'] ?? null) === 'X-Total-Count, X-Skm-List-Partial');
        check("SFR-10 {$c['name']}: nur Endzustaende, vollstaendig geprueft",
            !isset($r['headers']['x-skm-list-partial'])
            && array_filter($r['body'] ?? [], fn($j) => ($j['liveCheckIncomplete'] ?? null) !== false) === []);
    }

    // Fehlerfaelle vor dem Lesen der Jobdatei: eine kaputte Datei aendert sie nicht (sonst 500 list_failed).
    file_put_contents($jobsFile, '{kaputt');
    foreach (array_filter($fixture['cases'], fn($c) => $c['status'] === 400) as $c) {
        // Neues Fenster des Listen-Limits je Fall, sonst antworten spaete Faelle mit 429 statt 400.
        @unlink($apiDir . '/job_list_rl.json');
        check("SFR-10 {$c['name']}: 400 auch bei kaputter Jobdatei", getList($urlFor($c))['status'] === 400);
    }
} finally {
    proc_terminate($server);
    proc_close($server);
    exec('rm -rf ' . escapeshellarg($apiDir));
}

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
