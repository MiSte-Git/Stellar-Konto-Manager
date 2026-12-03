// Gemeinsamer Rahmen fuer Dialoge (Dialog-Buttons vereinheitlichen, Stufe A).
// Aufbau wie ConfirmDialog: X oben rechts, Titel, Inhalt, Aktionen unten rechts (Abbrechen links, Hauptaktion rechts).
//
// Schliessen (X, Escape, DialogCloseButton) ruft onClose. Waehrend closeDisabled (z. B. Senden laeuft, Antwort des
// Netzes offen) bleiben X und Abbrechen klickbar, schliessen aber nicht: Der Dialog zeigt einen Hinweis, dass der
// laufende Vorgang erst fertig werden muss, und laesst sich danach schliessen (Entscheidung Michael 23.11.: Abbrechen
// immer moeglich, mit Hinweis, Dialog bleibt). Ein laufender Vorgang wird nie ueber Schliessen abgebrochen. Die Knoepfe
// tragen dabei aria-disabled. Ohne onClose gibt es kein X und Escape tut nichts. closeOnOverlay: ein Klick auf den Hintergrund schliesst
// ebenfalls, nur fuer Dialoge, die nichts senden oder signieren (Hilfe, Infos, Admin-Anmeldung). Gezaehlt wird nur,
// wenn Druecken und Loslassen beide auf dem Hintergrund waren (in beide Richtungen, Review DB-2) und nicht auf seiner
// Scrollleiste.
//
// Tastatur (Review DA-1, DA-2, DA-6): Ein einziger Listener fuer alle Dialoge in der Capture-Phase am window. Ist ein
// DialogShell der oberste offene Dialog, bedient er Escape und Tab und stoppt das Ereignis, sodass weder ein anderer
// DialogShell noch ein alter Dialog mit eigenem Escape-Listener dasselbe Escape verarbeitet: ein Escape schliesst
// hoechstens einen Dialog. Liegt ein alter Dialog (Overlay fixed inset-0) darueber, wird nichts angefasst: das Ereignis
// geht an dessen eigene Listener, falls er welche hat (seit B3 laufen alle Dialoge ueber DialogShell; das betrifft nur
// noch Overlays wie die Navigationsleiste). Escape in einem Element mit data-escape-owner (offenes Popover im Dialog,
// z. B. die Kontenliste) gehoert dem Popover: DialogShell laesst es durch. Escape waehrend einer IME-Eingabe zaehlt
// nicht.
// Tab bleibt im obersten Dialog (Fokusfalle).
//
// Oberster Dialog (DA-3): hoeherer z-index gewinnt, bei gleichem der in Dokumentreihenfolge spaetere (verschachtelt,
// spaeter gerendert, per Portal am Ende von body). Nicht die Reihenfolge der Effekte: React ruft die des inneren
// Dialogs vor denen des aeusseren.
//
// Fokus (DA-4): Der Ausloeser wird beim ersten Rendern gemerkt (vor autoFocus von Kindern). Anfangsfokus auf
// initialFocusRef, sonst auf dem Dialog selbst. Der Rahmen setzt ihn nie von sich aus auf eine Hauptaktion; das tut nur
// der Aufrufer per initialFocusRef und nur, wenn der Dialog nichts sendet, signiert oder loescht (AGENTS.md Regel 10,
// Review DB-3). Beim Schliessen geht der Fokus an den Ausloeser zurueck; bleibt ein anderer Dialog offen und liegt der
// Ausloeser nicht in ihm, an diesen Dialog; fehlt der Ausloeser, an den naechsten offenen Dialog, sonst nirgends.
import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { btnClass, DIALOG_CLOSE_CLASS } from './buttonStyles.js';

const SIZES = {
  sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-lg', xl: 'max-w-xl', '2xl': 'max-w-2xl', '3xl': 'max-w-3xl', '4xl': 'max-w-4xl', '5xl': 'max-w-5xl',
};

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Offene DialogShells: { overlay, panel, handle: { close(), disabled() } }.
const openDialogs = [];

