<?php
// Gemeinsamer Aufbau fuer test/challengeBodyEdges.test.php und test/challengeBodyEdgesSignature.test.php (SGC-19):
// Kopie von api/ in ein Temp-Verzeichnis (eigene Rate-Limit- und Challenge-Dateien), Jobs im Zustand
// pending_signatures, Signer aus dem Signer-Cache (kein Horizon), PHP-Testserver auf dem genannten Port.

declare(strict_types=1);

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\Asset;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\Network;
use Soneso\StellarSDK\PaymentOperationBuilder;
use Soneso\StellarSDK\TimeBounds;
use Soneso\StellarSDK\TransactionBuilder;
use phpseclib3\Math\BigInteger;

const EDGE_ACTIONS = ['token', 'decline', 'delete'];

$edgePassed = 0;
$edgeFailed = 0;

function edge_check(string $description, bool $condition): void {
    global $edgePassed, $edgeFailed;
    if ($condition) {
        $edgePassed++;
        echo "\xE2\x9C\x94 {$description}\n";
    } else {
        $edgeFailed++;
        echo "\xE2\x9C\x98 {$description}\n";
    }
}

function edge_finish(): void {
    global $edgePassed, $edgeFailed;
    echo "\n{$edgePassed} passed, {$edgeFailed} failed\n";
    exit($edgeFailed > 0 ? 1 : 0);
}

/** @param string[] $jobIds Zugriffstoken je Job: tok-<id>. */
function edge_server_start(int $port, array $jobIds): array {
    $owner = KeyPair::random();
    $signer = KeyPair::random();
    $now = time();
    $tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp($now), (new DateTime())->setTimestamp($now + 3600)))
        ->build();
    $xdr = $tx->toEnvelopeXdrBase64();

    $apiDir = sys_get_temp_dir() . '/skm-challenge-edges-' . bin2hex(random_bytes(4));
    mkdir($apiDir . '/data', 0775, true);
    foreach (glob(__DIR__ . '/../../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
    symlink(realpath(__DIR__ . '/../../api/vendor'), $apiDir . '/vendor');
    file_put_contents($apiDir . '/data/multisig_jobs.json', json_encode(['items' => array_map(fn($id) => [
        'id' => $id, 'accessToken' => "tok-{$id}", 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'txHash' => bin2hex($tx->hash(Network::testnet())), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'status' => 'pending_signatures', 'createdAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
        'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
    ], $jobIds)]));
    file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode([
        'testnet:' . $owner->getAccountId() => [
            'data' => ['ok' => true, 'signers' => [
                ['publicKey' => $owner->getAccountId(), 'weight' => 1],
                ['publicKey' => $signer->getAccountId(), 'weight' => 1],
            ], 'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1], 'sequence' => '100'],
            'fetchedAt' => time() + 3600,
        ],
    ]));

    $server = proc_open(
        [PHP_BINARY, '-S', '127.0.0.1:' . $port, $apiDir . '/multisig.php'],
        [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
        $pipes,
        $apiDir
    );
    $ready = false;
    for ($i = 0; $i < 100 && !$ready; $i++) {
        $socket = @fsockopen('127.0.0.1', $port);
        if ($socket) { fclose($socket); $ready = true; } else { usleep(100000); }
    }
    edge_check('sanity: PHP-Server laeuft', $ready);
    return ['server' => $server, 'apiDir' => $apiDir, 'signer' => $signer,
        'base' => 'http://127.0.0.1:' . $port . '/api/multisig/jobs'];
}

function edge_server_stop(array $env): void {
    proc_terminate($env['server']);
    proc_close($env['server']);
    $apiDir = $env['apiDir'];
    unlink($apiDir . '/vendor');
    foreach (glob($apiDir . '/data/{,.}*', GLOB_BRACE) as $file) { if (is_file($file)) unlink($file); }
    foreach (glob($apiDir . '/*.php') as $file) unlink($file);
    @rmdir($apiDir . '/data');
    @rmdir($apiDir);
}

function edge_request(array $env, string $path, array $body): array {
    $ch = curl_init($env['base'] . '/' . $path);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'POST');
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true) ?? []];
}

function edge_sign(KeyPair $kp, string $nonceB64, string $purpose): string {
    return base64_encode($kp->sign('skm:' . $purpose . ':' . (string)base64_decode($nonceB64, true)));
}

function edge_challenge(array $env, string $job): string {
    $res = edge_request($env, "{$job}/challenge", ['signer' => $env['signer']->getAccountId()]);
    edge_check("Challenge fuer {$job} ausgestellt", $res['status'] === 200 && is_string($res['body']['challenge'] ?? null));
    return (string)($res['body']['challenge'] ?? '');
}

function edge_body(array $cases, string $action, string $signer, string $signature, string $nonce): array {
    $body = ['signer' => $signer, 'signature' => $signature, 'challenge' => $nonce];
    if ($action === 'decline') $body['reason'] = $cases['declineReason'];
    return $body;
}
