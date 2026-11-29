// Gemeinsamer Bestaetigungsdialog (Ersatz fuer window.confirm). Anders als window.confirm
// kann ihn der Browser nicht unterdruecken (dann lieferte confirm dauerhaft false).
// Rahmen aus ui/DialogShell.jsx: X oben rechts, Aktionen unten rechts, Escape und X brechen ab.
//
// Anfangsfokus (Entscheidung Michael 23.11.): Bei danger oder risky (Senden, Signieren, Loeschen, Geld oder Key)
// liegt er auf Abbrechen, damit Enter nichts ausloest. Sonst auf der Bestaetigung.
//
//   const { confirm, dialog } = useConfirmDialog();   // aus ./useConfirmDialog.jsx
//   if (!(await confirm({ message: '...', risky: true }))) return;   // dialog irgendwo im JSX rendern
import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';

export default function ConfirmDialog({ title, message, confirmLabel, cancelLabel, danger = false, risky = false, zClass, onConfirm, onCancel }) {
  const { t } = useTranslation(['common']);
  const confirmRef = useRef(null);
  const cancelRef = useRef(null);
  return (
    <DialogShell
      title={title || t('common:option.confirm.action.title')}
      onClose={onCancel}
      zClass={zClass}
      initialFocusRef={danger || risky ? cancelRef : confirmRef}
      testId="confirm-dialog"
      closeTestId="confirm-dialog-x"
      actions={(
        <>
          <button type="button" ref={cancelRef} onClick={onCancel} className={btnClass('secondary')} data-testid="confirm-dialog-cancel">
            {cancelLabel || t('common:option.cancel')}
          </button>
          <button type="button" ref={confirmRef} onClick={onConfirm} className={btnClass(danger ? 'danger' : 'primary')} data-testid="confirm-dialog-ok">
            {confirmLabel || t('common:option.yes')}
          </button>
        </>
      )}
    >
      <p className="whitespace-pre-line text-sm">{message}</p>
    </DialogShell>
  );
}
