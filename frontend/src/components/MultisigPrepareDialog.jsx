import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import JobSubmitStatusNotice from './multisig/JobSubmitStatusNotice.jsx';
import { isBackendSentStatus } from '../utils/multisig/submitReason.js';

// jobStatus/submitReason: Status aus der Backend-Antwort beim Anlegen. Hat das Backend schon gesendet
// (Erstsignatur erreicht die Schwelle), zeigt der Dialog den Ausgang statt "noch nicht gesendet" (R-2).
// outcomeNoId (Review SGG-10): Antwort ohne gueltige Job-ID. Der Job kann angelegt (und bei vorhandenen Signaturen
// sogar gesendet) sein: offener Ausgang mit Verweis auf die Jobliste, Hash und XDR lokal, kein "noch nicht gesendet".
function MultisigPrepareDialog({ open, onClose, hash, xdr, summary, jobStatus = '', submitReason = '', outcomeNoId = false }) {
  const { t } = useTranslation(['multisig', 'common']);
  const [copied, setCopied] = useState(false);
  const closeRef = useRef(null);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(xdr || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      console.error('copy failed', e);
    }
  };

  const items = summary?.items || [];
  const title = summary?.title || t('multisig:prepare.title');
  const subtitle = summary?.subtitle || t('multisig:prepare.subtitle');
  const backendSent = !outcomeNoId && isBackendSentStatus(jobStatus);

  // Ergebnis nach dem Anlegen (B2c): Der Job existiert schon, deshalb Schliessen statt Abbrechen (vorher stand oben
  // Abbrechen, das nichts abbrach). Fokus auf Schliessen, nichts wird mehr gesendet oder signiert.
  return (
    <DialogShell
      title={title}
      onClose={onClose}
      size="2xl"
      initialFocusRef={closeRef}
      testId="multisig-prepare-dialog"
      actions={(
        <button type="button" ref={closeRef} className={btnClass('primary')} onClick={onClose}>
          {t('common:close')}
        </button>
      )}
    >
        {outcomeNoId && (
          <div role="alert" className="mb-3 text-sm text-orange-800 dark:text-orange-200" data-testid="multisig-prepare-outcome-open">
            {t('multisig:confirm.result.job.outcomeOpenCreateNoIdTx')}
          </div>
        )}
        {!backendSent && !outcomeNoId && <p className="mb-3 text-sm text-gray-700 dark:text-gray-300">{subtitle}</p>}

        {backendSent && <JobSubmitStatusNotice jobStatus={jobStatus} submitReason={submitReason} />}

        {items.length > 0 && (
          <div className="border rounded-sm p-3 mb-3 space-y-1">
            {items.map((item, idx) => (
              <div key={idx} className="text-sm flex flex-wrap gap-2">
                <span className="text-gray-600 dark:text-gray-400">{item.label}:</span>
                <span className="font-mono break-all">{item.value}</span>
              </div>
            ))}
          </div>
        )}

        <div className="border rounded-sm p-3 mb-3">
          <div className="text-sm text-gray-700 dark:text-gray-300 mb-1">{t('multisig:prepare.hashLabel')}</div>
          {outcomeNoId && <div className="text-xs text-gray-700 dark:text-gray-300 mb-1">{t('multisig:confirm.result.job.localHint')}</div>}
          <div className="font-mono break-all text-xs bg-gray-50 dark:bg-gray-900 px-2 py-1 rounded-sm">{hash}</div>
        </div>

        <div className="border rounded-sm p-3">
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="text-sm text-gray-700 dark:text-gray-300">{t('multisig:prepare.xdrLabel')}</div>
            <button
              type="button"
              className={btnClass('secondary', 'sm')}
              onClick={handleCopy}
            >
              {copied ? t('multisig:prepare.copied', 'Kopiert') : t('multisig:prepare.copyXdrButton')}
            </button>
          </div>
          <textarea
            className="w-full h-32 text-xs font-mono bg-gray-50 dark:bg-gray-900 border rounded-sm px-2 py-1"
            readOnly
            value={xdr || ''}
          />
        </div>

        {!backendSent && !outcomeNoId && <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">{t('multisig:prepare.notSentHint')}</p>}
    </DialogShell>
  );
}

export default MultisigPrepareDialog;
