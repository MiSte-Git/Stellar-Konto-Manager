// Job-Detail als Dialog im Hauptfenster (B2c). X, Escape und Schliessen wie Schliessen; gesperrt, solange
// MultisigJobDetail einen schreibenden Vorgang meldet (onBusyChange: Signieren, Zusammenfuehren, Widerruf, Entsperren,
// Ablehnen). Haengt er laenger als STALL_RELEASE_MS, darf man schliessen (Hinweis, der Vorgang laeuft weiter, Review
// DE-3: den Stand zeigt die Job-Liste beim naechsten Laden). Liegt der alte Secret-Key-Dialog des Widerrufs darueber,
// tut Escape nichts. Eigene Komponente, damit die Sperre ohne main.jsx testbar ist (Review DE-6).
import React, { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell, { DialogCloseButton } from '../ui/DialogShell.jsx';
import { useStallRelease } from '../ui/useStallRelease.js';
import useOperationGuard from '../../utils/useOperationGuard.js';

// Wie vorher in main.jsx nachgeladen (eigener Chunk).
const MultisigJobDetail = lazy(() => import('../../pages/MultisigJobDetail.jsx'));

// listJob: Stand des Jobs aus der Liste (Review SGE-1, SGE-3); nur weitergegeben, wenn er zu jobId gehoert.
export default function JobDetailDialog({ jobId, accessToken, currentPublicKey, listJob = null, onClose }) {
  const { t } = useTranslation(['multisig', 'common']);
  const [busy, setBusy] = useState(false);
  const stalled = useStallRelease(busy);
  const locked = busy && !stalled;
  // Buendel 5 Teil A (Review DE-5): Browser-Zurueck schliesst das Detail ueber die URL; waehrend Signieren,
  // Zusammenfuehren, Widerruf oder Ablehnen laeuft, fragt der Navigationswaechter vorher nach.
  useOperationGuard(busy);
  return (
    <DialogShell
      title={t('multisig:detail.title')}
      onClose={onClose}
      closeDisabled={locked}
      size="4xl"
      zClass="z-40"
      testId="job-detail-dialog"
      actions={(
        <DialogCloseButton>
          {t('common:close', 'Schliessen')}
        </DialogCloseButton>
      )}
    >
      {stalled && (
        <p className="mb-3 text-sm text-amber-700 dark:text-amber-300" role="status" data-testid="job-detail-stalled">{t('multisig:detail.stalledClose')}</p>
      )}
      <Suspense fallback={<div className="flex min-h-[200px] items-center justify-center text-sm text-gray-400"><span className="animate-pulse">...</span></div>}>
      <MultisigJobDetail
        key={jobId}
        jobId={jobId}
        accessToken={accessToken}
        currentPublicKey={currentPublicKey}
        listJob={listJob && listJob.id === jobId ? listJob : null}
        onBusyChange={setBusy}
      />
      </Suspense>
    </DialogShell>
  );
}
