<?php
// Tests for api/multisigLifecycle.php (G5 stage 1: expired/obsolete_seq
// existed as job-status labels since the H1/M1 hardening round but nothing
// ever computed them - see analyse_multisig.md b5 and the follow-up
// time-window analysis). Mirrors test/multisigLifecycle.test.js - keep both
// in sync.
//
// multisig.php itself cannot be required directly in a test (it routes and
// exit()s as soon as it's loaded - see test/multisigAuthGuard.test.php's
// header comment), so the wiring of this logic into summarizeJob() and the
// merge/create routes is covered separately by source-pattern assertions in
// test/multisigLifecycleWiring.test.php. This file exercises the actual
// decision logic directly against real SDK-built Transaction objects - no
// Horizon network access required, same approach as test/txSignatures.test.php.
//
// Run with: php test/multisigLifecycle.test.php

declare(strict_types=1);

require __DIR__ . '/../api/multisigLifecycle.php';

use Soneso\StellarSDK\Account;
use Soneso\StellarSDK\AbstractTransaction;
use Soneso\StellarSDK\BumpSequenceOperationBuilder;
use Soneso\StellarSDK\Crypto\KeyPair;
use Soneso\StellarSDK\TimeBounds;
use Soneso\StellarSDK\Transaction;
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

// Builds a transaction from an account currently at $startSeq (BigInteger
// string), optionally with an explicit maxTime (unix seconds; omit for no
// timebounds at all, matching what a real .setTimeout()-built job always
// has, but letting us test the "no timebounds precondition" branch too).
function buildTx(string $startSeq, ?int $maxTimeUnix = null): Transaction {
    $source = KeyPair::random();
    $account = new Account($source->getAccountId(), new BigInteger($startSeq));
    $op = (new BumpSequenceOperationBuilder(new BigInteger($startSeq)))->build();
    $builder = (new TransactionBuilder($account))->addOperation($op);
    if ($maxTimeUnix !== null) {
        $builder->setTimeBounds(new TimeBounds(new \DateTime('@0'), new \DateTime('@' . $maxTimeUnix)));
    }
    return $builder->build();
}

$now = time();

// --- computeMultisigLifecycleStatus: sequence -------------------------------

check(
    'a transaction whose sequence is exactly one greater than the account sequence is viable (null)',
    computeMultisigLifecycleStatus(buildTx('100', $now + 3600), new BigInteger('100'), $now) === null
);

check(
    'a transaction whose sequence equals the current account sequence is obsolete_seq (already consumed)',
    computeMultisigLifecycleStatus(buildTx('100', $now + 3600), new BigInteger('101'), $now) === 'obsolete_seq'
);

check(
    'a transaction whose sequence is behind the current account sequence is obsolete_seq',
    computeMultisigLifecycleStatus(buildTx('100', $now + 3600), new BigInteger('500'), $now) === 'obsolete_seq'
);

check(
    'accountSequence === null (Horizon lookup unavailable) skips the sequence check entirely',
    computeMultisigLifecycleStatus(buildTx('100', $now + 3600), null, $now) === null
);

// --- computeMultisigLifecycleStatus: timebounds -----------------------------

check(
    'a transaction whose maxTime has already passed is expired',
    computeMultisigLifecycleStatus(buildTx('100', $now - 60), new BigInteger('100'), $now) === 'expired'
);

check(
    'a transaction whose maxTime is still in the future is not expired',
    computeMultisigLifecycleStatus(buildTx('100', $now + 60), new BigInteger('100'), $now) === null
);

check(
    'a transaction with an explicit maxTime of 0 (unbounded) never expires, even long "after" now',
    computeMultisigLifecycleStatus(buildTx('100', 0), new BigInteger('100'), $now + 10_000_000) === null
);

check(
    'a transaction with no timeBounds precondition at all (never called setTimeBounds) never expires',
    computeMultisigLifecycleStatus(buildTx('100', null), new BigInteger('100'), $now + 10_000_000) === null
);

