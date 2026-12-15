<?php
// SGC-19: signer unveraendert lesen (kein trim), Positiv- und Zweckproben je Zweck (PHP). Faelle aus
// test/assets/challenge-cases.json (bodyEdges), gleich in test/challengeBodyEdges.test.js. Die Randvarianten der
// signature laufen in test/challengeBodyEdgesSignature.test.php (eigener Server, 20 POST /challenge je Minute und IP).
// Vorher entfernte PHP am signer per trim() NUL und LF, Node dagegen NBSP und U+2003. Diese Datei braucht 9 Challenges.
//
// Run with: php test/challengeBodyEdges.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/helpers/challengeEdgeServer.php';

$cases = json_decode((string)file_get_contents(__DIR__ . '/assets/challenge-cases.json'), true)['bodyEdges'];
$env = edge_server_start(3999, ['edge-token', 'edge-decline', 'edge-delete']);
$signer = $env['signer'];
$pk = $signer->getAccountId();
$jobFor = fn(string $action): string => "edge-{$action}";
$edged = fn(string $value, array $e): string => $e['prefix'] . $value . $e['suffix'];

try {
    edge_check('Fixture: sechs Randvarianten, Leerzeichen-Signatur, Grund',
        count($cases['edges']) === 6 && trim($cases['blankSignature']) === '' && strlen($cases['declineReason']) >= 3);

    foreach ($cases['edges'] as $e) {
        $res = edge_request($env, 'edge-token/challenge', ['signer' => $edged($pk, $e)]);
        edge_check("signer mit {$e['label']} an challenge -> 400 invalid_signer",
            $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_signer');
    }

    foreach (EDGE_ACTIONS as $action) {
        $job = $jobFor($action);
        $nonce = edge_challenge($env, $job);
        foreach ($cases['edges'] as $e) {
            $res = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $edged($pk, $e), edge_sign($signer, $nonce, $action), $nonce));
            edge_check("{$action}: signer mit {$e['label']} -> 400 invalid_signer",
                $res['status'] === 400 && ($res['body']['error'] ?? '') === 'invalid_signer');
        }
        $ok = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $pk, edge_sign($signer, $nonce, $action), $nonce));
        if ($action === 'token') {
            edge_check('token: Nonce blieb offen, unveraenderter signer -> 200 mit Token',
                $ok['status'] === 200 && ($ok['body']['accessToken'] ?? '') === 'tok-edge-token');
        } elseif ($action === 'decline') {
            edge_check('decline: Nonce blieb offen, unveraenderter signer -> 200',
                $ok['status'] === 200 && ($ok['body']['ok'] ?? false) === true);
        } else {
            edge_check('delete: Nonce blieb offen, Signatur bestanden, Abbruch am Jobzustand 409 not_final',
                $ok['status'] === 409 && ($ok['body']['error'] ?? '') === 'not_final');
        }

        $job = $jobFor($action === 'decline' ? 'token' : $action);
        $nonce = edge_challenge($env, $job);
        $wrongPurpose = $action === 'token' ? 'delete' : 'token';
        $wrong = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $pk, edge_sign($signer, $nonce, $wrongPurpose), $nonce));
        $again = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $pk, edge_sign($signer, $nonce, $action), $nonce));
        edge_check("{$action}: falscher Zweck 403 invalid_signature, Nonce verbraucht",
            $wrong['status'] === 403 && ($wrong['body']['error'] ?? '') === 'invalid_signature'
            && $again['status'] === 400 && ($again['body']['error'] ?? '') === 'challenge_missing_or_expired');

        $nonce = edge_challenge($env, $job);
        $blank = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $pk, $cases['blankSignature'], $nonce));
        $again = edge_request($env, "{$job}/{$action}", edge_body($cases, $action, $pk, edge_sign($signer, $nonce, $action), $nonce));
        edge_check("{$action}: Signatur nur aus Leerzeichen 403 invalid_signature mit Verbrauch",
            $blank['status'] === 403 && ($blank['body']['error'] ?? '') === 'invalid_signature'
            && $again['status'] === 400 && ($again['body']['error'] ?? '') === 'challenge_missing_or_expired');
    }
} finally {
    edge_server_stop($env);
}

edge_finish();
