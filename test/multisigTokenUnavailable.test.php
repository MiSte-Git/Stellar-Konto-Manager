<?php
// SGB-2 Server (PHP): Der Token-Abruf antwortet fuer einen Job ohne brauchbares Token nicht mit 200, sondern nach
// Challenge-, Signatur- und Signer-Pruefung mit 409 token_unavailable. Vorher kam 200 mit leerem String (Node ohne
// Feld). Detail und Merge vergleichen nur mit einem gespeicherten String-Token; aus einem Wert, der kein String ist,
// entsteht kein vergleichbarer Header mehr ((string)123 war '123'). Der Header verliert am Rand nur Leerzeichen und
// Tab. Faelle aus test/assets/job-token-cases.json, gleich in test/multisigTokenUnavailable.test.js. Echter
// HTTP-Test gegen api/multisig.php, Signer aus vorbelegtem signers_cache_v2.json wie in test/challengeCases.test.php.
//
// Run with: php test/multisigTokenUnavailable.test.php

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

function check(string $description, bool $condition, $detail = null): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n";
    } else {
        $failed++; $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n";
        if ($detail !== null) echo '    actual ' . json_encode($detail) . "\n";
    }
}

const TEST_PORT = 3958;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function request(string $method, string $url, array $headers = [], ?array $body = null): array {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body, JSON_FORCE_OBJECT));
        $headers[] = 'Content-Type: application/json';
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true)];
}

// Header wie Node fetch: Zeichen bis U+00FF als ein Byte (NBSP als 0xA0). Leerer Wert per "Name;" (curl).
function tokenHeader(string $utf8Value): array {
    if ($utf8Value === '') return ['x-job-token;'];
    return ['x-job-token: ' . mb_convert_encoding($utf8Value, 'ISO-8859-1', 'UTF-8')];
}

function signNonce(KeyPair $kp, string $nonceB64, string $purpose): string {
    return base64_encode($kp->sign('skm:' . $purpose . ':' . (string)base64_decode($nonceB64, true)));
}

function requestToken(string $id, KeyPair $kp, string $purpose = 'token'): array {
    $nonce = request('POST', BASE_URL . "/{$id}/challenge", [], ['signer' => $kp->getAccountId()])['body']['challenge'] ?? '';
    return request('POST', BASE_URL . "/{$id}/token", [], [
        'signer' => $kp->getAccountId(), 'signature' => signNonce($kp, (string)$nonce, $purpose), 'challenge' => $nonce,
    ]);
}

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/job-token-cases.json'), true);
$owner = KeyPair::random();
$zeroWeight = KeyPair::random();
$now = time();
$tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
    ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
    ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp($now), (new DateTime())->setTimestamp($now + 3600)))
    ->build();
$xdr = $tx->toEnvelopeXdrBase64();

$validIndex = null;
$missingIndex = null;
$items = [];
foreach ($fixture['stored'] as $i => $s) {
    $job = [
        'id' => "st-{$i}", 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'txHash' => bin2hex($tx->hash(Network::testnet())), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'status' => 'pending_signatures', 'createdAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
        'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
    ];
    if (empty($s['omit'])) $job['accessToken'] = $s['value'];
    if (($s['value'] ?? null) === 'tok-valid') $validIndex = $i;
    if (!empty($s['omit'])) $missingIndex = $i;
    $items[] = $job;
}