check(
    'accountSequence === null with an expired timebound still reports expired (the two checks are independent)',
    computeMultisigLifecycleStatus(buildTx('100', $now - 60), null, $now) === 'expired'
);

// --- priority: obsolete_seq wins when both are true --------------------------

check(
    'obsolete_seq takes priority over expired when a transaction is both sequence-dead and time-expired',
    computeMultisigLifecycleStatus(buildTx('100', $now - 60), new BigInteger('500'), $now) === 'obsolete_seq'
);

// --- E2E scenario: two parallel jobs of the same account ---------------------
// Job A and Job B are both built against the same starting sequence (as they
// would be if a user opened two "send payment" flows before either
// completed). Job A gets submitted first, consuming the sequence slot -
// job B's frozen transaction is now provably dead, without ever touching the
// job store/HTTP layer (which multisig.php/server.js cannot be tested
// through directly - see the file header).
$jobA = buildTx('900', $now + 86400);
$jobB = buildTx('900', $now + 86400);
check('sanity: job A and job B start from the identical baked-in sequence', $jobA->getSequenceNumber()->toString() === $jobB->getSequenceNumber()->toString());

// Job A submits successfully: the account's live sequence now equals what
// job A's transaction carried.
$accountSequenceAfterJobASubmit = $jobA->getSequenceNumber();

check(
    'job A itself is (was, at submission time) still viable against the pre-submit account sequence',
    computeMultisigLifecycleStatus($jobA, new BigInteger('900'), $now) === null
);
check(
    'after job A submits, job B (same frozen sequence) is now correctly detected as obsolete_seq',
    computeMultisigLifecycleStatus($jobB, $accountSequenceAfterJobASubmit, $now) === 'obsolete_seq'
);

// --- E2E scenario: expired timebound rejects new signatures -----------------
// A job built with a short window that nobody finished signing in time - the
// merge route (api/multisig.php) uses exactly this call to decide whether to
// accept one more incoming signature; a non-null result means "reject".
$abandonedJob = buildTx('42', $now - 1);
check(
    'a job whose timebound passed while waiting for more signers is detected as expired - the merge route must reject any further signature for it',
    computeMultisigLifecycleStatus($abandonedJob, new BigInteger('42'), $now) === 'expired'
);

// --- extractMaxTimeUnix ------------------------------------------------------

check('extractMaxTimeUnix returns the exact configured maxTime', extractMaxTimeUnix(buildTx('1', 12345)) === 12345);
check('extractMaxTimeUnix returns 0 for an explicit maxTime of 0 (unbounded)', extractMaxTimeUnix(buildTx('1', 0)) === 0);
check('extractMaxTimeUnix returns 0 when no timeBounds precondition was set at all', extractMaxTimeUnix(buildTx('1', null)) === 0);

// --- mapSubmitResultCodeToLifecycleStatus ------------------------------------

check('mapSubmitResultCodeToLifecycleStatus maps tx_bad_seq to obsolete_seq', mapSubmitResultCodeToLifecycleStatus('tx_bad_seq') === 'obsolete_seq');
check('mapSubmitResultCodeToLifecycleStatus maps tx_too_late to expired', mapSubmitResultCodeToLifecycleStatus('tx_too_late') === 'expired');
check('mapSubmitResultCodeToLifecycleStatus returns null for an unrelated result code', mapSubmitResultCodeToLifecycleStatus('tx_bad_auth') === null);
check('mapSubmitResultCodeToLifecycleStatus returns null for a missing result code', mapSubmitResultCodeToLifecycleStatus(null) === null);

// --- G5 stage 2: isMultisigTimeboundWithinCap / MULTISIG_JOB_MAX_TIMEBOUND_SECONDS ---

check('MULTISIG_JOB_MAX_TIMEBOUND_SECONDS matches the documented 7-day cap', MULTISIG_JOB_MAX_TIMEBOUND_SECONDS === 604800);

