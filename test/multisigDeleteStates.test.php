<?php
// C1/R3: Loeschen in allen Endzustaenden (submitted_success, submitted_failed, obsolete_seq),
// PHP. test/multisigDelete.test.php deckt expired, rejected, offene Jobs und die abgelaufene
// Challenge ab. Echter HTTP-Test gegen api/multisig.php, Signer aus vorbelegtem
// signers_cache_v2.json. Budget: 3 Challenges von 20 je Minute.
// J1: Aufbewahrung gesendeter Jobs (90 Tage, test/assets/delete-retention.json), 409 retention_period vor Ablauf,
// deletableAt in Liste und Detail (Budget: 4 weitere Challenges). Die Serveruhr laesst sich hier nicht vorstellen,
// den Ablauf zeigen die Bestandsjobs (vor 91 Tagen gesendet) und die Fixture. Dazu pruneOldJobs: gesendete Jobs bleiben
// bis zum Ende der Frist, andere Endzustaende 30 Tage ab createdAt.
// Pendant: test/multisigDeleteStates.test.js (dort zusaetzlich die abgelaufene Challenge).
//
// Run with: php test/multisigDeleteStates.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/../api/multisigRetention.php';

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

const TEST_PORT = 3937;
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

function deleteJob(string $jobId, KeyPair $signer): array {
    $ch = request('POST', BASE_URL . "/{$jobId}/challenge", [], ['signer' => $signer->getAccountId()]);
    $nonce = base64_decode((string)($ch['body']['challenge'] ?? ''), true) ?: '';
    return request('POST', BASE_URL . "/{$jobId}/delete", [], [
        'signer' => $signer->getAccountId(),
        'signature' => base64_encode($signer->sign('skm:delete:' . $nonce)),
        'challenge' => base64_encode($nonce),
    ]);
}

$owner = KeyPair::random();
$b = KeyPair::random();
$now = time();
$tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
    ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
    ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp($now), (new DateTime())->setTimestamp($now + 3600)))
    ->build();
$xdr = $tx->toEnvelopeXdrBase64();
$hash = bin2hex($tx->hash(Network::testnet()));
// Gesendete Jobs im Bestand: vor mehr als 90 Tagen gesendet, also loeschbar.
$longAgo = gmdate('c', $now - 91 * 86400);
$recent = gmdate('c', $now);
$row = fn(string $id, string $status, array $extra = []): array => array_merge([
    'id' => $id, 'accessToken' => 'tok-' . $id, 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
    'txHash' => $hash, 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
    'status' => $status, 'createdAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
    'requiredWeight' => 2, 'collectedSigners' => [], 'collectedWeight' => 0,
], str_starts_with($status, 'submitted_') ? ['submittedAt' => $longAgo] : [], $extra);
$expectedDeletableAt = gmdate('Y-m-d\TH:i:s\Z', $now + 90 * 86400);

$apiDir = sys_get_temp_dir() . '/skm-states-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$jobsFile = $apiDir . '/data/multisig_jobs.json';
file_put_contents($jobsFile, json_encode(['items' => [
    $row('gesendet', 'submitted_success'), $row('fehlgeschlagen', 'submitted_failed'), $row('veraltet', 'obsolete_seq'),
    $row('frisch', 'submitted_success', ['submittedAt' => $recent]),
    $row('frisch-extern', 'submitted_failed', ['submittedExternally' => true, 'submittedAt' => null, 'createdAt' => $recent]),
    $row('ohne-zeit', 'submitted_success', ['submittedAt' => 'kaputt', 'createdAt' => null]),
    $row('abgelehnt', 'rejected'),
    // J1, pruneOldJobs: vor 40 Tagen angelegt und gesendet (bleibt). Review J-9: andere Endzustaende bleiben 90 Tage
    // ab createdAt (vor 40 und vor 89 Tagen bleiben, vor 91 Tagen faellt weg).
    $row('prune-gesendet', 'submitted_success', ['createdAt' => gmdate('c', $now - 40 * 86400), 'submittedAt' => gmdate('c', $now - 40 * 86400)]),
    $row('prune-abgelaufen', 'expired', ['createdAt' => gmdate('c', $now - 40 * 86400)]),
    $row('prune-abgelehnt-89', 'rejected', ['createdAt' => gmdate('c', $now - 89 * 86400)]),
    $row('prune-veraltet-91', 'obsolete_seq', ['createdAt' => gmdate('c', $now - 91 * 86400)]),
]]));
file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode([
    'testnet:' . $owner->getAccountId() => [
        'data' => ['ok' => true, 'signers' => [
            ['publicKey' => $owner->getAccountId(), 'weight' => 1], ['publicKey' => $b->getAccountId(), 'weight' => 1],
        ], 'thresholds' => ['low' => 1, 'med' => 2, 'high' => 2], 'sequence' => '100'],
        'fetchedAt' => time() + 3600,
    ],
]));
$storedIds = function () use ($jobsFile): array {
    $data = json_decode((string)file_get_contents($jobsFile), true) ?: [];
    return array_map(fn($j) => $j['id'] ?? '', $data['items'] ?? []);
};

