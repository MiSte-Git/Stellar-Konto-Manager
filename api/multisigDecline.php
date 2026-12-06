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

require_once __DIR__ . '/addressKind.php';

use Soneso\StellarSDK\Crypto\StrKey;

const DECLINE_REASON_MIN = 3;
const DECLINE_REASON_MAX = 200;
// Vor jeder weiteren Pruefung: mehr Codepoints als das gelten nie als Grund (auch nicht nach trim).
const DECLINE_REASON_RAW_MAX = 1000;
// trim: Tab, LF, VT (\x0B), FF, CR und Zs an den Enden. Nicht \v: das meint in PCRE jeden vertikalen Leerraum
// (auch U+0085, U+2028, U+2029), in JS nur VT (Review J-4).
const DECLINE_REASON_TRIM_RE = '/^[\t\n\x0B\f\r\p{Zs}]+|[\t\n\x0B\f\r\p{Zs}]+\z/u';
// Verboten wie in services/multisigDecline.js (Review J-3): Cc, Cf, Zl, Zp, Cs, Co, Cn, Default_Ignorable_Code_Point
// und U+2800. Kann PCRE eine Klasse nicht (zu alt), ist preg_match false und der Grund ungueltig (fail-closed).
const DECLINE_REASON_FORBIDDEN_RE = '/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\x{2800}]/u';
// Hoechstens drei Kombinationszeichen hintereinander (Review J-3).
const DECLINE_REASON_MARK_RUN_RE = '/\p{M}{4}/u';

/** Anzahl Codepoints eines gueltigen UTF-8-Strings, null bei ungueltigem UTF-8. */
function skm_codepoint_count(string $s): ?int {
    $n = preg_match_all('/./su', $s);
    return $n === false ? null : $n;
}

/** Gueltiger Ed25519-Seed (S...) mit Pruefsumme. Ohne SDK (Autoload fehlt) gilt jeder Kandidat als Seed (fail-closed). */
function skm_is_valid_secret_seed(string $candidate): bool {
    if (!class_exists(StrKey::class)) return true;
    try {
        return StrKey::isValidSeed($candidate);
    } catch (\Throwable $e) {
        return true;
    }
}

/**
 * Steckt ein Secret Key (mit gueltiger Pruefsumme) im Text, auch getrennt, klein oder in Vollbreite? Gleiche Regel wie
 * containsSecretKey in frontend/src/utils/secretKeyDetection.js und services/multisigDecline.js (Review J-1): NFKC,
 * Grossschreibung, gueltige G- und M-Adressen heraus, alles ausser A-Z2-7 entfernen, Kandidaten S plus 55 pruefen.
 * Ohne intl nur reines ASCII (das ist schon NFKC); anderes gilt als Treffer (fail-closed).
 */
function skm_contains_secret_key(string $value): bool {
    if (class_exists('Normalizer')) {
        $raw = \Normalizer::normalize($value, \Normalizer::FORM_KC);
        if (!is_string($raw)) return true;
    } elseif (preg_match('/^[\x00-\x7F]*\z/', $value) === 1) {
        $raw = $value;
    } else {
        return true;
    }
    $upper = mb_strtoupper($raw, 'UTF-8');
    $stripped = preg_replace_callback('/[GM][A-Z2-7]{55,68}/', function ($m) {
        $t = $m[0];
        $kind = skm_classify_address($t);
        if ($kind === SKM_ADDRESS_KIND_ACCOUNT || $kind === SKM_ADDRESS_KIND_MUXED) return ' ';
        // Laengerer Treffer (Adresse plus angehaengte Buchstaben): gueltige G-Adresse am Anfang?
        return skm_is_classic_account(substr($t, 0, 56)) ? ' ' . substr($t, 56) : $t;
    }, $upper);
    if (!is_string($stripped)) return true;
    $cleaned = preg_replace('/[^A-Z2-7]/', '', $stripped);
    if (!is_string($cleaned)) return true;
    $len = strlen($cleaned);
    for ($i = strpos($cleaned, 'S'); $i !== false && $i + 56 <= $len; $i = strpos($cleaned, 'S', $i + 1)) {
        if (skm_is_valid_secret_seed(substr($cleaned, $i, 56))) return true;
    }
    return false;
}

/**
 * Gepruefter Freitext eines Fremden (NFC, getrimmt, eine Zeile) oder null. Gleiche Regeln wie normalizeFreeText in
 * services/multisigDecline.js, gemeinsam fuer den Grund (3 bis 200) und createdBy (1 bis 64, Buendel 2, Punkt 4):
 * trim nur Tab, LF, VT, FF, CR und Zs; verboten sind Cc, Cf, Zl, Zp, Cs, Co, Cn, Default_Ignorable_Code_Point und
 * U+2800, mehr als drei Kombinationszeichen hintereinander; $min bis $max Codepoints; kein S plus 55 Zeichen Base32
 * (auch mit Leerzeichen) und kein Secret Key mit Pruefsumme (auch getrennt, klein, Vollbreite).
 * Ohne die Erweiterung intl (Normalizer) gilt nur reines ASCII (ist immer NFC), sonst null (fail-closed).
 */
function skm_normalize_free_text($value, int $min, int $max): ?string {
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
    $text = preg_replace(DECLINE_REASON_TRIM_RE, '', $text);
    if (!is_string($text)) return null;
    $length = skm_codepoint_count($text);
    if ($length === null || $length < $min || $length > $max) return null;
    if (preg_match(DECLINE_REASON_FORBIDDEN_RE, $text) !== 0) return null;
    if (preg_match(DECLINE_REASON_MARK_RUN_RE, $text) !== 0) return null;
    $compact = preg_replace('/[ \p{Zs}]/u', '', $text);
    if (!is_string($compact) || preg_match('/S[A-Z2-7]{55}/', $compact) === 1) return null;
    if (skm_contains_secret_key($text)) return null;
    return $text;
}

/** Gepruefter Grund (NFC, getrimmt) oder null, wenn er nicht gueltig ist. */
function skm_normalize_decline_reason($value): ?string {
    return skm_normalize_free_text($value, DECLINE_REASON_MIN, DECLINE_REASON_MAX);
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
