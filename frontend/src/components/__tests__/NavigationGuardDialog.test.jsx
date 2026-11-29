import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n.js';
import NavigationGuardDialog from '../NavigationGuardDialog.jsx';
import DialogShell from '../ui/DialogShell.jsx';
import { autoAnswerConfirmDialog } from '../../test/confirmDialogHelper.js';
import { confirmNavigation, registerNavigationGuard, requestNavigation } from '../../utils/navigationGuard.js';

// KS-9: Rueckfrage des Navigationswaechters als Dialog der App
describe('NavigationGuardDialog', () => {
  let unregister;
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    unregister = registerNavigationGuard('Vorgang laeuft.');
  });
  afterEach(async () => {
    unregister?.();
    unregister = null;
    await new Promise((r) => setTimeout(r, 0));
  });

  it('zeigt Text, Bleiben hat den Fokus; Bleiben und Trotzdem verlassen liefern die Antwort', async () => {
    render(<NavigationGuardDialog />);
    let answer;
    await act(async () => { answer = confirmNavigation(); });
    const dlg = screen.getByTestId('navigation-guard');
    expect(screen.getByText('Vorgang laeuft.')).toBeInTheDocument();
    // Text als Beschreibung des Dialogs (Review C5-10)
    const panel = dlg.querySelector('[role="dialog"]');
    expect(document.getElementById(panel.getAttribute('aria-describedby')).textContent).toBe('Vorgang laeuft.');
    const stay = screen.getByTestId('navigation-guard-cancel');
    expect(stay.textContent).toBe(i18n.t('common:navigationGuard.stay'));
    expect(screen.getByTestId('navigation-guard-ok').textContent).toBe(i18n.t('common:navigationGuard.leave'));
    expect(document.activeElement).toBe(stay);
    await act(async () => { fireEvent.click(stay); });
    expect(await answer).toBe(false);
    expect(screen.queryByTestId('navigation-guard')).toBeNull();

    await act(async () => { answer = confirmNavigation(); });
    await act(async () => { fireEvent.click(screen.getByTestId('navigation-guard-ok')); });
    expect(await answer).toBe(true);
  });

  it('X heisst Bleiben; leerer Text zeigt den allgemeinen Text', async () => {
    unregister();
    unregister = registerNavigationGuard('');
    render(<NavigationGuardDialog />);
    let answer;
    await act(async () => { answer = confirmNavigation(); });
    expect(screen.getByText(i18n.t('common:navigationGuard.defaultMessage'))).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByTestId('navigation-guard-x')); });
    expect(await answer).toBe(false);
  });

  // Review C5-2: Testhilfe fuer confirm-dialog darf die Rueckfrage nicht beantworten
  it('autoAnswerConfirmDialog(true) beantwortet die Rueckfrage nicht', async () => {
    const auto = autoAnswerConfirmDialog(true);
    try {
      render(<NavigationGuardDialog />);
      const leave = vi.fn();
      await act(async () => { requestNavigation(leave); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(leave).not.toHaveBeenCalled();
      expect(screen.getByTestId('navigation-guard')).toBeInTheDocument();
      expect(auto.seen).toEqual([]);
      await act(async () => { fireEvent.click(screen.getByTestId('navigation-guard-cancel')); });
    } finally { auto.stop(); }
  });

  it('liegt ueber einem offenen Dialog; Escape schliesst nur die Rueckfrage', async () => {
    const onClose = vi.fn();
    render(
      <>
        <DialogShell title="Unten" onClose={onClose} zClass="z-[60]" testId="unten"><p>Inhalt</p></DialogShell>
        <NavigationGuardDialog />
      </>,
    );
    let answer;
    await act(async () => { answer = confirmNavigation(); });
    expect(screen.getByTestId('navigation-guard').className).toContain('z-[10000]');
    await act(async () => { fireEvent.keyDown(document.activeElement, { key: 'Escape' }); });
    expect(await answer).toBe(false);
    expect(screen.queryByTestId('navigation-guard')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('unten')).toBeInTheDocument();
  });

  // Review C5-1
  it('letzter Waechter meldet sich bei offener Frage ab: Dialog schliesst, Antwort Bleiben', async () => {
    render(<NavigationGuardDialog />);
    const leave = vi.fn();
    const stay = vi.fn();
    await act(async () => { requestNavigation(leave, stay); });
    expect(screen.getByTestId('navigation-guard')).toBeInTheDocument();
    await act(async () => { unregister(); unregister = null; });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.queryByTestId('navigation-guard')).toBeNull();
    expect(stay).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  it('Fokus nach Bleiben: Ausloeser war body, Fokus geht in den Inhalt', async () => {
    const main = document.createElement('main');
    document.body.appendChild(main);
    try {
      document.activeElement?.blur?.();
      render(<NavigationGuardDialog />);
      let answer;
      await act(async () => { answer = confirmNavigation(); });
      await act(async () => { fireEvent.click(screen.getByTestId('navigation-guard-cancel')); });
      expect(await answer).toBe(false);
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      expect(document.activeElement).toBe(main);
    } finally { main.remove(); }
  });

  it('fail-closed: Dialog entfernt, waehrend die Frage offen ist, heisst Bleiben; danach ohne Dialog ebenso', async () => {
    const view = render(<NavigationGuardDialog />);
    let answer;
    await act(async () => { answer = confirmNavigation(); });
    view.unmount();
    expect(await answer).toBe(false);
    expect(await confirmNavigation()).toBe(false);
  });
});
