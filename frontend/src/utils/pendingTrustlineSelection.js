import { trustlineAssetKey } from './stellar/poolTrustlineUsage.js';

// Vorauswahl aus "Trustlines vergleichen" fuer "Meine Trustlines" (TO-8, Review T8-1 bis T8-3).
// Der Vergleich gibt nur Schluessel (CODE:ISSUER) und den Besitzer (Netz:Konto) weiter. main.jsx merkt sie vor und
// uebernimmt sie erst, wenn Meine Trustlines offen ist und die Liste fuer genau diesen Besitzer geladen ist. Aufgeloest
// wird gegen diese Liste: was dort fehlt oder Bestand hat, faellt weg. Konto- oder Netzwechsel und eine abgebrochene
// Navigation verwerfen die Vormerkung, damit keine Auswahl ohne Besitzer zurueckbleibt.

/** Besitzer einer Auswahl: "<Netz>:<G...>", leer ohne Konto. */
export function selectionOwner(network, publicKey) {
  return publicKey ? `${network}:${publicKey}` : '';
}

/**
 * Naechster Schritt fuer eine Vormerkung { owner, keys }:
 *   'none'  keine Vormerkung
 *   'drop'  verwerfen (anderer Besitzer, kein Konto, Ansicht ist nicht Meine Trustlines)
 *   'wait'  Meine Trustlines offen, Liste fuer diesen Besitzer noch nicht geladen
 *   'apply' uebernehmen
 */
export function pendingSelectionStep(pending, { owner, menuSelection, loadedOwner }) {
  if (!pending) return 'none';
  if (!owner || pending.owner !== owner) return 'drop';
  if (menuSelection !== 'listAll') return 'drop';
  if (loadedOwner !== owner) return 'wait';
  return 'apply';
}

/** Die Trustlines der geladenen Liste zu den vorgemerkten Schluesseln, nur mit Bestand 0 (Regel wie Meine Trustlines). */
export function resolvePendingSelection(keys, trustlines) {
  const wanted = new Set(Array.isArray(keys) ? keys : []);
  return (Array.isArray(trustlines) ? trustlines : []).filter(
    (tl) => wanted.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)) && parseFloat(tl.assetBalance) === 0,
  );
}
