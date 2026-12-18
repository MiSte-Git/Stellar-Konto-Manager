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
import { poolAssetFor } from '../../utils/stellar/liquidityPools.js';
import { checkRemovePoolTrustPreconditions } from '../../utils/stellar/liquidityChecks.js';
import { buildRemovePoolTrustlineTransaction } from '../../utils/stellar/tradingTransactions.js';
import { formatAssetLabelWithIssuer } from '../trading/assetSearchUtils.js';
import useLiquidityAction from './hooks/useLiquidityAction.js';
import { assertSignerWeight, describeLiquidityError, loadFreshState, previewAccount } from './liquiditySubmit.js';
import { formatAmountWithUnit } from './formatPoolAmount.js';
import LiquidityDialogShell, { BTN_PRIMARY, BTN_SECONDARY, FactList, NOTE_ERROR, NOTE_NEUTRAL, NOTE_WARN, OperationsPreview } from './LiquidityDialogShell.jsx';
import { CheckProblems, ResultNote } from './dialogParts.jsx';
import { JobNotes, LiquidityResultDialog, LiquiditySigningOptions } from './jobParts.jsx';
import AccountSendGuardNotice from '../wallet/AccountSendGuardNotice.jsx';
import SendLockWaiting from '../wallet/SendLockWaiting.jsx';
import { NativeLookalikeNotice } from '../ui/AssetName.jsx';

// Eine Pool-Share-Trustline zaehlt als 2 Subentries: 1 XLM Reserve wird frei.
const FREED_RESERVE_STROOPS = 10_000_000n;
const OPERATION_TYPE = 'changeTrust';

function buildRemoveTx({ account, pool, feePerOp, network, timeoutSeconds }) {
  return buildRemovePoolTrustlineTransaction({
    account,
    liquidityPoolId: pool.poolId,
    poolAsset: poolAssetFor(pool.assetA, pool.assetB),
    fee: feePerOp,
    networkPassphrase: passphraseFor(network),
    timeoutSeconds,
  });
}

/**
 * Pool-Share-Trustline mit 0 Shares entfernen (LP Stufe 3), auf demselben Weg wie Abheben
 * (useLiquidityAction: Sendeschutz mit guardedSubmit, Key-Dialog, bei Multisig Job, lokal oder XDR).
 * Gesendet wird genau changeTrust(Pool-Asset, 0). Direkt vor dem Bauen werden Konto und Pool neu
 * geladen; sind die Shares dann nicht mehr genau 0 (inzwischen eingezahlt), wird nichts gesendet.
 * Danach lassen sich die Asset-Trustlines des Pools loeschen, sofern kein anderer Pool sie nutzt.
 */
