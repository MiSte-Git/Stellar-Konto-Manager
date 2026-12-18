// Review SGF-1: Konto-Sequence aus einer Horizon-Antwort. Sie zaehlt nur als positive Ganzzahl in Dezimalform ohne
// Vorzeichen, ohne fuehrende Null und ohne Leerzeichen im Bereich von int64 (Stellar SequenceNumber); ein bestehendes
// Konto hat nie 0. Alles andere (null, Text, Bruch, negativ, hexadezimal, zu gross, jede JSON-Zahl, Review SGH-5) ist
// unbekannt (null). Gemeinsam fuer die Klaerung (submitUnclear.js) und den Lebenszyklus
// (multisigLifecycle.js). Gleich wie skm_parse_account_sequence in api/submitUnclear.php.
const INT64_MAX = 9223372036854775807n;

/**
 * @param {unknown} value Rohwert der Konto-Sequence
 * @returns {bigint|null}
 */
function parseAccountSequence(value) {
  let text = '';
  // Review SGH-5: eine JSON-Zahl zaehlt nie (Horizon liefert die Sequence als Text; JSON.parse macht aus 100.0 und 1e2
  // die Zahl 100, PHP daraus float bzw. int). bigint nur fuer interne Werte, wie BigInteger in PHP.
  if (typeof value === 'string') text = value;
  else if (typeof value === 'bigint') text = value.toString();
  if (!/^[1-9][0-9]*$/.test(text) || text.length > 19) return null;
  const n = BigInt(text);
  return n <= INT64_MAX ? n : null;
}

module.exports = { parseAccountSequence };
