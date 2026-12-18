<?php
// Review SGG-1 und SGG-2 (PHP): Rohwert der Konto-Sequence in Schreib- und Lesewegen. Je Rohwert aus
// test/assets/account-sequence-routes.json ein frischer Stand (Jobdatei, Signer-Cache, Logs, Rate-Limits und Challenges
// neu): Anlegen, Merge (mit und ohne neue Signatur), Lesen (Detail) und Loeschen per Challenge durch die echten Routen;
// geprueft werden Antwort, Datei, Sendeversuche und Abrufe GET /transactions/{hash}. Unbekannte Sequence (fehlt, null,
// Bruch, fuehrende Null, hex, Exponent, Text) fuehrt nie zu Anlage, Signaturaenderung, Senden oder Marker; danach mit
// gueltiger verbrauchter Sequence genau ein Hashabruf. Sicher abgelaufene Zeitgrenze entscheidet wie bisher (409).
// Dazu die Kontrolle F-8/F-9: GET /accounts mit 503 ergibt beim Anlegen 503 und beim Merge 502, ohne Job und Senden.
// Horizon ist ein lokaler Stub wie in test/multisigFirstRead.test.php: GET /accounts/{id} liefert die Sequence roh
// (Feld fehlt, null, Zahl, Text), POST /transactions antwortet mit dem echten Hash der gesendeten Transaktion (wie
// SKM_TEST_SUBMIT_HASH=actual in Node) und wird gezaehlt, GET /transactions/{hash} 404 und gezaehlt.
// Pendant: test/multisigAccountSequence.test.js.
//
// Run with: php test/multisigAccountSequence.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\Asset;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\Network;
use Soneso\StellarSDK\PaymentOperationBuilder;
use Soneso\StellarSDK\TimeBounds;
use Soneso\StellarSDK\Transaction;
use Soneso\StellarSDK\TransactionBuilder;
use phpseclib3\Math\BigInteger;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
}

const TEST_PORT = 3959;
const STUB_PORT = 3960;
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

function withChallenge(string $jobId, KeyPair $signer, string $purpose): array {
    $ch = request('POST', BASE_URL . "/{$jobId}/challenge", [], ['signer' => $signer->getAccountId()]);
    $nonce = base64_decode((string)($ch['body']['challenge'] ?? ''), true) ?: '';
    return request('POST', BASE_URL . "/{$jobId}/{$purpose}", [], [
        'signer' => $signer->getAccountId(),
        'signature' => base64_encode($signer->sign("skm:{$purpose}:" . $nonce)),
        'challenge' => base64_encode($nonce),
    ]);
}

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/account-sequence-routes.json'), true);
$now = time();
$iso = fn(int $unix): string => gmdate('Y-m-d\TH:i:s\Z', $unix);

