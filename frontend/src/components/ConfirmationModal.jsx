// src/components/ConfirmationModal.jsx
// Bestaetigung vor dem Loeschen von Trustlines (DeleteByIssuer, CompareTrustlines). Rahmen aus ui/DialogShell.jsx.
// Loescht: Fokus auf Abbrechen, Hauptaktion rot. Waehrend die Aktion laeuft, schliessen X, Escape und Abbrechen nicht,
// sondern zeigen den Hinweis des Rahmens (vorher konnte Abbrechen den Dialog schliessen, waehrend das Loeschen
// weiterlief).
// Review DC-2: Die Sperre haengt an diesem Dialog (nicht am app-weiten isLoading), und nach CONFIRM_STALL_MS darf man
// schliessen, damit niemand bei haengendem Horizon festsitzt. Die Aktion laeuft dann weiter, Ja bleibt gesperrt.
// Review DC-6: Der Dialog nennt, welche Trustlines betroffen sind (items).
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell, { DialogCloseButton } from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import { STALL_RELEASE_MS, useStallRelease } from './ui/useStallRelease.js';

// Freigabe nach Zeit ueber den gemeinsamen Hook (Review DE-8).
export const CONFIRM_STALL_MS = STALL_RELEASE_MS;
const MAX_LISTED = 10;

function ConfirmationModal({
  confirmAction,
  setShowConfirm,
  setError,
  setSourceSecret,
  setShowSecretKey,
  setIsLoading,
  setResults,
  items = [],
}) {
  const { t } = useTranslation(['common', 'secretKey']);
  const cancelRef = useRef(null);
  const [running, setRunning] = useState(false);
  const mountedRef = useRef(true);
  // Sofortige Sperre gegen einen zweiten Klick, bevor React neu rendert.
  const runningRef = useRef(false);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const stalled = useStallRelease(running);

  const cancel = () => {
    setShowConfirm(false);
    setResults([t('secretKey:cleared')]);
    setSourceSecret('');
    setShowSecretKey(false);
  };

  const confirm = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setIsLoading(true);
    try {
      await confirmAction();
      setShowConfirm(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsLoading(false);
      runningRef.current = false;
      if (mountedRef.current) setRunning(false);
    }
  };

  const locked = running && !stalled;
  const listed = items.slice(0, MAX_LISTED);

  return (
    <DialogShell
      title={t('common:option.confirm.action.title', 'Confirm action')}
      onClose={cancel}
      closeDisabled={locked}
      initialFocusRef={cancelRef}
      testId="confirmation-modal"
      actions={(
        <>
          <DialogCloseButton buttonRef={cancelRef}>
            {t('common:option.cancel', 'Abbrechen')}
          </DialogCloseButton>
          <button type="button" onClick={confirm} className={btnClass('danger')} disabled={running}>
            {t('common:option.yes', 'Yes')}
          </button>
        </>
      )}
    >
      <p className="text-sm">{t('common:option.confirm.action.text', 'Are you sure?')}</p>
      {listed.length > 0 && (
        <div className="mt-3 text-sm" data-testid="confirmation-items">
          <div className="font-semibold">{t('common:option.confirm.affectedTrustlines', { count: items.length })}</div>
          <ul className="mt-1 max-h-48 list-disc overflow-y-auto pl-5 font-mono text-xs">
            {listed.map((tl) => (
              <li key={`${tl.assetCode}:${tl.assetIssuer}`} className="break-all">{tl.assetCode} {tl.assetIssuer}</li>
            ))}
          </ul>
          {items.length > MAX_LISTED && (
            <div className="mt-1 text-xs text-gray-600 dark:text-gray-300">{t('common:option.confirm.affectedMore', { count: items.length - MAX_LISTED })}</div>
          )}
        </div>
      )}
      {stalled && (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-300" role="status" data-testid="confirmation-stalled">{t('common:option.confirm.stalled')}</p>
      )}
    </DialogShell>
  );
}

export default ConfirmationModal;
