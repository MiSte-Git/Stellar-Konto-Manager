// Stellar secret keys the user opts to "remember for this session" are kept in
// sessionStorage (cleared when the tab/browser closes), but AES-GCM-encrypted
// at rest (analogous to the memo-field encryption in db/indexedDbClient.js).
//
// The encryption key lives ONLY in memory (a module-level variable, never
// written to sessionStorage/localStorage/IndexedDB) and is regenerated on
// every page load. This is intentionally stricter than plain tab-close
// cleanup: a full page reload also invalidates every previously-stored
// secret, since the key needed to decrypt them no longer exists anywhere -
// decryptSecret() treats that failure the same as "no secret stored" (the
// user is simply prompted to re-enter it), never as an error.
//
// None of this protects against an XSS attacker running JS on this page -
// such an attacker can call these same exported functions and decrypt
// exactly like the app itself does. It protects against casual/non-JS
// inspection of the raw storage (devtools "Application" tab, browser
// profile/disk access, extensions reading storage without executing page
// JS) and, via the inactivity timeout below, shortens how long a forgotten,
// unattended tab keeps a usable secret around at all.

import { readStoredNetworkId, normalizeNetworkId } from '../config/networks.js';
import { clearSendPaymentDraft } from './sendPaymentDraft.js';

// Gemerkte Keys sind ans Netz gebunden: Der Speicherschluessel lautet
// stm.session.secrets.<NETZ>.<Konto>. Ein auf Testnet gemerkter Key ist auf Mainnet
// unsichtbar (und umgekehrt), bei jedem Lesen, Suchen und Zaehlen. Das Netz ist das
// globale Netz (SKM_NETWORK), gelesen im Moment des Aufrufs.
const MAP_PREFIX = 'stm.session.secrets.';
const LEGACY_PREFIX = 'stm.session.secret.'; // nur noch zum Loeschen alter Eintraege
const ENC_PREFIX = 'enc1:';
const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;

let _encryptionKeyPromise = null;

// Thrown by encryptSecret() when crypto.subtle is unavailable (e.g. a
// non-secure origin such as plain http over a LAN IP - the Web Crypto API is
// only exposed in secure contexts). Callers MUST NOT fall back to storing the
// secret in plaintext when this is thrown; they should surface
// secretKey:remember.insecureContextError to the user instead and simply not
// remember the secret for this session.
export class InsecureCryptoContextError extends Error {
  constructor() {
    super('sessionSecrets.insecureContext');
    this.name = 'InsecureCryptoContextError';
  }
}

function requireSubtleCrypto() {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new InsecureCryptoContextError();
  }
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Sperr-Epoche (Review M-1/M-2): jedes Sperren (Schloss, Inaktivitaet, Seitenstart) zaehlt hoch. Ein Ablauf, der vor
// der Sperre begann, darf danach weder merken noch vorbelegen. Nie ein Secret, nur ein Zaehler.
let _lockEpoch = 0;
export function getLockEpoch() {
  return _lockEpoch;
}

function getEncryptionKey() {
  if (!_encryptionKeyPromise) {
    // extractable: false - this key is never meant to leave memory, not even via export.
    _encryptionKeyPromise = crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  return _encryptionKeyPromise;
}

/**
 * Encrypts a secret for storage. Empty values stay empty (no crypto overhead).
 * Fails closed: if crypto.subtle is unavailable (non-secure origin, very old
 * browser), this throws InsecureCryptoContextError instead of returning the
 * plaintext secret - a caller that can't encrypt a secret key must not store
 * it at all.
 */
async function encryptSecret(plaintext) {
  const s = String(plaintext ?? '');
  if (!s) return '';
  requireSubtleCrypto();
  const key = await getEncryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(s));
  return ENC_PREFIX + bytesToBase64(iv) + ':' + bytesToBase64(new Uint8Array(ct));
}

/**
 * Decrypts a stored secret. Legacy/plaintext values (pre-encryption entries,
 * or entries from before a page reload wiped the in-memory key) pass through
 * as empty - the caller sees "no secret" and re-prompts, never a crash.
 * F-12 (Review Fable): Ein Eintrag ohne enc1:-Praefix ergibt leer, nie den Klartext. Vorher kam er
 * unveraendert zurueck, entgegen diesem Kommentar. readEncryptedMap entfernt solche Eintraege zusaetzlich.
 */
async function decryptSecret(stored) {
  const s = String(stored ?? '');
  if (!s) return '';
  if (!s.startsWith(ENC_PREFIX)) return '';
  try {
    const [ivB64, ctB64] = s.slice(ENC_PREFIX.length).split(':');
    const key = await getEncryptionKey();
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(ivB64) }, key, base64ToBytes(ctB64));
    return new TextDecoder().decode(plain);
  } catch {
    return ''; // wrong/missing key (e.g. after a reload) or corrupted data → fail safe
  }
}

