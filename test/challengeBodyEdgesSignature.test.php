<?php
// SGC-19: signature unveraendert lesen (kein trim), PHP. Faelle aus test/assets/challenge-cases.json (bodyEdges),
// gleich in test/challengeBodyEdgesSignature.test.js. Je Zweck und Randvariante eine Challenge (18), daher eigener
// Server (20 POST /challenge je Minute und IP). Vorher entfernte PHP NUL und LF am Rand, Node NBSP und U+2003.
//
// Run with: php test/challengeBodyEdgesSignature.test.php

declare(strict_types=1);

require __DIR__ . '/../api/vendor/autoload.php';
require __DIR__ . '/helpers/challengeEdgeServer.php';

$cases = json_decode((string)file_get_contents(__DIR__ . '/assets/challenge-cases.json'), true)['bodyEdges'];
$env = edge_server_start(4000, ['edge-sig']);
$signer = $env['signer'];
$pk = $signer->getAccountId();

try {
    foreach (EDGE_ACTIONS as $action) {
        foreach ($cases['edges'] as $e) {
            $nonce = edge_challenge($env, 'edge-sig');
            $valid = edge_sign($signer, $nonce, $action);
            $res = edge_request($env, "edge-sig/{$action}", edge_body($cases, $action, $pk, $e['prefix'] . $valid . $e['suffix'], $nonce));
            $again = edge_request($env, "edge-sig/{$action}", edge_body($cases, $action, $pk, $valid, $nonce));
            edge_check("{$action}: gueltige Signatur mit {$e['label']} -> 403 invalid_signature, Nonce verbraucht",
                $res['status'] === 403 && ($res['body']['error'] ?? '') === 'invalid_signature'
                && $again['status'] === 400 && ($again['body']['error'] ?? '') === 'challenge_missing_or_expired');
        }
    }
} finally {
    edge_server_stop($env);
}

edge_finish();
