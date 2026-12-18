<?php
// Review SGF-15 (PHP): Wirkung des ersten Lesens je Route. Jeder Fall startet aus einem frischen, zeitlich stimmigen
// Stand (Jobdatei nur mit diesem Job neu geschrieben; der PHP-Waechter expireStalePendingJobs laeuft bei jedem
// Schreiben ueber alle Jobs, deshalb ein Job je Datei; dazu Signer-Cache, Logs, Rate-Limits und Challenges geleert),
// einmal mit dem Detail zuerst und einmal mit der Liste zuerst. Antwort und Datei werden direkt nach dem ersten GET
// geprueft: Marker ledgerCheckedAt, gespeicherter Status, ledgerCheckPending, Anzahl GET /transactions/{hash},
// liveCheckIncomplete der Liste, nie ein Submit. Dazu Wettlaeufe waehrend des Ledger-Abrufs (Statuswechsel per Merge,
// Loeschen per Route mit Challenge): die alte Klaerung ueberschreibt nichts. Review SGG-16: keine feste Wartezeit; der
// Stub haelt GET / an (releaseFile im root.json), der Test wartet auf den Eintritt im root.log, fuehrt Merge bzw.
// Loeschen aus, prueft das Detail noch offen und gibt erst dann frei. PHP-Server mit zwei Workern, Stub mit vier
// (PHP_CLI_SERVER_WORKERS), damit Merge bzw. Loeschen echt parallel zum angehaltenen Root-Abruf laufen und der Stub
// waehrend des Haltens die Kontodaten liefert.
// Faelle aus test/assets/external-submit.json (firstReadCases, firstReadRaceCases, Erklaerung _firstReadComment).
// Horizon ist ein lokaler Stub (GET /accounts/{id} mit Rohwert der sequence oder ohne das Feld, GET / mit Ledger-Zeit,
// unlesbarem Wert, 503, delayMs und releaseFile, GET /transactions/{hash} 404 und gezaehlt, POST /transactions nur gezaehlt), die
// URL steht nur in der Testkopie von api/stellarNetworks.php. Pendant: test/multisigFirstRead.test.js.
//
// Run with: php test/multisigFirstRead.test.php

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

const TEST_PORT = 3970;
const STUB_PORT = 3971;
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

$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/external-submit.json'), true);
// Zeiten wie im Node-Test: Horizon knapp (5 s) hinter der Serveruhr; maxTime laut Serveruhr also mehr als 60 s vorbei,
// die Ledger-Zeit (R-1) entscheidet.
$now = time();
$ledgerAt = $now - 5;
$iso = fn(int $unix): string => gmdate('Y-m-d\TH:i:s\Z', $unix);
function sig(KeyPair $kp): array { return ['publicKey' => $kp->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key']; }

// Stand eines Falls: Konto, Transaktion, Job, Horizon-Daten (wie setup() im Node-Test).
$setup = function (array $c, string $id) use ($ledgerAt, $iso): array {
    $owner = KeyPair::random();
    $cosigner = KeyPair::random();
    $foreign = KeyPair::random();
    $maxTime = $ledgerAt - (int)$c['maxTimeBeforeLedger'];
    $op = new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1');
    if (!empty($c['foreignSource'])) $op->setSourceAccount($foreign->getAccountId());
    $tx = (new TransactionBuilder(new Account($owner->getAccountId(), new BigInteger(100))))
        ->addOperation($op->build())
        ->setMaxOperationFee(1000)
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp($maxTime)))
        ->build();
    $tx->sign($owner, Network::testnet());
    $xdr = $tx->toEnvelopeXdrBase64();
    $required = $c['threshold'] === 'below' ? 2 : 1;
    $job = [
        'id' => $id, 'accessToken' => 'tok-' . $id, 'network' => 'testnet', 'accountId' => $owner->getAccountId(),
        'txHash' => bin2hex($tx->hash(Network::testnet())), 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'status' => $c['storedStatus'], 'createdAt' => $iso($maxTime - 3600), 'maxTimeUnix' => $maxTime,
        'signers' => [sig($owner), sig($cosigner)],
        'thresholds' => ['low' => $required, 'med' => $required, 'high' => $required],
        'requiredWeight' => $required, 'collectedSigners' => [['publicKey' => $owner->getAccountId(), 'weight' => 1]], 'collectedWeight' => 1,
    ];
    if (!empty($c['foreignSource'])) $job['foreignOpSources'] = [$foreign->getAccountId()];
    // Kontodaten fuer den Stub; ohne Feld sequence, wenn die Fixture null nennt (SGF-1: unbekannt).
    $account = [
        'signers' => [['key' => $owner->getAccountId(), 'weight' => 1], ['key' => $cosigner->getAccountId(), 'weight' => 1]],
        'thresholds' => ['low_threshold' => $required, 'med_threshold' => $required, 'high_threshold' => $required],
    ];
    if ($c['accountSequence'] !== null) $account['sequence'] = $c['accountSequence'];
    $ledger = $c['ledger'] ?? 'ok';
    $root = $ledger === 'error' ? ['status' => 503]
        : ['history_latest_ledger_closed_at' => $ledger === 'unreadable' ? 'kein Datum' : $iso($ledgerAt)];
    if (!empty($c['delayMs'])) $root['delayMs'] = (int)$c['delayMs'];
    return ['owner' => $owner, 'xdr' => $xdr, 'job' => $job, 'account' => $account, 'root' => $root];
};