$server = proc_open(
    [PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'],
    [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
    $pipes,
    $apiDir
);

try {
    $ready = false;
    for ($i = 0; $i < 100 && !$ready; $i++) {
        $socket = @fsockopen('127.0.0.1', TEST_PORT);
        if ($socket) { fclose($socket); $ready = true; } else { usleep(100000); }
    }
    check('sanity: PHP-Server laeuft', $ready);

    // J1: Ein gesendeter Job nach Ablauf der Frist faellt auch bei jedem Schreiben der Datei weg (pruneOldJobs). Damit
    // jeder Endzustand einzeln per Loeschen geprueft wird, legt der Test den Job vor seinem Loeschen wieder ab.
    $initialRows = ['gesendet' => $row('gesendet', 'submitted_success'), 'fehlgeschlagen' => $row('fehlgeschlagen', 'submitted_failed')];
    foreach (['gesendet' => 'submitted_success', 'fehlgeschlagen' => 'submitted_failed', 'veraltet' => 'obsolete_seq'] as $id => $status) {
        if (isset($initialRows[$id]) && !in_array($id, $storedIds(), true)) {
            $data = json_decode((string)file_get_contents($jobsFile), true);
            $data['items'][] = $initialRows[$id];
            file_put_contents($jobsFile, json_encode($data));
        }
        check("{$id} ({$status}) ist vorhanden", in_array($id, $storedIds(), true));
        $res = deleteJob($id, $b);
        check("Loeschen im Endzustand {$status} -> 200", $res['status'] === 200 && ($res['body']['ok'] ?? false) === true);
        check("{$id} ist aus der Datei entfernt", !in_array($id, $storedIds(), true));
    }

    // J1: pruneOldJobs (lief bei jedem Loeschen oben) haelt gesendete Jobs bis zum Ende der Frist.
    check('J1 Prune: gesendet vor 40 Tagen bleibt', in_array('prune-gesendet', $storedIds(), true));
    check('J-9 Prune: abgelaufen vor 40 Tagen bleibt (90 Tage statt 30)', in_array('prune-abgelaufen', $storedIds(), true));
    check('J-9 Prune: abgelehnt vor 89 Tagen bleibt', in_array('prune-abgelehnt-89', $storedIds(), true));
    check('J-9 Prune: veraltet vor 91 Tagen faellt weg', !in_array('prune-veraltet-91', $storedIds(), true));
    check('J1 Prune: ohne lesbaren Zeitpunkt bleibt', in_array('ohne-zeit', $storedIds(), true));

    // J1: Fixture, gleiche Faelle wie in Node.
    $fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/delete-retention.json'), true);
    check('J1: Konstante gleich der Fixture', MULTISIG_SENT_RETENTION_DAYS === $fixture['retentionDays']);
    foreach ($fixture['cases'] as $c) {
        $r = skm_sent_job_retention($c['job'], (int)skm_parse_iso_seconds($c['now']));
        $e = $c['expect'];
        check('J1 Fixture: ' . $c['name'], $r['applies'] === $e['applies'] && $r['deletable'] === $e['deletable']
            && (!$e['applies'] || $r['deletableAt'] === $e['deletableAt']));
    }

    // J1: deletableAt nur in der Antwort und nur bei gesendeten Jobs.
    $list = request('GET', BASE_URL . '?network=testnet&accountId=' . $owner->getAccountId());
    $byId = [];
    foreach ($list['body'] as $j) $byId[$j['id'] ?? ''] = $j;
    check('J1: Liste, frisch gesendet mit deletableAt', ($byId['frisch']['deletableAt'] ?? '') === $expectedDeletableAt);
    check('J1: Liste, extern gesendet ohne submittedAt: createdAt zaehlt', ($byId['frisch-extern']['deletableAt'] ?? '') === $expectedDeletableAt);
    check('J1: Liste, ohne lesbaren Zeitpunkt: deletableAt null',
        array_key_exists('deletableAt', $byId['ohne-zeit'] ?? []) && $byId['ohne-zeit']['deletableAt'] === null);
    check('J1: Liste, abgelehnt ohne deletableAt', !array_key_exists('deletableAt', $byId['abgelehnt'] ?? ['deletableAt' => 1]));
    $detail = request('GET', BASE_URL . '/frisch', ['x-job-token: tok-frisch']);
    check('J1: Detail mit deletableAt', ($detail['body']['deletableAt'] ?? '') === $expectedDeletableAt);
    $stored = json_decode((string)file_get_contents($jobsFile), true)['items'] ?? [];
    check('J1: deletableAt nicht gespeichert', count(array_filter($stored, fn($j) => array_key_exists('deletableAt', $j))) === 0);

    // Reihenfolge: ein fremder Aufrufer erfaehrt nichts ueber die Frist.
    $stranger = deleteJob('frisch', KeyPair::random());
    check('J1: fremder Aufrufer -> 403 forbidden', $stranger['status'] === 403 && ($stranger['body']['error'] ?? '') === 'forbidden'
        && !array_key_exists('deletableAt', $stranger['body']));

    foreach (['frisch' => $expectedDeletableAt, 'frisch-extern' => $expectedDeletableAt, 'ohne-zeit' => null] as $id => $expected) {
        $res = deleteJob($id, $b);
        check("J1: {$id} vor Ablauf -> 409 retention_period", $res['status'] === 409 && ($res['body']['error'] ?? '') === 'retention_period'
            && array_key_exists('deletableAt', $res['body']) && $res['body']['deletableAt'] === $expected);
        check("J1: {$id} bleibt gespeichert", in_array($id, $storedIds(), true));
    }
} finally {
    proc_terminate($server);
    proc_close($server);
    unlink($apiDir . '/vendor');
    foreach (glob($apiDir . '/data/{,.}*', GLOB_BRACE) as $file) { if (is_file($file)) unlink($file); }
    foreach (glob($apiDir . '/*.php') as $file) unlink($file);
    @rmdir($apiDir . '/data');
    @rmdir($apiDir);
}

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
