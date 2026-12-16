import React from 'react';
import { useTranslation } from 'react-i18next';

// R-2: Ausgang, wenn das Backend beim Anlegen oder Merge eines Jobs schon gesendet hat. Gemeinsam fuer
// MultisigResultDialog und MultisigPrepareDialog; Texte wie im Job-Detail. Fuer jeden anderen Status
// (pending_signatures, leer) nichts. Ob gesendet: isBackendSentStatus in utils/multisig/submitReason.js.
// Review SGC-2: Mit showEnded zeigt er auch Endzustaende ohne Ledger-Ergebnis (expired, obsolete_seq, rejected), nie
// als "noch nicht gesendet". Nach einem belegt abgewiesenen Sendeversuch (submitAttempted, isRejectedSendAttempt)
// heisst das "Sendeversuch abgelehnt" mit Grund; ein frueherer unklarer Versuch wird getrennt genannt (Review SGD-11).
// Bei obsolete_seq kommt der Hinweis nach ADR 0014 dazu: Die verbrauchte Sequence schliesst einen Versand nicht aus.

function SequenceCheckHint() {
  const { t } = useTranslation(['multisig']);
  return <p className="text-xs" data-testid="multisig-result-seq-check">{t('multisig:confirm.result.job.seqCheckHint')}</p>;
}

export default function JobSubmitStatusNotice({ jobStatus, submitReason = '', submitAttempted = false, showEnded = false }) {
  const { t } = useTranslation(['multisig']);
  const status = String(jobStatus || '').toLowerCase();
  if (showEnded && (status === 'expired' || status === 'obsolete_seq')) {
    return (
      <div role="alert" className="border border-orange-400 bg-orange-50 dark:border-orange-700 dark:bg-orange-900/30 text-sm text-orange-900 dark:text-orange-100 rounded-sm p-3 mb-3 space-y-1" data-testid={submitAttempted ? 'multisig-result-attempt-rejected' : 'multisig-result-ended'}>
        <div className="font-semibold">
          {submitAttempted ? t(`multisig:confirm.result.job.attemptRejected.${status}`) : t(`multisig:job.statusHelp.${status}`)}
        </div>
        {submitReason && (
          <p className="text-xs opacity-80 break-all">
            {submitAttempted
              ? t('multisig:confirm.result.job.attemptReason', { reason: submitReason })
              : t('multisig:confirm.result.job.earlierAttemptReason', { reason: submitReason })}
          </p>
        )}
        {status === 'obsolete_seq' && <SequenceCheckHint />}
      </div>
    );
  }
  if (showEnded && status === 'rejected') {
    return (
      <div role="alert" className="border border-orange-400 bg-orange-50 dark:border-orange-700 dark:bg-orange-900/30 text-sm text-orange-900 dark:text-orange-100 rounded-sm p-3 mb-3" data-testid="multisig-result-ended">
        {t('multisig:job.statusHelp.rejected')}
      </div>
    );
  }
  if (status === 'submitted_success') {
    return (
      <div className="border border-green-400 bg-green-50 dark:border-green-700 dark:bg-green-900/30 text-sm text-green-800 dark:text-green-100 rounded-sm p-3 mb-3" data-testid="multisig-result-submitted">
        {t('multisig:job.statusHelp.submitted_success')}
      </div>
    );
  }
  if (status === 'submitted_failed') {
    return (
      <div role="alert" className="border border-red-400 bg-red-50 dark:border-red-700 dark:bg-red-900/30 text-sm text-red-800 dark:text-red-200 rounded-sm p-3 mb-3" data-testid="multisig-result-submit-failed">
        {submitReason ? t('multisig:detail.submitFailed', { reason: submitReason }) : t('multisig:job.statusHelp.submitted_failed')}
      </div>
    );
  }
  if (status === 'submit_unclear') {
    return (
      <div role="alert" className="border border-orange-400 bg-orange-50 dark:border-orange-700 dark:bg-orange-900/30 text-sm text-orange-900 dark:text-orange-100 rounded-sm p-3 mb-3 space-y-1" data-testid="multisig-result-submit-unclear">
        <div className="font-semibold">{t('multisig:detail.submitUnclear.title')}</div>
        <p className="text-xs">{t('multisig:detail.submitUnclear.body')}</p>
        {submitReason && (
          <p className="text-xs opacity-80 break-all">{t('multisig:detail.submitUnclear.reason', { reason: submitReason })}</p>
        )}
      </div>
    );
  }
  return null;
}
