// Kontotyp einer Stellar-Adresse (SEP-23), Backend-Zwilling von
// frontend/src/utils/stellar/addressType.js (ADR 0012, C-Konten vorbereiten). PHP-Zwilling:
// api/addressKind.php. Beide laufen gegen test/assets/address-kinds.json.
//
// Der Kontotyp wird immer aus der Adresse abgeleitet und nie gespeichert. Alle Typen werden
// ueber StrKey des SDK geprueft, inkl. Checksumme.
const { StrKey } = require('@stellar/stellar-sdk');
const { trimEdgeChars } = require('./edgeTrim.js');

const ADDRESS_KINDS = Object.freeze({
  ACCOUNT: 'account',
  MUXED: 'muxed',
  CONTRACT: 'contract',
  MUXED_CONTRACT: 'muxedContract',
  INVALID: 'invalid',
});

/** @returns {'account'|'muxed'|'contract'|'muxedContract'|'invalid'} */
function classifyAddress(input) {
  const v = typeof input === 'string' ? input : '';
  if (!v) return ADDRESS_KINDS.INVALID;
  if (StrKey.isValidEd25519PublicKey(v)) return ADDRESS_KINDS.ACCOUNT;
  if (StrKey.isValidMed25519PublicKey(v)) return ADDRESS_KINDS.MUXED;
  if (StrKey.isValidContract(v)) return ADDRESS_KINDS.CONTRACT;
  if (StrKey.isValidMuxedContract(v)) return ADDRESS_KINDS.MUXED_CONTRACT;
  return ADDRESS_KINDS.INVALID;
}

/** G-Adresse zu einer G- oder M-Adresse (M: die ersten 32 Byte), sonst null. */
function baseAccountOf(input) {
  const kind = classifyAddress(input);
  if (kind === ADDRESS_KINDS.ACCOUNT) return input;
  if (kind === ADDRESS_KINDS.MUXED) {
    return StrKey.encodeEd25519PublicKey(StrKey.decodeMed25519PublicKey(input).subarray(0, 32));
  }
  return null;
}

/** Nur G-Adressen, mit Pruefsumme. */
function isClassicAccount(input) {
  return classifyAddress(input) === ADDRESS_KINDS.ACCOUNT;
}

/** C- und W-Adressen (Contract, muxed Contract seit Protocol 30 / CAP-84). */
function isContractAddress(input) {
  const kind = classifyAddress(input);
  return kind === ADDRESS_KINDS.CONTRACT || kind === ADDRESS_KINDS.MUXED_CONTRACT;
}

// Gleiche Zeichen wie trim() in PHP (Leerzeichen, \t, \n, \r, NUL, \x0B), damit beide Backends
// Adressen gleich trimmen. Unicode-Leerzeichen (NBSP, BOM, U+2028) und \f bleiben stehen und machen
// die Adresse ungueltig, wie in PHP. Vorher in services/federationService.js (Review B-1).
// SGC-18: linear statt /^[...]+|[...]+$/g (quadratisch bei langer innerer Leerstelle, z. B. FEDERATION_SERVER-Wert
// oder accountId im JSON-Body, beide vor der Laengenpruefung).
const ASCII_TRIM_CHARS = ' \t\n\r\0\x0B';
function asciiTrim(value) {
  return trimEdgeChars(value, ASCII_TRIM_CHARS);
}

module.exports = {
  ADDRESS_KINDS,
  asciiTrim,
  classifyAddress,
  baseAccountOf,
  isClassicAccount,
  isContractAddress,
};
