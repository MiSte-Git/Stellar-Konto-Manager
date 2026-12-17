<?php
// Review SGF-1: Konto-Sequence aus einer Horizon-Antwort. Sie zaehlt nur als positive Ganzzahl in Dezimalform ohne
// Vorzeichen, ohne fuehrende Null und ohne Leerzeichen im Bereich von int64 (Stellar SequenceNumber); ein bestehendes
// Konto hat nie 0. Alles andere (null, Text, Bruch, negativ, hexadezimal, zu gross, Zahl ausserhalb des sicheren
// Bereichs von Node) ist unbekannt (null). Gemeinsam fuer die Klaerung (submitUnclear.php), den Lebenszyklus
// (multisigLifecycle.php) und den Kontoabruf (fetchAccountSigners in multisig.php). Geprueft wird der Rohwert aus der
// Horizon-Antwort, bevor das SDK ihn umwandelt (AccountResponse macht aus "bad" 0 und aus "101.9" 101). Gleich wie
// parseAccountSequence in services/accountSequence.js.
declare(strict_types=1);

use phpseclib3\Math\BigInteger;

const SKM_ACCOUNT_SEQUENCE_INT64_MAX = '9223372036854775807';
// Number.MAX_SAFE_INTEGER: Eine JSON-Zahl zaehlt wie in Node nur in diesem Bereich (darueber rundet Node schon beim
// Parsen). Ein float zaehlt nie (PHP liest 101.0 als float; Horizon liefert die Sequence ohnehin als String).
const SKM_ACCOUNT_SEQUENCE_MAX_SAFE_INT = 9007199254740991;

/**
 * Rohwert der Konto-Sequence als geprueften Dezimalstring, sonst null (unbekannt). Nimmt einen String, eine Ganzzahl
 * im sicheren Bereich oder einen BigInteger (wie bigint in Node); alles andere ist unbekannt.
 */
function skm_parse_account_sequence(mixed $value): ?string {
    $text = '';
    if (is_string($value)) {
        $text = $value;
    } elseif (is_int($value) && $value >= -SKM_ACCOUNT_SEQUENCE_MAX_SAFE_INT && $value <= SKM_ACCOUNT_SEQUENCE_MAX_SAFE_INT) {
        $text = (string)$value;
    } elseif ($value instanceof BigInteger) {
        $text = $value->toString();
    }
    if (!preg_match('/^[1-9][0-9]*$/D', $text) || strlen($text) > 19) return null;
    // Gleich lang (19 Ziffern): Stringvergleich entspricht dem Zahlenvergleich; kuerzer ist immer kleiner.
    if (strlen($text) === 19 && strcmp($text, SKM_ACCOUNT_SEQUENCE_INT64_MAX) > 0) return null;
    return $text;
}