$apiDir = sys_get_temp_dir() . '/skm-firstread-' . bin2hex(random_bytes(4));
$sideDir = sys_get_temp_dir() . '/skm-firstread-side-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
mkdir($sideDir, 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');
$networks = (string)file_get_contents($apiDir . '/stellarNetworks.php');
$patched = str_replace("'https://horizon-testnet.stellar.org'", "'http://127.0.0.1:" . STUB_PORT . "'", $networks);
check('sanity: Horizon-URL in der Testkopie ersetzt', $patched !== $networks);
file_put_contents($apiDir . '/stellarNetworks.php', $patched);

file_put_contents($sideDir . '/stub.php', <<<'PHP'
<?php
$side = __DIR__;
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && $path === '/transactions') {
    file_put_contents($side . '/submit.log', "submit\n", FILE_APPEND);
    echo json_encode(['hash' => str_repeat('c', 64), 'ledger' => 1]);
    return;
}
if (preg_match('#^/transactions/([0-9a-f]{64})$#', (string)$path, $m)) {
    // Alle Faelle: Transaktion unbekannt (404), jede Abfrage eine Zeile.
    file_put_contents($side . '/tx.log', $m[1] . "\n", FILE_APPEND);
    http_response_code(404);
    echo json_encode(['type' => 'https://stellar.org/horizon-errors/not_found', 'title' => 'Resource Missing', 'status' => 404]);
    return;
}
$accounts = json_decode((string)file_get_contents($side . '/accounts.json'), true);
if (preg_match('#^/accounts/(G[A-Z2-7]{55})$#', (string)$path, $m) && array_key_exists($m[1], $accounts)) {
    $a = $accounts[$m[1]];
    $out = ['id' => $m[1], 'account_id' => $m[1]];
    // Rohwert unveraendert; fehlt der Schluessel, fehlt auch das Feld in der Antwort.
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
    // Root-Datensatz, bei jedem Abruf neu gelesen: delayMs verzoegert, status liefert einen HTTP-Fehler. Review SGG-16:
    // releaseFile haelt die Antwort an, bis die Datei existiert (Eintritt steht davor im root.log); hoechstens 15 s,
    // dann HTTP 500 und eine Zeile in root_timeout.log.
    file_put_contents($side . '/root.log', "root\n", FILE_APPEND);
    $spec = json_decode((string)file_get_contents($side . '/root.json'), true);
    if (!empty($spec['delayMs'])) usleep((int)$spec['delayMs'] * 1000);
    if (!empty($spec['releaseFile'])) {
        $until = microtime(true) + 15;
        while (true) {
            clearstatcache(true, $spec['releaseFile']);
            if (file_exists($spec['releaseFile'])) break;
            if (microtime(true) > $until) {
                file_put_contents($side . '/root_timeout.log', "timeout\n", FILE_APPEND);
                http_response_code(500);
                echo '{}';
                return;
            }
            usleep(20000);
        }
    }
    unset($spec['delayMs'], $spec['releaseFile']);
    if (isset($spec['status'])) { http_response_code((int)$spec['status']); echo '{}'; return; }
    echo json_encode($spec);
    return;
}
http_response_code(404);
echo '{}';
PHP);
file_put_contents($sideDir . '/accounts.json', '{}');
file_put_contents($sideDir . '/root.json', '{}');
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
// Vier Worker: einer haelt GET / an, die anderen bedienen Kontodaten fuer Merge bzw. Loeschen (SGG-16).
$stub = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . STUB_PORT, $sideDir . '/stub.php'], $null, $p1, $sideDir, array_merge(getenv(), ['PHP_CLI_SERVER_WORKERS' => '4']));
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . TEST_PORT, $apiDir . '/multisig.php'], $null, $p2, $apiDir, $env);

