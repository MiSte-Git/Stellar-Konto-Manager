// Rueckfrage des Navigationswaechters (utils/navigationGuard.js) als Dialog der App statt
// window.confirm (KS-9). Einmal in App gerendert, meldet sich per setNavigationPrompt an.
// Bleiben hat den Anfangsfokus; X, Escape und Bleiben lassen die Seite, wie sie ist.
// Fail-closed: Wird der Dialog entfernt oder meldet sich der letzte Waechter ab, solange eine
// Frage offen ist, gilt sie als Bleiben und der Dialog schliesst (Review C5-1).
// Konnte ein bestaetigter Wechsel nicht ausgefuehrt werden, zeigt er einen kurzen Hinweis
// (setNavigationNotice, Review C5-6).
// Eigene Kennungen (navigation-guard-*), damit Testhilfen fuer confirm-dialog die Rueckfrage
// nicht beantworten (Review C5-2).
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from './ConfirmDialog.jsx';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import { setNavigationNotice, setNavigationPrompt } from '../utils/navigationGuard.js';

const Z = 'z-[10000]'; // ueber allen anderen Dialogen (z. B. Browser-Zurueck bei offenem LP-Dialog)

// Ausloeser war body (z. B. Browser-Zurueck): Fokus nach dem Schliessen in den Inhalt (C5-10)
function focusContentIfLost() {
  if (typeof document === 'undefined') return;
  setTimeout(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const main = document.querySelector('main');
    if (!main) return;
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    try { main.focus({ preventScroll: true }); } catch { /* noop */ }
  }, 0);
}

export default function NavigationGuardDialog() {
  const { t } = useTranslation(['common']);
  const [question, setQuestion] = useState(null); // { key, message }
  const [notice, setNotice] = useState(false);
  const resolveRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const settleOpen = (value) => {
      const resolve = resolveRef.current;
      resolveRef.current = null;
      if (resolve) resolve(value);
    };
    const unregister = setNavigationPrompt((message, { signal } = {}) => new Promise((resolve) => {
      settleOpen(false);
      resolveRef.current = resolve;
      seqRef.current += 1;
      const key = seqRef.current;
      setQuestion({ key, message });
      signal?.addEventListener('abort', () => {
        if (resolveRef.current !== resolve) return;
        settleOpen(false);
        setQuestion((q) => (q && q.key === key ? null : q));
        focusContentIfLost();
      }, { once: true });
    }));
    const unregisterNotice = setNavigationNotice(() => setNotice(true));
    return () => {
      unregister();
      unregisterNotice();
      settleOpen(false);
    };
  }, []);

  const settle = (value) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setQuestion(null);
    if (resolve) resolve(value);
    if (!value) focusContentIfLost();
  };

  return (
    <>
      {question && (
        <ConfirmDialog
          key={question.key}
          title={t('common:navigationGuard.title')}
          message={question.message || t('common:navigationGuard.defaultMessage')}
          cancelLabel={t('common:navigationGuard.stay')}
          confirmLabel={t('common:navigationGuard.leave')}
          danger
          zClass={Z}
          testId="navigation-guard"
          onCancel={() => settle(false)}
          onConfirm={() => settle(true)}
        />
      )}
      {!question && notice && (
        <DialogShell
          title={t('common:navigationGuard.notDoneTitle')}
          onClose={() => { setNotice(false); focusContentIfLost(); }}
          zClass={Z}
          closeOnOverlay
          testId="navigation-guard-notice"
          closeTestId="navigation-guard-notice-x"
          actions={(
            <button type="button" onClick={() => { setNotice(false); focusContentIfLost(); }} className={btnClass('primary')} data-testid="navigation-guard-notice-ok">
              {t('common:option.close')}
            </button>
          )}
        >
          <p className="text-sm">{t('common:navigationGuard.notDone')}</p>
        </DialogShell>
      )}
    </>
  );
}
