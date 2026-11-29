// Gemeinsamer Bestaetigungsdialog (Ersatz fuer window.confirm). Anders als window.confirm
// kann ihn der Browser nicht unterdruecken (dann lieferte confirm dauerhaft false).
// Rahmen aus ui/DialogShell.jsx: X oben rechts, Aktionen unten rechts, Escape und X brechen ab.
//
// Anfangsfokus (Entscheidung Michael 23.11.): Bei danger oder risky (Senden, Signieren, Loeschen, Geld oder Key)
// liegt er auf Abbrechen, damit Enter nichts ausloest. Sonst auf der Bestaetigung.
//
//   const { confirm, dialog } = useConfirmDialog();   // aus ./useConfirmDialog.jsx
//   if (!(await confirm({ message: '...', risky: true }))) return;   // dialog irgendwo im JSX rendern
import React, { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';

// testId: Praefix der Kennungen (<testId>, <testId>-x, -cancel, -ok), damit eigene Dialoge (z. B.
// die Rueckfrage des Navigationswaechters) nicht von Testhilfen fuer confirm-dialog getroffen werden.
export default function ConfirmDialog({ title, message, confirmLabel, cancelLabel, danger = false, risky = false, zClass, testId = 'confirm-dialog', onConfirm, onCancel }) {
  const { t } = useTranslation(['common']);
  const messageId = useId();
  const confirmRef = useRef(null);
  const cancelRef = useRef(null);
  return (
    <DialogShell
      title={title || t('common:option.confirm.action.title')}
      onClose={onCancel}
      zClass={zClass}
      initialFocusRef={danger || risky ? cancelRef : confirmRef}
      testId={testId}
      closeTestId={`${testId}-x`}
      ariaDescribedBy={messageId}
      actions={(
        <>
          <button type="button" ref={cancelRef} onClick={onCancel} className={btnClass('secondary')} data-testid={`${testId}-cancel`}>
            {cancelLabel || t('common:option.cancel')}
          </button>
          <button type="button" ref={confirmRef} onClick={onConfirm} className={btnClass(danger ? 'danger' : 'primary')} data-testid={`${testId}-ok`}>
            {confirmLabel || t('common:option.yes')}
          </button>
        </>
      )}
    >
      <p id={messageId} className="whitespace-pre-line text-sm">{message}</p>
    </DialogShell>
  );
}