function currentNetwork() {
  return readStoredNetworkId();
}

function mapKeyFor(network, accountPublicKey) {
  return `${MAP_PREFIX}${network}.${accountPublicKey}`;
}

function readRawMap(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

const isEncryptedEntry = (value) => typeof value === 'string' && value.startsWith(ENC_PREFIX);

/**
 * Returns the stored map of signerPublicKey -> encrypted secret, without decrypting anything.
 * F-12: Altbestand ohne enc1:-Praefix (Klartext oder Fremdes) gilt als nicht gemerkt und wird beim Lesen
 * entfernt; bleibt nichts, faellt der ganze Eintrag weg. Still, ohne Event: Wer das Event auswertet, liest
 * ohnehin ueber diese Funktion und sieht schon den bereinigten Stand.
 */
function readEncryptedMap(accountPublicKey) {
  if (!accountPublicKey) return {};
  const key = mapKeyFor(currentNetwork(), accountPublicKey);
  const raw = readRawMap(key);
  if (!raw) return {};
  const entries = Object.entries(raw);
  const clean = Object.fromEntries(entries.filter(([, value]) => isEncryptedEntry(value)));
  if (Object.keys(clean).length !== entries.length) {
    try {
      if (Object.keys(clean).length) sessionStorage.setItem(key, JSON.stringify(clean));
      else sessionStorage.removeItem(key);
    } catch { /* noop */ }
  }
  return clean;
}

// Informs UI (status chip in the top bar, Main) that stored secrets changed.
// The event never carries secret material - only the affected public key, if known.
function emitSecretChanged(publicKey) {
  try {
    window.dispatchEvent(new CustomEvent('stm-session-secret-changed', { detail: publicKey ? { publicKey } : {} }));
  } catch { /* noop */ }
}

/** Public keys of all accounts with an entry for the CURRENT network (names only, no content check). */
function listStoredAccounts() {
  const accounts = new Set();
  const prefix = `${MAP_PREFIX}${currentNetwork()}.`;
  try {
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && key.startsWith(prefix)) accounts.add(key.slice(prefix.length));
    }
  } catch { /* noop */ }
  accounts.delete('');
  return [...accounts];
}

/**
 * Looks up the encrypted secret of one signer. A signer's secret is the same
 * whichever account it was remembered under (e.g. B's key remembered while
 * paying from multisig account A), so the given account is checked first and
 * every other account of this session after that. Never decrypts.
 */
function findEncryptedSignerSecret(accountPublicKey, signerPublicKey) {
  if (!signerPublicKey) return '';
  const direct = accountPublicKey ? readEncryptedMap(accountPublicKey)[signerPublicKey] : '';
  if (direct) return direct;
  for (const account of listStoredAccounts()) {
    if (account === accountPublicKey) continue;
    const enc = readEncryptedMap(account)[signerPublicKey];
    if (enc) return enc;
  }
  return '';
}

export async function getSessionSecrets(accountPublicKey) {
  const encrypted = readEncryptedMap(accountPublicKey);
  const entries = await Promise.all(
    Object.entries(encrypted).map(async ([pk, enc]) => [pk, await decryptSecret(enc)])
  );
  return Object.fromEntries(entries.filter(([, sec]) => !!sec));
}

// Existence/count checks never need the plaintext, so these stay synchronous.
export function hasSessionSecrets(accountPublicKey) {
  return Object.keys(readEncryptedMap(accountPublicKey)).length > 0;
}

export function getSessionSecretCount(accountPublicKey) {
  return Object.keys(readEncryptedMap(accountPublicKey)).length;
}

export async function getSessionSecret(accountPublicKey, signerPublicKey, network) {
  const net = currentNetwork();
  if (network !== undefined && normalizeNetworkId(network) !== net) return '';
  const epoch = _lockEpoch;
  if (!accountPublicKey || !signerPublicKey) return '';
  const encrypted = findEncryptedSignerSecret(accountPublicKey, signerPublicKey);
  if (!encrypted) return '';
  const secret = await decryptSecret(encrypted);
  return currentNetwork() === net && _lockEpoch === epoch ? secret : '';
}

/**
 * Public keys of all signers whose secret can sign for this account right now:
 * every signer remembered under the account itself, plus the account's own
 * master key if it was remembered under another account. Sync, never decrypts.
 * Used by the status chip so it agrees with what getSessionSecret() finds.
 */
