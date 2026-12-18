// Favoriten der Wallet-Seite (Michael 18.12.2026): Assets und Pool-Anteile, die auch bei eingeklappter Assets-Karte
// sichtbar bleiben. Je Konto und Netz, nur in diesem Browser (localStorage), nie an einen Server. Ein Favorit ist eine
// Markierung des Nutzers, keine Aussage von SKM ueber das Token (AGENTS.md Regel 4).
// Gespeichert als { "<NETZ>:<G-Konto>": ["CODE:ISSUER" | "pool:<id>", ...] } unter FAVORITES_KEY. Unlesbare oder
// unbekannte Eintraege werden verworfen; je Konto hoechstens MAX_PER_ACCOUNT, insgesamt hoechstens MAX_ACCOUNTS Konten.
import { StrKey } from '@stellar/stellar-sdk';

export const FAVORITES_KEY = 'skm.wallet.favorites.v1';
export const MAX_PER_ACCOUNT = 200;
export const MAX_ACCOUNTS = 100;

const ASSET_KEY = /^[A-Za-z0-9]{1,12}:(G[A-Z2-7]{55})$/;
const POOL_KEY = /^pool:[0-9a-f]{64}$/;

/** Gueltiger Schluessel wie in computeWalletSummary (CODE:ISSUER oder pool:<id>). */
export function isFavoriteKey(key) {
  if (typeof key !== 'string') return false;
  if (POOL_KEY.test(key)) return true;
  const m = ASSET_KEY.exec(key);
  return !!m && StrKey.isValidEd25519PublicKey(m[1]);
}

function scopeOf(network, publicKey) {
  if (!network || !StrKey.isValidEd25519PublicKey(String(publicKey || ''))) return '';
  return `${String(network)}:${publicKey}`;
}

function readAll(storage) {
  try {
    const raw = storage?.getItem(FAVORITES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function storageOf(storage) {
  if (storage) return storage;
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

/** Favoriten eines Kontos in einem Netz als Set (leer bei fehlendem oder unlesbarem Speicher). */
export function readFavorites(network, publicKey, storage) {
  const scope = scopeOf(network, publicKey);
  if (!scope) return new Set();
  const list = readAll(storageOf(storage))[scope];
  return new Set(Array.isArray(list) ? list.filter(isFavoriteKey).slice(0, MAX_PER_ACCOUNT) : []);
}

/**
 * Schaltet einen Favoriten um und speichert. Gibt das neue Set zurueck; ungueltiger Schluessel oder Konto: unveraendert.
 * Leere Listen werden entfernt; bei mehr als MAX_ACCOUNTS Konten fallen die aeltesten Eintraege weg.
 */
export function toggleFavorite(network, publicKey, key, storage) {
  const scope = scopeOf(network, publicKey);
  const current = readFavorites(network, publicKey, storage);
  if (!scope || !isFavoriteKey(key)) return current;
  if (current.has(key)) current.delete(key);
  else if (current.size < MAX_PER_ACCOUNT) current.add(key);
  const store = storageOf(storage);
  const all = readAll(store);
  delete all[scope];
  if (current.size > 0) all[scope] = [...current];
  const scopes = Object.keys(all);
  for (const old of scopes.slice(0, Math.max(0, scopes.length - MAX_ACCOUNTS))) delete all[old];
  try { store?.setItem(FAVORITES_KEY, JSON.stringify(all)); } catch { /* Speicher voll oder gesperrt: nur fuer diese Sitzung */ }
  return current;
}
