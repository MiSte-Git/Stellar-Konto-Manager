// Home-Domain eines Issuers fuer den Filter nach Domain (Wallet-Startseite, Token suchen Modus Im Konto).
// Quelle ist das Issuer-Konto bei Horizon (home_domain), im gewaehlten Netz. Die Domain traegt das Konto
// selbst ein; sie wird nur angezeigt und zum Filtern genutzt, nie als Beleg fuer den Herausgeber.
//
// Speicher-Cache je Netz und Issuer (nichts gespeichert): Treffer bis zum Neuladen der Seite, Fehler
// ERROR_TTL_MS lang, damit ein kurzer Ausfall nicht dauerhaft "nicht pruefbar" bleibt. Gleiche laufende
// Abfragen werden geteilt. Konto nicht im Netz (404): leere Domain (Fakt, kein Fehler).
import { getHorizonServerForNetwork } from './stellarUtils.js';
import { isNotFoundError } from './memoRequired.js';
import { isClassicAccount } from './addressType.js';

export const ERROR_TTL_MS = 60 * 1000;
const MAX_ENTRIES = 2000;
const cache = new Map(); // key -> { status: 'ok', domain } | { status: 'error', at }
const inflight = new Map();

const keyOf = (network, issuer) => `${network}:${issuer}`;

/** Bekannter Stand: { status: 'ok', domain } oder { status: 'error' }, sonst null (noch nicht geladen). */
export function cachedIssuerHomeDomain(network, issuer) {
  const entry = cache.get(keyOf(network, issuer));
  if (!entry) return null;
  if (entry.status === 'error' && Date.now() - entry.at > ERROR_TTL_MS) {
    cache.delete(keyOf(network, issuer));
    return null;
  }
  return entry;
}

function remember(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

// Nur ASCII-Hostnamen in Kleinschreibung; alles andere gilt als leer (kein Treffer, keine Anzeige von
// Steuerzeichen oder Doppelgaengern aus einem fremden Konto).
export function cleanHomeDomain(raw) {
  const d = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!d || d.length > 253 || !/^[a-z0-9.-]+$/.test(d)) return '';
  return d;
}

/** Laedt die Home-Domain (Promise<{ status, domain? }>). server nur fuer Tests. */
export function loadIssuerHomeDomain(network, issuer, { server } = {}) {
  if (!isClassicAccount(issuer)) return Promise.resolve({ status: 'error' });
  const key = keyOf(network, issuer);
  const known = cachedIssuerHomeDomain(network, issuer);
  if (known) return Promise.resolve(known);
  if (inflight.has(key)) return inflight.get(key);
  const run = (async () => {
    try {
      const horizon = server || getHorizonServerForNetwork(network);
      const account = await horizon.loadAccount(issuer);
      const entry = { status: 'ok', domain: cleanHomeDomain(account?.home_domain ?? account?.homeDomain) };
      remember(key, entry);
      return entry;
    } catch (err) {
      if (isNotFoundError(err)) {
        const entry = { status: 'ok', domain: '' };
        remember(key, entry);
        return entry;
      }
      const entry = { status: 'error', at: Date.now() };
      remember(key, entry);
      return entry;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, run);
  return run;
}

/** Nur fuer Tests. */
export function clearIssuerHomeDomainCache() {
  cache.clear();
  inflight.clear();
}
