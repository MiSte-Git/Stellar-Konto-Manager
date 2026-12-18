<?php
// K1: Die Quelle eines Multisig-Jobs muss der Transaktion entsprechen.
// Echter HTTP-Test gegen api/multisig.php (Pendant: test/multisigAccountMismatch.test.js):
// multisig.php routet beim Laden und laesst sich nicht direkt einbinden, und sein
// Datenordner ist fest. Darum laeuft eine Kopie von api/*.php mit eigenem Datenordner
// im PHP-Entwicklungsserver. Alle Konten sind zufaellig. Ein Konto, fuer das ein Job angelegt
// wird, bekommt vorher einen Eintrag im Signer-Cache (seedAccount: das Konto selbst als Signer,
// Gewicht 1, Schwelle 2, es wird also nie gesendet). Seit F-8 legt das Anlegen ohne Signer-Daten
// keinen Job mehr an. Pendant in Node: Eintrag "*" in test/helpers/horizonAccountsMock.js.
//
// Run with: php test/multisigAccountMismatch.test.php

declare(strict_types=1);

require __DIR__ . '/../api/txSignatures.php';

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\AbstractTransaction;
use Soneso\StellarSDK\Asset;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\FeeBumpTransactionBuilder;
use Soneso\StellarSDK\MuxedAccount;
use Soneso\StellarSDK\Network;
use Soneso\StellarSDK\PaymentOperationBuilder;
use Soneso\StellarSDK\TimeBounds;
use Soneso\StellarSDK\TransactionBuilder;
use phpseclib3\Math\BigInteger;

$passed = 0;
$failed = 0;

function check(string $description, bool $condition): void {
    global $passed, $failed, $failedNames;
    if ($condition) {
        $passed++;
        echo "\xE2\x9C\x94 {$description}\n"; // ✔
    } else {
        $failed++; $failedNames[] = $description;
        echo "\xE2\x9C\x98 {$description}\n"; // ✘
    }
}

const TEST_PORT = 3918;
const BASE_URL = 'http://127.0.0.1:' . TEST_PORT . '/api/multisig/jobs';

function paymentTx(KeyPair $source, ?int $muxedId = null): \Soneso\StellarSDK\Transaction {
    $account = new Account($source->getAccountId(), new BigInteger(100), $muxedId);
    $op = (new PaymentOperationBuilder(KeyPair::random()->getAccountId(), Asset::native(), '9000'))->build();
    $now = time();
    return (new TransactionBuilder($account))
        ->addOperation($op)
        ->setTimeBounds(new TimeBounds((new DateTime())->setTimestamp($now), (new DateTime())->setTimestamp($now + 3600)))
        ->build();
}

function post(string $url, array $body, array $headers = []): array {
    $ch = curl_init($url);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    curl_setopt($ch, CURLOPT_HTTPHEADER, array_merge(['Content-Type: application/json'], $headers));
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    $raw = curl_exec($ch);
    return ['status' => (int)curl_getinfo($ch, CURLINFO_HTTP_CODE), 'body' => json_decode((string)$raw, true) ?? []];
}

// Konto im Signer-Cache der Testkopie vorbelegen (wird bei jeder Anfrage neu gelesen).
function seedAccount(string $apiDir, KeyPair $kp): void {
    $file = $apiDir . '/data/signers_cache_v2.json';
    $cache = file_exists($file) ? (json_decode((string)file_get_contents($file), true) ?: []) : [];
    $cache['testnet:' . $kp->getAccountId()] = [
        'data' => ['ok' => true, 'signers' => [['publicKey' => $kp->getAccountId(), 'weight' => 1, 'type' => 'ed25519_public_key']],
            'thresholds' => ['low' => 2, 'med' => 2, 'high' => 2], 'sequence' => '100'],
        'fetchedAt' => time() + 3600,
    ];
    file_put_contents($file, json_encode($cache));
}

function createJob(string $accountId, AbstractTransaction $tx): array {
    return post(BASE_URL, ['network' => 'testnet', 'accountId' => $accountId, 'txXdr' => $tx->toEnvelopeXdrBase64()]);
}

$attacker = KeyPair::random();
$victim = KeyPair::random();
$victimTx = paymentTx($victim);
$victimXdr = $victimTx->toEnvelopeXdrBase64();

// --- Helfer -------------------------------------------------------------------

