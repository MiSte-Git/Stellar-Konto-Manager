// Navigationswaechter fuer Seiten mit Zustand, der nicht verloren gehen darf (z. B. die
// erzeugten Schluessel auf "Neues Konto erstellen").
//
// Eine Seite meldet sich mit useNavigationGuard(aktiv, text) an. Solange ein Waechter
// angemeldet ist, fragt ein Dialog der App (components/NavigationGuardDialog.jsx, KS-9) nach:
// Bleiben (Anfangsfokus) oder Trotzdem verlassen. Die Rueckfrage ist asynchron: Der Wechsel
// wird angehalten und erst nach Trotzdem verlassen ausgefuehrt (requestNavigation).
// Ist kein Dialog angemeldet oder schon einer offen, bleibt die Seite (fail-closed).
// - Menuewechsel in main.jsx (setMenuSelection) fragt per requestNavigation() nach.
// - Wechsel auf eigene Routen (navigateToPath in appNavigation.js) fragt nach.
// - Browser-Zurueck/Vor innerhalb der App (popstate): Der Browser geht sofort an den alten
//   Eintrag zurueck, ohne einen neuen anzulegen, und das Ereignis erreicht Router und Main
//   nicht. Nach Trotzdem verlassen wird das Ziel erneut angesteuert.
// - Klicks auf Links innerhalb der App (React-Router-Link, <a href> gleicher Origin unter der
//   Basis der App, ohne target, ohne Modifier-Taste) werden in der Capture-Phase angehalten,
//   bevor Router oder Browser navigieren (KS-6), und nach Trotzdem verlassen ausgefuehrt.
// - Overlays ueber Main (Glossar, Backup) lassen die Seite gemountet: keine Rueckfrage, auch
//   nicht beim Schliessen zurueck auf die Route, von der aus das Overlay geoeffnet wurde.
// - Nur der Anker aendert sich (#...): gleiche Ansicht, keine Rueckfrage.
// - Reload, Tab schliessen und Verlassen der App: beforeunload-Warnung des Browsers.
//
// Damit Abbrechen den alten Eintrag ohne neuen Eintrag wiederherstellen kann, bekommt jeder
// Eintrag der App eine laufende Nummer (__skmIdx im history.state, bestehender State bleibt).
//
// Der Waechter speichert nichts, er haelt nur die Seite gemountet.
import { useEffect, useRef } from 'react';
import { buildPath, isGlossaryPath, isSettingsBackupPath } from './basePath.js';

const IDX_KEY = '__skmIdx';
const guards = []; // { id, getMessage }
let nextId = 1;
// Eintrag, den die Ansicht gerade zeigt (zuletzt bestaetigt oder ohne Waechter erreicht)
let lastUrl = '';
let lastIdx = null;
let lastState = null;
// Pfad, von dem aus das offene Overlay geoeffnet wurde (nur mit Waechter gemerkt, dann liegt
// darunter sicher Main mit der bewachten Seite). Schliessen dorthin laesst Main gemountet.
let overlayOrigin = null;
let bypassPopState = 0;
// Abbrechen per history.go laeuft asynchron: das zugehoerige popstate nicht pruefen. Kommt
// es nicht (go ohne Wirkung), verfaellt die Erwartung, damit ein spaeteres popstate auf einen
// Eintrag gleicher Nummer nicht verschluckt wird.
let restoringIdx = null;
let restoringTimer = null;
export const RESTORE_TIMEOUT_MS = 1000;
// Nach einer bestaetigten Rueckfrage gilt sie fuer den Rest dieses Ereignisses (z. B.
// popstate-Waechter und danach setMenuSelection in main.jsx), damit nicht doppelt gefragt wird.
let approvedUntilNextTask = false;
// Nach Trotzdem verlassen ein Schritt per history.go auf das Ziel: dieses popstate durchlassen.
let leavingIdx = null;
let leavingTimer = null;
// Verlassen, das auf den Rueckweg des Abbrechens wartet (sonst kaeme der Rueckweg danach).
let afterRestore = null;
// Dialog der App: (text, { signal }) => Promise<boolean>. Ohne Dialog bleibt die Seite.
let promptHandler = null;
let promptOpen = false;
// Abbruch der offenen Frage (letzter Waechter abgemeldet): gilt als Bleiben (Review C5-1)
let promptAbort = null;
// Hinweis, wenn ein bestaetigter Wechsel nicht ausgefuehrt werden konnte (Review C5-6)
let noticeHandler = null;
// Jede Freigabe hat einen eigenen Timer; ein aelterer loescht keine neuere (Review C5-4)
let approvalSeq = 0;

