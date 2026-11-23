// Gemeinsamer Rahmen fuer Dialoge (Dialog-Buttons vereinheitlichen, Stufe A).
// Aufbau wie ConfirmDialog: X oben rechts, Titel, Inhalt, Aktionen unten rechts (Abbrechen links, Hauptaktion rechts).
//
// Schliessen (X, Escape) ruft onClose. Waehrend closeDisabled (z. B. Senden laeuft, Antwort des Netzes offen) ist das X
// gesperrt und Escape wirkungslos (Entscheidung Michael 23.11.): Ein laufender Vorgang wird nie ueber Schliessen
// abgebrochen. Ohne onClose gibt es kein X und Escape tut nichts. closeOnOverlay: ein Klick auf den Hintergrund schliesst
// ebenfalls, nur fuer Dialoge, die nichts senden oder signieren (Hilfe, Infos, Admin-Anmeldung). Gezaehlt wird nur,
// wenn Druecken und Loslassen beide auf dem Hintergrund waren (in beide Richtungen, Review DB-2) und nicht auf seiner
// Scrollleiste.
//
// Tastatur (Review DA-1, DA-2, DA-6): Ein einziger Listener fuer alle Dialoge in der Capture-Phase am window. Ist ein
// DialogShell der oberste offene Dialog, bedient er Escape und Tab und stoppt das Ereignis, sodass weder ein anderer
// DialogShell noch ein alter Dialog mit eigenem Escape-Listener dasselbe Escape verarbeitet: ein Escape schliesst
// hoechstens einen Dialog. Liegt ein alter Dialog (Overlay fixed inset-0) darueber, wird nichts angefasst: das Ereignis
// geht an dessen eigene Listener, falls er welche hat (viele alte Dialoge werten Escape gar nicht aus, dann passiert
// nichts; Uebergangszeit bis Stufe B3). Escape waehrend einer IME-Eingabe zaehlt nicht.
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
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DIALOG_CLOSE_CLASS } from './buttonStyles.js';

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
  // Escape: der oberste Dialog bedient es allein, auch wenn er gesperrt ist (dann passiert nichts).
  e.preventDefault();
  e.stopImmediatePropagation();
  if (!top.handle.disabled()) top.handle.close?.();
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

  useEffect(() => {
    const entry = {
      overlay: overlayRef.current,
      panel: panelRef.current,
      handle: { close: () => closeRef.current?.(), disabled: () => disabledRef.current || !closeRef.current },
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
        if (ok && !closeDisabled && onClose) onClose();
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
            onClick={() => { if (!closeDisabled) onClose(); }}
            disabled={closeDisabled}
            aria-label={t('common:close')}
            title={t('common:close')}
            className={DIALOG_CLOSE_CLASS}
            data-testid={closeTestId || 'dialog-x'}
          >
            ×
          </button>
        )}
        {title && <h2 id={titleId} className="mb-3 pr-8 text-lg font-semibold">{title}</h2>}
        {children}
        {actions && <DialogActions>{actions}</DialogActions>}
      </div>
    </div>
  );
}
