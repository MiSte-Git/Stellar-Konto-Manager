import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DialogShell from '../ui/DialogShell.jsx';
import { btnClass } from '../ui/buttonStyles.js';
import { formatValidUntil } from '../../utils/multisig/formatValidUntil.js';
import JobSubmitStatusNotice from './JobSubmitStatusNotice.jsx';
import { isBackendSentStatus } from '../../utils/multisig/submitReason.js';
import { END_JOB_STATUSES } from '../../utils/multisig/jobResponse.js';

const BTN_OUTLINE = 'px-3 py-1 rounded-sm border border-blue-200 text-blue-700 dark:border-blue-700 dark:text-blue-100 hover:bg-blue-50 dark:hover:bg-blue-900';
const BTN_SMALL = 'px-2 py-1 rounded-sm border border-blue-200 text-blue-700 dark:border-blue-800 dark:text-blue-100 hover:bg-blue-50 dark:hover:bg-blue-900';

function shortKey(pk) {
  const val = String(pk || '');
  return val.length <= 16 ? val : `${val.slice(0, 8)}…${val.slice(-8)}`;
}

async function copyText(text, onDone) {
  try {
    await navigator.clipboard.writeText(text || '');
    onDone(true);
    setTimeout(() => onDone(false), 1500);
  } catch (e) {
    console.error('copy failed', e);
  }
}

/**
 * Ergebnis nach einem Multisig-Job, einem XDR-Export oder einer gesendeten
 * Transaktion. Aus SendPaymentPage herausgeloest (gleiche i18n-Keys) und um
 * Signaturstand, fehlende Signer, Frist und "Zum Job" erweitert.
 *
 * @param {{
 *   type: 'job'|'xdr'|'sent',
 *   jobId?: string, hash?: string, xdr?: string,
 *   validUntil?: string|number,          // tx.timeBounds.maxTime (job/xdr), als Frist angezeigt
 *   signing?: { required: number, collected: number, missingSigners: {publicKey:string, weight:number}[], signedSigners?: {publicKey:string, weight:number}[] } | null,
 *   signNotice?: React.ReactNode,        // Hinweis nach "Jetzt signieren", z. B. Key hatte schon signiert
 *   activeSignerId?: string,             // aktives Konto: hat es schon signiert, ist "Jetzt signieren" gesperrt
 *   summaryItems?: {label:string, value:string}[],   // Zusammenfassung als Liste
 *   children?: React.ReactNode,          // eigene Zusammenfassung (z. B. Liquidity Pools)
 *   notice?: React.ReactNode,            // Zusatzhinweis direkt unter dem Status
 *   explorerLinks?: {href:string, label:string}[],   // nur 'sent'
 *   copyDetailsText?: string,            // nur 'sent': Text fuer "Details kopieren"
 *   jobStatus?: string,                  // nur 'job': Status aus der Backend-Antwort (Anlegen, Merge)
 *   submitReason?: string,               // nur 'job': Grund aus submittedResult (Fehler, unklar)
 *   outcomeOpen?: boolean,               // nur 'job': Ausgang einer gestarteten Signatur offen (Review SGA-2)
 *   submitAttempted?: boolean,           // nur 'job': Endzustand nach einem Sendeversuch (submittedResult, Review SGC-2)
 *   checkPending?: boolean,              // nur 'job': Ledger- oder Live-Pruefung offen (Review SGC-9)
 *   signatureNotAccepted?: boolean,      // nur 'job': Server hat die eigene Signatur nicht uebernommen (Review SGC-7)
 *   accessMissing?: boolean,             // nur 'job': kein gueltiges Zugriffstoken (Review SGC-8)
 *   outcomeKind?: 'sign'|'create'|'createNoId'|'createNoIdTx', // nur 'job': offener Ausgang einer Signatur oder der Anlage (Review SGD-9), Anlage ohne eindeutige Job-ID (Review SGE-15; createNoIdTx: allgemeiner Text fuer Wege ausser der Zahlung, Review SGG-10)
 *   onClose: () => void, onBack?: () => void, onSignNow?: () => void, onOpenJob?: () => void,
 * }} props
 */
