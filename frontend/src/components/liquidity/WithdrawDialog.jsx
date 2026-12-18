import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';
import { getNetworkConfig, passphraseFor } from '../../config/networks.js';
import { resolveFeePerOp } from '../../utils/stellar/fees.js';
import { needsMultipleSignatures } from '../../utils/stellar/isMultisigAccount.js';
import { getRequiredThreshold } from '../../utils/getRequiredThreshold.js';
import { getMultisigTxTimeout } from '../../utils/getMultisigTxTimeout.js';
import { useSettings } from '../../utils/useSettings.js';
import SecretKeyModal from '../SecretKeyModal.jsx';
import { describeOperations } from '../../utils/multisig/describeOperations.js';
import { fromStroops, poolAssetFor, quoteWithdraw, toStroops } from '../../utils/stellar/liquidityPools.js';
import { checkWithdrawPreconditions, findPoolShareLine } from '../../utils/stellar/liquidityChecks.js';
import AmountInput from '../AmountInput.jsx';
import { withdrawSharePreview } from './sharePreview.js';
import { buildLiquidityWithdrawTransaction } from '../../utils/stellar/tradingTransactions.js';
import { formatAssetLabelWithIssuer } from '../trading/assetSearchUtils.js';
import useLiquidityAction from './hooks/useLiquidityAction.js';
import { assertSignerWeight, describeLiquidityError, loadFreshState, previewAccount } from './liquiditySubmit.js';
import { formatAmountWithUnit, formatSlippage, parseAmountInput } from './formatPoolAmount.js';
import { parseSlippagePercent, sharesFromPercent } from './dialogInputs.js';
import LiquidityDialogShell, { BTN_PRIMARY, BTN_SECONDARY, FactList, INPUT, NOTE_ERROR, NOTE_NEUTRAL, NOTE_WARN, OperationsPreview } from './LiquidityDialogShell.jsx';
import { CheckProblems, ResultNote, DetailsWithSlippage, SummaryBox } from './dialogParts.jsx';
import { JobNotes, LiquidityResultDialog, LiquiditySigningOptions } from './jobParts.jsx';
import AccountSendGuardNotice from '../wallet/AccountSendGuardNotice.jsx';
import SendLockWaiting from '../wallet/SendLockWaiting.jsx';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';
import { NativeLookalikeNotice } from '../ui/AssetName.jsx';
import { poolAssetLabels } from './poolAssetLabels.js';

const PERCENT_PRESETS = ['25', '50', '75', '100'];

function buildWithdrawTx({ account, pool, quote, shares, removePoolTrust, feePerOp, network, timeoutSeconds }) {
  return buildLiquidityWithdrawTransaction({
    account,
    liquidityPoolId: pool.poolId,
    amount: fromStroops(shares),
    minAmountA: fromStroops(quote.minAmountA),
    minAmountB: fromStroops(quote.minAmountB),
    removePoolTrust,
    poolAsset: poolAssetFor(pool.assetA, pool.assetB),
    fee: feePerOp,
    networkPassphrase: passphraseFor(network),
    timeoutSeconds,
  });
}

/**
 * Abheben aus einem nativen Pool, direkt signiert oder bei Multisig-Konten
 * zusaetzlich als Multisig-Job. Prozent oder Share-Betrag,
 * Mindestbetraege nach Slippage. Bei 100 % optional die Pool-Trustline
 * entfernen (Default an). Vor dem Bauen wird neu geladen; liegen die neuen
 * Betraege unter den bestaetigten Mindestbetraegen, wird abgebrochen.
 */