export function getUsableSignerKeys(accountPublicKey) {
  if (!accountPublicKey) return [];
  const signers = new Set(Object.keys(readEncryptedMap(accountPublicKey)));
  if (!signers.has(accountPublicKey) && findEncryptedSignerSecret(accountPublicKey, accountPublicKey)) {
    signers.add(accountPublicKey);
  }
  return [...signers];
}

// network (optional): das Netz, in dem der Ablauf begann. Ist das globale Netz beim Speichern
// ein anderes, wird nichts gespeichert (false), damit ein Key nie unter dem falschen Netz landet.
// lockEpoch: die Epoche vor dem Lesen der vorhandenen Keys oder bei einem direkten Aufruf die aktuelle.
// isStale (optional): Pruefung des Aufrufers (z. B. Netzwechsel hin und zurueck seit dem Start, Review SFX-6),
// vor dem Start und nach dem asynchronen Verschluesseln; true heisst nichts speichern.
export async function setSessionSecrets(accountPublicKey, secretsMap, network, lockEpoch = _lockEpoch, { isStale } = {}) {
  if (!accountPublicKey || lockEpoch !== _lockEpoch) return false;
  if (typeof isStale === 'function' && isStale()) return false;
  const net = currentNetwork();
  if (network !== undefined && normalizeNetworkId(network) !== net) return false;
  const entries = Object.entries(secretsMap || {}).filter(([pk, sec]) => pk && sec);
  const mapKey = mapKeyFor(net, accountPublicKey);
  try {
    if (!entries.length) {
      sessionStorage.removeItem(mapKey);
      emitSecretChanged(accountPublicKey);
      return false;
    }
    const encryptedEntries = await Promise.all(
      entries.map(async ([pk, sec]) => [pk, await encryptSecret(sec)])
    );
    // Das Verschluesseln ist asynchron: Netz zwischenzeitlich gewechselt oder gesperrt, dann nichts speichern.
    if (currentNetwork() !== net || _lockEpoch !== lockEpoch) return false;
    if (typeof isStale === 'function' && isStale()) return false;
    sessionStorage.setItem(mapKey, JSON.stringify(Object.fromEntries(encryptedEntries)));
    emitSecretChanged(accountPublicKey);
    return true;
  } catch (e) {
    // Fail-closed (no plaintext fallback): let the caller know encryption
    // wasn't possible at all, instead of silently reporting success/no-op.
    if (e instanceof InsecureCryptoContextError) throw e;
    return false;
  }
}

export async function rememberSessionSecrets(accountPublicKey, collected, network, lockEpoch = _lockEpoch, { isStale } = {}) {
  if (!accountPublicKey || lockEpoch !== _lockEpoch) return false;
  if (typeof isStale === 'function' && isStale()) return false;
  const net = currentNetwork();
  if (network !== undefined && normalizeNetworkId(network) !== net) return false;
  const next = {};
  for (const entry of (collected || [])) {
    const kp = entry?.keypair;
    const pk = kp?.publicKey?.();
    const sec = kp?.secret?.();
    if (pk && sec) next[pk] = sec;
  }
  if (!Object.keys(next).length) return false;
  const current = await getSessionSecrets(accountPublicKey);
  // SKM-02: Das Lesen entschlüsselt asynchron. Zum Schreiben gilt weiterhin dieselbe Sperr-Epoche.
  return setSessionSecrets(accountPublicKey, { ...current, ...next }, net, lockEpoch, { isStale });
}

/**
 * Gemerkte Secrets fuer genau diese Signer, egal unter welchem Konto sie gemerkt wurden (ein Signer-Key ist
 * derselbe, ob er unter dem Multisig-Konto oder unter seinem eigenen Konto gemerkt wurde). Reihenfolge wie
 * signerKeys (Aufrufer sortieren nach Gewicht). Fuer die Vorbelegung des Key-Dialogs: Welche Signer zaehlen
 * (interaktiv, Gewicht > 0), entscheidet der Aufrufer; der Dialog prueft jeden Key vor dem Signieren erneut.
 * network (optional): Netz des Ablaufs. Ist es nicht das aktuelle Netz, kommt nichts zurueck (gemerkte Keys
 * sind ans Netz gebunden). Unlesbare Eintraege fallen weg. Nie wirft die Funktion.
 */
export async function getRememberedSecretsFor(accountPublicKey, signerKeys, network) {
  const epoch = _lockEpoch;
  try {
    if (network !== undefined && normalizeNetworkId(network) !== currentNetwork()) return [];
    const keys = [...new Set((Array.isArray(signerKeys) ? signerKeys : []).filter((k) => typeof k === 'string' && k))];
    const out = [];
    for (const signerKey of keys) {
      const enc = findEncryptedSignerSecret(accountPublicKey, signerKey);
      if (!enc) continue;
      const sec = await decryptSecret(enc);
      if (sec) out.push(sec);
    }
    if (network !== undefined && normalizeNetworkId(network) !== currentNetwork()) return [];
    // Waehrend des Entschluesselns gesperrt: nichts vorbelegen.
    if (_lockEpoch !== epoch) return [];
    return out;
  } catch {
    return [];
  }
}

