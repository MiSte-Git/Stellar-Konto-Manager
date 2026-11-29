// Rueckfrage des Navigationswaechters (utils/navigationGuard.js) als Dialog der App statt
// window.confirm (KS-9). Einmal in App gerendert, meldet sich per setNavigationPrompt an.
// Bleiben hat den Anfangsfokus; X, Escape und Bleiben lassen die Seite, wie sie ist.
// Wird der Dialog entfernt, solange eine Frage offen ist, gilt sie als Bleiben (fail-closed).
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from './ConfirmDialog.jsx';
import { setNavigationPrompt } from '../utils/navigationGuard.js';

export default function NavigationGuardDialog() {
  const { t } = useTranslation(['common']);
  const [question, setQuestion] = useState(null); // { key, message }
  const resolveRef = useRef(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const unregister = setNavigationPrompt((message) => new Promise((resolve) => {
      if (resolveRef.current) resolveRef.current(false);
      resolveRef.current = resolve;
      seqRef.current += 1;
      setQuestion({ key: seqRef.current, message });
    }));
    return () => {
      unregister();
      if (resolveRef.current) resolveRef.current(false);
      resolveRef.current = null;
    };
  }, []);

  const settle = (value) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setQuestion(null);
    if (resolve) resolve(value);
  };

  if (!question) return null;
  // Ueber allen anderen Dialogen (z. B. Browser-Zurueck waehrend eines offenen LP-Dialogs)
  return (
    <ConfirmDialog
      key={question.key}
      title={t('common:navigationGuard.title')}
      message={question.message}
      cancelLabel={t('common:navigationGuard.stay')}
      confirmLabel={t('common:navigationGuard.leave')}
      danger
      zClass="z-[10000]"
      onCancel={() => settle(false)}
      onConfirm={() => settle(true)}
    />
  );
}
