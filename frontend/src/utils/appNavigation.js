// Navigation zwischen App-Shell (TopBar/Sidebar) und Main.
//
// Main haelt den State menuSelection. Die Shell oeffnet Ansichten ueber das
// bestehende Event stm:openMenu (inkl. Identity-Guard in handleMenuSelect).
// Ist Main gerade nicht gemountet (z.B. auf Quiz-, Lern- oder Rechtsseiten),
// wird die gewuenschte Ansicht vorgemerkt, zur Startroute navigiert und von
// Main beim Mounten uebernommen.

import {
  buildPath,
  isDiscoverPath,
  isGlossaryPath,
  isLessonQuizPath,
  isQuizAchievementsPath,
  isQuizDetailPath,
  isQuizIndexPath,
  isQuizRunPath,
  isQuizSettingsPath,
  isScamSimulatorPath,
  isStoryPath,
} from './basePath.js';
import { SIDEBAR_FOOTER_ITEMS, SIDEBAR_SECTIONS } from '../config/mainNavigation.js';
import { isOverlayPath, keepsMainMounted, requestNavigation, runWithoutPopStateGuard } from './navigationGuard.js';

export const MENU_CHANGED_EVENT = 'stm:menuChanged';
export const ACCOUNT_CHANGED_EVENT = 'stm:activeAccountChanged';

let mainMounted = false;
let pendingMainView = null;
let pendingTrustlineAsset = null;
let activeMainView = null;
let activeAccount = '';

export function setMainMounted(value) {
  mainMounted = !!value;
}

export function isMainMounted() {
  return mainMounted;
}

/** Liefert eine vorgemerkte Ansicht genau einmal. */
export function consumePendingMainView() {
  const next = pendingMainView;
  pendingMainView = null;
  return next;
}

/** Liefert das vorgemerkte Asset fuer "Trustline hinzufuegen" genau einmal. */
export function consumePendingTrustlineAsset() {
  const next = pendingTrustlineAsset;
  pendingTrustlineAsset = null;
  return next;
}

let pendingTradingAsset = null;

/**
 * Merkt ein Asset ({ code, issuer }) vor, das Token suchen und handeln beim naechsten
 * Oeffnen direkt sucht und auswaehlt (Handeln aus der Asset-Detailseite).
 */
export function setPendingTradingAsset(asset) {
  pendingTradingAsset = asset && asset.code && asset.issuer ? { code: String(asset.code), issuer: String(asset.issuer) } : null;
}

/** Liefert das vorgemerkte Trading-Asset genau einmal. */
export function consumePendingTradingAsset() {
  const next = pendingTradingAsset;
  pendingTradingAsset = null;
  return next;
}

/** Von Main aufgerufen, wenn sich menuSelection aendert. */
export function publishActiveMainView(selection) {
  activeMainView = selection || null;
  try {
    window.dispatchEvent(new CustomEvent(MENU_CHANGED_EVENT, { detail: activeMainView }));
  } catch { /* noop */ }
}

export function getActiveMainView() {
  return activeMainView;
}

/**
 * Von Main aufgerufen, wenn das geladene Konto wechselt (nur Public Key, nie Secrets).
 * Event-Detail hat dieselbe Form wie stm-session-secret-changed: { publicKey }.
 */
export function publishActiveAccount(publicKey) {
  activeAccount = String(publicKey || '');
  try {
    window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { publicKey: activeAccount } }));
  } catch { /* noop */ }
}

export function getActiveAccount() {
  return activeAccount;
}

/**
 * Navigiert per pushState und informiert Router/Listener. Mit angemeldetem
 * Navigationswaechter (utils/navigationGuard.js) erst nach Rueckfrage im Dialog der App:
 * Der Wechsel laeuft dann spaeter, nach Trotzdem verlassen, oder gar nicht.
 * onBeforeNavigate laeuft direkt vor dem Wechsel (nicht bei Bleiben).
 * @returns {boolean} true, wenn sofort navigiert wurde; false, wenn eine Rueckfrage offen ist
 *   oder der Nutzer bleibt
 */