/**
 * Merkt die Keys eines erfolgreichen Ablaufs, wenn der Haken gesetzt war. Wirft nie: Scheitert das Merken,
 * ist der Ablauf trotzdem erfolgreich. Rueckgabe 'insecure', wenn Web Crypto fehlt (kein Klartext-Fallback,
 * der Aufrufer zeigt secretKey:remember.insecureContextError), sonst true oder false.
 * network: Netz des Ablaufs; null (unbekannt) merkt nichts, ohne Angabe das aktuelle Netz.
 * lockEpoch: getLockEpoch() beim Bestaetigen. Wurde seither gesperrt, wird nichts gemerkt (Review M-1).
 * isStale (optional): Pruefung des Aufrufers bis in den Schreibvorgang (Review SFX-6), siehe setSessionSecrets.
 */
export async function rememberAfterSuccess(accountPublicKey, collected, remember, network, lockEpoch, { isStale } = {}) {
  if (!remember) return false;
  try {
    return await rememberSessionSecrets(accountPublicKey, collected, network, lockEpoch, { isStale });
  } catch (e) {
    if (e instanceof InsecureCryptoContextError) return 'insecure';
    return false;
  }
}

// Number of accounts that currently have at least one secret remembered in this
// session. Counts an account only if its entry actually holds signer entries
// (same check as hasSessionSecrets), so empty or malformed entries under the
// same prefix don't fake a stored secret. Never decrypts anything.
export function getSessionSecretAccountCount() {
  return listStoredAccounts().filter((pk) => hasSessionSecrets(pk)).length;
}

// Wipes every remembered secret across all accounts. Used by the global
// inactivity timeout below and by the explicit lock button in the top bar -
// both mean "this session must not be able to sign anything anymore", for any
// account, not just the one that happens to be active.
// Wird bei jedem Sperren gesendet (Schloss, Inaktivitaets-Timeout), auch wenn nichts gespeichert
// war: Ansichten, die einen eingegebenen Key nur im Speicher halten, verwerfen ihn dann.
export const SESSION_LOCKED_EVENT = 'skm:session-locked';

export function clearAllSessionSecrets() {
  // Gesperrt heisst auch: kein Zahlungsentwurf kommt nach dem naechsten Einhaengen zurueck.
  clearSendPaymentDraft();
  // Vor dem Event: Wer darauf reagiert, sieht schon die neue Epoche. Neuer AES-Schluessel ab jetzt, damit vor der
  // Sperre gelesene Eintraege nicht mehr entschluesselbar sind.
  _lockEpoch += 1;
  _encryptionKeyPromise = null;
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SESSION_LOCKED_EVENT));
  } catch { /* noop */ }
  try {
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key && (key.startsWith(MAP_PREFIX) || key.startsWith(LEGACY_PREFIX))) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => sessionStorage.removeItem(key));
    return keysToRemove.length > 0;
  } catch {
    return false;
  }
}

// --- Inactivity timeout (15 minutes) ----------------------------------------
// Self-initializes once this module is first imported (ES modules are
// evaluated only once per page, however many places import it), so no
// wiring is needed at the app's call sites.
let _inactivityTimer = null;

function armInactivityTimer() {
  if (_inactivityTimer) clearTimeout(_inactivityTimer);
  _inactivityTimer = setTimeout(() => {
    if (clearAllSessionSecrets()) emitSecretChanged();
  }, INACTIVITY_TIMEOUT_MS);
}

function initInactivityWatcher() {
  if (typeof window === 'undefined' || typeof sessionStorage === 'undefined') return;
  // Fresh in-memory key on every page load: anything already in sessionStorage
  // now (reload, duplicated tab, legacy plaintext entries) can no longer be
  // decrypted, or must not be used in plaintext. Remove it so the status chip
  // never reports secrets that cannot actually sign.
  clearAllSessionSecrets();
  const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'touchstart', 'scroll'];
  let lastReset = 0;
  const onActivity = () => {
    const now = Date.now();
    if (now - lastReset < 1000) return; // throttle - no need to rearm on every keystroke
    lastReset = now;
    armInactivityTimer();
  };
  ACTIVITY_EVENTS.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true }));
  armInactivityTimer();
}

initInactivityWatcher();
