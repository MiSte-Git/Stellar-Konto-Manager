<?php
// SFR-11 (PHP): Ein gemeinsames Zeitbudget je Listenanfrage begrenzt alle Horizon-Abrufe (Signer, Klaerung,
// Ledger-Zeit). Jeder Abruf startet nur bei freiem Budget und endet spaetestens mit ihm. Ist es erschoepft, gilt fuer
// offene Jobs der gespeicherte Stand, Klaerungen entfallen; betroffene Jobs tragen liveCheckIncomplete, die Antwort
// den Header X-Skm-List-Partial. Gespeichert wird dabei nichts. Testkopie von api/ mit Budget aus der Fixture statt
// 40 s und Horizon als lokalem Stub, der erst nach slowSeconds antwortet; schnelle Konten aus vorbelegtem
// signers_cache_v2.json. Faelle: test/assets/job-list-budget.json. Pendant: test/jobListBudget.test.js.
// SFX-12: Guzzle folgt keiner Weiterleitung mehr (vorher mit neuer Frist, die Liste ueberschritt das Budget); eine
// Antwort nach Budgetende wird verworfen (allowsResult). Nur PHP, Node prueft das in test/horizonTransport.test.js.
// SFX-13: Szenario mit maxTimeAfterStart, Ablauf waehrend des Abrufs wird vor Statusfilter und Ausgabe nachgezogen.
// SFY-13: Konto-404 vor und nach Fristende (Stub plus Uhrversatz der Testkopie): nach Fristende nicht live geprueft,
// Partial-Header, in beiden Faellen kein Cache-Eintrag. Belegt das unveraenderte PHP-Verhalten.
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
    global $passed, $failed, $failedNames;
    if ($condition) { $passed++; echo "\xE2\x9C\x94 {$description}\n"; }
    else { $failed++; $failedNames[] = $description; echo "\xE2\x9C\x98 {$description}\n"; }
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
$t = 0.0;
$late = new SkmHorizonBudget(3.0, function () use (&$t): float { return $t; });
$t = 3.0;
$atEnd = $late->allowsResult();
$t = 3.001;
check('SFX-12 Budget: allowsResult bis zum Ende, danach keine Uebernahme', $atEnd === true && $late->allowsResult() === false);
check('Budget: 40 s ohne max_execution_time, sonst 10 s darunter',
    skm_list_budget_seconds('0') === 40.0 && skm_list_budget_seconds('30') === 20.0 && skm_list_budget_seconds('120') === 40.0);

// SFX-12: Verdrahtung in api/multisig.php (die Pruefung auf verspaetete Antworten ist von aussen nicht ausloesbar,
// weil Guzzle und cURL vorher abbrechen).
$src = (string)file_get_contents(__DIR__ . '/../api/multisig.php');
check('SFX-12 Quelle: Guzzle ohne Weiterleitungen', str_contains($src, "'timeout' => \$timeout,\n        'allow_redirects' => false,"));
check('SFX-12 Quelle: verspaetete Kontoantwort nicht im Cache', (bool)preg_match('/\$meta = fetchAccountSigners\(\$accountId, \$net, \$timeout\);\n[^\n]*\n\s+if \(!\$budget->allowsResult\(\)\) \{/', $src));
check('SFX-12 Quelle: verspaetete Transaktion gilt als Fehler', str_contains($src, "if (\$timeBudget !== null && !\$timeBudget->allowsResult()) \$lookup = ['kind' => 'error'];"));
check('SFX-12 Quelle: verspaetete Ledger-Zeit gilt als Fehler', str_contains($src, 'if ($timeBudget !== null && !$timeBudget->allowsResult()) $ledgerClosedAtByNet[$net] = null;'));