$apiDir = sys_get_temp_dir() . '/skm-token-unavailable-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
// {} bleibt ein leeres JSON-Objekt in der Datei (json_decode als Array ergibt [] wie beim echten Lesen).
file_put_contents($apiDir . '/data/multisig_jobs.json', json_encode(['items' => $items]));
// fetchedAt in der Zukunft: bleibt fuer die ganze Testdauer frisch.
file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode([
    'testnet:' . $owner->getAccountId() => [
        'data' => ['ok' => true, 'signers' => [
            ['publicKey' => $owner->getAccountId(), 'weight' => 1],
            ['publicKey' => $zeroWeight->getAccountId(), 'weight' => 0],
        ], 'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1], 'sequence' => '100'],
        'fetchedAt' => time() + 3600,
    ],
]));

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
    check('Fixture: gueltiges Token und fehlendes Token vorhanden', $validIndex !== null && $missingIndex !== null);

    // Reihenfolge: Signatur und Signer werden vor dem Token geprueft.
    $wrong = requestToken("st-{$missingIndex}", $owner, 'decline');
    check('Job ohne Token: falscher Zweck bleibt 403 invalid_signature',
        $wrong['status'] === 403 && ($wrong['body']['error'] ?? '') === 'invalid_signature', $wrong);
    $zero = requestToken("st-{$missingIndex}", $zeroWeight);
    check('Job ohne Token: Signer mit Gewicht 0 bleibt 403 forbidden',
        $zero['status'] === 403 && ($zero['body']['error'] ?? '') === 'forbidden', $zero);

    foreach ($fixture['stored'] as $i => $s) {
        $id = "st-{$i}";
        $res = requestToken($id, $owner);
        if ($s['token'] === 'ok') {
            check("Token-Abruf, gespeichert {$s['name']}: 200 mit genau diesem Token",
                $res['status'] === 200 && $res['body'] === ['accessToken' => $s['value']], $res);
            $detail = request('GET', BASE_URL . "/{$id}", tokenHeader($s['value']));
            $merge = request('POST', BASE_URL . "/{$id}/merge-signed-xdr", tokenHeader($s['value']), []);
            check("gespeichert {$s['name']}: Token oeffnet Detail (200) und Merge (400 invalid_xdr)",
                $detail['status'] === 200 && $merge['status'] === 400 && ($merge['body']['error'] ?? '') === 'invalid_xdr',
                [$detail['status'], $merge]);
        } else {
            check("Token-Abruf, gespeichert {$s['name']}: 409 token_unavailable",
                $res['status'] === 409 && $res['body'] === ['ok' => false, 'error' => 'token_unavailable'], $res);
        }
        foreach ($s['probeHeaders'] ?? [] as $header) {
            $detail = request('GET', BASE_URL . "/{$id}", tokenHeader($header));
            $merge = request('POST', BASE_URL . "/{$id}/merge-signed-xdr", tokenHeader($header), []);
            check("gespeichert {$s['name']}: Header " . json_encode($header) . ' oeffnet weder Detail noch Merge (403)',
                $detail['status'] === 403 && ($detail['body']['error'] ?? '') === 'forbidden'
                && $merge['status'] === 403 && ($merge['body']['error'] ?? '') === 'forbidden',
                [$detail, $merge]);
        }
    }

    // SGD-18: Auch nach 409 token_unavailable ist die Nonce verbraucht, derselbe Request ergibt danach 400. Nur der
    // Token-Abruf kennt 409 token_unavailable, Ablehnen und Loeschen nicht.
    $nonce = (string)(request('POST', BASE_URL . "/st-{$missingIndex}/challenge", [], ['signer' => $owner->getAccountId()])['body']['challenge'] ?? '');
    $replayBody = ['signer' => $owner->getAccountId(), 'signature' => signNonce($owner, $nonce, 'token'), 'challenge' => $nonce];
    $first = request('POST', BASE_URL . "/st-{$missingIndex}/token", [], $replayBody);
    $replay = request('POST', BASE_URL . "/st-{$missingIndex}/token", [], $replayBody);
    check('Job ohne Token: nach 409 token_unavailable ist die Nonce verbraucht, derselbe Request ergibt 400',
        $nonce !== ''
        && $first['status'] === 409 && $first['body'] === ['ok' => false, 'error' => 'token_unavailable']
        && $replay['status'] === 400 && $replay['body'] === ['ok' => false, 'error' => 'challenge_missing_or_expired'],
        [$first, $replay]);

    foreach ([[], tokenHeader('')] as $headers) {
        $detail = request('GET', BASE_URL . "/st-{$missingIndex}", $headers);
        $merge = request('POST', BASE_URL . "/st-{$missingIndex}/merge-signed-xdr", $headers, []);
        check('gespeichert fehlend: ' . ($headers ? 'leerer Header' : 'ohne Header') . ' kein Zugriff (403)',
            $detail['status'] === 403 && $merge['status'] === 403, [$detail, $merge]);
    }

    foreach ($fixture['provided'] as $p) {
        $headers = !empty($p['omit']) ? [] : tokenHeader($p['header']);
        $detail = request('GET', BASE_URL . "/st-{$validIndex}", $headers);
        $merge = request('POST', BASE_URL . "/st-{$validIndex}/merge-signed-xdr", $headers, []);
        $mergeOk = $p['status'] === 200
            ? $merge['status'] === 400 && ($merge['body']['error'] ?? '') === 'invalid_xdr'
            : $merge['status'] === 403 && ($merge['body']['error'] ?? '') === 'forbidden';
        check("Header {$p['name']} zum gueltigen Token: Detail {$p['status']}", $detail['status'] === $p['status'] && $mergeOk,
            [$detail['status'], $merge]);
    }
} finally {
    proc_terminate($server);
    proc_close($server);
    foreach (glob($apiDir . '/data/*') ?: [] as $f) @unlink($f);
    @unlink($apiDir . '/vendor');
    foreach (glob($apiDir . '/*.php') ?: [] as $f) @unlink($f);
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