function currentUrl() {
  try {
    const { pathname, search, hash } = window.location;
    return `${pathname}${search}${hash}`;
  } catch {
    return '';
  }
}

function pathOnly(url) {
  return String(url || '').split(/[?#]/)[0];
}

// Pfad und Query ohne Anker
function withoutHash(url) {
  return String(url || '').split('#')[0];
}

function appBasePath() {
  try { return buildPath(''); } catch { return '/'; }
}

/** Glossar und Backup liegen als Overlay ueber Main (Main bleibt gemountet). */
export function isOverlayPath(url) {
  const p = pathOnly(url);
  if (!p) return false;
  try {
    return isGlossaryPath(p) || isSettingsBackupPath(p);
  } catch {
    return false;
  }
}

/**
 * Wechsel von from nach to laesst Main samt aktueller Ansicht gemountet: Overlay oeffnen,
 * oder Overlay schliessen zurueck auf die Startroute von Main.
 */
export function keepsMainMounted(from, to) {
  if (isOverlayPath(to)) return true;
  if (!isOverlayPath(from)) return false;
  const target = pathOnly(to);
  return target === appBasePath() || (overlayOrigin !== null && target === overlayOrigin);
}

function idxOf(state) {
  const v = state && typeof state === 'object' ? state[IDX_KEY] : undefined;
  return Number.isInteger(v) ? v : null;
}

function withIdx(state, idx) {
  if (idx === null) return state;
  if (state === null || state === undefined) return { [IDX_KEY]: idx };
  if (typeof state === 'object' && !Array.isArray(state)) return { ...state, [IDX_KEY]: idx };
  return state; // fremder State-Typ: unnummeriert lassen
}

function rememberCurrent() {
  const prevUrl = lastUrl;
  lastUrl = currentUrl();
  if (!isOverlayPath(lastUrl)) overlayOrigin = null;
  else if (prevUrl && !isOverlayPath(prevUrl)) overlayOrigin = guards.length ? pathOnly(prevUrl) : null;
  try {
    lastState = window.history.state;
    lastIdx = idxOf(lastState);
  } catch {
    lastState = null;
    lastIdx = null;
  }
}

function onBeforeUnload(event) {
  // Link innerhalb der App mit Seitenwechsel, gerade bestaetigt: nicht zweimal fragen
  if (approvedUntilNextTask) return undefined;
  event.preventDefault();
  // Aeltere Browser zeigen die Warnung nur mit gesetztem returnValue
  event.returnValue = '';
  return '';
}

function syncBeforeUnload() {
  if (typeof window === 'undefined') return;
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (guards.length) window.addEventListener('beforeunload', onBeforeUnload);
}

/** Meldet einen Waechter an. getMessage: Text oder Funktion, die den Text liefert. Rueckgabe: Abmelden. */
export function registerNavigationGuard(getMessage) {
  const guard = { id: nextId++, getMessage };
  guards.push(guard);
  rememberCurrent();
  syncBeforeUnload();
  return () => {
    const idx = guards.findIndex((g) => g.id === guard.id);
    if (idx >= 0) guards.splice(idx, 1);
    syncBeforeUnload();
    // Nichts mehr zu schuetzen: offene Frage beenden (Bleiben), der Nutzer waehlt neu
    if (!guards.length && promptAbort) promptAbort.abort();
  };
}

export function hasNavigationGuard() {
  return guards.length > 0;
}

// Freigabe fuer den Rest dieses Tasks: Folgepruefungen desselben Wechsels (popstate in Main,
// Router) fragen nicht erneut. Bewusste Grenze: gilt fuer jede Anfrage in diesem Task, nicht
// nur fuer das Ziel (docs/SECURITY.md, Navigationswaechter).
function approve() {
  approvedUntilNextTask = true;
  approvalSeq += 1;
  const mine = approvalSeq;
  setTimeout(() => { if (approvalSeq === mine) approvedUntilNextTask = false; }, 0);
}

// Texte aller angemeldeten Waechter (neuester zuerst, ohne Doppel). Leer: Der Dialog zeigt
// einen allgemeinen Text (Review C5-8).
function currentMessage() {
  const texts = [];
  for (let i = guards.length - 1; i >= 0; i -= 1) {
    const guard = guards[i];
    let text = '';
    try {
      const raw = typeof guard.getMessage === 'function' ? guard.getMessage() : guard.getMessage;
      text = String(raw || '').trim();
    } catch {
      text = '';
    }
    if (text && !texts.includes(text)) texts.push(text);
  }
  return texts.join('\n\n');
}

/**
 * Meldet den Hinweis an, wenn ein bestaetigter Wechsel nicht ausgefuehrt werden konnte
 * (z. B. Browser-Zurueck ohne Wirkung). Rueckgabe: Abmelden.
 */
export function setNavigationNotice(fn) {
  noticeHandler = typeof fn === 'function' ? fn : null;
  return () => { if (noticeHandler === fn) noticeHandler = null; };
}

function notifyNotDone() {
  try { noticeHandler?.(); } catch { /* noop */ }
}

/**
 * Meldet den Dialog der App an, der die Rueckfrage stellt: fn(text, { signal }) liefert true
 * (Trotzdem verlassen) oder false (Bleiben), auch als Promise. signal bricht ab, wenn sich der
 * letzte Waechter abmeldet; die Frage gilt dann als Bleiben. Rueckgabe: Abmelden.
 */
export function setNavigationPrompt(fn) {
  promptHandler = typeof fn === 'function' ? fn : null;
  return () => { if (promptHandler === fn) promptHandler = null; };
}

/** Steht gerade eine Rueckfrage offen? */
export function isNavigationPromptOpen() {
  return promptOpen;
}

/**
 * Wechsel weg von der aktuellen Ansicht. Ohne Waechter (oder im selben Ereignis schon
 * bestaetigt) laeuft onLeave sofort, Rueckgabe true. Sonst fragt der Dialog nach, Rueckgabe
 * false: onLeave laeuft erst nach Trotzdem verlassen, onStay bei Bleiben. Fehlt der Dialog
 * oder ist schon einer offen, laeuft onStay sofort (fail-closed).
 */
export function requestNavigation(onLeave, onStay) {
  const leave = () => { try { onLeave?.(); } catch { /* noop */ } };
  const stay = () => { try { onStay?.(); } catch { /* noop */ } };
  if (!guards.length || approvedUntilNextTask) {
    leave();
    return true;
  }
  if (promptOpen || !promptHandler) {
    stay();
    return false;
  }
  promptOpen = true;
  const controller = new AbortController();
  promptAbort = controller;
  const aborted = new Promise((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(false), { once: true });
  });
  let answer;
  try {
    answer = Promise.resolve(promptHandler(currentMessage(), { signal: controller.signal }));
  } catch {
    answer = Promise.resolve(false);
  }
  Promise.race([answer.then((ok) => ok === true, () => false), aborted]).then((ok) => {
    promptOpen = false;
    if (promptAbort === controller) promptAbort = null;
    // Abgebrochen oder inzwischen ohne Waechter: nicht mit einem alten Ziel verlassen
    if (!ok || controller.signal.aborted) { stay(); return; }
    approve();
    leave();
  });
  return false;
}

/** Wie requestNavigation, als Promise: true Wechsel erlaubt, false auf der Seite bleiben. */
export function confirmNavigation() {
  return new Promise((resolve) => {
    requestNavigation(() => resolve(true), () => resolve(false));
  });
}

/**
 * Fuer Code, der selbst pushState + popstate ausloest und vorher schon confirmNavigation()
 * gefragt hat: Das folgende popstate wird nicht erneut geprueft.
 */
export function runWithoutPopStateGuard(fn) {
  bypassPopState += 1;
  try {
    return fn();
  } finally {
    bypassPopState -= 1;
    rememberCurrent();
  }
}

// Abbrechen: zurueck auf den Eintrag, den die Ansicht zeigt, ohne neuen Eintrag.
function expectRestore(idx) {
  restoringIdx = idx;
  if (restoringTimer) clearTimeout(restoringTimer);
  restoringTimer = setTimeout(() => { restoringIdx = null; restoringTimer = null; runAfterRestore(); }, RESTORE_TIMEOUT_MS);
}

function clearRestore() {
  restoringIdx = null;
  if (restoringTimer) clearTimeout(restoringTimer);
  restoringTimer = null;
}

function runAfterRestore() {
  const fn = afterRestore;
  afterRestore = null;
  if (fn) fn();
}

function expectLeave(idx) {
  leavingIdx = idx;
  if (leavingTimer) clearTimeout(leavingTimer);
  // Kein popstate: history.go blieb ohne Wirkung, die Seite bleibt. Hinweis statt Stille.
  leavingTimer = setTimeout(() => { leavingIdx = null; leavingTimer = null; notifyNotDone(); }, RESTORE_TIMEOUT_MS);
}

function clearLeave() {
  leavingIdx = null;
  if (leavingTimer) clearTimeout(leavingTimer);
  leavingTimer = null;
}

// Ziel ohne Schritt in der History anzeigen: Eintrag setzen und Router/Main per popstate
// informieren (wie navigateToPath).
function showTarget(push, state, url) {
  runWithoutPopStateGuard(() => {
    if (push) window.history.pushState(state, '', url);
    else window.history.replaceState(state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  });
}

// Nach Trotzdem verlassen: das angehaltene Ziel eines popstate erneut ansteuern.
function leaveToPopTarget(mode, targetIdx, targetState, targetUrl) {
  const go = () => {
    try {
      const cur = idxOf(window.history.state);
      if (mode === 'go' && cur !== null && targetIdx !== null && cur !== targetIdx) {
        expectLeave(targetIdx);
        window.history.go(targetIdx - cur);
        return;
      }
      if (mode === 'go' && cur === targetIdx) {
        // Rueckweg blieb ohne Wirkung: Der Browser steht schon auf dem Ziel
        showTarget(false, window.history.state, currentUrl());
        return;
      }
      // Ziel ohne Nummer oder ersetzte URL: wieder anzeigen
      showTarget(mode === 'push', withoutIdx(targetState), targetUrl);
    } catch { /* noop */ }
  };
  if (restoringIdx !== null) afterRestore = go;
  else go();
}

function withoutIdx(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !(IDX_KEY in state)) return state;
  const { [IDX_KEY]: _drop, ...rest } = state;
  return rest;
}

function restoreLastEntry(targetIdx) {
  try {
    if (lastIdx !== null && targetIdx !== null) {
      const delta = lastIdx - targetIdx;
      if (delta === 0) {
        // URL des aktuellen Eintrags wurde ersetzt (replaceState + popstate): zuruecksetzen
        window.history.replaceState(lastState, '', lastUrl);
        return 'replace';
      }
      // Browser-Zurueck/Vor oder pushState + popstate: Schritt rueckgaengig machen
      expectRestore(lastIdx);
      window.history.go(delta);
      return 'go';
    }
    // Eintrag ohne Nummer (Position unbekannt): alte URL als neuen Eintrag, ebenfalls ohne
    // Nummer. Die alte Nummer mitzunehmen ergaebe zwei Eintraege mit derselben Nummer und
    // spaeter falsche Schritte bei history.go.
    window.history.pushState(withoutIdx(lastState), '', lastUrl);
  } catch { /* noop */ }
  return 'push';
}

// Anker-Sprung: neuer Eintrag direkt nach dem bisherigen, vom Browser ohne State angelegt.
// Nummerieren, sonst bleiben alle folgenden Eintraege ohne Nummer.
function numberFragmentEntry(target) {
  try {
    const h = window.history;
    if (idxOf(h.state) !== null || lastIdx === null) return;
    const raw = h.__skmRawReplace;
    if (typeof raw !== 'function') return;
    raw(withIdx(h.state, target === lastUrl ? lastIdx : lastIdx + 1), '');
  } catch { /* noop */ }
}

function onPopState(event) {
  if (restoringIdx !== null) {
    const arrived = idxOf(event.state ?? window.history.state);
    if (arrived === restoringIdx) {
      // Rueckweg nach Abbrechen: Ansicht hat sich nie geaendert
      clearRestore();
      event.stopImmediatePropagation();
      runAfterRestore();
      return;
    }
    clearRestore();
    // Anderes Ziel statt Rueckweg: ein wartendes Verlassen verfaellt (fail-closed), mit Hinweis
    if (afterRestore) { afterRestore = null; notifyNotDone(); }
  }
  if (leavingIdx !== null) {
    const expected = leavingIdx;
    const arrived = idxOf(event.state ?? window.history.state);
    clearLeave();
    if (arrived === expected) {
      // Ziel nach Trotzdem verlassen: durchlassen, ohne erneut zu fragen
      approve();
      rememberCurrent();
      return;
    }
  }
  const target = currentUrl();
  if (lastUrl && withoutHash(target) === withoutHash(lastUrl)) numberFragmentEntry(target);
  if (!guards.length || bypassPopState > 0) {
    rememberCurrent();
    return;
  }
  if (withoutHash(target) === withoutHash(lastUrl)) {
    // Nur der Anker (oder nichts) hat sich geaendert: dieselbe Ansicht
    rememberCurrent();
    return;
  }
  if (keepsMainMounted(lastUrl, target) || approvedUntilNextTask) {
    rememberCurrent();
    return;
  }
  // Anhalten: Router und Main sehen das Ereignis nicht, der alte Eintrag kommt sofort zurueck.
  // Nach Trotzdem verlassen wird das Ziel erneut angesteuert.
  event.stopImmediatePropagation();
  const targetState = event.state ?? window.history.state;
  const targetIdx = idxOf(targetState);
  const mode = restoreLastEntry(targetIdx);
  requestNavigation(() => leaveToPopTarget(mode, targetIdx, targetState, target));
}

// Jeder Eintrag der App bekommt eine laufende Nummer, damit Abbrechen den Schritt mit
// history.go rueckgaengig machen kann. Bestehender State (React Router: usr, key, idx)
// bleibt unveraendert erhalten.
function installHistoryNumbering() {
  const h = window.history;
  if (!h || h.__skmNumbered) return;
  const origPush = h.pushState.bind(h);
  const origReplace = h.replaceState.bind(h);
  try {
    const cur = idxOf(h.state);
    origReplace(withIdx(h.state, cur === null ? 0 : cur), '');
  } catch { /* noop */ }
  h.pushState = function pushState(state, title, url) {
    const cur = idxOf(h.state);
    // Ohne Nummer am aktuellen Eintrag ist die Position unbekannt: unnummeriert lassen
    return origPush(withIdx(state, cur === null ? null : cur + 1), title, url);
  };
  h.replaceState = function replaceState(state, title, url) {
    return origReplace(withIdx(state, idxOf(h.state)), title, url);
  };
  Object.defineProperty(h, '__skmNumbered', { value: true });
  Object.defineProperty(h, '__skmRawReplace', { value: origReplace });
}

// Ziel eines Link-Klicks innerhalb der App als { el, to }, sonst null (extern, neuer Tab,
// Download, Modifier-Taste, schon von anderer Stelle behandelt). href ueber getAttribute, auch
// fuer SVG-Links (dort ist el.href kein String, Review C5-5).
function inAppLinkTarget(event) {
  if (event.defaultPrevented) return null;
  if (event.button !== undefined && event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const start = event.target;
  const el = start && typeof start.closest === 'function'
    ? start.closest('a[href]')
    : start?.parentElement?.closest?.('a[href]');
  if (!el) return null;
  const target = String(el.getAttribute('target') || '').trim().toLowerCase();
  if (target && target !== '_self') return null;
  if (el.hasAttribute('download')) return null;
  const href = el.getAttribute('href');
  if (typeof href !== 'string' || !href.trim()) return null;
  let url;
  try { url = new URL(href, window.location.href); } catch { return null; }
  if (url.origin !== window.location.origin) return null;
  // Andere Anwendung auf derselben Origin: Seitenwechsel, dafuer gibt es beforeunload
  const base = appBasePath();
  const basePrefix = base.endsWith('/') ? base : `${base}/`;
  if (url.pathname !== base && !url.pathname.startsWith(basePrefix)) return null;
  return { el, to: `${url.pathname}${url.search}${url.hash}` };
}

// Klick nach Trotzdem verlassen erneut ausloesen: auf dem urspruenglichen Ziel (auch Icon oder
// Kind im Link), damit alle Handler wie beim ersten Klick laufen. Faellt das weg, auf dem Link.
function replayClick(origin, link, init) {
  const node = origin && origin.isConnected && link.contains(origin) ? origin : link;
  const opts = {
    bubbles: true, cancelable: true, composed: true, button: 0, detail: 1,
    clientX: init.clientX || 0, clientY: init.clientY || 0, screenX: init.screenX || 0, screenY: init.screenY || 0,
  };
  const view = node.ownerDocument?.defaultView;
  let ev;
  try { ev = new MouseEvent('click', view ? { ...opts, view } : opts); } catch { ev = new MouseEvent('click', opts); }
  node.dispatchEvent(ev);
}

// KS-6: Links innerhalb der App (React-Router-Link, normale <a>) wie einen Menuewechsel
// behandeln. Capture-Phase am document: vor dem onClick von React (Root-Container) und vor
// der Standardaktion des Browsers.
function onDocumentClick(event) {
  if (!guards.length) return;
  if (approvedUntilNextTask) {
    // Durchgelassen (z. B. Wiederholung nach Trotzdem verlassen): Stand danach nachfuehren
    setTimeout(rememberCurrent, 0);
    return;
  }
  const hit = inAppLinkTarget(event);
  if (!hit) return;
  const { el: link, to } = hit;
  const from = currentUrl();
  if (withoutHash(to) === withoutHash(from)) return; // nur Anker: gleiche Ansicht
  if (keepsMainMounted(from, to)) {
    // Router-Link auf ein Overlay pusht ohne popstate: Stand danach nachfuehren (Review C5-7)
    setTimeout(rememberCurrent, 0);
    return;
  }
  // Anhalten, auch fuer weitere Listener am document; nach Trotzdem verlassen derselbe Klick
  // erneut (Router oder Browser)
  event.preventDefault();
  event.stopImmediatePropagation();
  const origin = event.target;
  const init = { clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY };
  requestNavigation(() => {
    if (link.isConnected) {
      try {
        replayClick(origin, link, init);
      } catch {
        notifyNotDone();
      }
      setTimeout(rememberCurrent, 0);
      return;
    }
    // Link nicht mehr im Dokument: normales <a> direkt ansteuern, sonst bleiben mit Hinweis
    if (typeof HTMLAnchorElement !== 'undefined' && link instanceof HTMLAnchorElement) {
      showTarget(true, {}, to);
      return;
    }
    notifyNotDone();
  });
}

// Einmal beim ersten Import: vor dem Listener von react-router (der erst beim Mounten von
// BrowserRouter kommt) und vor Main, damit stopImmediatePropagation beide erreicht.
if (typeof window !== 'undefined') {
  try { installHistoryNumbering(); } catch { /* noop */ }
  rememberCurrent();
  window.addEventListener('popstate', onPopState, true);
  if (typeof document !== 'undefined') document.addEventListener('click', onDocumentClick, true);
}

/** Hook: Waechter angemeldet, solange active wahr ist und die Komponente gemountet. */
export function useNavigationGuard(active, message) {
  const messageRef = useRef(message);
  messageRef.current = message;
  useEffect(() => {
    if (!active) return undefined;
    return registerNavigationGuard(() => messageRef.current);
  }, [active]);
}