// --- Szenarien aus der Fixture ---
$fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/job-list-budget.json'), true);
$now = time();
$sig = fn(KeyPair $kp): array => ['publicKey' => $kp->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key'];
$items = [];
$cache = [];
$buildJob = function (array $s, array $j, int $maxTime) use ($sig): array {
    $kp = $s['keys'][$j['account']];
    $tx = (new TransactionBuilder(new Account($kp->getAccountId(), new BigInteger(100))))
        ->addOperation((new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '1'))->build())
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp(0), (new DateTime())->setTimestamp($maxTime)))
        ->build();
    $xdr = $tx->toEnvelopeXdrBase64();
    $hash = bin2hex($tx->hash(Network::testnet()));
    return [
        'id' => $j['id'], 'accessToken' => 'tok-' . $j['id'], 'network' => 'testnet', 'accountId' => $kp->getAccountId(),
        'status' => $j['status'], 'txHash' => $hash, 'txXdrOriginal' => $xdr, 'txXdrCurrent' => $xdr,
        'createdAt' => gmdate('c'), 'maxTimeUnix' => $maxTime,
        'signers' => [$sig($kp), $sig($s['signer'])],
        'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1], 'requiredWeight' => 1, 'collectedSigners' => [], 'collectedWeight' => 0,
    ] + (str_starts_with($j['status'], 'submit') ? ['submittedAt' => gmdate('c')] : [])
      + (isset($j['ledgerCheckedAt']) ? ['ledgerCheckedAt' => $j['ledgerCheckedAt']] : []);
};
$scenarios = [];
foreach ($fixture['scenarios'] as $s) {
    $s['signer'] = KeyPair::random();
    $s['keys'] = [];
    foreach ($s['accounts'] as $name => $kind) {
        $kp = KeyPair::random();
        $s['keys'][$name] = $kp;
        if (!in_array($kind, ['fast', 'fastConsumed'], true)) continue;
        $cache['testnet:' . $kp->getAccountId()] = [
            'data' => ['ok' => true, 'signers' => [$sig($kp)], 'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1],
                'sequence' => $kind === 'fastConsumed' ? '101' : '100'],
            'fetchedAt' => time() + 3600,
        ];
    }
    foreach ($s['jobs'] as $j) $items[] = $buildJob($s, $j, $now + 3600);
    $scenarios[] = $s;
}

// SFX-12 (nur PHP): Konto, dessen Abfrage nach REDIRECT_DELAY s auf einen zweiten Pfad umgeleitet wird, der nach
// weiteren REDIRECT_DELAY s antwortet. Vorher folgte Guzzle mit neuer Frist (Liste etwa 3,45 s bei 3 s Budget).
const REDIRECT_DELAY = 1.7;
$redirectSigner = KeyPair::random();
$redirectAccount = KeyPair::random();
$redirectScenario = ['signer' => $redirectSigner, 'keys' => ['r' => $redirectAccount]];
$items[] = $buildJob($redirectScenario, ['id' => 'redir-a', 'account' => 'r', 'status' => 'pending_signatures'], $now + 3600);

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
// SFY-13: Uhr der Testkopie geht eine Stunde vor, solange die Markerdatei existiert. Der Stub legt sie beim Konto
// lateNotFound an und antwortet 404: Das Ergebnis kommt so nach Fristende an (ein echter spaeter 404 ist nicht
// steuerbar, Guzzle bricht vorher ab).
$skewFile = $sideDir . '/clock_skew';
$skewedBudget = str_replace('fn(): float => hrtime(true) / 1e9;', 'fn(): float => hrtime(true) / 1e9 + (is_file(' . var_export($skewFile, true) . ') ? 3600.0 : 0.0);', $patchedBudget);
check('sanity: Uhr der Testkopie mit Versatz', $skewedBudget !== $patchedBudget);
file_put_contents($apiDir . '/horizonBudget.php', $skewedBudget);