function zOf(el) {
  const z = parseInt(typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(el).zIndex : '', 10);
  return Number.isFinite(z) ? z : 0;
}
function isAbove(a, b) {
  // true, wenn Element a ueber Element b liegt. Verschachtelt liegt das innere immer oben, unabhaengig vom z-index.
  if (a.contains(b)) return false;
  if (b.contains(a)) return true;
  const za = zOf(a);
  const zb = zOf(b);
  if (za !== zb) return za > zb;
  return !!(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
}
function topDialog() {
  let top = null;
  for (const d of openDialogs) {
    if (!d.overlay?.isConnected) continue;
    if (!top || isAbove(d.overlay, top.overlay)) top = d;
  }
  return top;
}
// Alter Dialog (noch nicht auf DialogShell) ueber dem obersten DialogShell?
function legacyDialogAbove(top) {
  if (typeof document === 'undefined') return false;
  for (const el of document.querySelectorAll('.fixed.inset-0')) {
    if (el === top.overlay || el.hasAttribute('data-dialog-shell')) continue;
    if (isAbove(el, top.overlay)) return true;
  }
  return false;
}

function onKeyCapture(e) {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
  if (e.key !== 'Escape' && e.key !== 'Tab') return;
  // Ein offenes Popover im Dialog (z. B. Kontenliste) behandelt Escape selbst (data-escape-owner).
  if (e.key === 'Escape' && e.target?.closest?.('[data-escape-owner]')) return;
  const top = topDialog();
  if (!top || legacyDialogAbove(top)) return;
  if (e.key === 'Tab') {
    const items = [...top.panel.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest('[aria-hidden="true"]'));
    if (!items.length) { e.preventDefault(); top.panel.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = top.panel.contains(active);
    if (e.shiftKey && (!inside || active === first || active === top.panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (!inside || active === last)) { e.preventDefault(); first.focus(); }
    return;
  }
  // Escape: der oberste Dialog bedient es allein. Laeuft ein Vorgang, zeigt er den Hinweis statt zu schliessen.
  e.preventDefault();
  e.stopImmediatePropagation();
  top.handle.request?.();
}

function register(entry) {
  if (!openDialogs.length && typeof window !== 'undefined') window.addEventListener('keydown', onKeyCapture, true);
  openDialogs.push(entry);
}
function unregister(entry) {
  const i = openDialogs.indexOf(entry);
  if (i >= 0) openDialogs.splice(i, 1);
  if (!openDialogs.length && typeof window !== 'undefined') window.removeEventListener('keydown', onKeyCapture, true);
}

// Schliessen-Anfrage fuer Knoepfe im Dialog (DialogCloseButton): schliesst oder zeigt den Hinweis.
const DialogCloseContext = createContext({ requestClose: () => {}, busy: false, inDialog: false });

/**
 * Abbrechen bzw. Schliessen im Dialog: immer klickbar. Laeuft ein Vorgang (closeDisabled), zeigt der Dialog den
 * Hinweis und bleibt offen (aria-disabled). variant und Klassen wie btnClass. onAction: statt onClose des Dialogs
 * (z. B. Zurueck), mit derselben Sperre und demselben Hinweis.
 */
export function DialogCloseButton({ children, variant = 'secondary', className = '', testId, buttonRef, onAction, ...rest }) {
  const { requestClose, busy } = useContext(DialogCloseContext);
  return (
    <button
      type="button"
      ref={buttonRef}
      onClick={() => requestClose(onAction)}
      aria-disabled={busy ? 'true' : undefined}
      className={`${btnClass(variant)} ${className}`}
      data-testid={testId}
      {...rest}
    >
      {children}
    </button>
  );
}

/**
 * Link im Dialog, der den Dialog verlaesst (z. B. zu einer anderen Seite, Review KT-1/KT-5): echter Link (neuer Tab,
 * Link kopieren), laeuft aber wie DialogCloseButton mit onAction (AGENTS.md Regel 10). Waehrend closeDisabled zeigt
 * der Dialog den Hinweis und bleibt offen; der Link hat dann kein href, sonst finge der Navigationswaechter den Klick
 * vorher in der Capture-Phase ab und fragte, statt den Hinweis zu zeigen. Klicks mit Modifier-Taste (neuer Tab)
 * gehen ohne Eingriff an den Browser. Ausserhalb eines DialogShell ruft der Klick onAction direkt.
 */
export function DialogExitLink({ href, onAction, children, className = '', testId }) {
  const { requestClose, busy, inDialog } = useContext(DialogCloseContext);
  const blocked = inDialog && busy;
  const activate = () => (inDialog ? requestClose(onAction) : onAction());
  const onClick = (e) => {
    if (!blocked && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
    e.preventDefault();
    activate();
  };
  const onKeyDown = (e) => {
    // Ohne href loest Enter keinen Klick aus
    if (blocked && e.key === 'Enter') { e.preventDefault(); activate(); }
  };
  return (
    <a
      href={blocked ? undefined : href}
      role={blocked ? 'link' : undefined}
      tabIndex={blocked ? 0 : undefined}
      aria-disabled={blocked ? 'true' : undefined}
      onClick={onClick}
      onKeyDown={onKeyDown}
      className={className}
      data-testid={testId}
    >
      {children}
    </a>
  );
}

/** Aktionsleiste unten rechts. Kinder in der Reihenfolge Nebenaktion(en), dann Hauptaktion. */
export function DialogActions({ children, className = '' }) {
  return <div className={`mt-5 flex flex-wrap justify-end gap-3 ${className}`} data-testid="dialog-actions">{children}</div>;
}

export default function DialogShell({
  title,
  onClose,
  closeDisabled = false,
  size = 'md',
  zClass = 'z-50',
  initialFocusRef,
  actions,
  children,
  testId,
  closeTestId,
  ariaDescribedBy,
  closeOnOverlay = false,
  // Farben des Panels ersetzen (nur Hintergrund, Rahmen, Textfarbe; z. B. die blaue Token-Ansicht im Trading).
  panelClass = 'bg-white text-gray-900 dark:bg-gray-800 dark:text-gray-100',
}) {
  const { t } = useTranslation(['common']);
  const titleId = useId();
  const panelRef = useRef(null);
  const overlayRef = useRef(null);
  const downOnOverlayRef = useRef(false);
  const upOnOverlayRef = useRef(false);
  // Druecken auf die Scrollleiste des Hintergrunds zaehlt nicht (sie liegt ausserhalb von clientWidth/clientHeight).
  const onOverlayBackground = (e) => {
    const el = overlayRef.current;
    if (!el || e.target !== el) return false;
    const r = el.getBoundingClientRect();
    if (el.clientWidth > 0 && e.clientX - r.left >= el.clientWidth) return false;
    if (el.clientHeight > 0 && e.clientY - r.top >= el.clientHeight) return false;
    return true;
  };
  // Ausloeser beim ersten Rendern merken, bevor Kinder mit autoFocus den Fokus nehmen (DA-4).
  const [opener] = useState(() => (typeof document !== 'undefined' ? document.activeElement : null));
  // Aktuelle Werte fuer den Tastatur-Listener, nach dem Commit gesetzt (DA-7).
  const closeRef = useRef(onClose);
  const disabledRef = useRef(closeDisabled);
  useLayoutEffect(() => {
    closeRef.current = onClose;
    disabledRef.current = closeDisabled;
  });
  // Hinweis nach einem Schliessversuch waehrend eines Vorgangs; verschwindet, sobald er fertig ist.
  const [busyHint, setBusyHint] = useState(false);
  useEffect(() => { if (!closeDisabled) setBusyHint(false); }, [closeDisabled]);
  const requestClose = (action) => {
    const fn = typeof action === 'function' ? action : closeRef.current;
    if (!fn) return;
    if (disabledRef.current) { setBusyHint(true); return; }
    fn();
  };
  const requestRef = useRef(requestClose);
  useLayoutEffect(() => { requestRef.current = requestClose; });

  useEffect(() => {
    const entry = {
      overlay: overlayRef.current,
      panel: panelRef.current,
      handle: { request: () => requestRef.current() },
    };
    register(entry);
    const panel = panelRef.current;
    // Kein Kind hat den Fokus schon genommen (autoFocus): Anfangsfokus setzen.
    if (initialFocusRef?.current) initialFocusRef.current.focus();
    else if (!panel?.contains(document.activeElement)) panel?.focus();
    return () => {
      unregister(entry);
      const next = topDialog();
      const openerOk = opener && typeof opener.focus === 'function' && opener !== document.body && document.contains(opener);
      if (next && !(openerOk && next.panel.contains(opener))) next.panel.focus();
      else if (openerOk) opener.focus();
    };
    // Nur beim Oeffnen: Fokus und Registrierung sollen bei neuen Props nicht springen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={overlayRef}
      data-dialog-shell=""
      className={`fixed inset-0 ${zClass} flex items-start justify-center overflow-y-auto bg-black/50 p-4`}
      data-testid={testId}
      onMouseDown={closeOnOverlay ? (e) => { downOnOverlayRef.current = onOverlayBackground(e); upOnOverlayRef.current = false; } : undefined}
      onMouseUp={closeOnOverlay ? (e) => { upOnOverlayRef.current = onOverlayBackground(e); } : undefined}
      onClick={closeOnOverlay ? (e) => {
        const ok = downOnOverlayRef.current && upOnOverlayRef.current && e.target === overlayRef.current;
        downOnOverlayRef.current = false;
        upOnOverlayRef.current = false;
        if (ok) requestClose();
      } : undefined}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={ariaDescribedBy}
        className={`relative my-auto w-full ${SIZES[size] || SIZES.md} max-h-[calc(100svh-2rem)] overflow-y-auto rounded-lg p-6 text-left shadow-lg outline-none ${panelClass}`}
      >
        {onClose && (
          <button
            type="button"
            onClick={requestClose}
            aria-disabled={closeDisabled ? 'true' : undefined}
            aria-label={t('common:close')}
            title={t('common:close')}
            className={DIALOG_CLOSE_CLASS}
            data-testid={closeTestId || 'dialog-x'}
          >
            ×
          </button>
        )}
        {title && <h2 id={titleId} className="mb-3 pr-8 text-lg font-semibold">{title}</h2>}
        {busyHint && closeDisabled && (
          <p className="mb-3 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" role="status" data-testid="dialog-busy-hint">
            {t('common:dialog.busyHint')}
          </p>
        )}
        <DialogCloseContext.Provider value={{ requestClose, busy: !!closeDisabled, inDialog: true }}>
          {children}
          {actions && <DialogActions>{actions}</DialogActions>}
        </DialogCloseContext.Provider>
      </div>
    </div>
  );
}
