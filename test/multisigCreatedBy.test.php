<?php
// Buendel 2, Punkt 4 (PHP): createdBy eines Multisig-Jobs. Angabe des Anlegers, von SKM nie geprueft, Text eines
// Fremden. Gleiche Regeln wie der Ablehnungsgrund, aber 1 bis 64 Zeichen (Fixture test/assets/created-by.json).
// Ungueltig oder leer: Feld wird nicht gespeichert, das Anlegen gelingt trotzdem; Altwerte (auch `local`) fallen beim
// Lesen und Schreiben weg. Vorher verwarf PHP den Wert immer, Node speicherte Freitext. Signer kommen aus einer
// vorbelegten signers_cache_v2.json, damit der Ablauf ohne Horizon laeuft. Pendant: test/multisigCreatedBy.test.js.
//
// Run with: php test/multisigCreatedBy.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/../api/multisigCreatedBy.php';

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

const SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';

// Fixture, gleiche Faelle wie Node und Frontend.
$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/created-by.json'), true);
check('Grenzen gleich der Fixture', CREATED_BY_MIN === $fixture['min'] && CREATED_BY_MAX === $fixture['max'] && LEGACY_CREATED_BY === $fixture['legacy']);
check('Fixture hat Faelle', count($fixture['cases']) >= 40);
foreach ($fixture['cases'] as $case) {
    check('Fixture: ' . $case['name'], skm_normalize_created_by($case['input']) === $case['expect']);
}

// Gegenprobe: Grund und createdBy haben dieselben Regeln, nur die Laenge unterscheidet sich.
check('createdBy: 2 Zeichen gueltig, Grund braucht 3', skm_normalize_created_by('ab') === 'ab' && skm_normalize_decline_reason('ab') === null);
check('createdBy: 65 Zeichen ungueltig, Grund bis 200', skm_normalize_created_by(str_repeat('a', 65)) === null && skm_normalize_decline_reason(str_repeat('a', 65)) === str_repeat('a', 65));
foreach (["Anna\u{202E}X", "An\nna", 'Anna ' . SECRET] as $bad) {
    check('beide lehnen ab: ' . json_encode($bad), skm_normalize_created_by($bad) === null && skm_normalize_decline_reason($bad) === null);
}

// Bereinigung
check('Bereinigung: gueltig bleibt', skm_with_sanitized_created_by(['id' => 'a', 'createdBy' => 'Anna']) === ['id' => 'a', 'createdBy' => 'Anna']);
check('Bereinigung: local faellt weg', skm_with_sanitized_created_by(['id' => 'a', 'createdBy' => 'local']) === ['id' => 'a']);
check('Bereinigung: nicht getrimmt faellt weg', skm_with_sanitized_created_by(['id' => 'a', 'createdBy' => ' Anna ']) === ['id' => 'a']);
check('Bereinigung: Bidi faellt weg', skm_with_sanitized_created_by(['id' => 'a', 'createdBy' => "x\u{202E}y"]) === ['id' => 'a']);
check('Bereinigung: Zahl faellt weg', skm_with_sanitized_created_by(['id' => 'a', 'createdBy' => 5]) === ['id' => 'a']);
check('Bereinigung: ohne Feld unveraendert', skm_with_sanitized_created_by(['id' => 'a']) === ['id' => 'a']);

// --- HTTP -----------------------------------------------------------------------
const TEST_PORT = 3985;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function request(string $method, string $url, ?array $body = null): array {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    $headers = [];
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

$owner = KeyPair::random();
$b = KeyPair::random();
$now = time();

function paymentTx(KeyPair $owner, int $now): \Soneso\StellarSDK\Transaction {
    return (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp($now), (new DateTime())->setTimestamp($now + 3600)))
        ->build();
}

function legacyRow(string $id, KeyPair $owner, int $now, $createdBy = null, bool $withField = false): array {
    $tx = paymentTx($owner, $now);
    $xdr = $tx->toEnvelopeXdrBase64();
    $row = [
        'id' => $id, 'accessToken' => "tok-{$id}", 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'txHash' => bin2hex($tx->hash(Network::testnet())), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'status' => 'pending_signatures', 'createdAt' => gmdate('c'), 'maxTimeUnix' => $now + 3600,
        'requiredWeight' => 2, 'collectedSigners' => [], 'collectedWeight' => 0,
    ];
    if ($withField) $row['createdBy'] = $createdBy;
    return $row;
}

$apiDir = sys_get_temp_dir() . '/skm-createdby-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
file_put_contents($apiDir . '/data/multisig_jobs.json', json_encode(['items' => [
    legacyRow('alt-local', $owner, $now, 'local', true),
    legacyRow('alt-bidi', $owner, $now, "x\u{202E}y", true),
    legacyRow('alt-ok', $owner, $now, 'Anna', true),
    legacyRow('alt-ohne', $owner, $now),
]]));
file_put_contents($apiDir . '/data/signers_cache_v2.json', json_encode([
    'testnet:' . $owner->getAccountId() => [
        'data' => ['ok' => true, 'signers' => [
            ['publicKey' => $owner->getAccountId(), 'weight' => 1], ['publicKey' => $b->getAccountId(), 'weight' => 1],
        ], 'thresholds' => ['low' => 2, 'med' => 2, 'high' => 2], 'sequence' => '100'],
        'fetchedAt' => time() + 3600,
    ],
]));

