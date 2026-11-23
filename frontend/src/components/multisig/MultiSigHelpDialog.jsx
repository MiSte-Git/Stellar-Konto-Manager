import React from 'react';
import { useTranslation } from 'react-i18next';
import { buildPath } from '../../utils/basePath.js';
import { navigateToPath } from '../../utils/appNavigation.js';
import DialogShell from '../ui/DialogShell.jsx';
import { btnClass } from '../ui/buttonStyles.js';

function MultiSigHelpDialog({ isOpen, onClose }) {
  const { t } = useTranslation('glossary');

  if (!isOpen) return null;

  const toList = (text) => {
    const [intro, ...rest] = String(text || '').split('\n').filter(Boolean);
    return { intro, items: rest.map((line) => line.replace(/^-\s*/, '')) };
  };

  const weights = toList(t('multisig.help.setupWeights'));
  const thresholds = toList(t('multisig.help.setupThresholds'));

  const handleClose = () => {
    if (typeof onClose === 'function') onClose();
  };

  // Reine Hilfe: Klick auf den Hintergrund schliesst wie bisher.
  return (
    <DialogShell
      title={t('multisig.help.title')}
      onClose={handleClose}
      closeOnOverlay
      size="3xl"
      testId="multisig-help-dialog"
      actions={(
        <>
          <a
            href={`${buildPath('glossar')}#g-multisigCorporate`}
            // In der App als Overlay oeffnen statt die Seite neu zu laden (offene Eingaben
            // und erzeugte Schluessel der Seite darunter bleiben erhalten)
            onClick={(e) => {
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onClose?.();
              navigateToPath('glossar#g-multisigCorporate');
            }}
            className="self-center text-sm font-semibold text-blue-700 hover:underline dark:text-blue-300"
          >
            {t('multisig.help.glossaryLinkLabel')}
          </a>
          <button type="button" onClick={handleClose} className={btnClass('primary')}>
            {t('multisig.help.closeLabel')}
          </button>
        </>
      )}
    >
        <div className="space-y-4 text-sm text-gray-800 dark:text-gray-200">
          <p className="rounded-md bg-blue-50 p-3 text-blue-900 dark:bg-blue-950 dark:text-blue-100">
            {t('multisig.help.intro')}
          </p>

          <p className="rounded-md bg-orange-50 p-3 text-orange-900 dark:bg-orange-950 dark:text-orange-100">
            {t('multisig.help.problem')}
          </p>

          <div className="rounded-md border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-800 dark:bg-gray-900/80">
            <p className="mb-2 font-semibold">{t('multisig.help.setupTitle')}</p>
            <p className="text-gray-700 dark:text-gray-300">{weights.intro}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {weights.items.map((line, idx) => (
                <li key={idx} className="text-gray-800 dark:text-gray-200">{line}</li>
              ))}
            </ul>

            <p className="mt-3 text-gray-700 dark:text-gray-300">{thresholds.intro}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {thresholds.items.map((line, idx) => (
                <li key={idx} className="text-gray-800 dark:text-gray-200">{line}</li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            <p>{t('multisig.help.behavior')}</p>
            <p>{t('multisig.help.removal')}</p>
            <p className="font-semibold text-gray-900 dark:text-gray-100">{t('multisig.help.summary')}</p>
          </div>
        </div>
    </DialogShell>
  );
}

export default MultiSigHelpDialog;