// Frischer Stand fuer einen Fall: nur dieser Job, Kontodaten und Root des Stubs, alles andere leer.
$fresh = function (array $state) use ($jobsFile, $cacheFile, $sideDir): void {
    file_put_contents($jobsFile, json_encode(['items' => [$state['job']]]));
    @unlink($cacheFile);
    foreach (['tx.log', 'submit.log', 'root.log', 'root_timeout.log', 'challenges.json', 'challenge_rl.json', 'job_rl.json', 'job_list_rl.json'] as $f) @unlink($sideDir . '/' . $f);
    file_put_contents($sideDir . '/accounts.json', json_encode([$state['owner']->getAccountId() => $state['account']]));
    file_put_contents($sideDir . '/root.json', json_encode($state['root']));
};
$logLines = function (string $name) use ($sideDir): array {
    $log = $sideDir . '/' . $name;
    return file_exists($log) ? array_values(array_filter(explode("\n", (string)file_get_contents($log)))) : [];
};
$stored = function (string $id) use ($jobsFile): ?array {
    $data = json_decode((string)file_get_contents($jobsFile), true) ?: [];
    foreach ($data['items'] ?? [] as $j) if (($j['id'] ?? '') === $id) return $j;
    return null;
};
$detail = fn(string $id) => request('GET', BASE_URL . '/' . $id, ['x-job-token: tok-' . $id]);
$list = function (KeyPair $owner, string $id): array {
    $r = request('GET', BASE_URL . '?network=testnet&accountId=' . $owner->getAccountId());
    $row = null;
    if (array_is_list($r['body'])) foreach ($r['body'] as $j) if (($j['id'] ?? '') === $id) $row = $j;
    return ['status' => $r['status'], 'body' => $row];
};