export default function WithdrawDialog({ poolId, publicKey, network, onClose, onDone, onBackgroundResult, onBusyChange, onDetachedChange, sendGuard = null }) {
  const { t, i18n } = useTranslation(['liquidity', 'errors', 'submitTransaction', 'common']);
  const { t: tOps } = useTranslation('multisig');
  const locale = numberLocale(i18n);
  const { multisigTimeoutSeconds } = useSettings();
  const action = useLiquidityAction({ publicKey, network, poolId, operationType: 'liquidityPoolWithdraw', t, onDone, onBackgroundResult, onDetachedChange, sendGuard });
  // Signieren oder Senden laeuft: die Seite meldet einen Navigationswaechter an (useLiquidityDialogHost).
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => { onBusyChangeRef.current?.(action.processing); }, [action.processing]);
  useEffect(() => () => onBusyChangeRef.current?.(false), []);
  const { data } = action;
  const pool = data.pool;
  // Optionsauswahl (Job/lokal/XDR) nur, wenn kein einzelner Signer die Schwelle allein erreicht.
  const multisig = needsMultipleSignatures(data.account, getRequiredThreshold('liquidityPoolWithdraw', data.account?.thresholds || {}));
  const [mode, setMode] = useState('percent');
  const [percentInput, setPercentInput] = useState('');
  const [sharesInput, setSharesInput] = useState('');
  const [slippageInput, setSlippageInput] = useState('0.5');
  const [removeTrust, setRemoveTrust] = useState(true);
  const [confirmed, setConfirmed] = useState(null);
  const [reviewError, setReviewError] = useState('');
  // Optionsauswahl fuer Multisig-Konten (Job, alle Signaturen lokal, XDR)
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [signingChoice, setSigningChoice] = useState('job');

  const shareLine = data.account ? findPoolShareLine(data.account, poolId) : null;
  const shareBalance = shareLine ? toStroops(shareLine.balance) : 0n;
  const shares = mode === 'percent' ? sharesFromPercent(shareBalance, percentInput) : parseAmountInput(sharesInput);
  const sharesTooMany = shares !== null && shares > shareBalance;
  const isFull = shares !== null && shares > 0n && shares === shareBalance;
  const effectiveRemove = isFull && removeTrust;
  const slippage = parseSlippagePercent(slippageInput);

  const quote = useMemo(
    () => (pool && shares !== null && !sharesTooMany && slippage.valid ? quoteWithdraw({ pool, shares, slippageBps: slippage.bps }) : null),
    [pool, shares, sharesTooMany, slippage.valid, slippage.bps]
  );
  const check = useMemo(() => {
    if (!data.account || !pool || quote?.status !== 'ok') return null;
    return checkWithdrawPreconditions({ account: data.account, pool, shares, amountA: quote.amountA, amountB: quote.amountB, feePerOp: data.feePerOp, opCount: effectiveRemove ? 2 : 1 });
  }, [data.account, data.feePerOp, pool, quote, shares, effectiveRemove]);

  const edit = (setter) => (value) => {
    setter(value);
    setConfirmed(null);
    setReviewError('');
  };
  const labelA = pool ? formatAssetLabelWithIssuer(pool.assetA) : '';
  const labelB = pool ? formatAssetLabelWithIssuer(pool.assetB) : '';
  // Namen wie in der Pool-Ansicht (XLM-Lookalikes 05.12.)
  const names = pool ? poolAssetLabels(pool.assetA, pool.assetB, { nativeLabel: nativeXlmText(t) }) : null;
  const codeA = names ? names.labelA : '';
  const codeB = names ? names.labelB : '';
  const sharesWithUnit = (stroops) => formatAmountWithUnit(stroops, t('liquidity:units.shares'), locale);
  const sharesAfter = quote?.status === 'ok' ? withdrawSharePreview({ current: shareBalance, shares }) : null;

  const handleReview = () => {
    setReviewError('');
    if (!check || check.problems.length) return;
    try {
      const tx = buildWithdrawTx({ account: previewAccount(data.account), pool, quote, shares, removePoolTrust: effectiveRemove, feePerOp: data.feePerOp, network });
      const poolInfo = { [pool.poolId]: { assetA: pool.assetA, assetB: pool.assetB } };
      setConfirmed({ shares, removePoolTrust: effectiveRemove, slippageBps: quote.slippageBps, quote, blocks: describeOperations(tx.operations, tOps, publicKey, { poolInfo, locale }) });
    } catch (err) {
      setReviewError(describeLiquidityError(t, err));
    }
  };

  // Frischer Stand gegen die bestaetigten Werte (direkter Weg und Job-Weg gleich):
  // { changed, fresh } bei Abweichung, sonst { fresh }.
  const verifyFresh = async (server, c, feePerOp, adjustAccount = null) => {
    const fresh = await loadFreshState(server, publicKey, poolId, adjustAccount);
    const freshQuote = quoteWithdraw({ pool: fresh.pool, shares: c.shares, slippageBps: c.slippageBps });
    const freshLine = findPoolShareLine(fresh.account, poolId);
    const freshBalance = freshLine ? toStroops(freshLine.balance) : 0n;
    if (freshQuote.status !== 'ok' || freshQuote.amountA < c.quote.minAmountA || freshQuote.amountB < c.quote.minAmountB) {
      return { changed: t('liquidity:withdraw.priceChanged'), fresh };
    }
    if (c.removePoolTrust && freshBalance !== c.shares) return { changed: t('liquidity:dialog.checksChanged'), fresh };
    const freshCheck = checkWithdrawPreconditions({ account: fresh.account, pool: fresh.pool, shares: c.shares, amountA: freshQuote.amountA, amountB: freshQuote.amountB, feePerOp, opCount: c.removePoolTrust ? 2 : 1 });
    if (freshCheck.problems.length) return { changed: t('liquidity:dialog.checksChanged'), fresh };
    return { fresh };
  };

  // local: Multisig-Option "Alle Signaturen lokal eingeben" (Rueckweg zur Optionsauswahl).
  const handleSign = ({ local = false } = {}) => {
    const c = confirmed;
    // Gebaut wird im Sende-Lock (guardedSubmit) mit der Sequence eines offenen Pins (adjustAccount).
    action.begin(c, async (server, collected, alive, adjustAccount) => {
      const v = await verifyFresh(server, c, data.feePerOp, adjustAccount);
      if (!alive()) return null;
      if (v.changed) {
        setConfirmed(null);
        return v;
      }
      assertSignerWeight(v.fresh.account, collected, 'liquidityPoolWithdraw');
      if (!alive()) return null;
      // Bestaetigte Mindestbetraege verwenden, nicht die neu berechneten.
      const tx = buildWithdrawTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, quote: c.quote, shares: c.shares, removePoolTrust: c.removePoolTrust, feePerOp: data.feePerOp, network });
      return { tx };
    }, { local, onBackToSelection: local ? () => setOptionsOpen(true) : null, actionText: `${t('liquidity:withdraw.title')}: ${labelA} / ${labelB}` });
  };

  // Multisig-Job und XDR-Export: gleiche Pruefung, Fee fuer spaeteres Einreichen
  // (deferred), Gueltigkeit aus den Einstellungen, bestaetigte Mindestbetraege,
  // unsigniert.
  const unsignedWork = (c) => async (server, alive, adjustAccount) => {
    const feePerOp = await resolveFeePerOp(server, { deferred: true });
    const v = await verifyFresh(server, c, feePerOp, adjustAccount);
    if (!alive()) return null;
    if (v.changed) {
      setConfirmed(null);
      return v;
    }
    const timeoutSeconds = getMultisigTxTimeout({ immediateSubmit: false, multisigTimeoutSeconds });
    const tx = buildWithdrawTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, quote: c.quote, shares: c.shares, removePoolTrust: c.removePoolTrust, feePerOp, network, timeoutSeconds });
    return {
      tx,
      items: [
        { label: t('liquidity:job.source'), value: publicKey, wrap: true },
        { label: t('liquidity:job.network'), value: getNetworkConfig(network).label },
        { label: t('liquidity:job.pool'), value: `${labelA} / ${labelB} (${pool.poolId})`, wrap: true },
        { label: t('liquidity:withdraw.sharesToWithdraw'), value: sharesWithUnit(c.shares) },
        { label: t('liquidity:withdraw.minimum', { asset: codeA }), hint: t('liquidity:withdraw.minimumHint'), value: formatAmountWithUnit(c.quote.minAmountA, labelA, locale) },
        { label: t('liquidity:withdraw.minimum', { asset: codeB }), hint: t('liquidity:withdraw.minimumHint'), value: formatAmountWithUnit(c.quote.minAmountB, labelB, locale) },
        { label: t('liquidity:job.slippage'), value: `${formatSlippage(c.quote.slippageBps, locale)} %` },
        { label: t('liquidity:job.poolTrust'), value: t(c.removePoolTrust ? 'liquidity:job.poolTrustRemove' : 'liquidity:job.poolTrustKeep') },
        // Fee des Jobs (deferred, mindestens 10x Basisgebuehr), nicht die Fee aus der Vorschau.
        { label: t('liquidity:job.maxFee'), hint: t('liquidity:job.maxFeeHint'), value: formatAmountWithUnit(BigInt(tx.fee), 'XLM', locale) },
        { label: t('liquidity:job.noteLabel'), value: [t('liquidity:job.withdrawHint'), c.removePoolTrust ? t('liquidity:job.removeTrustHint') : ''].filter(Boolean).join(' '), note: true },
      ],
    };
  };

  // Multisig-Konten: "Signieren und senden" oeffnet zuerst die Optionsauswahl.
  const handleSignClick = () => {
    if (!multisig) {
      handleSign();
      return;
    }
    setSigningChoice('job');
    setOptionsOpen(true);
  };
  const handleOptionProceed = () => {
    setOptionsOpen(false);
    if (signingChoice === 'local') handleSign({ local: true });
    else if (signingChoice === 'xdr') void action.exportXdr(unsignedWork(confirmed));
    else void action.prepareJob(unsignedWork(confirmed));
  };
  const signingSummaryRows = confirmed && pool ? [
    [t('liquidity:job.pool'), `${labelA} / ${labelB}`],
    [t('liquidity:withdraw.sharesToWithdraw'), sharesWithUnit(confirmed.shares)],
    [t('liquidity:withdraw.minimum', { asset: codeA }), formatAmountWithUnit(confirmed.quote.minAmountA, labelA, locale)],
    [t('liquidity:withdraw.minimum', { asset: codeB }), formatAmountWithUnit(confirmed.quote.minAmountB, labelB, locale)],
    [t('liquidity:job.network'), getNetworkConfig(network).label],
  ] : [];

  let body;
  if (data.loading && !pool) body = <p className="text-xs">{t('liquidity:dialog.loading')}</p>;
  else if (data.error && !pool) body = <div className={NOTE_ERROR}>{data.error}</div>;
  else if (action.result) body = <ResultNote result={action.result} network={network} onClose={onClose} />;
  else if (shareBalance === 0n) body = <div className={NOTE_NEUTRAL}>{t('liquidity:withdraw.noShares')}</div>;
  else {
    body = (
      <>
        <NativeLookalikeNotice assets={[pool.assetA, pool.assetB]} />
        {action.notice && <div className={NOTE_WARN} role="alert">{action.notice}</div>}
        <FactList rows={[[t('liquidity:withdraw.balance'), sharesWithUnit(shareBalance), { glossary: 'poolShares' }]]} />
        <div className="flex gap-2" role="tablist">
          {['percent', 'shares'].map((value) => (
            <button key={value} type="button" role="tab" aria-selected={mode === value} onClick={() => edit(setMode)(value)}
              className={mode === value ? `${BTN_PRIMARY} px-3 py-1 text-xs` : `${BTN_SECONDARY} px-3 py-1 text-xs`}>
              {t(`liquidity:withdraw.mode.${value}`)}
            </button>
          ))}
        </div>
        {mode === 'percent' ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              {PERCENT_PRESETS.map((p) => (
                <button key={p} type="button" className={`${BTN_SECONDARY} px-3 py-1 text-xs`} onClick={() => edit(setPercentInput)(p)}>{p} %</button>
              ))}
            </div>
            <label className="block text-xs">
              <span className="mb-1 block font-semibold">{t('liquidity:withdraw.percent')}</span>
              <input value={percentInput} onChange={(e) => edit(setPercentInput)(e.target.value)} className={`${INPUT} max-w-[8rem]`} inputMode="decimal" />
            </label>
          </div>
        ) : (
          <label className="block text-xs">
            <span className="mb-1 block font-semibold">{t('liquidity:withdraw.shares')}</span>
            <AmountInput value={sharesInput} onChange={edit(setSharesInput)} className={INPUT} />
          </label>
        )}
        {((mode === 'percent' && percentInput && shares === null) || (mode === 'shares' && sharesInput && shares === null)) && (
          <div className={NOTE_ERROR}>{t('liquidity:dialog.invalidAmount')}</div>
        )}
        {sharesTooMany && <div className={NOTE_ERROR}>{t('liquidity:withdraw.tooMany')}</div>}
        {quote && (
          <SummaryBox testId="withdraw-summary" rows={[
            [t('liquidity:withdraw.expected', { asset: codeA }), formatAmountWithUnit(quote.amountA, labelA, locale)],
            [t('liquidity:withdraw.expected', { asset: codeB }), formatAmountWithUnit(quote.amountB, labelB, locale)],
            // Vorschau (26.11.): vorhanden steht oben, hier danach
            sharesAfter && [t('liquidity:withdraw.sharesAfter'), sharesWithUnit(sharesAfter.after)],
          ]} />
        )}
        <DetailsWithSlippage
          testId="withdraw-details"
          slippageValue={slippageInput}
          onSlippageChange={edit(setSlippageInput)}
          slippageValid={slippage.valid}
          rows={quote ? [
            [t('liquidity:withdraw.sharesToWithdraw'), sharesWithUnit(shares)],
            [t('liquidity:withdraw.minimum', { asset: codeA }), formatAmountWithUnit(quote.minAmountA, labelA, locale), { hint: t('liquidity:withdraw.minimumHint') }],
            [t('liquidity:withdraw.minimum', { asset: codeB }), formatAmountWithUnit(quote.minAmountB, labelB, locale), { hint: t('liquidity:withdraw.minimumHint') }],
            check && [t('liquidity:dialog.fee'), formatAmountWithUnit(check.feeStroops, 'XLM', locale), { hint: t('liquidity:dialog.feeHint') }],
          ] : []}
        />
        {quote && quote.status !== 'ok' && <div className={NOTE_NEUTRAL}>{t(`liquidity:withdraw.status.${quote.status}`)}</div>}
        {isFull && (
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={removeTrust} onChange={(e) => edit(setRemoveTrust)(e.target.checked)} />
            <span>{t('liquidity:withdraw.removeTrust')}</span>
          </label>
        )}
        {check && <CheckProblems problems={check.problems} pool={pool} />}
        {reviewError && <div className={NOTE_ERROR}>{reviewError}</div>}
        <JobNotes jobError={action.jobError} jobCreated={action.jobConfirmed} />
        {confirmed ? (
          <>
            <OperationsPreview blocks={confirmed.blocks} legend={t('liquidity:dialog.legend', { a: labelA, b: labelB })} />
            {multisig && <JobNotes hints={[t('liquidity:job.withdrawHint'), confirmed.removePoolTrust ? t('liquidity:job.removeTrustHint') : '']} />}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN_PRIMARY} onClick={handleSignClick} disabled={action.processing || action.jobCreated || action.blocked}>{t('liquidity:dialog.sign')}</button>
              <button type="button" className={BTN_SECONDARY} onClick={() => setConfirmed(null)} disabled={action.jobCreated}>{t('liquidity:dialog.back')}</button>
            </div>
          </>
        ) : (
          <button type="button" className={BTN_PRIMARY} onClick={handleReview} disabled={!check || check.problems.length > 0}>
            {t('liquidity:dialog.review')}
          </button>
        )}
      </>
    );
  }

  return (
    <LiquidityDialogShell title={t('liquidity:withdraw.title')} onClose={onClose} closeDisabled={action.processing} testId="withdraw-dialog">
      <AccountSendGuardNotice guard={action.guard} network={network} />
      {/* Im SecretKeyModal steht der Hinweis dort; hier fuer Job und XDR (ohne Modal). */}
      <SendLockWaiting waiting={action.lockWaiting && !action.showSecretModal} onCancel={action.cancelWaiting} />
      {body}
      <LiquiditySigningOptions
        assets={pool ? [pool.assetA, pool.assetB] : []}
        open={optionsOpen}
        choice={signingChoice}
        onChoiceChange={setSigningChoice}
        onProceed={handleOptionProceed}
        onCancel={() => setOptionsOpen(false)}
        rows={signingSummaryRows}
      />
      {action.showSecretModal && <SecretKeyModal {...action.modalProps} />}
      <LiquidityResultDialog type="job" result={action.preparedJob} account={data.account} currentAccount={publicKey} operationType="liquidityPoolWithdraw" onClose={onClose} />
      <LiquidityResultDialog type="xdr" result={action.exportedXdr} account={data.account} operationType="liquidityPoolWithdraw" onClose={action.clearExportedXdr} />
    </LiquidityDialogShell>
  );
}