$server = proc_open(
    [PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'],
    [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']],
    $pipes,
    $apiDir
);

function storedItems(string $apiDir): array {
    return json_decode((string)file_get_contents($apiDir . '/data/multisig_jobs.json'), true)['items'] ?? [];
}
function createJob(KeyPair $owner, int $now, array $extra): array {
    return request('POST', BASE_URL, array_merge(['network' => 'testnet', 'accountId' => $owner->getAccountId(), 'txXdr' => paymentTx($owner, $now)->toEnvelopeXdrBase64()], $extra));
}
function storedById(string $apiDir, string $id): ?array {
    foreach (storedItems($apiDir) as $j) if (($j['id'] ?? '') === $id) return $j;
    return null;
}

try {
    $ready = false;
    for ($i = 0; $i < 100 && !$ready; $i++) {
        $socket = @fsockopen('127.0.0.1', TEST_PORT);
        if ($socket) { fclose($socket); $ready = true; } else { usleep(100000); }
    }
    check('sanity: PHP-Server laeuft', $ready);

    // Altjobs beim Lesen (Liste)
    $list = request('GET', BASE_URL . '?network=testnet&accountId=' . $owner->getAccountId());
    $items = $list['body']['items'] ?? $list['body'];
    $byId = [];
    foreach ($items as $j) $byId[$j['id']] = $j;
    check('Altjob mit local: Feld fehlt in der Liste', isset($byId['alt-local']) && !array_key_exists('createdBy', $byId['alt-local']));
    check('Altjob mit Bidi-Zeichen: Feld fehlt in der Liste', isset($byId['alt-bidi']) && !array_key_exists('createdBy', $byId['alt-bidi']));
    check('Altjob ohne Feld: bleibt ohne', isset($byId['alt-ohne']) && !array_key_exists('createdBy', $byId['alt-ohne']));
    check('Altjob mit gueltigem Wert: bleibt', ($byId['alt-ok']['createdBy'] ?? null) === 'Anna');

    // Anlegen mit gueltigem Wert
    $res = createJob($owner, $now, ['createdBy' => '  Anna Muster ']);
    check('Anlegen mit gueltigem createdBy -> 200, getrimmt in der Antwort', $res['status'] === 200 && ($res['body']['createdBy'] ?? null) === 'Anna Muster');
    $row = storedById($apiDir, (string)($res['body']['id'] ?? ''));
    check('Anlegen: in der Jobdatei gespeichert', ($row['createdBy'] ?? null) === 'Anna Muster');

    // Anlegen mit allem Ungueltigen: Job entsteht, Feld fehlt
    $secretLower = strtolower(SECRET);
    $values = ['(fehlt)' => null, 'leer' => '', 'Leerzeichen' => '   ', 'local' => 'local', 'Bidi' => "x\u{202E}y",
        'Zeilenumbruch' => "An\nna", 'Secret Key' => SECRET, 'Secret Key klein' => $secretLower, '65 Zeichen' => str_repeat('a', 65),
        'Zahl' => 5, 'Liste' => ['Anna'], 'Objekt' => ['a' => 1], 'null' => 'NULL'];
    foreach ($values as $name => $v) {
        $extra = $name === '(fehlt)' ? [] : ['createdBy' => $name === 'null' ? null : $v];
        $res = createJob($owner, $now, $extra);
        $id = (string)($res['body']['id'] ?? '');
        $row = storedById($apiDir, $id);
        check("Anlegen mit createdBy {$name}: Job entsteht (200), Feld fehlt in Antwort und Datei", $res['status'] === 200 && $row !== null
            && !array_key_exists('createdBy', $res['body']) && !array_key_exists('createdBy', $row));
    }
    check('der Secret Key steht nirgends in der Jobdatei', strpos((string)file_get_contents($apiDir . '/data/multisig_jobs.json'), SECRET) === false);

    // Beim Schreiben der Datei fallen Altwerte weg (die Anlege-Aufrufe oben haben geschrieben)
    check('Schreiben: Altwert local ist aus der Datei', !array_key_exists('createdBy', storedById($apiDir, 'alt-local') ?? ['createdBy' => 1]));
    check('Schreiben: Altwert mit Bidi ist aus der Datei', !array_key_exists('createdBy', storedById($apiDir, 'alt-bidi') ?? ['createdBy' => 1]));
    check('Schreiben: gueltiger Altwert bleibt', (storedById($apiDir, 'alt-ok')['createdBy'] ?? null) === 'Anna');
} finally {
    if (is_resource($server)) { proc_terminate($server); proc_close($server); }
    exec('rm -rf ' . escapeshellarg($apiDir));
}

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