export default function MultisigResultDialog({
  type,
  jobId,
  hash,
  xdr,
  validUntil,
  signing = null,
  summaryItems = [],
  children,
  notice,
  explorerLinks = [],
  copyDetailsText,
  onClose,
  onBack,
  onSignNow,
  onOpenJob,
  signNotice = null,
  activeSignerId = '',
  jobStatus = '',
  submitReason = '',
  outcomeOpen = false,
  submitAttempted = false,
  checkPending = false,
  signatureNotAccepted = false,
  accessMissing = false,
  outcomeKind = 'sign',
}) {
  const { t, i18n } = useTranslation(['multisig', 'common']);
  const [copiedXdr, setCopiedXdr] = useState(false);
  const [copiedJobId, setCopiedJobId] = useState(false);
  const [copiedDetails, setCopiedDetails] = useState(false);
  const [showJobInfo, setShowJobInfo] = useState(false);
  const resultCloseRef = useRef(null);
  const hasDeadline = (type === 'job' || type === 'xdr') && validUntil !== undefined && validUntil !== null;
  const unbounded = hasDeadline && (!validUntil || String(validUntil) === '0');
  // Genug Gewicht gesammelt: weiteres Signieren aendert nichts mehr.
  const signingComplete = !!signing && (
    (signing.required > 0 && signing.collected >= signing.required)
    || (Array.isArray(signing.missingSigners) && signing.missingSigners.length === 0 && (signing.signedSigners || []).length > 0)
  );
  // Das aktive Konto hat schon signiert: "Jetzt signieren" wuerde nur dieselbe Signatur
  // wiederholen. Die uebrigen Signer signieren ueber den Job (Zum Job / eigene SKM-Instanz).
  const activeAlreadySigned = !!signing && !!activeSignerId
    && (signing.signedSigners || []).some((s) => s.publicKey === activeSignerId);
  const signNowDisabled = signingComplete || activeAlreadySigned;
  // R-2: Hat das Backend beim Anlegen oder Merge schon gesendet, zeigt der Dialog den Ausgang. Dann nie
  // "noch nicht gesendet" oder "kann jetzt gesendet werden" und kein "Jetzt signieren" (nichts mehr zu
  // signieren; bei submit_unclear und Erfolg waere jeder neue Versuch falsch).
  const backendSent = type === 'job' && isBackendSentStatus(jobStatus);
  // Review SGC-2: Endzustand ohne Ledger-Ergebnis (abgelaufen, Sequence verbraucht, abgelehnt): nie "noch nicht
  // gesendet", kein Jetzt signieren.
  const jobEnded = type === 'job' && END_JOB_STATUSES.has(String(jobStatus || '').toLowerCase());
  // "Noch nicht gesendet" nur fuer einen offenen Job mit abgeschlossener Pruefung (Review SGC-9).
  const notSentKnown = type === 'job' && !backendSent && !jobEnded && !outcomeOpen && !checkPending;
  // Review SGF-10: Anlage ohne eindeutige Job-ID. Kein Zugangshinweis (es gibt kein Zum Job), keine gewoehnlichen
  // naechsten Schritte; Fortschritt und Signerlisten nur als lokal berechnet gekennzeichnet.
  const noJobId = type === 'job' && outcomeOpen && (outcomeKind === 'createNoId' || outcomeKind === 'createNoIdTx');
  // Review SGA-2: Offener Ausgang einer gestarteten Signatur: kein "noch nicht gesendet", kein Jetzt signieren.
  const showSignNow = !!onSignNow && !backendSent && !jobEnded && !outcomeOpen && !checkPending;

  // Ergebnis (B2c): Rahmen aus ui/DialogShell.jsx, z-55 wie bisher. Schliessen unten rechts mit Fokus, optional
  // Zurueck links daneben. "Jetzt signieren" im Inhalt schliesst diesen Dialog selbst, bevor der Key abgefragt wird.
  return (
    <DialogShell
      title={(
        <>
          {type === 'job' && t('multisig:confirm.result.job.title')}
          {type === 'xdr' && t('multisig:confirm.result.xdr.title')}
          {type === 'sent' && t('multisig:confirm.result.sent.title')}
        </>
      )}
      onClose={onClose}
      size="2xl"
      zClass="z-55"
      initialFocusRef={resultCloseRef}
      testId="multisig-result-dialog"
      actions={(
        <>
          {onBack && (
            <button type="button" className={btnClass('secondary')} onClick={onBack}>
              {t('common:option.back', 'Zurück')}
            </button>
          )}
          <button type="button" ref={resultCloseRef} className={btnClass('primary')} onClick={onClose}>
            {t('common:close')}
          </button>
        </>
      )}
    >

        {type === 'sent' && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-green-700 dark:text-green-300 mb-3">
            <span>{t('multisig:confirm.result.sent.status')}</span>
            {copyDetailsText !== undefined && (
              <button type="button" className={BTN_SMALL} onClick={() => { void copyText(copyDetailsText, setCopiedDetails); }}>
                {copiedDetails
                  ? t('multisig:confirm.result.sent.copiedDetails', 'Kopiert')
                  : t('multisig:confirm.result.sent.copyDetails', 'Details kopieren')}
              </button>
            )}
          </div>
        )}
        {type === 'job' && (
          <div className="text-sm text-blue-700 dark:text-blue-200 mb-3 space-y-1">
            {notSentKnown && <div>{t('multisig:confirm.result.job.status')}</div>}
            {signing && signing.required > 0 && (
              <div data-testid="multisig-result-progress">
                {t('multisig:confirm.result.job.progress', { collected: signing.collected, required: signing.required })}
              </div>
            )}
            {signing && noJobId && (
              <div className="text-xs text-gray-700 dark:text-gray-300" data-testid="multisig-result-local">
                {t('multisig:confirm.result.job.localHint')}
              </div>
            )}
          </div>
        )}
        {(backendSent || jobEnded) && (
          <JobSubmitStatusNotice jobStatus={jobStatus} submitReason={submitReason} submitAttempted={submitAttempted} showEnded />
        )}
        {type === 'job' && checkPending && !outcomeOpen && !backendSent && !jobEnded && (
          <div role="alert" className="mb-3 text-sm text-orange-800 dark:text-orange-200" data-testid="multisig-result-check-pending">
            {t('multisig:confirm.result.job.checkPending')}
          </div>
        )}
        {type === 'job' && signatureNotAccepted && (
          <div role="alert" className="mb-3 text-sm text-red-700 dark:text-red-300" data-testid="multisig-result-signature-not-accepted">
            {t('multisig:confirm.result.job.signatureNotAccepted')}
          </div>
        )}
        {type === 'job' && accessMissing && !noJobId && !backendSent && !jobEnded && (
          <div className="mb-3 text-sm text-gray-700 dark:text-gray-300" data-testid="multisig-result-access-missing">
            {t('multisig:confirm.result.job.accessMissing')}
          </div>
        )}
        {type === 'job' && outcomeOpen && !backendSent && (
          <div role="alert" className="mb-3 text-sm text-orange-800 dark:text-orange-200" data-testid="multisig-result-outcome-open">
            {t(outcomeKind === 'createNoIdTx'
              ? 'multisig:confirm.result.job.outcomeOpenCreateNoIdTx'
              : outcomeKind === 'createNoId'
              ? 'multisig:confirm.result.job.outcomeOpenCreateNoId'
              : (outcomeKind === 'create' ? 'multisig:confirm.result.job.outcomeOpenCreate' : 'multisig:confirm.result.job.outcomeOpen'))}
          </div>
        )}
        {type === 'xdr' && (
          <div className="text-sm text-amber-700 dark:text-amber-300 mb-3 space-y-1">
            <div>{t('multisig:confirm.result.xdr.status')}</div>
            <div>{t('multisig:confirm.result.xdr.noJob')}</div>
            <div className="text-gray-700 dark:text-gray-200">{t('multisig:confirm.result.xdr.hint')}</div>
          </div>
        )}
        {notice}
        {type === 'job' && !noJobId && (
          <div className="flex justify-end mb-3">
            <button
              type="button"
              className={`${BTN_OUTLINE} text-sm`}
              onClick={() => setShowJobInfo((v) => !v)}
              aria-expanded={showJobInfo}
            >
              {t('multisig:confirm.result.job.infoButton')}
            </button>
          </div>
        )}
        {type === 'job' && showJobInfo && !noJobId && (
          <div className="border rounded-sm p-3 mb-3 bg-blue-50 dark:bg-blue-900/30 text-sm text-gray-800 dark:text-gray-100">
            <div className="font-semibold mb-1">{t('multisig:confirm.result.job.infoTitle')}</div>
            <p className="mb-2 text-gray-700 dark:text-gray-200">{t('multisig:confirm.options.job.desc')}</p>
            <ul className="list-disc ml-5 space-y-1">
              {[
                t('multisig:confirm.options.job.infoBody.one'),
                t('multisig:confirm.options.job.infoBody.two'),
                t('multisig:confirm.options.job.infoBody.three'),
                t('multisig:confirm.options.job.infoBody.four'),
              ].map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        {summaryItems.length > 0 && (
          <div className="border rounded-sm p-3 mb-3 space-y-1">
            {summaryItems.map((item, idx) => (
              <div key={idx} className="text-sm flex flex-wrap gap-2">
                <span className="text-gray-600 dark:text-gray-400">{item.label}:</span>
                <span className="font-mono break-all">{item.value}</span>
              </div>
            ))}
          </div>
        )}
        {children && <div className="border rounded-sm p-3 mb-3">{children}</div>}

        {hasDeadline && (
          <p className="text-sm font-medium mb-3" data-testid="multisig-result-deadline">
            {unbounded
              ? t('multisig:confirm.result.deadlineUnbounded')
              : t('multisig:confirm.result.deadline', { date: formatValidUntil(validUntil, i18n.language, t) })}
          </p>
        )}

        {type === 'job' && signing && (signing.signedSigners || []).length > 0 && (
          <div className="border rounded-sm p-3 mb-3 text-sm" data-testid="multisig-result-signed">
            <div className="font-semibold mb-1">{t('multisig:confirm.result.job.signedTitle')}</div>
            {noJobId && <div className="text-xs text-gray-700 dark:text-gray-300 mb-1">{t('multisig:confirm.result.job.localHint')}</div>}
            <ul className="list-disc ml-5 space-y-0.5 text-green-700 dark:text-green-300">
              {signing.signedSigners.map((s) => (
                <li key={s.publicKey}>
                  <span title={s.publicKey}>{t('multisig:confirm.result.job.signedItem', { signer: shortKey(s.publicKey), weight: s.weight })}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {type === 'job' && signing && signing.missingSigners.length > 0 && (
          <div className="border rounded-sm p-3 mb-3 text-sm" data-testid="multisig-result-missing">
            <div className="font-semibold mb-1">{t('multisig:confirm.result.job.missingTitle')}</div>
            {noJobId && <div className="text-xs text-gray-700 dark:text-gray-300 mb-1">{t('multisig:confirm.result.job.localHint')}</div>}
            <ul className="list-disc ml-5 space-y-0.5">
              {signing.missingSigners.map((s) => (
                <li key={s.publicKey}>
                  <span title={s.publicKey}>{t('multisig:confirm.result.job.missingItem', { signer: shortKey(s.publicKey), weight: s.weight })}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {(jobId || hash) && (
          <div className="grid gap-2 mb-3">
            {jobId && (
              <div className="flex flex-wrap gap-2 text-sm items-center">
                <span className="text-gray-600 dark:text-gray-400">{t('multisig:confirm.result.job.jobIdLabel')}</span>
                <span className="font-mono break-all">{jobId}</span>
                <button type="button" className={BTN_SMALL} onClick={() => { void copyText(jobId, setCopiedJobId); }}>
                  {copiedJobId ? t('multisig:confirm.result.job.copiedJobId') : t('multisig:confirm.result.job.copyJobId')}
                </button>
              </div>
            )}
            {hash && (
              <div className="flex flex-wrap gap-2 text-sm items-center">
                <span className="text-gray-600 dark:text-gray-400">
                  {type === 'sent'
                    ? t('multisig:confirm.result.sent.hashLabel')
                    : type === 'xdr'
                      ? t('multisig:confirm.result.xdr.hashLabel')
                      : t('multisig:confirm.result.job.hashLabel')}
                </span>
                <span className="font-mono break-all">{hash}</span>
                {type === 'sent' && explorerLinks.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {explorerLinks.map((link) => (
                      <a key={link.href} className={BTN_SMALL} href={link.href} target="_blank" rel="noopener noreferrer">{link.label}</a>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {type === 'job' && (showSignNow || (onOpenJob && jobId)) && (
          <div className="flex flex-wrap gap-2 mb-3">
            {showSignNow && (
              <button
                type="button"
                className={`${BTN_OUTLINE} disabled:opacity-50 disabled:cursor-not-allowed`}
                onClick={onSignNow}
                disabled={signNowDisabled}
                title={signingComplete
                  ? t('multisig:confirm.result.job.allCollected')
                  : activeAlreadySigned ? t('multisig:confirm.result.job.activeSigned', { signer: shortKey(activeSignerId) }) : undefined}
                data-testid="multisig-result-sign-now"
              >
                {t('multisig:detail.secretPrompt.signNow', 'Jetzt signieren')}
              </button>
            )}
            {onOpenJob && jobId && (
              <button type="button" className={BTN_OUTLINE} onClick={onOpenJob}>
                {t('multisig:confirm.result.job.openJob')}
              </button>
            )}
          </div>
        )}

        {type === 'job' && signNotice && !backendSent && (
          <div className="mb-3 text-sm text-amber-700 dark:text-amber-300" data-testid="multisig-result-sign-notice">{signNotice}</div>
        )}
        {type === 'job' && showSignNow && signingComplete && (
          <div className="mb-3 text-sm text-green-700 dark:text-green-300" data-testid="multisig-result-complete">{t('multisig:confirm.result.job.allCollected')}</div>
        )}
        {type === 'job' && showSignNow && !signingComplete && activeAlreadySigned && (
          <div className="mb-3 text-sm text-gray-700 dark:text-gray-300" data-testid="multisig-result-active-signed">
            {t('multisig:confirm.result.job.activeSigned', { signer: shortKey(activeSignerId) })}
          </div>
        )}

        {type === 'xdr' && xdr && (
          <div className="border rounded-sm p-3">
            <div className="flex items-center justify-between gap-2 mb-1">
              <div className="text-sm text-gray-700 dark:text-gray-300">{t('multisig:prepare.xdrLabel')}</div>
              <button type="button" className={BTN_OUTLINE} onClick={() => { void copyText(xdr, setCopiedXdr); }}>
                {copiedXdr ? t('multisig:prepare.copied', 'Kopiert') : t('multisig:confirm.result.copyXdr')}
              </button>
            </div>
            <textarea
              className="w-full h-32 text-xs font-mono bg-gray-50 dark:bg-gray-900 border rounded-sm px-2 py-1"
              readOnly
              value={xdr || ''}
            />
          </div>
        )}

        {notSentKnown && (
          <div className="mt-3 text-sm space-y-1 text-amber-700 dark:text-amber-400">
            <p>{t('multisig:prepare.notSentHint')}</p>
            <p className="text-gray-700 dark:text-gray-300">{t('multisig:prepare.closeHint', 'Du kannst diesen Dialog schließen, sobald Du unterzeichnet hast und der Multisig-Auftrag erstellt wurde; der nächste Signer findet die Job-ID im Menü „Multisig-Jobs“.')}</p>
          </div>
        )}

    </DialogShell>
  );
}
