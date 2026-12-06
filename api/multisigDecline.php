<?php
// Ablehnen eines Multisig-Jobs durch einen Signer. Gleiche Logik in services/multisigDecline.js.
//
// Eine Ablehnung ist zunaechst eine Information fuer die anderen Signer: Auf dem Netz
// stoppt sie die Transaktion nicht (dafuer gibt es den Widerruf per bumpSequence). Der
// Job selbst wird aber abgelehnt (Status rejected, nimmt keine Signaturen mehr an),
// sobald die Signer, die nicht abgelehnt haben, das noetige Gewicht nicht mehr
// erreichen koennen. Das Gewicht kommt aus den aktuellen Signern des Kontos (Horizon),
// nie aus der Anfrage.

//
// J2: Ablehnen nur mit Grund. Der Grund ist Text eines Signers, den andere Signer lesen (auch Signer eines anderen
// Kontos). skm_normalize_decline_reason prueft ihn wie services/multisigDecline.js (gemeinsame Faelle in
// test/assets/decline-reason.json) und wie das Frontend (frontend/src/utils/multisig/declineReason.js).

declare(strict_types=1);

const DECLINE_REASON_MIN = 3;
const DECLINE_REASON_MAX = 200;
// Vor jeder weiteren Pruefung: mehr Codepoints als das gelten nie als Grund (auch nicht nach trim).
const DECLINE_REASON_RAW_MAX = 1000;

/** Anzahl Codepoints eines gueltigen UTF-8-Strings, null bei ungueltigem UTF-8. */
function skm_codepoint_count(string $s): ?int {
    $n = preg_match_all('/./su', $s);
    return $n === false ? null : $n;
}

/**
 * Gepruefter Grund (NFC, getrimmt) oder null, wenn er nicht gueltig ist. Gleiche Regeln wie normalizeDeclineReason:
 * trim nur ASCII-Leerraum und Zs; verboten sind Cc (auch Zeilenumbruch, Tab), Cf (Bidi-Steuerzeichen, unsichtbare
 * Zeichen, U+FEFF), Zl, Zp und Cs; 3 bis 200 Codepoints; kein S plus 55 Zeichen Base32, auch mit Leerzeichen.
 * Ohne die Erweiterung intl (Normalizer) gilt nur reines ASCII (ist immer NFC), sonst null (fail-closed).
 */
function skm_normalize_decline_reason($value): ?string {
    if (!is_string($value)) return null;
    $raw = skm_codepoint_count($value);
    if ($raw === null || $raw > DECLINE_REASON_RAW_MAX) return null;
    if (class_exists('Normalizer')) {
        $text = \Normalizer::normalize($value, \Normalizer::FORM_C);
        if (!is_string($text)) return null;
    } elseif (preg_match('/^[\x00-\x7F]*\z/', $value) === 1) {
        $text = $value;
    } else {
        return null;
    }
    $text = preg_replace('/^[\t\n\v\f\r\p{Zs}]+|[\t\n\v\f\r\p{Zs}]+\z/u', '', $text);
    if (!is_string($text)) return null;
    $length = skm_codepoint_count($text);
    if ($length === null || $length < DECLINE_REASON_MIN || $length > DECLINE_REASON_MAX) return null;
    if (preg_match('/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u', $text) !== 0) return null;
    $compact = preg_replace('/[ \p{Zs}]/u', '', $text);
    if (!is_string($compact) || preg_match('/S[A-Z2-7]{55}/', $compact) === 1) return null;
    return $text;
}

/**
 * Ablehnungen beim Lesen und Schreiben der Jobdatei: ein ungueltiger oder nicht normalisierter Grund (Altwert, von
 * Hand geaendert) faellt weg, die Ablehnung selbst bleibt. Gleich wie sanitizeDeclinedSigners.
 */
function skm_sanitize_declined_signers(array $list): array {
    foreach ($list as $i => $d) {
        if (!is_array($d) || !array_key_exists('reason', $d)) continue;
        if (skm_normalize_decline_reason($d['reason']) !== $d['reason']) unset($list[$i]['reason']);
    }
    return $list;
}

/** Job mit bereinigten Ablehnungen. */
function skm_with_sanitized_declines(array $job): array {
    if (is_array($job['declinedSigners'] ?? null)) {
        $job['declinedSigners'] = skm_sanitize_declined_signers($job['declinedSigners']);
    }
    return $job;
}

/**
 * @return array{declinedSigners: array, status: string, possibleWeight: int}
 */
// $reason ist geprueft (skm_normalize_decline_reason); erneutes Ablehnen ersetzt den Grund.
function applyDecline(array $job, string $signerPk, array $liveSigners, string $nowIso, string $reason): array {
    $previous = is_array($job['declinedSigners'] ?? null) ? $job['declinedSigners'] : [];
    $declined = array_values(array_filter($previous, function ($d) use ($signerPk) {
        return is_array($d) && ($d['publicKey'] ?? '') !== '' && ($d['publicKey'] ?? '') !== $signerPk;
    }));
    $declined[] = ['publicKey' => $signerPk, 'at' => $nowIso, 'reason' => $reason];
    $declinedKeys = [];
    foreach ($declined as $d) $declinedKeys[$d['publicKey']] = true;
    $possible = 0;
    foreach ($liveSigners as $s) {
        $w = (int)($s['weight'] ?? 0);
        if ($w > 0 && !isset($declinedKeys[$s['publicKey'] ?? ''])) $possible += $w;
    }
    $required = (int)($job['requiredWeight'] ?? 0);
    $status = ($required > 0 && $possible < $required) ? 'rejected' : (string)($job['status'] ?? 'pending_signatures');
    return ['declinedSigners' => $declined, 'status' => $status, 'possibleWeight' => $possible];
}

// Wer doch noch signiert hat, gilt nicht mehr als ablehnend; der Grund faellt mit der Ablehnung weg.
function dropDeclinesOfCollected(array $declined, array $collected): array {
    $keys = [];
    foreach ($collected as $c) $keys[$c['publicKey'] ?? ''] = true;
    return array_values(array_filter($declined, fn($d) => is_array($d) && !isset($keys[$d['publicKey'] ?? ''])));
}