// Tx-Sequence aus der Fixture (Konto-Sequence beim Bau eins weniger), nur owner signiert (oder niemand).
function buildTx(KeyPair $owner, int $maxTime, bool $sign, string $txSequence): Transaction {
    $tx = (new TransactionBuilder(new Account($owner->getAccountId(), (new BigInteger($txSequence))->subtract(new BigInteger(1)))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->setMaxOperationFee(1000)
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp($maxTime)))
        ->build();
    if ($sign) $tx->sign($owner, Network::testnet());
    return $tx;
}
function hashOf(Transaction $tx): string { return bin2hex($tx->hash(Network::testnet())); }
function storedJob(string $id, KeyPair $owner, Transaction $tx, int $maxTime, int $now): array {
    $xdr = $tx->toEnvelopeXdrBase64();
    return [
        'id' => $id, 'accessToken' => 'tok-' . $id, 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'txHash' => hashOf($tx), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'status' => 'pending_signatures', 'createdAt' => gmdate('c', $now - 60), 'maxTimeUnix' => $maxTime,
        'signers' => [['publicKey' => $owner->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key']],
        'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
    ];
}
// Kontodaten fuer den Stub: nur owner, Schwellen 1; sequence roh oder ohne Feld. Review SGH-7: Gewicht bei Horizon (2)
// anders als im gespeicherten Job (1); uebernaehme ein abgewiesener Merge die geladenen Signer, faende der Vergleich
// des ganzen Jobs mit dem Vorher-Abbild das. Wie Node.
function accountRecord(KeyPair $owner, array $value): array {
    $acc = [
        'signers' => [['key' => $owner->getAccountId(), 'weight' => 2]],
        'thresholds' => ['low_threshold' => 1, 'med_threshold' => 1, 'high_threshold' => 1],
    ];
    if (empty($value['missing'])) $acc['sequence'] = $value['raw'];
    return $acc;
}

$apiDir = sys_get_temp_dir() . '/skm-accseq-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-accseq-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patched = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patched !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patched);

file_put_contents($sideDir . '/stub.php', '<?php $autoload = ' . var_export(realpath(__DIR__ . '/../api/vendor/autoload.php'), true) . ";\n" . <<<'PHP'
$side = __DIR__;
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && $path === '/transactions') {
    // Erfolg mit dem echten Hash der gesendeten Transaktion (wie SKM_TEST_SUBMIT_HASH=actual in Node).
    require $autoload;
    parse_str((string)file_get_contents('php://input'), $form);
    $tx = \Soneso\StellarSDK\Transaction::fromEnvelopeBase64XdrString((string)($form['tx'] ?? ''));
    $hash = bin2hex($tx->hash(\Soneso\StellarSDK\Network::testnet()));
    file_put_contents($side . '/submit.log', $hash . "\n", FILE_APPEND);
    echo json_encode(['hash' => $hash, 'ledger' => 1, 'successful' => true]);
    return;
}
if (preg_match('#^/transactions/([0-9a-f]{64})$#', (string)$path, $m)) {
    file_put_contents($side . '/tx.log', $m[1] . "\n", FILE_APPEND);
    http_response_code(404);
    echo json_encode(['type' => 'https://stellar.org/horizon-errors/not_found', 'title' => 'Resource Missing', 'status' => 404]);
    return;
}
$accounts = json_decode((string)file_get_contents($side . '/accounts.json'), true);
if (preg_match('#^/accounts/(G[A-Z2-7]{55})$#', (string)$path, $m) && array_key_exists($m[1], $accounts)) {
    $a = $accounts[$m[1]];
    // Kontrolle F-8/F-9: Horizon antwortet mit einem Fehler.
    if (isset($a['httpStatus'])) { http_response_code((int)$a['httpStatus']); echo '{}'; return; }
    $out = ['id' => $m[1], 'account_id' => $m[1]];
    // Rohwert unveraendert (auch null, Zahl, Text); fehlt der Schluessel, fehlt auch das Feld in der Antwort.
    if (array_key_exists('sequence', $a)) $out['sequence'] = $a['sequence'];
    $out += [
        'thresholds' => $a['thresholds'],
        'signers' => array_map(fn($s) => $s + ['type' => 'ed25519_public_key'], $a['signers']),
        'balances' => [], 'flags' => ['auth_required' => false, 'auth_revocable' => false, 'auth_immutable' => false, 'auth_clawback_enabled' => false],
    ];
    echo json_encode($out);
    return;
}
if ($path === '/') {
    echo (string)file_get_contents($side . '/root.json');
    return;
}
http_response_code(404);
echo '{}';
PHP);
file_put_contents($sideDir . '/accounts.json', '{}');
file_put_contents($sideDir . '/root.json', json_encode(['history_latest_ledger_closed_at' => $iso($now - 5)]));
$jobsFile = $apiDir . '/data/multisig_jobs.json';
$cacheFile = $apiDir . '/data/signers_cache_v2.json';
file_put_contents($jobsFile, json_encode(['items' => []]));

$env = array_merge(getenv(), [
    'PHP_CLI_SERVER_WORKERS' => '2',
    'CHALLENGES_FILE_PATH' => $sideDir . '/challenges.json',
    'MULTISIG_CHALLENGE_RATE_LIMIT_PATH' => $sideDir . '/challenge_rl.json',
    'MULTISIG_JOB_RATE_LIMIT_PATH' => $sideDir . '/job_rl.json',
    'MULTISIG_JOB_LIST_RATE_LIMIT_PATH' => $sideDir . '/job_list_rl.json',
]);
$null = [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']];
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir, array_merge(getenv(), ['PHP_CLI_SERVER_WORKERS' => '2']));
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

$logLines = function (string $name) use ($sideDir): array {
    $log = $sideDir . '/' . $name;
    return file_exists($log) ? array_values(array_filter(explode("\n", (string)file_get_contents($log)))) : [];
};
$allJobs = fn(): array => (json_decode((string)file_get_contents($jobsFile), true) ?: [])['items'] ?? [];
$findJob = function (callable $pred) use ($allJobs): ?array {
    foreach ($allJobs() as $j) if ($pred($j)) return $j;
    return null;
};
$submits = fn(): int => count($logLines('submit.log'));
$lookupsOf = fn(Transaction $tx): int => count(array_filter($logLines('tx.log'), fn($l) => $l === hashOf($tx)));
$detail = fn(string $id) => request('GET', BASE_URL . '/' . $id, ['x-job-token: tok-' . $id]);
$create = fn(KeyPair $owner, Transaction $tx) => request('POST', BASE_URL, [], ['network' => 'testnet', 'accountId' => $owner->getAccountId(), 'txXdr' => $tx->toEnvelopeXdrBase64()]);
$merge = fn(string $id, string $xdr) => request('POST', BASE_URL . "/{$id}/merge-signed-xdr", ['x-job-token: tok-' . $id], ['signedXdr' => $xdr]);

// Frischer Stand eines Rohwerts: vier Konten (Anlegen, Merge, Merge ohne neue Signatur, Lesen), drei gespeicherte Jobs.
// $accountOverride ersetzt die Kontodaten aller vier Konten (Kontrolle mit 503).
$setup = function (array $value, int $maxTime, ?array $accountOverride = null) use ($fixture, $now, $jobsFile, $cacheFile, $sideDir): array {
    $owners = ['create' => KeyPair::random(), 'merge' => KeyPair::random(), 'mergeNoNew' => KeyPair::random(), 'read' => KeyPair::random()];
    $seq = (string)$fixture['txSequence'];
    $txs = [
        'create' => buildTx($owners['create'], $maxTime, true, $seq),
        'merge' => buildTx($owners['merge'], $maxTime, false, $seq),
        'mergeNoNew' => buildTx($owners['mergeNoNew'], $maxTime, true, $seq),
        'read' => buildTx($owners['read'], $maxTime, false, $seq),
    ];
    $jobs = [
        'merge' => storedJob('merge', $owners['merge'], $txs['merge'], $maxTime, $now),
        'mergeNoNew' => storedJob('merge-no-new', $owners['mergeNoNew'], $txs['mergeNoNew'], $maxTime, $now),
        'read' => storedJob('read', $owners['read'], $txs['read'], $maxTime, $now),
    ];
    file_put_contents($jobsFile, json_encode(['items' => array_values($jobs)]));
    @unlink($cacheFile);
    foreach (['tx.log', 'submit.log', 'challenges.json', 'challenge_rl.json', 'job_rl.json', 'job_list_rl.json'] as $f) @unlink($sideDir . '/' . $f);
    $accounts = [];
    foreach ($owners as $o) $accounts[$o->getAccountId()] = $accountOverride ?? accountRecord($o, $value);
    file_put_contents($sideDir . '/accounts.json', json_encode($accounts));
    return ['owners' => $owners, 'txs' => $txs, 'jobs' => $jobs];
};
$signedBy = function (Transaction $tx, KeyPair $kp): string {
    $t = Transaction::fromEnvelopeBase64XdrString($tx->toEnvelopeXdrBase64());
    $t->sign($kp, Network::testnet());
    return $t->toEnvelopeXdrBase64();
};

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));
    check('sanity: Fixture mit zehn Rohwerten, Klassen unknown 8, consumed 1, free 1 (SGH-5: Zahl 101 unbekannt)',
        count($fixture['values']) === 10
        && count(array_filter($fixture['values'], fn($v) => $v['class'] === 'unknown')) === 8
        && count(array_filter($fixture['values'], fn($v) => $v['class'] === 'consumed')) === 1);
    // Der Stub liefert den Rohwert unveraendert (Typ bleibt: null, Zahl, Text; Feld fehlt bleibt weg).
    $probeOwner = KeyPair::random();
    foreach ([['missing' => true], ['raw' => null], ['raw' => 101], ['raw' => '0x64']] as $probe) {
        file_put_contents($sideDir . '/accounts.json', json_encode([$probeOwner->getAccountId() => accountRecord($probeOwner, $probe)]));
        $raw = json_decode((string)file_get_contents('http://127.0.0.1:' . STUB_PORT . '/accounts/' . $probeOwner->getAccountId()), true);
        check('sanity: Stub liefert sequence roh (' . json_encode($probe) . ')', !empty($probe['missing'])
            ? !array_key_exists('sequence', $raw) : (array_key_exists('sequence', $raw) && $raw['sequence'] === $probe['raw']));
    }

    foreach ($fixture['values'] as $value) {
        $e = $fixture['expectedByClass'][$value['class']];
        $n = "SGG-1/2 Konto-Sequence {$value['name']} ({$value['class']})";
        $s = $setup($value, $now + 3600);

        // Anlegen
        $before = $submits();
        $created = $create($s['owners']['create'], $s['txs']['create']);
        check("{$n}: Anlegen HTTP {$e['create']['status']}", $created['status'] === $e['create']['status']);
        if (isset($e['create']['error'])) check("{$n}: Anlegen Fehlercode {$e['create']['error']}", ($created['body']['error'] ?? null) === $e['create']['error']);
        if (isset($e['create']['jobStatus'])) check("{$n}: Anlegen Status in der Antwort {$e['create']['jobStatus']}", ($created['body']['status'] ?? null) === $e['create']['jobStatus']);
        check("{$n}: Anlegen Sendeversuche {$e['create']['submits']}", $submits() - $before === $e['create']['submits']);
        $createdJob = $findJob(fn($j) => ($j['accountId'] ?? '') === $s['owners']['create']->getAccountId());
        check("{$n}: Anlegen Datei " . json_encode($e['create']['stored']), $e['create']['stored'] === null
            ? $createdJob === null : ($createdJob['status'] ?? null) === $e['create']['stored']);

        // Merge mit neuer Signatur und ohne neue Signatur (dasselbe schon signierte XDR)
        foreach ([
            ['merge', 'merge', $signedBy($s['txs']['merge'], $s['owners']['merge'])],
            ['mergeNoNew', 'merge-no-new', $s['txs']['mergeNoNew']->toEnvelopeXdrBase64()],
        ] as [$key, $id, $signedXdr]) {
            $exp = $e[$key];
            $before = $submits();
            $res = $merge($id, $signedXdr);
            check("{$n}: {$key} HTTP {$exp['status']}", $res['status'] === $exp['status']);
            if (isset($exp['error'])) check("{$n}: {$key} Fehlercode {$exp['error']}", ($res['body']['error'] ?? null) === $exp['error']);
            if (isset($exp['jobStatus'])) check("{$n}: {$key} Status in der Antwort {$exp['jobStatus']}", ($res['body']['status'] ?? null) === $exp['jobStatus']);
            check("{$n}: {$key} Sendeversuche {$exp['submits']}", $submits() - $before === $exp['submits']);
            $st = $findJob(fn($j) => ($j['id'] ?? '') === $id) ?? [];
            check("{$n}: {$key} Status in der Datei {$exp['stored']}", ($st['status'] ?? null) === $exp['stored']);
            if (!empty($exp['xdrUnchanged'])) {
                check("{$n}: {$key} Signaturen unveraendert (txXdrCurrent)", ($st['txXdrCurrent'] ?? null) === $s['jobs'][$key]['txXdrCurrent']);
            }
            if ($value['class'] === 'unknown') {
                // Review SGG-1: Abbruch im Lock speichert auch Signer, Schwellen und gesammelte Signer nicht neu.
                check("{$n}: {$key} gespeicherter Job unveraendert", $st === $s['jobs'][$key]);
            }
        }

        // Lesen und Loeschen durch die echten Lesewege
        $read = $detail('read');
        check("{$n}: Lesen 200 und Status {$e['read']['status']}", $read['status'] === 200 && ($read['body']['status'] ?? null) === $e['read']['status']);
        check("{$n}: Lesen id read", ($read['body']['id'] ?? null) === 'read');
        check("{$n}: Lesen Marker ledgerCheckedAt in der Antwort", !empty($read['body']['ledgerCheckedAt']) === $e['read']['ledgerChecked']);
        check("{$n}: Lesen ledgerCheckPending", (($read['body']['ledgerCheckPending'] ?? null) === true) === $e['read']['ledgerCheckPending']);
        check("{$n}: Lesen Abrufe der Transaktion ({$e['read']['lookups']})", $lookupsOf($s['txs']['read']) === $e['read']['lookups']);
        $storedRead = $findJob(fn($j) => ($j['id'] ?? '') === 'read') ?? [];
        check("{$n}: Lesen Marker in der Datei", !empty($storedRead['ledgerCheckedAt']) === $e['read']['ledgerChecked']);
        $del = withChallenge('read', $s['owners']['read'], 'delete');
        check("{$n}: Loeschen HTTP {$e['delete']['status']}", $del['status'] === $e['delete']['status']);
        if (isset($e['delete']['error'])) check("{$n}: Loeschen Fehlercode {$e['delete']['error']}", ($del['body']['error'] ?? null) === $e['delete']['error']);
        check("{$n}: Loeschen Job bleibt", $findJob(fn($j) => ($j['id'] ?? '') === 'read') !== null);

        // Danach gueltige verbrauchte Sequence: der Leseweg prueft jetzt genau einmal per Hash. Node startet den Server
        // neu; in PHP haelt nur der Signer-Cache (signers_cache_v2.json, 30 s) die alten Kontodaten, also wird die
        // Cache-Datei geloescht und damit ein frischer Kontoabruf erzwungen.
        if ($value['class'] === 'unknown') {
            $accs = json_decode((string)file_get_contents($sideDir . '/accounts.json'), true);
            $accs[$s['owners']['read']->getAccountId()]['sequence'] = (string)$fixture['txSequence'];
            file_put_contents($sideDir . '/accounts.json', json_encode($accs));
            @unlink($cacheFile);
            $again = $detail('read');
            // Review SGH-7: Status 200 und Identitaet getrennt, wie Node.
            check("{$n}: erneut lesen 200", $again['status'] === 200);
            check("{$n}: erneut lesen id read", ($again['body']['id'] ?? null) === 'read');
            check("{$n}: erneut lesen Status {$fixture['afterConsumed']['status']}", ($again['body']['status'] ?? null) === $fixture['afterConsumed']['status']);
            check("{$n}: erneut lesen genau ein Hashabruf", $lookupsOf($s['txs']['read']) === $fixture['afterConsumed']['lookups']);
        }
        check("{$n}: Sendeversuche gesamt", $submits() === $e['create']['submits'] + $e['merge']['submits'] + $e['mergeNoNew']['submits']);
        if ($value['class'] === 'free') {
            // Gesendet wurde genau die Transaktion des jeweiligen Jobs (echter Hash, F-3-Ergebnis in der Datei).
            check("{$n}: gesendete Hashes", $logLines('submit.log') === [hashOf($s['txs']['create']), $s['jobs']['merge']['txHash'], $s['jobs']['mergeNoNew']['txHash']]);
        }
    }

    // SGG-1: unbekannte Sequence und Zeitgrenze sicher vorbei: expired entscheidet wie bisher (409).
    $x = $fixture['expiredUnknown'];
    $n = 'SGG-1 unbekannte Sequence, Zeitgrenze sicher vorbei';
    $s = $setup(['missing' => true], $now - (int)$x['maxTimeAgoSeconds']);
    $created = $create($s['owners']['create'], $s['txs']['create']);
    check("{$n}: Anlegen {$x['create']['status']} {$x['create']['error']} {$x['create']['jobStatus']}", $created['status'] === $x['create']['status']
        && ($created['body']['error'] ?? null) === $x['create']['error'] && ($created['body']['status'] ?? null) === $x['create']['jobStatus']);
    check("{$n}: Anlegen kein Job", $findJob(fn($j) => ($j['accountId'] ?? '') === $s['owners']['create']->getAccountId()) === null);
    $merged = $merge('merge', $signedBy($s['txs']['merge'], $s['owners']['merge']));
    check("{$n}: Merge {$x['merge']['status']} {$x['merge']['error']}", $merged['status'] === $x['merge']['status'] && ($merged['body']['error'] ?? null) === $x['merge']['error']);
    $st = $findJob(fn($j) => ($j['id'] ?? '') === 'merge') ?? [];
    check("{$n}: Merge gespeichert {$x['merge']['stored']}, Signaturen unveraendert", ($st['status'] ?? null) === $x['merge']['stored']
        && ($st['txXdrCurrent'] ?? null) === $s['jobs']['merge']['txXdrCurrent']);
    check("{$n}: nie gesendet", $submits() === $x['submits']);

    // Kontrolle F-8/F-9 (darf durch SGG-1 nicht brechen): GET /accounts mit 503.
    $n = 'F-8/F-9 Kontoabruf 503';
    $s = $setup([], $now + 3600, ['httpStatus' => 503]);
    $created = $create($s['owners']['create'], $s['txs']['create']);
    check("{$n}: Anlegen 503 horizon_unavailable", $created['status'] === 503 && ($created['body']['error'] ?? null) === 'horizon_unavailable');
    check("{$n}: Anlegen kein Job", $findJob(fn($j) => ($j['accountId'] ?? '') === $s['owners']['create']->getAccountId()) === null);
    foreach ([['merge', 'merge', $signedBy($s['txs']['merge'], $s['owners']['merge'])], ['mergeNoNew', 'merge-no-new', $s['txs']['mergeNoNew']->toEnvelopeXdrBase64()]] as [$key, $id, $xdr]) {
        $res = $merge($id, $xdr);
        check("{$n}: {$key} 502 signers_unavailable", $res['status'] === 502 && ($res['body']['error'] ?? null) === 'signers_unavailable');
        check("{$n}: {$key} gespeicherter Job unveraendert", ($findJob(fn($j) => ($j['id'] ?? '') === $id)) === $s['jobs'][$key]);
    }
    check("{$n}: nie gesendet", $submits() === 0);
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