export function navigateToPath(subpath, { rememberPrevPath = false, onBeforeNavigate } = {}) {
  let url;
  try { url = buildPath(subpath || ''); } catch { url = ''; }
  const current = typeof window !== 'undefined' ? window.location.pathname : '';
  const changes = !!url && current !== url;
  // Overlays (Glossar, Backup) liegen ueber Main: Oeffnen und Schliessen (zurueck auf die
  // Startroute von Main) laesst die aktuelle Ansicht gemountet, nur andere Routen nicht.
  const keepsMain = keepsMainMounted(current, url);
  const go = () => doNavigate(url, rememberPrevPath, onBeforeNavigate);
  if (changes && !keepsMain) return requestNavigation(go);
  go();
  return true;
}

function doNavigate(url, rememberPrevPath, onBeforeNavigate) {
  try { onBeforeNavigate?.(); } catch { /* noop */ }
  try {
    if (rememberPrevPath && window.sessionStorage) {
      window.sessionStorage.setItem('SKM_PREV_PATH', window.location.pathname);
    }
  } catch { /* noop */ }
  try {
    // Schon gefragt: das eigene popstate nicht noch einmal pruefen
    runWithoutPopStateGuard(() => {
      if (window.location.pathname !== url) {
        window.history.pushState({}, '', url);
      }
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  } catch { /* noop */ }
}


/**
 * Oeffnet eine Main-Ansicht (menuSelection) aus der Shell heraus. onBeforeNavigate: Vormerkung
 * fuer die Zielansicht, laeuft nur mit dem Wechsel (bei Bleiben nie).
 */
export function openMainView(id, { onBeforeNavigate } = {}) {
  if (!id) return;
  if (!mainMounted) {
    // Erst beim Wechsel vormerken: Bleibt der Nutzer, wird nichts spaeter ungefragt geoeffnet
    navigateToPath('', { onBeforeNavigate: () => { pendingMainView = id; onBeforeNavigate?.(); } });
    return;
  }
  // Glossar/Backup liegen als Overlay ueber Main: zuerst schliessen.
  if (typeof window !== 'undefined' && isOverlayPath(window.location.pathname)) {
    navigateToPath('');
  }
  try {
    const detail = typeof onBeforeNavigate === 'function' ? { id, before: onBeforeNavigate } : id;
    window.dispatchEvent(new CustomEvent('stm:openMenu', { detail }));
  } catch { /* noop */ }
}

/**
 * Oeffnet die Trustline-Seite mit dem Dialog "Trustline hinzufuegen" und
 * vorausgefuelltem Asset. Signiert wird dort, auf dem Weg der Trustline-Seite.
 */
export function openAddTrustline({ code, issuer }) {
  // Erst mit dem Wechsel vormerken (Review C5-3)
  openMainView('listAll', { onBeforeNavigate: () => { pendingTrustlineAsset = { code, issuer }; } });
}

/** Ermittelt den Sidebar-Eintrag einer eigenen Route (oder null). */
export function getActiveRouteItemId(pathname) {
  const p = String(pathname || '');
  try {
    if (isScamSimulatorPath(p)) return 'scamSimulator';
    if (isStoryPath(p)) return 'story';
    if (isDiscoverPath(p)) return 'discover';
    if (isGlossaryPath(p)) return 'glossary';
    if (
      isQuizIndexPath(p) ||
      isQuizDetailPath(p) ||
      isQuizRunPath(p) ||
      isQuizSettingsPath(p) ||
      isQuizAchievementsPath(p) ||
      isLessonQuizPath(p)
    ) return 'quiz';
    const norm = p.replace(/\/+$/, '');
    if (norm === buildPath('legal').replace(/\/+$/, '') || norm.endsWith('/legal')) return 'legal';
  } catch { /* noop */ }
  return null;
}

const ALL_SIDEBAR_ITEMS = [...SIDEBAR_SECTIONS.flatMap((s) => s.items), ...SIDEBAR_FOOTER_ITEMS];

/** Ordnet eine Main-Ansicht (menuSelection) dem passenden Sidebar-Eintrag zu. */
export function resolveMainItemId(selection) {
  const sel = selection || 'home';
  const match = ALL_SIDEBAR_ITEMS.find(
    (item) => item.kind === 'main' && (item.id === sel || (item.activeFor || []).includes(sel))
  );
  return match ? match.id : null;
}
