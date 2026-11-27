/**
 * Identitaetsmodus fuer Sendewege ausserhalb des Menues (LP-Dialoge, Claimable einloesen,
 * Sammel-Tausch). main.jsx meldet, ob eine M-Adresse geladen ist, und stellt den Hinweis
 * "Zum Basiskonto wechseln" bereit (Buendel 3, 27.11.). Menuepunkte laufen weiter ueber
 * requiresGAccount in accountMode.js.
 */
let active = false;
let onRequest = null;

export function setIdentityWriteState(isActive, requestHandler) {
  active = !!isActive;
  onRequest = typeof requestHandler === 'function' ? requestHandler : null;
}

export function isIdentityWriteBlocked() {
  return active;
}

/** true, wenn der Identitaetsmodus aktiv ist; dann ist der Hinweis angefordert und die Aktion entfaellt. */
export function blockIfIdentityMode() {
  if (!active) return false;
  onRequest?.();
  return true;
}
