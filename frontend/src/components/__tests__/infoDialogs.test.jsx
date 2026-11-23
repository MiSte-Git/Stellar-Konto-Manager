// Stufe B1 (Info-Dialoge auf DialogShell): Schliessen, Fokus und Sperre waehrend der Admin-Anmeldung.
import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import ErrorModal from '../ErrorModal.jsx';
import MultiSigHelpDialog from '../multisig/MultiSigHelpDialog.jsx';
import SmallAdminLink, { ADMIN_LOGIN_TIMEOUT_MS } from '../SmallAdminLink.jsx';
import QuizRunner from '../quiz/QuizRunner.jsx';

const hoisted = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../../utils/appNavigation.js', async (importOriginal) => ({ ...(await importOriginal()), navigateToPath: hoisted.navigate }));
vi.mock('canvas-confetti', () => ({ default: vi.fn() }));

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });
const pressOn = (el) => { fireEvent.mouseDown(el); fireEvent.mouseUp(el); fireEvent.click(el); };
const openAdmin = async () => {
  fireEvent.click(screen.getByTestId('admin-link').querySelector('a'));
  return screen.findByPlaceholderText(i18n.t('common:bugReport.admin.secretPlaceholder'));
};
const confirmBtn = () => screen.getByRole('button', { name: i18n.t('common:bugReport.admin.confirm') });

