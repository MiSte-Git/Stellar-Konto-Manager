// F-4 (Review Fable): Die Eingabe-Historie speichert keinen Secret Key. writeHistoryArray laesst solche
// Eintraege weg, readHistoryArray filtert den Altbestand und schreibt die bereinigte Liste einmal zurueck.
// Gilt fuer jeden Schluessel, ueber den diese beiden Funktionen laufen (alle TEXT_INPUT_HISTORY_KEYS).
import { containsSecretKey } from './secretKeyDetection.js';

export const RECENT_WALLETS_KEY = 'recentWallets';
export const PAYMENT_RECIPIENT_HISTORY_KEY = 'stm.hist.recipients';
export const PAYMENT_AMOUNT_HISTORY_KEY = 'stm.hist.amounts';
export const PAYMENT_MEMO_HISTORY_KEY = 'stm.hist.memos';
export const TEXT_INPUT_HISTORY_KEYS = [
  RECENT_WALLETS_KEY,
  PAYMENT_RECIPIENT_HISTORY_KEY,
  PAYMENT_AMOUNT_HISTORY_KEY,
  PAYMENT_MEMO_HISTORY_KEY,
];
export const INPUT_HISTORY_CHANGED_EVENT = 'skm:input-history-changed';

export function emitInputHistoryChanged(keys = TEXT_INPUT_HISTORY_KEYS) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(INPUT_HISTORY_CHANGED_EVENT, { detail: { keys } }));
}

// Steckt in einem Eintrag ein Secret Key? Strings direkt, Objekte (recentWallets: { publicKey, ... }) ueber
// ihre JSON-Form, damit jedes Feld zaehlt.
export function historyEntryContainsSecret(entry) {
  if (entry === null || entry === undefined) return false;
  if (typeof entry === 'string' || typeof entry === 'number') return containsSecretKey(entry);
  try {
    return containsSecretKey(JSON.stringify(entry));
  } catch {
    return false;
  }
}

const withoutSecrets = (list) => list.filter((entry) => !historyEntryContainsSecret(entry));

export function readHistoryArray(key) {
  if (typeof window === 'undefined') return [];
  let raw;
  try {
    raw = JSON.parse(window.localStorage.getItem(key) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const clean = withoutSecrets(raw);
  // Altbestand: bereinigte Liste einmal zurueckschreiben, still (kein Event, also keine Schleife ueber die
  // Listener, die bei einem Event selbst neu lesen). Andere Tabs bekommen das storage-Event des Browsers,
  // lesen neu und finden nichts mehr zum Bereinigen.
  if (clean.length !== raw.length) writeHistoryArray(key, clean, { silent: true });
  return clean;
}

export function writeHistoryArray(key, list, { silent = false } = {}) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(withoutSecrets(Array.isArray(list) ? list : [])));
  } catch {
    /* noop */
  }
  if (!silent) emitInputHistoryChanged([key]);
}

// exact: nur den genau gleichen Wert entfernen (Memo-Verlauf mit Leerraum am Rand, Review SFR-5).
export function removeHistoryValue(key, value, { exact = false } = {}) {
  const target = exact ? String(value ?? '') : String(value || '').trim();
  if (!target.trim()) return [];
  const next = readHistoryArray(key).filter((entry) => (exact ? String(entry ?? '') : String(entry || '').trim()) !== target);
  writeHistoryArray(key, next);
  return next;
}

export function removeRecentWallet(publicKey) {
  const target = String(publicKey || '').trim();
  if (!target) return [];
  const next = readHistoryArray(RECENT_WALLETS_KEY).filter((entry) => {
    if (typeof entry === 'string') return entry.trim() !== target;
    const value = String(entry?.publicKey || entry?.address || entry?.value || '').trim();
    return value !== target;
  });
  writeHistoryArray(RECENT_WALLETS_KEY, next);
  return next;
}

export function clearHistoryKey(key) {
  writeHistoryArray(key, []);
}

export function clearAllTextInputHistories() {
  if (typeof window === 'undefined') return;
  for (const key of TEXT_INPUT_HISTORY_KEYS) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* noop */
    }
  }
  emitInputHistoryChanged(TEXT_INPUT_HISTORY_KEYS);
}