try {
    check('sanity: Horizon-Stub und PHP-Server laufen', waitFor(STUB_PORT) && waitFor(TEST_PORT));
    check('sanity: Fixture hat 9 firstReadCases und 2 firstReadRaceCases',
        count($fixture['firstReadCases'] ?? []) === 9 && count($fixture['firstReadRaceCases'] ?? []) === 2);

    foreach ($fixture['firstReadCases'] as $i => $c) {
        foreach (['detail', 'list'] as $first) {
            $id = "first-{$i}-{$first}";
            $n = "SGF-15 ({$first} zuerst): {$c['name']}";
            $e = $c['expected'];
            $state = $setup($c, $id);
            $fresh($state);
            check("{$n}: gespeichert vorher {$c['storedStatus']}, ohne Marker",
                ($stored($id)['status'] ?? '') === $c['storedStatus'] && !array_key_exists('ledgerCheckedAt', $stored($id) ?? []));
            $res = $first === 'detail' ? $detail($id) : $list($state['owner'], $id);
            $row = is_array($res['body']) ? $res['body'] : [];
            check("{$n}: 200 und Job in der Antwort", $res['status'] === 200 && ($row['id'] ?? '') === $id);
            // Antwort
            check("{$n}: Status in der Antwort {$e['status']}", ($row['status'] ?? null) === $e['status']);
            check("{$n}: ledgerCheckedAt in der Antwort", !empty($row['ledgerCheckedAt']) === $e['ledgerChecked']);
            check("{$n}: ledgerCheckPending in der Antwort", ($row['ledgerCheckPending'] ?? null) === $e['ledgerCheckPending']);
            if ($first === 'list') {
                check("{$n}: liveCheckIncomplete der Liste", (($row['liveCheckIncomplete'] ?? null) === true) === $e['liveCheckIncompleteList']);
            }
            // Datei direkt nach dem ersten GET
            $s = $stored($id) ?? [];
            check("{$n}: Status in der Datei {$e['stored']}", ($s['status'] ?? null) === $e['stored']);
            check("{$n}: ledgerCheckedAt in der Datei", !empty($s['ledgerCheckedAt']) === $e['ledgerChecked']);
            check("{$n}: ledgerCheckPending und liveCheckIncomplete nie gespeichert",
                !array_key_exists('ledgerCheckPending', $s) && !array_key_exists('liveCheckIncomplete', $s));
            $lookups = count(array_filter($logLines('tx.log'), fn($l) => $l === $state['job']['txHash']));
            check("{$n}: Abfragen der Transaktion ({$e['lookups']})", $lookups === $e['lookups']);
            check("{$n}: nie gesendet", count($logLines('submit.log')) === 0);
        }
    }

    foreach ($fixture['firstReadRaceCases'] as $i => $c) {
        $id = "race-{$i}";
        $n = "SGF-15 Wettlauf: {$c['name']}";
        $e = $c['expected'];
        $state = $setup($c + ['ledger' => 'ok', 'horizon' => ['notFound' => true]], $id);
        $fresh($state);
        // Review SGG-16: statt delayMs haelt der Stub GET / bis zur Freigabe an.
        $root = $state['root'];
        unset($root['delayMs']);
        $release = $sideDir . "/release-{$i}";
        @unlink($release);
        file_put_contents($sideDir . '/root.json', json_encode($root + ['releaseFile' => $release]));
        check("{$n}: gespeichert vorher {$c['storedStatus']}", ($stored($id)['status'] ?? '') === $c['storedStatus']);
        $mh = curl_multi_init();
        $ch = curl_init(BASE_URL . '/' . $id);
        try {
            // Detail im Hintergrund; warten, bis sein Ledger-Abruf (GET /) im Stub angekommen ist.
            curl_setopt($ch, CURLOPT_HTTPHEADER, ['x-job-token: tok-' . $id]);
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
            curl_setopt($ch, CURLOPT_TIMEOUT, 30);
            curl_multi_add_handle($mh, $ch);
            $until = microtime(true) + 10;
            do {
                curl_multi_exec($mh, $running);
                curl_multi_select($mh, 0.02);
            } while (count($logLines('root.log')) < 1 && microtime(true) < $until);
            check("{$n}: Ledger-Abruf des Details beginnt (root.log eine Zeile)", count($logLines('root.log')) === 1);
            $during = $c['during'] === 'merge'
                ? request('POST', BASE_URL . "/{$id}/merge-signed-xdr", ['x-job-token: tok-' . $id], ['signedXdr' => $state['xdr']])
                : withChallenge($id, $state['owner'], 'delete');
            curl_multi_exec($mh, $running);
            check("{$n}: Merge bzw. Loeschen waehrend des einen laufenden Ledger-Abrufs", count($logLines('root.log')) === 1);
            check("{$n}: Detail wartet noch auf den Ledger-Abruf", $running > 0 && curl_multi_info_read($mh) === false);
            check("{$n}: Antwort waehrenddessen {$e['duringStatus']}", $during['status'] === $e['duringStatus']);
            // Review SGH-10: auch den Inhalt der Antwort der parallelen Aktion pruefen (Teilmenge duringBody), wie Node.
            foreach ($e['duringBody'] as $k => $v) {
                check("{$n}: Antwort waehrenddessen {$k} " . json_encode($v), array_key_exists($k, $during['body']) && $during['body'][$k] === $v);
            }
            // Freigabe erst jetzt; danach das Detail zu Ende laufen lassen.
            file_put_contents($release, '1');
            do { curl_multi_exec($mh, $running); curl_multi_select($mh, 0.05); } while ($running > 0);
            $resStatus = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $res = json_decode((string)curl_multi_getcontent($ch), true);
            $res = is_array($res) ? $res : [];
        } finally {
            file_put_contents($release, '1');
            curl_multi_remove_handle($mh, $ch);
            curl_multi_close($mh);
        }
        check("{$n}: Stub nicht ins 15-s-Limit gelaufen", count($logLines('root_timeout.log')) === 0);
        check("{$n}: Detail 200", $resStatus === 200);
        check("{$n}: Detail id {$id}", ($res['id'] ?? null) === $id);
        check("{$n}: Detail Status der Antwort {$e['responseStatus']}", ($res['status'] ?? null) === $e['responseStatus']);
        check("{$n}: Antwort ohne Beleg der alten Klaerung", !empty($res['ledgerCheckedAt']) === $e['responseLedgerChecked']);
        $s = $stored($id);
        if ($e['storedAfter'] === null) {
            check("{$n}: geloescht bleibt geloescht", $s === null);
            check("{$n}: folgender GET 404", $detail($id)['status'] === 404);
        } else {
            check("{$n}: Stand des Merge bleibt ({$e['storedAfter']})", ($s['status'] ?? null) === $e['storedAfter']);
            check("{$n}: kein Marker der alten Klaerung", !empty($s['ledgerCheckedAt']) === $e['ledgerCheckedAfter']);
            // Naechstes Lesen klaert den neuen Stand.
            file_put_contents($sideDir . '/root.json', json_encode($root));
            $next = $detail($id);
            $ns = $stored($id) ?? [];
            check("{$n}: folgender GET 200 mit id", $next['status'] === 200 && ($next['body']['id'] ?? null) === $id);
            check("{$n}: folgender GET Status {$e['nextStored']}", ($next['body']['status'] ?? null) === $e['nextStored']);
            check("{$n}: naechstes Lesen speichert {$e['nextStored']}", ($ns['status'] ?? null) === $e['nextStored']);
            check("{$n}: naechstes Lesen setzt den Marker", !empty($ns['ledgerCheckedAt']) === $e['nextLedgerChecked']
                && !empty($next['body']['ledgerCheckedAt']) === $e['nextLedgerChecked']);
        }
        check("{$n}: nie gesendet", count($logLines('submit.log')) === 0);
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
