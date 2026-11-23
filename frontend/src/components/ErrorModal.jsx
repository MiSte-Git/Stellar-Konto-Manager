import React from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';

// Fehlermeldung nach einer Aktion (reine Anzeige): Rahmen aus ui/DialogShell.jsx, Fokus auf Schliessen.
function ErrorModal({ message, onClose }) {
  const { t } = useTranslation(['errors', 'common']);
  const closeRef = React.useRef(null);

  if (!message) return null;

  return (
    <DialogShell
      title={<span className="text-red-600 dark:text-red-400">❌ {t('errors:transaction.title', 'Transaction error')}</span>}
      onClose={onClose}
      initialFocusRef={closeRef}
      testId="error-modal"
      actions={(
        <button type="button" ref={closeRef} onClick={onClose} className={btnClass('secondary')}>
          {t('common:option.close')}
        </button>
      )}
    >
      <p className="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-line">{message}</p>
    </DialogShell>
  );
}

export default ErrorModal;