// Stub: Konten (nur langsame, die schnellen stehen im Cache) und Transaktionen (tx slow) antworten erst nach
// slowSeconds (dann 404), GET / sofort. Das Weiterleitungskonto (redirect_account) wird nach REDIRECT_DELAY s auf
// /second/... umgeleitet; /second/... antwortet nach weiteren REDIRECT_DELAY s mit 404.
file_put_contents($sideDir . '/slow_seconds', (string)$fixture['slowSeconds']);
file_put_contents($sideDir . '/redirect_account', $redirectAccount->getAccountId());
file_put_contents($sideDir . '/redirect_delay', (string)REDIRECT_DELAY);
// SFY-13: Konten mit 404 sofort (notFound) und nach Fristende (lateNotFound, legt die Markerdatei an).
$kindAccounts = ['notFound' => [], 'lateNotFound' => []];
foreach ($scenarios as $s) {
    foreach ($s['accounts'] as $name => $kind) {
        if (isset($kindAccounts[$kind])) $kindAccounts[$kind][] = $s['keys'][$name]->getAccountId();
    }
}
file_put_contents($sideDir . '/kind_accounts.json', json_encode($kindAccounts));
file_put_contents($sideDir . '/stub.php', <<<'PHP'
<?php
$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: application/json');
file_put_contents(__DIR__ . '/requests.log', $path . "\n", FILE_APPEND);
if ($path === '/') {
    echo json_encode(['history_latest_ledger_closed_at' => gmdate('Y-m-d\TH:i:s\Z')]);
    return;
}
$kinds = json_decode((string)file_get_contents(__DIR__ . '/kind_accounts.json'), true);
foreach (['notFound', 'lateNotFound'] as $kind) {
    if (in_array(substr($path, strlen('/accounts/')), $kinds[$kind], true) && str_starts_with($path, '/accounts/')) {
        if ($kind === 'lateNotFound') touch(__DIR__ . '/clock_skew');
        // Form wie Horizon (mit detail; ohne detail wirft das PHP-SDK einen Error statt HorizonRequestException).
        http_response_code(404);
        echo json_encode(['type' => 'https://stellar.org/horizon-errors/not_found', 'title' => 'Resource Missing', 'status' => 404,
            'detail' => 'The resource at the url requested was not found.']);
        return;
    }
}
$redirectDelay = (int)round((float)file_get_contents(__DIR__ . '/redirect_delay') * 1e6);
if ($path === '/accounts/' . file_get_contents(__DIR__ . '/redirect_account')) {
    usleep($redirectDelay);
    http_response_code(302);
    header('Location: /second' . $path);
    return;
}
if (str_starts_with($path, '/second/')) {
    usleep($redirectDelay);
    http_response_code(404);
    echo json_encode(['type' => 'https://stellar.org/horizon-errors/not_found', 'title' => 'Resource Missing', 'status' => 404]);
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
        if (isset($s['maxTimeAfterStart'])) {
            // SFX-13: Jobs unmittelbar vor der Anfrage mit kurzer maxTime neu schreiben (die Datei wird je Anfrage gelesen).
            $maxTime = (int)ceil(microtime(true)) + (int)$s['maxTimeAfterStart'];
            $fresh = [];
            foreach ($s['jobs'] as $j) $fresh[$j['id']] = $buildJob($s, $j, $maxTime);
            $rowsNow = json_decode((string)file_get_contents($jobsFile), true)['items'];
            file_put_contents($jobsFile, json_encode(['items' => array_map(fn($x) => $fresh[$x['id']] ?? $x, $rowsNow)]));
        }
        $statusQuery = isset($s['statusFilter']) ? '&status=' . $s['statusFilter'] : '';
        $started = microtime(true);
        $r = getList(BASE_URL . '?network=testnet&signer=' . $s['signer']->getAccountId() . $statusQuery);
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
            if (isset($s['expect']['ledgerCheckPending'])) {
                check("SFR-11 {$name}: {$id} ledgerCheckPending", ($row['ledgerCheckPending'] ?? null) === in_array($id, $s['expect']['ledgerCheckPending'], true));
            }
        }
        $now = $stored();
        foreach ($s['jobs'] as $j) {
            check("SFR-11 {$name}: {$j['id']} gespeichert unveraendert, Feld nie gespeichert",
                ($now[$j['id']]['status'] ?? null) === $j['status'] && !array_key_exists('liveCheckIncomplete', $now[$j['id']] ?? []));
        }
        // SFY-13: Ein 404 (vor oder nach Fristende) kommt nie in den Signer-Cache.
        $cacheNow = json_decode((string)file_get_contents($apiDir . '/data/signers_cache_v2.json'), true) ?: [];
        foreach ($s['accounts'] as $accName => $kind) {
            if ($kind !== 'notFound' && $kind !== 'lateNotFound') continue;
            check("SFY-13 {$name}: kein Cache-Eintrag fuer Konto {$accName}", !array_key_exists('testnet:' . $s['keys'][$accName]->getAccountId(), $cacheNow));
        }
        @unlink($skewFile);
    }

    // SFX-12: Weiterleitung wird nicht verfolgt. Die Abfrage endet mit der 302-Antwort nach REDIRECT_DELAY s.
    $started = microtime(true);
    $r = getList(BASE_URL . '?network=testnet&signer=' . $redirectSigner->getAccountId());
    $elapsed = microtime(true) - $started;
    $row = $r['body'][0] ?? [];
    $log = (string)@file_get_contents($sideDir . '/requests.log');
    $cacheNow = json_decode((string)file_get_contents($apiDir . '/data/signers_cache_v2.json'), true) ?: [];
    check('SFX-12 Weiterleitung: 200, Job nicht live geprueft, Status aus gespeichertem Stand',
        $r['status'] === 200 && ($row['liveCheckIncomplete'] ?? null) === true && ($row['status'] ?? null) === 'pending_signatures'
        && ($r['headers']['x-skm-list-partial'] ?? null) === '1');
    check('SFX-12 Weiterleitung: Antwort unter dem Budget (' . round($elapsed, 2) . ' s)', $elapsed < (float)$fixture['budgetSeconds']);
    check('SFX-12 Weiterleitung: Ziel nie aufgerufen', !str_contains($log, '/second/'));
    check('SFX-12 Weiterleitung: nichts im Signer-Cache', !array_key_exists('testnet:' . $redirectAccount->getAccountId(), $cacheNow));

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

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