describe('ErrorModal', () => {
  it('Dialog mit Titel, Fokus auf Schliessen, X und Escape schliessen', () => {
    const onClose = vi.fn();
    wrap(<ErrorModal message="kaputt" onClose={onClose} />);
    expect(screen.getByRole('dialog').textContent).toContain('kaputt');
    expect(document.activeElement).toBe(screen.getByTestId('dialog-actions').querySelector('button'));
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
  it('ohne Meldung nichts', () => {
    wrap(<ErrorModal message="" onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('MultiSigHelpDialog', () => {
  it('Hintergrund, X, Escape und Schliessen-Knopf schliessen; Klick im Dialog nicht', () => {
    const onClose = vi.fn();
    wrap(<MultiSigHelpDialog isOpen onClose={onClose} />);
    const overlay = screen.getByTestId('multisig-help-dialog');
    pressOn(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    pressOn(overlay);
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe('MultiSigHelpDialog: Glossar-Link', () => {
  it('schliesst den Dialog und oeffnet das Glossar in der App; mit Strg bleibt der normale Link', () => {
    const onClose = vi.fn();
    wrap(<MultiSigHelpDialog isOpen onClose={onClose} />);
    const link = screen.getByRole('link', { name: i18n.t('glossary:multisig.help.glossaryLinkLabel') });
    expect(link.getAttribute('href')).toContain('#g-multisigCorporate');
    fireEvent.click(link, { ctrlKey: true });
    expect(hoisted.navigate).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hoisted.navigate).toHaveBeenCalledWith('glossar#g-multisigCorporate');
  });
});

describe('QuizRunner: Sprung-Dialog', () => {
  const quiz = {
    meta: { estimatedMinutes: 1, passPercent: 0.8, threeStarPercent: 0.9 },
    questions: [1, 2, 3].map((n) => ({
      id: `q${n}`, type: 'single', questionKey: 'quiz:l1.q1.question', hintKey: 'quiz:l1.q1.hint',
      options: [{ id: 'a', textKey: 'quiz:l1.q1.a', correct: true, feedbackKey: 'quiz:l1.q1.a.fb' }],
    })),
  };
  it('Springen zur Frage 3 schliesst den Dialog; Escape und Abbrechen schliessen ohne Sprung', () => {
    wrap(<QuizRunner lessonId={1} data={quiz} />);
    const jump = () => fireEvent.click(screen.getByRole('button', { name: i18n.t('quiz.ui:jump') }));
    jump();
    expect(screen.getByRole('dialog', { name: i18n.t('quiz.ui:jumpToQuestion') })).toBeInTheDocument();
    esc();
    expect(screen.queryByRole('dialog')).toBeNull();
    jump();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: i18n.t('quiz.ui:cancel') }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(new RegExp(`^1 ${i18n.t('quiz.ui:of')} 3$`))).toBeInTheDocument();
    jump();
    fireEvent.click(screen.getByRole('button', { name: `${i18n.t('quiz.ui:question')} 3` }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(new RegExp(`^3 ${i18n.t('quiz.ui:of')} 3$`))).toBeInTheDocument();
  });
});

describe('SmallAdminLink', () => {
  it('Fokus im Secret-Feld; waehrend der Anmeldung sind X, Escape, Hintergrund und Abbrechen gesperrt', async () => {
    let finish;
    const fetchMock = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      wrap(<SmallAdminLink />);
      fireEvent.click(screen.getByTestId('admin-link').querySelector('a'));
      const input = await screen.findByPlaceholderText(i18n.t('common:bugReport.admin.secretPlaceholder'));
      expect(document.activeElement).toBe(input);
      fireEvent.change(input, { target: { value: 'geheim' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:bugReport.admin.confirm') })); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
      esc();
      pressOn(screen.getByTestId('admin-login-dialog'));
      expect(screen.getByRole('button', { name: i18n.t('common:bugReport.admin.cancel') })).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      // Gegenprobe: nach fehlgeschlagener Anmeldung schliesst Escape wieder.
      await act(async () => { finish({ ok: false, json: async () => ({ ok: false }) }); });
      esc();
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Mehrere Info-Dialoge', () => {
  it('ein Escape schliesst nur den obersten von zwei Info-Dialogen', () => {
    const outer = vi.fn();
    function Host() {
      const [help, setHelp] = useState(true);
      return (
        <>
          <ErrorModal message="unten" onClose={outer} />
          {help && <MultiSigHelpDialog isOpen onClose={() => setHelp(false)} />}
        </>
      );
    }
    wrap(<Host />);
    esc();
    expect(screen.queryByTestId('multisig-help-dialog')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('SmallAdminLink: Zeitlimit, Erfolg, Secret geleert', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('DB-1: haengt der Server, bricht die Anmeldung nach dem Zeitlimit ab und der Dialog ist wieder schliessbar', async () => {
    const fetchMock = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetchMock);
    wrap(<SmallAdminLink />);
    const input = await openAdmin();
    fireEvent.change(input, { target: { value: 'geheim' } });
    // Fake-Uhr erst nach dem Oeffnen (findBy wartet mit echter Zeit).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(confirmBtn()); });
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    // Gegenprobe: kurz vor dem Limit noch gesperrt.
    await act(async () => { vi.advanceTimersByTime(ADMIN_LOGIN_TIMEOUT_MS - 1); });
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('dialog').textContent).toContain(i18n.t('common:bugReport.admin.timeout'));
  });

  it('Erfolg: weiter zur Admin-Seite', async () => {
    const assign = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })));
    const original = window.location;
    Object.defineProperty(window, 'location', { value: { ...original, assign }, configurable: true });
    try {
      wrap(<SmallAdminLink />);
      const input = await openAdmin();
      fireEvent.change(input, { target: { value: 'geheim' } });
      await act(async () => { fireEvent.click(confirmBtn()); });
      expect(assign).toHaveBeenCalledWith(expect.stringContaining('bugtracker'));
    } finally {
      Object.defineProperty(window, 'location', { value: original, configurable: true });
    }
  });

  it('DB-5: Schliessen leert das Secret sofort (nicht erst beim naechsten Oeffnen)', async () => {
    wrap(<SmallAdminLink />);
    const input = await openAdmin();
    fireEvent.change(input, { target: { value: 'geheim' } });
    expect(input.value).toBe('geheim');
    esc();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.innerHTML).not.toContain('geheim');
    const again = await openAdmin();
    expect(again.value).toBe('');
  });
});
