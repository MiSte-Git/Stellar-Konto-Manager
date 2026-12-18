import React from 'react';
import { useTranslation } from 'react-i18next';
import { NOTE_ERROR, NOTE_NEUTRAL, NOTE_WARN } from './LiquidityDialogShell.jsx';
import { NETWORKS } from '../../config/networks.js';
import { shortenKey } from '../trading/assetSearchUtils.js';

/** Ergebnis eines Pool-Submits, dessen Dialog schon abgebaut war (Konto- oder Netzwechsel). */
export default function BackgroundResultNote({ result, onDismiss }) {
  const { t } = useTranslation(['liquidity', 'multisig']);
  let className = NOTE_NEUTRAL;
  let content;
  if (result.type === 'ambiguous') {
    className = NOTE_WARN;
    content = (
      <>
        <div className="font-semibold">{t('liquidity:dialog.ambiguousTitle')}</div>
        <div>{t('liquidity:dialog.ambiguousBody')}</div>
      </>
    );
  } else if (result.type === 'error') {
    className = NOTE_ERROR;
    content = <div>{t('liquidity:background.failed')} {result.message}</div>;
  } else if (result.type === 'jobOutcomeOpen') {
    // Review SGG-10: Anlage ohne gueltige Job-ID nach dem Schliessen: offen, ob der Job existiert (Jobliste pruefen).
    className = NOTE_WARN;
    content = <div>{t('multisig:confirm.result.job.outcomeOpenCreateNoIdTx')}</div>;
  } else if (result.type === 'jobCreated') {
    content = <div className="font-semibold">{t('liquidity:background.jobCreated')}</div>;
  } else {
    content = <div className="font-semibold">{t('liquidity:background.success')}</div>;
  }
  return (
    <div className={className} role={result.type === 'success' || result.type === 'jobCreated' ? 'status' : 'alert'} data-testid="liquidity-background-result">
      {content}
      {result.hash && <div className="mt-1 break-all font-mono">{result.hash}</div>}
      <div className="mt-1">
        {(() => {
          const ctx = { network: NETWORKS[result.network]?.label || result.network, account: shortenKey(result.publicKey) };
          if (result.type === 'jobCreated') return t('liquidity:background.jobContext', { ...ctx, jobId: result.jobId });
          // Review SGH-1: offener Anlageausgang ist nicht gesendet; neutrale Zeile ohne Versandaussage.
          if (result.type === 'jobOutcomeOpen') return t('liquidity:background.jobOpenContext', ctx);
          return t('liquidity:background.context', ctx);
        })()}
      </div>
      <button type="button" className="mt-2 text-xs underline" onClick={onDismiss}>{t('liquidity:background.dismiss')}</button>
    </div>
  );
}
