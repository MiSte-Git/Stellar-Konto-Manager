import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import DialogShell, { DialogCloseButton, DialogExitLink } from '../DialogShell.jsx';
import { registerNavigationGuard, setNavigationPrompt } from '../../../utils/navigationGuard.js';
import { buildPath } from '../../../utils/basePath.js';
import { navigateToPath } from '../../../utils/appNavigation.js';
import { btnClass, DIALOG_CLOSE_CLASS } from '../buttonStyles.js';

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = (o = {}) => fireEvent.keyDown(window, { key: 'Escape', ...o });

// Zwei verschachtelte Dialoge, die sich per Zustand schliessen (wie echte Aufrufer).
function Nested({ onOuter = () => {}, onInner = () => {}, innerDisabled = false }) {
  const [outer, setOuter] = useState(true);
  const [inner, setInner] = useState(true);
  if (!outer) return null;
  return (
    <DialogShell title="Aussen" onClose={() => { onOuter(); setOuter(false); }}>
      {inner && <DialogShell title="Innen" closeDisabled={innerDisabled} onClose={() => { onInner(); setInner(false); }}>i</DialogShell>}
    </DialogShell>
  );
}

describe('DialogShell: Aufbau und Schliessen', () => {
  it('Dialog-Rolle mit Titel, X oben rechts, Aktionen unten rechts', () => {
    wrap(<DialogShell title="Titel" onClose={() => {}} actions={<button type="button">OK</button>}>Inhalt</DialogShell>);
    const dialog = screen.getByRole('dialog', { name: 'Titel' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-label', 'Schließen');
    expect(screen.getByTestId('dialog-actions').className).toContain('justify-end');
  });

  it('X und Escape rufen onClose', () => {
    const onClose = vi.fn();
    wrap(<DialogShell title="T" onClose={onClose}>x</DialogShell>);
    fireEvent.click(screen.getByTestId('dialog-x'));
    esc();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closeDisabled in beide Richtungen: frei -> gesperrt -> frei', () => {
    const onClose = vi.fn();
    const ui = (disabled) => <I18nextProvider i18n={i18n}><DialogShell title="T" onClose={onClose} closeDisabled={disabled}>x</DialogShell></I18nextProvider>;
    const { rerender } = render(ui(false));
    rerender(ui(true));
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    // X bleibt klickbar, schliesst aber nicht: Hinweis statt Schliessen (Entscheidung Michael 23.11.).
    expect(screen.getByTestId('dialog-x')).not.toBeDisabled();
    expect(screen.queryByTestId('dialog-busy-hint')).toBeNull();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(screen.getByTestId('dialog-busy-hint').textContent).toBe(i18n.t('common:dialog.busyHint'));
    esc();
    expect(onClose).not.toHaveBeenCalled();
    // Gegenprobe: Vorgang fertig, Hinweis weg, Schliessen wirkt.
    rerender(ui(false));
    expect(screen.queryByTestId('dialog-busy-hint')).toBeNull();
    expect(screen.getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('DialogCloseButton: schliesst ohne Vorgang; waehrend eines Vorgangs Hinweis, Dialog bleibt', () => {
    const onClose = vi.fn();
    const ui = (busy) => (
      <I18nextProvider i18n={i18n}>
        <DialogShell title="T" onClose={onClose} closeDisabled={busy} actions={<DialogCloseButton>Abbrechen</DialogCloseButton>}>x</DialogShell>
      </I18nextProvider>
    );
    const { rerender } = render(ui(true));
    const cancel = screen.getByRole('button', { name: 'Abbrechen' });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(cancel);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('dialog-busy-hint')).toBeInTheDocument();
    rerender(ui(false));
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closeOnOverlay waehrend eines Vorgangs: Hinweis statt Schliessen', () => {
    const onClose = vi.fn();
    wrap(<DialogShell title="T" onClose={onClose} closeOnOverlay closeDisabled testId="ov">x</DialogShell>);
    const ov = screen.getByTestId('ov');
    fireEvent.mouseDown(ov); fireEvent.mouseUp(ov); fireEvent.click(ov);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('dialog-busy-hint')).toBeInTheDocument();
  });

  // Ein Klick mit Druecken und Loslassen auf el1 bzw. el2, Klick-Ziel wie im Browser (gemeinsamer Vorfahr).
  const press = (down, up, target) => { fireEvent.mouseDown(down); fireEvent.mouseUp(up); fireEvent.click(target); };

  it('closeOnOverlay: nur Druecken und Loslassen auf dem Hintergrund schliessen, in beide Richtungen nicht (DB-2)', () => {
    const onClose = vi.fn();
    const { rerender } = wrap(<DialogShell title="T" onClose={onClose} closeOnOverlay testId="ov">x</DialogShell>);
    const ov = screen.getByTestId('ov');
    const dlg = screen.getByRole('dialog');
    press(dlg, ov, ov); // im Dialog gedrueckt, daneben losgelassen
    press(ov, dlg, ov); // auf dem Hintergrund gedrueckt, im Dialog losgelassen
    press(dlg, dlg, dlg);
    expect(onClose).not.toHaveBeenCalled();
    press(ov, ov, ov);
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<I18nextProvider i18n={i18n}><DialogShell title="T" onClose={onClose} closeOnOverlay closeDisabled testId="ov">x</DialogShell></I18nextProvider>);
    press(screen.getByTestId('ov'), screen.getByTestId('ov'), screen.getByTestId('ov'));
    rerender(<I18nextProvider i18n={i18n}><DialogShell title="T" onClose={onClose} testId="ov">x</DialogShell></I18nextProvider>);
    press(screen.getByTestId('ov'), screen.getByTestId('ov'), screen.getByTestId('ov'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closeOnOverlay: Druecken auf die Scrollleiste des Hintergrunds schliesst nicht (Gegenprobe daneben)', () => {
    const onClose = vi.fn();
    wrap(<DialogShell title="T" onClose={onClose} closeOnOverlay testId="ov">x</DialogShell>);
    const ov = screen.getByTestId('ov');
    Object.defineProperty(ov, 'clientWidth', { value: 985, configurable: true });
    Object.defineProperty(ov, 'clientHeight', { value: 700, configurable: true });
    ov.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 });
    fireEvent.mouseDown(ov, { clientX: 990, clientY: 100 });
    fireEvent.mouseUp(ov, { clientX: 990, clientY: 100 });
    fireEvent.click(ov, { clientX: 990, clientY: 100 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(ov, { clientX: 20, clientY: 100 });
    fireEvent.mouseUp(ov, { clientX: 20, clientY: 100 });
    fireEvent.click(ov, { clientX: 20, clientY: 100 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ohne onClose: kein X, Escape tut nichts', () => {
    wrap(<DialogShell title="T">x</DialogShell>);
    expect(screen.queryByTestId('dialog-x')).toBeNull();
    esc();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Escape waehrend einer IME-Eingabe zaehlt nicht (DA-6)', () => {
    const onClose = vi.fn();
    wrap(<DialogShell title="T" onClose={onClose}>x</DialogShell>);
    esc({ isComposing: true });
    esc({ keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('DialogShell: oberster Dialog (DA-1 bis DA-3)', () => {
  // DA-1 selbst (Microtask-Checkpoint zwischen zwei Listenern) entsteht nur bei echter Nutzereingabe im Browser und ist
  // in jsdom nicht nachstellbar. Der Fix ist baulich: ein einziger Listener fuer alle Dialoge bedient nur den obersten
  // und stoppt das Ereignis. Der Test prueft das Ergebnis mit einem echten Ereignis ohne act-Klammer.
  it('ein Escape schliesst nur den inneren Dialog (DA-1)', async () => {
    const outer = vi.fn();
    const inner = vi.fn();
    wrap(<Nested onOuter={outer} onInner={inner} />);
    // Echtes Ereignis ohne act-Klammer, danach Microtasks laufen lassen.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await act(async () => { await Promise.resolve(); });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Aussen' })).toBeInTheDocument();
    // Gegenprobe: das naechste Escape schliesst den aeusseren.
    esc();
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it('gesperrter oberer Dialog schluckt Escape, der untere schliesst nicht', () => {
    const outer = vi.fn();
    wrap(<Nested onOuter={outer} innerDisabled />);
    esc();
    expect(outer).not.toHaveBeenCalled();
  });

  it('alter Dialog-Listener am window sieht kein Escape, wenn ein DialogShell oben ist (DA-2)', () => {
    const legacy = vi.fn();
    window.addEventListener('keydown', legacy);
    try {
      const onClose = vi.fn();
      wrap(<DialogShell title="T" onClose={onClose}>x</DialogShell>);
      esc();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(legacy).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', legacy);
    }
  });

  it('alter Dialog ueber dem DialogShell: dieser bleibt offen, der alte behandelt Escape selbst (Gegenprobe ohne alten)', () => {
    const onClose = vi.fn();
    const legacy = vi.fn();
    window.addEventListener('keydown', legacy);
    try {
      function Host({ withLegacy }) {
        return (
          <>
            <DialogShell title="T" onClose={onClose}>x</DialogShell>
            {withLegacy && <div className="fixed inset-0" data-testid="legacy">alt</div>}
          </>
        );
      }
      const { rerender } = wrap(<Host withLegacy />);
      esc();
      expect(onClose).not.toHaveBeenCalled();
      expect(legacy).toHaveBeenCalledTimes(1);
      rerender(<I18nextProvider i18n={i18n}><Host withLegacy={false} /></I18nextProvider>);
      esc();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', legacy);
    }
  });

  it('nebeneinander: der spaeter gerenderte ist oben; per Portal am Ende von body ebenso', () => {
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    function Host({ portal }) {
      return (
        <>
          {portal && createPortal(<DialogShell title="Portal" onClose={c}>p</DialogShell>, document.body)}
          <DialogShell title="A" onClose={a}>a</DialogShell>
          <DialogShell title="B" onClose={b}>b</DialogShell>
        </>
      );
    }
    const { rerender, unmount } = wrap(<Host portal={false} />);
    esc();
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    unmount();
    rerender;
    wrap(<Host portal />);
    esc();
    expect(c).toHaveBeenCalledTimes(1);
  });

  it('verschachtelt gewinnt der innere auch bei hoeherem z-index des aeusseren', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    wrap(
      <DialogShell title="Aussen" zClass="z-[60]" onClose={outer}>
        <DialogShell title="Innen" onClose={inner}>i</DialogShell>
      </DialogShell>,
    );
    const [outerOverlay] = document.querySelectorAll('[data-dialog-shell]');
    outerOverlay.style.zIndex = '60';
    esc();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('hoeherer z-index gewinnt bei Geschwistern', () => {
    const a = vi.fn();
    const b = vi.fn();
    wrap(<><DialogShell title="A" onClose={a}>a</DialogShell><DialogShell title="B" onClose={b}>b</DialogShell></>);
    document.querySelectorAll('[data-dialog-shell]')[0].style.zIndex = '57';
    esc();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });
});

describe('DialogShell: Fokus (DA-4)', () => {
  function Host({ withRef, autoFocusChild }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>oeffnen</button>
        {open && (
          <DialogShell title="T" onClose={() => setOpen(false)} initialFocusRef={withRef ? ref : undefined}>
            <button type="button" ref={ref}>Abbrechen</button>
            {autoFocusChild && <input aria-label="Feld" autoFocus />}
          </DialogShell>
        )}
      </>
    );
  }

  it('Anfangsfokus auf initialFocusRef, danach zurueck zum Ausloeser', () => {
    wrap(<Host withRef />);
    const opener = screen.getByText('oeffnen');
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByText('Abbrechen'));
    esc();
    expect(document.activeElement).toBe(opener);
  });

  it('ohne Ref auf dem Dialog selbst; Kind mit autoFocus behaelt den Fokus, Rueckgabe trotzdem an den Ausloeser', () => {
    const { unmount } = wrap(<Host />);
    fireEvent.click(screen.getByText('oeffnen'));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
    unmount();
    wrap(<Host autoFocusChild />);
    const opener = screen.getByText('oeffnen');
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByLabelText('Feld'));
    esc();
    expect(document.activeElement).toBe(opener);
  });

  it('aeusserer schliesst zuerst: Fokus bleibt im noch offenen inneren, nicht beim Ausloeser ausserhalb', () => {
    function Host2() {
      const [outer, setOuter] = useState(false);
      const [inner, setInner] = useState(false);
      useEffect(() => { if (outer) setInner(true); }, [outer]);
      return (
        <>
          <button type="button" onClick={() => setOuter(true)}>oeffnen</button>
          <button type="button" onClick={() => setOuter(false)} data-testid="close-outer-from-outside">x</button>
          {outer && <DialogShell title="Aussen" onClose={() => setOuter(false)}>a</DialogShell>}
          {inner && createPortal(<DialogShell title="Innen" onClose={() => setInner(false)}>i</DialogShell>, document.body)}
        </>
      );
    }
    wrap(<Host2 />);
    const opener = screen.getByText('oeffnen');
    opener.focus();
    fireEvent.click(opener);
    act(() => { fireEvent.click(screen.getByTestId('close-outer-from-outside')); });
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Innen' }));
  });

  it('Ausloeser verschwunden: kein Fehler, Fokus nicht auf einem entfernten Element', () => {
    function Host3() {
      const [open, setOpen] = useState(false);
      const [showOpener, setShowOpener] = useState(true);
      return (
        <>
          {showOpener && <button type="button" onClick={() => { setOpen(true); }}>oeffnen</button>}
          <button type="button" onClick={() => setShowOpener(false)}>weg</button>
          {open && <DialogShell title="T" onClose={() => setOpen(false)}>x</DialogShell>}
        </>
      );
    }
    wrap(<Host3 />);
    const opener = screen.getByText('oeffnen');
    opener.focus();
    fireEvent.click(opener);
    act(() => { screen.getByText('weg').click(); });
    esc();
    expect(document.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(opener);
  });

  it('Tab bleibt im obersten Dialog (Fokusfalle)', () => {
    wrap(
      <>
        <button type="button">draussen</button>
        <DialogShell title="T" onClose={() => {}} actions={<><button type="button">Eins</button><button type="button">Zwei</button></>}>x</DialogShell>
      </>,
    );
    const x = screen.getByTestId('dialog-x');
    const zwei = screen.getByText('Zwei');
    zwei.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(x);
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(zwei);
  });
});

describe('buttonStyles', () => {
  it('jede Variante: Hover, Tastaturfokus, gesperrt halb transparent ohne Hover-Wechsel', () => {
    for (const v of ['primary', 'secondary', 'danger']) {
      const classes = btnClass(v).split(/\s+/);
      expect(classes).toContain('disabled:opacity-50');
      expect(classes).toContain('disabled:cursor-not-allowed');
      expect(classes).toContain('focus-visible:outline-2');
      const hovers = classes.filter((c) => c.startsWith('hover:bg-'));
      expect(hovers.length).toBeGreaterThan(0);
      // Zu jedem Hover-Hintergrund gibt es den gesperrten Gegenwert.
      expect(classes.some((c) => c.startsWith('disabled:hover:bg-'))).toBe(true);
    }
    expect(btnClass('gibtsnicht')).toBe(btnClass('secondary'));
    expect(btnClass('primary', 'sm').split(/\s+/)).toContain('text-xs');
  });
  it('gesperrtes X aendert beim Hover die Farbe nicht, auch im Dunkelmodus (DA-9)', () => {
    expect(DIALOG_CLOSE_CLASS).toContain('disabled:hover:text-gray-500');
    expect(DIALOG_CLOSE_CLASS).toContain('dark:disabled:hover:text-gray-300');
  });
});

describe('DialogShell: Popover mit eigenem Escape (data-escape-owner)', () => {
  it('Escape im offenen Popover schliesst nur das Popover, nicht den Dialog (Gegenprobe ohne Popover)', () => {
    const onClose = vi.fn();
    const popoverClose = vi.fn();
    function Host() {
      const [open, setOpen] = useState(true);
      useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => { if (e.key === 'Escape') { popoverClose(); setOpen(false); } };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [open]);
      return (
        <DialogShell title="T" onClose={onClose}>
          <div data-escape-owner={open ? '' : undefined}>{open && <input aria-label="Filter" />}</div>
        </DialogShell>
      );
    }
    wrap(<Host />);
    const input = screen.getByLabelText('Filter');
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(popoverClose).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// Review KT-11: Link aus dem Dialog auf eine andere Seite (Regel 10).
describe('DialogShell: DialogExitLink', () => {
  const href = buildPath('assets/TEST-X');
  const Exit = ({ busy, onAction }) => (
    <DialogShell title="T" onClose={() => {}} closeDisabled={busy}>
      <DialogExitLink href={href} onAction={onAction} testId="exit">Weg</DialogExitLink>
    </DialogShell>
  );

  it('Waechter aktiv, kein Vorgang: genau eine Rueckfrage, nach Trotzdem verlassen Wechsel mit dem echten navigateToPath', async () => {
    // Echtes navigateToPath (Review KT-16): die zweite moegliche Rueckfrage kaeme aus requestNavigation und laeuft nur
    // dank der Freigabe nach Trotzdem verlassen durch.
    const startPath = window.location.pathname;
    const onAction = vi.fn(() => navigateToPath('assets/TEST-X'));
    const prompt = vi.fn(async () => true);
    const unregister = registerNavigationGuard('Vorgang laeuft');
    const unsetPrompt = setNavigationPrompt(prompt);
    try {
      wrap(<Exit busy={false} onAction={onAction} />);
      fireEvent.click(screen.getByTestId('exit'));
      await waitFor(() => expect(window.location.pathname).toBe(href));
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(onAction).toHaveBeenCalledTimes(1);
    } finally {
      unsetPrompt();
      unregister();
      window.history.replaceState({}, '', startPath);
    }
  });

  it('Waechter aktiv, Bleiben: kein onAction', async () => {
    const onAction = vi.fn();
    const prompt = vi.fn(async () => false);
    const unregister = registerNavigationGuard('Vorgang laeuft');
    const unsetPrompt = setNavigationPrompt(prompt);
    try {
      wrap(<Exit busy={false} onAction={onAction} />);
      fireEvent.click(screen.getByTestId('exit'));
      await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      unsetPrompt();
      unregister();
    }
  });

  it('waehrend eines Vorgangs: kein href, Hinweis statt Rueckfrage des Waechters; Leertaste loest nichts aus', () => {
    const onAction = vi.fn();
    const prompt = vi.fn(async () => true);
    const unregister = registerNavigationGuard('Vorgang laeuft');
    const unsetPrompt = setNavigationPrompt(prompt);
    try {
      wrap(<Exit busy onAction={onAction} />);
      const link = screen.getByTestId('exit');
      expect(link).not.toHaveAttribute('href');
      fireEvent.keyDown(link, { key: ' ' });
      expect(screen.queryByTestId('dialog-busy-hint')).toBeNull();
      fireEvent.click(link);
      expect(screen.getByTestId('dialog-busy-hint')).toBeInTheDocument();
      expect(prompt).not.toHaveBeenCalled();
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      unsetPrompt();
      unregister();
    }
  });

  it('Vorgang endet, waehrend der Link den Fokus hat: href zurueck, Rolle und tabIndex weg, Fokus bleibt', () => {
    const onAction = vi.fn();
    const view = wrap(<Exit busy onAction={onAction} />);
    const link = screen.getByTestId('exit');
    act(() => { link.focus(); });
    expect(link).toHaveAttribute('tabindex', '0');
    expect(link).toHaveAttribute('role', 'link');
    view.rerender(<I18nextProvider i18n={i18n}><Exit busy={false} onAction={onAction} /></I18nextProvider>);
    expect(link).toHaveAttribute('href', href);
    expect(link).not.toHaveAttribute('tabindex');
    expect(link).not.toHaveAttribute('role');
    expect(link).not.toHaveAttribute('aria-disabled');
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('ausserhalb eines Dialogs: onAction direkt', () => {
    const onAction = vi.fn();
    wrap(<DialogExitLink href={href} onAction={onAction} testId="exit">Weg</DialogExitLink>);
    fireEvent.click(screen.getByTestId('exit'));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