export default function RemovePoolTrustDialog({ poolId, publicKey, network, onClose, onDone, onBackgroundResult, onBusyChange, onDetachedChange, sendGuard = null }) {
  const { t, i18n } = useTranslation(['liquidity', 'errors', 'submitTransaction', 'common']);
  const { t: tOps } = useTranslation('multisig');
  const locale = numberLocale(i18n);
  const { multisigTimeoutSeconds } = useSettings();
  const action = useLiquidityAction({ publicKey, network, poolId, operationType: OPERATION_TYPE, t, onDone, onBackgroundResult, onDetachedChange, sendGuard });
  // Signieren oder Senden laeuft: die Seite meldet einen Navigationswaechter an (useLiquidityDialogHost).
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => { onBusyChangeRef.current?.(action.processing); }, [action.processing]);
  useEffect(() => () => onBusyChangeRef.current?.(false), []);
  const { data } = action;
  const pool = data.pool;
  const multisig = needsMultipleSignatures(data.account, getRequiredThreshold(OPERATION_TYPE, data.account?.thresholds || {}));
  const [confirmed, setConfirmed] = useState(null);
  const [reviewError, setReviewError] = useState('');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [signingChoice, setSigningChoice] = useState('job');

  const check = useMemo(
    () => (data.account && pool ? checkRemovePoolTrustPreconditions({ account: data.account, poolId, feePerOp: data.feePerOp }) : null),
    [data.account, data.feePerOp, pool, poolId]
  );
  const labelA = pool ? formatAssetLabelWithIssuer(pool.assetA) : '';
  const labelB = pool ? formatAssetLabelWithIssuer(pool.assetB) : '';
  const pairLabel = `${labelA} / ${labelB}`;

  const handleReview = () => {
    setReviewError('');
    if (!check || check.problems.length) return;
    try {
      const tx = buildRemoveTx({ account: previewAccount(data.account), pool, feePerOp: data.feePerOp, network });
      const poolInfo = { [pool.poolId]: { assetA: pool.assetA, assetB: pool.assetB } };
      setConfirmed({ blocks: describeOperations(tx.operations, tOps, publicKey, { poolInfo, locale }) });
    } catch (err) {
      setReviewError(describeLiquidityError(t, err));
    }
  };

  // Frischer Stand: Trustline noch da, Shares genau 0, Fee gedeckt. Sonst { changed, fresh }.
  const verifyFresh = async (server, feePerOp, adjustAccount = null) => {
    const fresh = await loadFreshState(server, publicKey, poolId, adjustAccount);
    const freshCheck = checkRemovePoolTrustPreconditions({ account: fresh.account, poolId, feePerOp });
    if (freshCheck.problems.length) return { changed: t('liquidity:removeTrust.changed'), fresh };
    return { fresh };
  };

  const handleSign = ({ local = false } = {}) => {
    action.begin(confirmed, async (server, collected, alive, adjustAccount) => {
      const v = await verifyFresh(server, data.feePerOp, adjustAccount);
      if (!alive()) return null;
      if (v.changed) {
        setConfirmed(null);
        return v;
      }
      assertSignerWeight(v.fresh.account, collected, OPERATION_TYPE);
      if (!alive()) return null;
      // fresh.buildAccount traegt die balances (adjustedAccount), der Builder prueft daran die Shares.
      return { tx: buildRemoveTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, feePerOp: data.feePerOp, network }) };
    }, { local, onBackToSelection: local ? () => setOptionsOpen(true) : null, actionText: `${t('liquidity:removeTrust.title')}: ${pairLabel}` });
  };

  const unsignedWork = async (server, alive, adjustAccount) => {
    const feePerOp = await resolveFeePerOp(server, { deferred: true });
    const v = await verifyFresh(server, feePerOp, adjustAccount);
    if (!alive()) return null;
    if (v.changed) {
      setConfirmed(null);
      return v;
    }
    const timeoutSeconds = getMultisigTxTimeout({ immediateSubmit: false, multisigTimeoutSeconds });
    const tx = buildRemoveTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, feePerOp, network, timeoutSeconds });
    return {
      tx,
      items: [
        { label: t('liquidity:job.source'), value: publicKey, wrap: true },
        { label: t('liquidity:job.network'), value: getNetworkConfig(network).label },
        { label: t('liquidity:job.pool'), value: `${pairLabel} (${pool.poolId})`, wrap: true },
        { label: t('liquidity:job.poolTrust'), value: t('liquidity:job.poolTrustRemove') },
        { label: t('liquidity:job.maxFee'), hint: t('liquidity:job.maxFeeHint'), value: formatAmountWithUnit(BigInt(tx.fee), 'XLM', locale) },
        { label: t('liquidity:job.noteLabel'), value: t('liquidity:removeTrust.jobHint'), note: true },
      ],
    };
  };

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
    else if (signingChoice === 'xdr') void action.exportXdr(unsignedWork);
    else void action.prepareJob(unsignedWork);
  };
  const signingSummaryRows = confirmed && pool ? [
    [t('liquidity:job.pool'), pairLabel],
    [t('liquidity:job.poolTrust'), t('liquidity:job.poolTrustRemove')],
    [t('liquidity:job.network'), getNetworkConfig(network).label],
  ] : [];

  let body;
  if (data.loading && !pool) body = <p className="text-xs">{t('liquidity:dialog.loading')}</p>;
  else if (data.error && !pool) body = <div className={NOTE_ERROR}>{data.error}</div>;
  else if (action.result) body = <ResultNote result={action.result} network={network} onClose={onClose} />;
  else {
    const removeProblems = check ? check.problems.filter((p) => p.code !== 'insufficientXlmFee') : [];
    const feeProblems = check ? check.problems.filter((p) => p.code === 'insufficientXlmFee') : [];
    body = (
      <>
        <NativeLookalikeNotice assets={[pool.assetA, pool.assetB]} />
        {action.notice && <div className={NOTE_WARN} role="alert">{action.notice}</div>}
        <p className="text-xs">{t('liquidity:removeTrust.intro')}</p>
        <FactList rows={[
          [t('liquidity:job.pool'), pairLabel],
          [t('liquidity:removeTrust.shares'), check && check.shareBalance === null
            ? t('liquidity:removeTrust.sharesUnreadable')
            : formatAmountWithUnit(check?.shareBalance ?? 0n, t('liquidity:units.shares'), locale), { glossary: 'poolShares' }],
          // Gesponserte Trustline: die Reserve geht an den Sponsor, nicht an dieses Konto (Review TO-7).
          [t('liquidity:removeTrust.freedReserve'), check?.sponsored
            ? t('liquidity:removeTrust.freedToSponsor')
            : formatAmountWithUnit(FREED_RESERVE_STROOPS, 'XLM', locale)],
          check && [t('liquidity:dialog.fee'), formatAmountWithUnit(check.feeStroops, 'XLM', locale), { hint: t('liquidity:dialog.feeHint') }],
        ]} />
        {removeProblems.map((p) => (
          <div key={p.code} className={NOTE_NEUTRAL} data-testid="remove-trust-problem">{t(`liquidity:removeTrust.problems.${p.code}`)}</div>
        ))}
        <CheckProblems problems={feeProblems} pool={pool} />
        {reviewError && <div className={NOTE_ERROR}>{reviewError}</div>}
        <JobNotes jobError={action.jobError} jobCreated={action.jobConfirmed} />
        {confirmed ? (
          <>
            <OperationsPreview blocks={confirmed.blocks} legend={t('liquidity:dialog.legend', { a: labelA, b: labelB })} />
            {multisig && <JobNotes hints={[t('liquidity:removeTrust.jobHint')]} />}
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
    <LiquidityDialogShell title={t('liquidity:removeTrust.title')} onClose={onClose} closeDisabled={action.processing} testId="remove-trust-dialog">
      <AccountSendGuardNotice guard={action.guard} network={network} />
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
      <LiquidityResultDialog type="job" result={action.preparedJob} account={data.account} currentAccount={publicKey} operationType={OPERATION_TYPE} onClose={onClose} />
      <LiquidityResultDialog type="xdr" result={action.exportedXdr} account={data.account} operationType={OPERATION_TYPE} onClose={action.clearExportedXdr} />
    </LiquidityDialogShell>
  );
}