check(
    'a maxTimeUnix well within the cap is accepted',
    isMultisigTimeboundWithinCap($now + 3600, $now) === true
);
check(
    'a maxTimeUnix exactly at the cap boundary (before grace) is accepted',
    isMultisigTimeboundWithinCap($now + MULTISIG_JOB_MAX_TIMEBOUND_SECONDS, $now) === true
);
check(
    'a maxTimeUnix just within the clock-skew grace window past the cap is still accepted',
    isMultisigTimeboundWithinCap($now + MULTISIG_JOB_MAX_TIMEBOUND_SECONDS + MULTISIG_JOB_TIMEBOUND_GRACE_SECONDS, $now) === true
);
check(
    'a maxTimeUnix beyond the cap plus grace is rejected',
    isMultisigTimeboundWithinCap($now + MULTISIG_JOB_MAX_TIMEBOUND_SECONDS + MULTISIG_JOB_TIMEBOUND_GRACE_SECONDS + 1, $now) === false
);
check(
    'a maxTimeUnix of 0 (unbounded) is always rejected - the one case strictly worse than any capped duration',
    isMultisigTimeboundWithinCap(0, $now) === false
);
check(
    'a maxTimeUnix already in the past is accepted by the cap check (that is expired/obsolete_seq\'s job, not the cap\'s)',
    isMultisigTimeboundWithinCap($now - 3600, $now) === true
);

// --- Review SGF-1: nur eine gueltige Konto-Sequence entscheidet (gemeinsame Faelle mit der Klaerung und Node) ---
// Rohwerte wie aus der Horizon-Antwort; ein Typfehler (alter Stand: nur BigInteger) zaehlt als Fehlschlag.
$lifecycleOf = function (Transaction $tx, $raw, int $now): ?string {
    try {
        return computeMultisigLifecycleStatus($tx, $raw, $now);
    } catch (\Throwable $e) {
        return 'error: ' . get_class($e);
    }
};
$sgf1Fixture = json_decode((string)file_get_contents(__DIR__ . '/assets/external-submit.json'), true);
$sgf1Tx = buildTx('100', $now + 3600);
check('SGF-1 Lebenszyklus: Tx-Sequence der Fixture', (string)$sgf1Tx->getSequenceNumber() === '101');
foreach ($sgf1Fixture['sequenceCases'] as $c) {
    check('SGF-1 Lebenszyklus: ' . $c['name'], $c['txSequence'] === '101'
        && $lifecycleOf($sgf1Tx, $c['accountSequence'], $now) === ($c['expected'] === true ? 'obsolete_seq' : null));
}
foreach ([' 101', '0x65', '+101', '101 ', 101.0, 101.9, -1, 0, true, [101]] as $raw) {
    check('SGF-1 Lebenszyklus: ' . json_encode($raw) . ' ist unbekannt', $lifecycleOf($sgf1Tx, $raw, $now) === null);
}
// Review SGH-5: eine JSON-Zahl ist immer unbekannt (vorher zaehlte eine Ganzzahl im sicheren Bereich von Node).
check('SGH-5 Lebenszyklus: Zahl 101 ist unbekannt', $lifecycleOf($sgf1Tx, 101, $now) === null);
check('SGF-1 Lebenszyklus: Zahl ueber 2^53 - 1 ist unbekannt', $lifecycleOf($sgf1Tx, 9007199254740992, $now) === null);
check('SGF-1 Lebenszyklus: unbekannte Sequence laesst das Zeitfenster entscheiden',
    $lifecycleOf(buildTx('100', $now - 60), 'bad', $now) === 'expired');

// Gescheiterte Pruefungen am Ende gesammelt
if (!empty($failedNames)) {
    echo "\nGescheitert:\n";
    foreach ($failedNames as $name) echo "  \xE2\x9C\x98 {$name}\n";
}
echo "\n{$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
