import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import i18n from '../../i18n.js';
import NavigationGuardDialog from '../NavigationGuardDialog.jsx';
import { confirmNavigation, registerNavigationGuard } from '../../utils/navigationGuard.js';

// KS-9: Rueckfrage des Navigationswaechters als Dialog der App
describe('NavigationGuardDialog', () => {
  let unregister;
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    unregister = registerNavigationGuard('Vorgang laeuft.');
  });
  afterEach(async () => {
    unregister();
    await new Promise((r) => setTimeout(r, 0));
  });

  it('zeigt Text, Bleiben hat den Fokus; Bleiben und Trotzdem verlassen liefern die Antwort', async () => {
    render(<NavigationGuardDialog />);
    let answer;
    await act(async () => { answer = confirmNavigation(); });
    expect(screen.getByText('Vorgang laeuft.')).toBeInTheDocument();
    const stay = screen.getByTestId('confirm-dialog-cancel');
    expect(stay.textContent).toBe(i18n.t('common:navigationGuard.stay'));
    expect(document.activeElement).toBe(stay);
    await act(async () => { fireEvent.click(stay); });
    expect(await answer).toBe(false);
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();

    await act(async () => { answer = confirmNavigation(); });
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-dialog-ok')); });
    expect(await answer).toBe(true);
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