$plain = KeyPair::random();
check('txSourceBaseAccount: G-Adresse', txSourceBaseAccount(paymentTx($plain)) === $plain->getAccountId());
check('txSourceBaseAccount: M-Adresse zaehlt zum Basiskonto', txSourceBaseAccount(paymentTx($plain, 7)) === $plain->getAccountId());
$inner = paymentTx($plain);
$inner->sign($plain, Network::testnet());
$feeBump = (new FeeBumpTransactionBuilder($inner))->setFeeAccount(KeyPair::random()->getAccountId())->setBaseFee(200)->build();
check('txSourceBaseAccount: Fee-Bump hat keine Quelle (null), nie die innere', txSourceBaseAccount($feeBump) === null);

// --- HTTP-Ablauf --------------------------------------------------------------

$apiDir = sys_get_temp_dir() . '/skm-k1-' . bin2hex(random_bytes(4));
mkdir($apiDir . '/data', 0775, true);
foreach (glob(__DIR__ . '/../api/*.php') as $file) copy($file, $apiDir . '/' . basename($file));
symlink(realpath(__DIR__ . '/../api/vendor'), $apiDir . '/vendor');

// Altjob von vor dem Fix: gespeichertes accountId weicht von der Tx-Quelle ab.
$legacyJob = [
    'id' => 'legacy-mismatch',
    'accessToken' => 'legacy-token',
    'network' => 'testnet',
    'accountId' => $attacker->getAccountId(),
    'txHash' => bin2hex($victimTx->hash(Network::testnet())),
    'txXdrOriginal' => $victimXdr,
    'txXdrCurrent' => $victimXdr,
    'status' => 'pending_signatures',
    'createdAt' => gmdate('c'),
    'maxTimeUnix' => time() + 3600,
    'signers' => [['publicKey' => $victim->getAccountId(), 'weight' => 1]],
    'thresholds' => ['low' => 1, 'med' => 1, 'high' => 1],
    'requiredWeight' => 1,
    'collectedSigners' => [],
    'collectedWeight' => 0,
];
// Fee-Bump-Altjob (vor der Sperre angelegt): txHash ist der Hash der Fee-Bump-Huelle.
$fbOwner = KeyPair::random();
$fbInner = paymentTx($fbOwner);
$fbInner->sign($fbOwner, Network::testnet());
$fbLegacyTx = (new FeeBumpTransactionBuilder($fbInner))->setFeeAccount(KeyPair::random()->getAccountId())->setBaseFee(200)->build();
$legacyFeeBumpJob = array_merge($legacyJob, [
    'id' => 'legacy-feebump',
    'accessToken' => 'fb-token',
    'accountId' => $fbOwner->getAccountId(),
    'txHash' => bin2hex($fbLegacyTx->hash(Network::testnet())),
    'txXdrOriginal' => $fbLegacyTx->toEnvelopeXdrBase64(),
    'txXdrCurrent' => $fbLegacyTx->toEnvelopeXdrBase64(),
]);
file_put_contents($apiDir . '/data/multisig_jobs.json', json_encode(['items' => [$legacyJob, $legacyFeeBumpJob]]));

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

    $res = createJob($attacker->getAccountId(), $victimTx);
    check('Create: abweichende Quelle -> 400 (Szenario K1)', $res['status'] === 400);
    check('Create: gleicher Fehler und Text wie Node', $res['body'] === ['ok' => false, 'error' => 'account_mismatch', 'detail' => 'Transaction source does not match accountId.']);

    $invalid = ['', 'kaputt', 42, paymentTx($victim, 7)->getSourceAccount()->getAccountId(), substr($victim->getAccountId(), 0, -1) . (str_ends_with($victim->getAccountId(), 'A') ? 'B' : 'A')]; // letztes Zeichen garantiert aendern, sonst Flake bei Endung A
    foreach ($invalid as $accountId) {
        $res = post(BASE_URL, ['network' => 'testnet', 'accountId' => $accountId, 'txXdr' => $victimXdr]);
        check('Create: accountId ' . var_export($accountId, true) . ' -> invalid_account', $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_account');
    }

    $base = KeyPair::random();
    seedAccount($apiDir, $base);
    $res = createJob($base->getAccountId(), paymentTx($base, 7));
    check('Create: M-Adresse mit gleichem Basiskonto wird angenommen', $res['status'] === 200 && ($res['body']['accountId'] ?? '') === $base->getAccountId());

    $res = createJob($attacker->getAccountId(), paymentTx($victim, 7));
    check('Create: M-Adresse mit anderem Basiskonto wird abgelehnt', $res['status'] === 400 && ($res['body']['error'] ?? '') === 'account_mismatch');

    $signed = AbstractTransaction::fromEnvelopeBase64XdrString($victimXdr);
    $signed->sign($victim, Network::testnet());
    $res = post(BASE_URL . '/legacy-mismatch/merge-signed-xdr', ['signedXdr' => $signed->toEnvelopeXdrBase64()], ['x-job-token: legacy-token']);
    check('Merge: Altjob mit Abweichung -> 400 account_mismatch', $res['status'] === 400 && ($res['body']['error'] ?? '') === 'account_mismatch');

    $stored = json_decode((string)file_get_contents($apiDir . '/data/multisig_jobs.json'), true);
    $legacy = array_values(array_filter($stored['items'] ?? [], fn($j) => ($j['id'] ?? '') === 'legacy-mismatch'))[0] ?? [];
    check('Merge: Altjob bleibt unveraendert gespeichert', ($legacy['txXdrCurrent'] ?? '') === $victimXdr);

    $owner = KeyPair::random();
    seedAccount($apiDir, $owner);
    $ownerTx = paymentTx($owner);
    $created = createJob($owner->getAccountId(), $ownerTx);
    check('sanity: passender Job wird angelegt', $created['status'] === 200);
    $ownerSigned = AbstractTransaction::fromEnvelopeBase64XdrString($ownerTx->toEnvelopeXdrBase64());
    $ownerSigned->sign($owner, Network::testnet());
    $res = post(BASE_URL . '/' . ($created['body']['id'] ?? '') . '/merge-signed-xdr', ['signedXdr' => $ownerSigned->toEnvelopeXdrBase64()], ['x-job-token: ' . ($created['body']['accessToken'] ?? '')]);
    // Die Signatur wird uebernommen (Gewicht 1 von 2, nicht gesendet), wie Node.
    check('Merge: passender Job kommt an der Pruefung vorbei', $res['status'] === 200 && ($res['body']['status'] ?? '') === 'pending_signatures' && ($res['body']['collectedWeight'] ?? null) === 1);

    $res = post(BASE_URL . '/legacy-mismatch/merge-signed-xdr', ['signedXdr' => paymentTx($victim)->toEnvelopeXdrBase64()], ['x-job-token: legacy-token']);
    check('Merge: mismatched_hash kommt vor account_mismatch', $res['status'] === 400 && ($res['body']['error'] ?? '') === 'mismatched_hash');

    // Fee-Bump ist als Job nicht vorgesehen (#15): ausdruecklich fee_bump_not_supported, vor Quelle und
    // Zeitgrenze, beim Anlegen und beim Merge (Pendant: test/multisigAccountMismatch.test.js).
    $feeOwner = KeyPair::random();
    seedAccount($apiDir, $feeOwner);
    $feeInner = paymentTx($feeOwner);
    $feeInner->sign($feeOwner, Network::testnet());
    $feeBumpTx = (new FeeBumpTransactionBuilder($feeInner))->setFeeAccount(KeyPair::random()->getAccountId())->setBaseFee(200)->build();

    $res = createJob($attacker->getAccountId(), $feeBumpTx);
    check('Fee-Bump: Create mit fremder Quelle -> fee_bump_not_supported', $res['status'] === 400 && ($res['body'] ?? []) === ['ok' => false, 'error' => 'fee_bump_not_supported']);
    $res = createJob($feeOwner->getAccountId(), $feeBumpTx);
    check('Fee-Bump: Create mit passender Quelle -> fee_bump_not_supported', $res['status'] === 400 && ($res['body'] ?? []) === ['ok' => false, 'error' => 'fee_bump_not_supported']);

    $created = createJob($feeOwner->getAccountId(), $feeInner);
    check('sanity: Job fuer die innere Transaktion wird angelegt', $created['status'] === 200);
    $res = post(BASE_URL . '/' . ($created['body']['id'] ?? '') . '/merge-signed-xdr', ['signedXdr' => $feeBumpTx->toEnvelopeXdrBase64()], ['x-job-token: ' . ($created['body']['accessToken'] ?? '')]);
    check('Fee-Bump: Merge -> fee_bump_not_supported', $res['status'] === 400 && ($res['body'] ?? []) === ['ok' => false, 'error' => 'fee_bump_not_supported']);

    // F7: Falscher Typ ist 400 invalid_xdr (nie 500), gleiche Antworten und Reihenfolge wie Node.
    foreach ([['txXdr' => 123], ['txXdr' => ['a']], ['txXdr' => ['a' => 1]], ['txXdr' => null], ['txXdr' => ''], []] as $i => $extra) {
        $res = post(BASE_URL, array_merge(['network' => 'testnet', 'accountId' => $attacker->getAccountId()], $extra));
        check("Create: txXdr ungueltig (#$i) -> 400 invalid_xdr", $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_xdr');
    }
    $mergeUrl = BASE_URL . '/' . ($created['body']['id'] ?? '') . '/merge-signed-xdr';
    $goodToken = ['x-job-token: ' . ($created['body']['accessToken'] ?? '')];
    foreach ([[], ['signedXdr' => ''], ['signedXdr' => 123], ['signedXdr' => ['a']], ['signedXdr' => null]] as $i => $body) {
        $res = post(BASE_URL . '/gibt-es-nicht/merge-signed-xdr', $body, $goodToken);
        check("Merge: unbekannter Job vor der XDR-Pruefung (#$i) -> 404", $res['status'] === 404);
        $res = post($mergeUrl, $body);
        check("Merge: ohne Token vor der XDR-Pruefung (#$i) -> 403", $res['status'] === 403);
        $res = post($mergeUrl, $body, ['x-job-token: falsch']);
        check("Merge: falsches Token vor der XDR-Pruefung (#$i) -> 403", $res['status'] === 403);
        $res = post($mergeUrl, $body, $goodToken);
        check("Merge: mit Token, signedXdr ungueltig (#$i) -> 400 invalid_xdr", $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_xdr');
    }

    // N1: network ist nur als String ein Netz (Array, Zahl, Objekt): 400 invalid_network, nie 200/500.
    $netXdr = paymentTx($attacker)->toEnvelopeXdrBase64();
    // Anlegen ist pro IP auf 20 je 5 Minuten begrenzt, und der Test liegt nah daran: Zaehler zuruecksetzen.
    @unlink($apiDir . '/data/multisig_job_rate_limit.json');
    // SFZ-12 Zusatz: Prototyp-Schluessel wie in Node (dort vorher 500).
    foreach ([['testnet'], 5, ['a' => 1], null, true, 'gibt-es-nicht', 'constructor', '__proto__', 'toString'] as $i => $network) {
        $res = post(BASE_URL, ['network' => $network, 'accountId' => $attacker->getAccountId(), 'txXdr' => $netXdr]);
        check("Create: network ungueltig (#$i) -> 400 invalid_network", $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_network');
    }

    // M1 (Backend-Seite): Merge in einen gespeicherten Fee-Bump-Altjob, kein 500, Altjob bleibt unveraendert.
    $fbUrl = BASE_URL . '/legacy-feebump/merge-signed-xdr';
    $fbToken = ['x-job-token: fb-token'];
    $res = post($fbUrl, ['signedXdr' => $fbInner->toEnvelopeXdrBase64()], $fbToken);
    check('Merge: Fee-Bump-Altjob + normales XDR -> mismatched_hash', $res['status'] === 400 && ($res['body']['error'] ?? '') === 'mismatched_hash');
    $res = post($fbUrl, ['signedXdr' => $fbLegacyTx->toEnvelopeXdrBase64()], $fbToken);
    check('Merge: Fee-Bump-Altjob + Fee-Bump -> fee_bump_not_supported', $res['status'] === 400 && ($res['body'] ?? []) === ['ok' => false, 'error' => 'fee_bump_not_supported']);
    $stored = json_decode((string)file_get_contents($apiDir . '/data/multisig_jobs.json'), true);
    $fbStored = array_values(array_filter($stored['items'] ?? [], fn($j) => ($j['id'] ?? '') === 'legacy-feebump'))[0] ?? [];
    check('Merge: Fee-Bump-Altjob bleibt unveraendert gespeichert', ($fbStored['txXdrCurrent'] ?? '') === $fbLegacyTx->toEnvelopeXdrBase64() && ($fbStored['status'] ?? '') === 'pending_signatures');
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
