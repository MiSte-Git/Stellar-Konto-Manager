import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';
import { getNetworkConfig, passphraseFor } from '../../config/networks.js';
import { getHorizonServerForNetwork } from '../../utils/stellar/stellarUtils.js';
import { resolveFeePerOp } from '../../utils/stellar/fees.js';
import { needsMultipleSignatures } from '../../utils/stellar/isMultisigAccount.js';
import { getRequiredThreshold } from '../../utils/getRequiredThreshold.js';
import { openAddTrustline } from '../../utils/appNavigation.js';
import { getMultisigTxTimeout } from '../../utils/getMultisigTxTimeout.js';
import { useSettings } from '../../utils/useSettings.js';
import SecretKeyModal from '../SecretKeyModal.jsx';
import { describeOperations } from '../../utils/multisig/describeOperations.js';
import {
  fromStroops,
  poolAssetFor,
  poolPriceWithin,
  poolSidesInOrder,
  priceWithinBounds,
  quoteDeposit,
  simulateDeposit,
} from '../../utils/stellar/liquidityPools.js';
import { checkDepositPreconditions, findAssetLine, isOwnIssuedAsset, sameAssetSet } from '../../utils/stellar/liquidityChecks.js';
import { buildLiquidityDepositTransaction } from '../../utils/stellar/tradingTransactions.js';
import { formatAssetLabelWithIssuer } from '../trading/assetSearchUtils.js';
import useLiquidityAction from './hooks/useLiquidityAction.js';
import { assertSignerWeight, describeLiquidityError, loadFreshState, loadIssuerFlags, previewAccount } from './liquiditySubmit.js';
import { formatAmountWithUnit, formatPrice, formatPriceDecimal, formatSharePercentSig, formatSlippage, parseAmountInput } from './formatPoolAmount.js';
import { depositSharePreview, ownPoolShares } from './sharePreview.js';
import AmountInput from '../AmountInput.jsx';
import RatePair from '../trading/RatePair.jsx';
import { parseSlippagePercent } from './dialogInputs.js';
import LiquidityDialogShell, { BTN_PRIMARY, BTN_SECONDARY, FactList, INPUT, NOTE_ERROR, NOTE_NEUTRAL, NOTE_WARN, OperationsPreview } from './LiquidityDialogShell.jsx';
import { CheckInfos, CheckProblems, DetailsWithSlippage, ResultNote, SummaryBox } from './dialogParts.jsx';
import { JobNotes, LiquidityResultDialog, LiquiditySigningOptions } from './jobParts.jsx';
import AccountSendGuardNotice from '../wallet/AccountSendGuardNotice.jsx';
import SendLockWaiting from '../wallet/SendLockWaiting.jsx';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';
import { NativeLookalikeNotice } from '../ui/AssetName.jsx';
import { poolAssetLabels } from './poolAssetLabels.js';

function buildDepositTx({ account, pool, check, quote, feePerOp, network, timeoutSeconds }) {
  return buildLiquidityDepositTransaction({
    account,
    missingTrustAssets: check.missingTrustAssets,
    poolAsset: poolAssetFor(pool.assetA, pool.assetB),
    needPoolTrust: check.needPoolTrust,
    liquidityPoolId: pool.poolId,
    maxAmountA: fromStroops(quote.maxAmountA),
    maxAmountB: fromStroops(quote.maxAmountB),
    minPrice: quote.minPrice,
    maxPrice: quote.maxPrice,
    fee: feePerOp,
    networkPassphrase: passphraseFor(network),
    timeoutSeconds,
  });
}

/**
 * Einzahlen in einen nativen Pool, direkt signiert oder bei Multisig-Konten
 * zusaetzlich als Multisig-Job (ohne SecretKeyModal).
 * Der Nutzer gibt den Betrag fuer eine Seite ein, die Gegenseite folgt dem
 * Pool-Verhaeltnis. Vor dem Signieren: Klartext der Operationen und Fakten.
 * Direkt vor dem Bauen werden Konto und Pool neu geladen; liegt der Preis dann
 * ausserhalb der bestaetigten Grenzen, wird abgebrochen und neu angezeigt.
 */
export default function DepositDialog({ poolId, firstAsset, publicKey, network, onClose, onDone, onBackgroundResult, onBusyChange, onDetachedChange, sendGuard = null }) {
  const { t, i18n } = useTranslation(['liquidity', 'errors', 'submitTransaction', 'common']);
  const { t: tOps } = useTranslation('multisig');
  const locale = numberLocale(i18n);
  const { multisigTimeoutSeconds } = useSettings();
  const action = useLiquidityAction({ publicKey, network, poolId, operationType: 'liquidityPoolDeposit', t, onDone, onBackgroundResult, onDetachedChange, sendGuard });
  // Signieren oder Senden laeuft: die Seite meldet einen Navigationswaechter an (useLiquidityDialogHost).
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => { onBusyChangeRef.current?.(action.processing); }, [action.processing]);
  useEffect(() => () => onBusyChangeRef.current?.(false), []);
  const { data } = action;
  const pool = data.pool;
  // Optionsauswahl (Job/lokal/XDR) nur, wenn kein einzelner Signer die Schwelle allein erreicht.
  const multisig = needsMultipleSignatures(data.account, getRequiredThreshold('liquidityPoolDeposit', data.account?.thresholds || {}));
  const [inputIndex, setInputIndex] = useState(0);
  const [amountInput, setAmountInput] = useState('');
  const [slippageInput, setSlippageInput] = useState('0.5');
  const [issuerFlags, setIssuerFlags] = useState({});
  const [confirmed, setConfirmed] = useState(null);
  const [reviewError, setReviewError] = useState('');
  // Optionsauswahl fuer Multisig-Konten (Job, alle Signaturen lokal, XDR)
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [signingChoice, setSigningChoice] = useState('job');

  const sides = useMemo(() => (pool ? poolSidesInOrder(pool, firstAsset) : []), [pool, firstAsset]);
  // Nutzerreihenfolge B/A: Preise invertiert anzeigen (Definition bleibt A/B).
  const invert = !!pool && sides[0].asset.equals(pool.assetB);
  const inputAsset = sides[inputIndex]?.asset || null;
  const side = pool && inputAsset && inputAsset.equals(pool.assetB) ? 'B' : 'A';
  const amount = parseAmountInput(amountInput);
  const slippage = parseSlippagePercent(slippageInput);

  const quote = useMemo(
    () => (pool && amount !== null && slippage.valid ? quoteDeposit({ pool, side, amount, slippageBps: slippage.bps }) : null),
    [pool, amount, side, slippage.valid, slippage.bps]
  );
  const check = useMemo(() => {
    if (!data.account || !pool || quote?.status !== 'ok') return null;
    return checkDepositPreconditions({ account: data.account, pool, maxAmountA: quote.maxAmountA, maxAmountB: quote.maxAmountB, feePerOp: data.feePerOp, issuerFlags });
  }, [data.account, data.feePerOp, pool, quote, issuerFlags]);

  const amountOf = (asset) => (asset.equals(pool.assetA) ? quote.amountA : quote.amountB);
  const labelOf = (asset) => formatAssetLabelWithIssuer(asset);
  // Namen der Seiten wie in der Pool-Ansicht: Token mit einem Code wie XLM mit Herausgeber, natives XLM daneben als
  // XLM (nativ) (XLM-Lookalikes 05.12.)
  const nameOf = (asset) => {
    const names = poolAssetLabels(pool.assetA, pool.assetB, { nativeLabel: nativeXlmText(t) });
    return asset.equals(pool.assetA) ? names.labelA : names.labelB;
  };
  const displayMin = (q) => formatPrice(invert ? q.maxPrice : q.minPrice, locale, invert);
  const displayMax = (q) => formatPrice(invert ? q.minPrice : q.maxPrice, locale, invert);
  // Preise als Menge der ersten Seite je Einheit der zweiten (Nutzerreihenfolge), mit Einheit.
  const priceUnits = sides.length ? { a: labelOf(sides[0].asset), b: labelOf(sides[1].asset) } : { a: '', b: '' };
  // Kurs in beide Richtungen (26.11.): 1 zweite Seite = x erste Seite, darunter umgekehrt.
  const currentPrice = pool && pool.reserveA > 0n && pool.reserveB > 0n
    ? (
      <RatePair
        base={priceUnits.b}
        quote={priceUnits.a}
        rate={invert ? Number(pool.reserveB) / Number(pool.reserveA) : Number(pool.reserveA) / Number(pool.reserveB)}
        format={(v) => formatPriceDecimal(v, locale)}
        testId="deposit-current-price"
      />
    )
    : '—';
  const priceRange = (q) => t('liquidity:deposit.priceRange', { min: displayMin(q), max: displayMax(q), ...priceUnits });
  const sharesWithUnit = (stroops) => formatAmountWithUnit(stroops, t('liquidity:units.shares'), locale);
  // Vorschau der eigenen Pool Shares (26.11.): vorhanden, erhalten, danach, Anteil am Pool danach.
  const ownShares = pool ? ownPoolShares(data.account, pool.poolId) : null;
  const sharePreview = quote?.status === 'ok' && pool ? depositSharePreview({ current: ownShares, expectedShares: quote.expectedShares, totalShares: pool.totalShares }) : null;

  const editInput = (setter) => (value) => {
    setter(value);
    setConfirmed(null);
    setReviewError('');
  };

  // Fuer Assets ohne Trustline die Issuer-Flags laden (auth_required, Clawback), damit
  // die Vorpruefung diese Fakten nennen kann. Selbst ausgegebene Assets brauchen das nicht.
  useEffect(() => {
    if (!data.account || !pool) return undefined;
    const missing = [pool.assetA, pool.assetB]
      .filter((a) => !a.isNative() && !isOwnIssuedAsset(data.account, a) && !findAssetLine(data.account, a));
    if (!missing.length) return undefined;
    let cancelled = false;
    loadIssuerFlags(getHorizonServerForNetwork(network), missing)
      .then((flags) => { if (!cancelled) setIssuerFlags(flags); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [data.account, pool, network]);

  const handleReview = () => {
    setReviewError('');
    if (!check || check.problems.length) return;
    try {
      const tx = buildDepositTx({ account: previewAccount(data.account), pool, check, quote, feePerOp: data.feePerOp, network });
      const poolInfo = { [pool.poolId]: { assetA: pool.assetA, assetB: pool.assetB } };
      setConfirmed({ side, amount, slippageBps: quote.slippageBps, quote, check, blocks: describeOperations(tx.operations, tOps, publicKey, { poolInfo, locale }) });
    } catch (err) {
      setReviewError(describeLiquidityError(t, err));
    }
  };

  // Frischer Stand gegen die bestaetigten Werte (direkter Weg und Job-Weg gleich):
  // { changed, fresh } bei Abweichung, sonst { fresh, freshCheck }.
  const verifyFresh = async (server, c, feePerOp, adjustAccount = null) => {
    const fresh = await loadFreshState(server, publicKey, poolId, adjustAccount);
    const sim = simulateDeposit(fresh.pool, c.quote.maxAmountA, c.quote.maxAmountB);
    const priceOk = poolPriceWithin(fresh.pool, c.quote.minPrice, c.quote.maxPrice)
      && sim.shares > 0n
      && priceWithinBounds(sim.amountA, sim.amountB, c.quote.minPrice, c.quote.maxPrice);
    const freshCheck = checkDepositPreconditions({ account: fresh.account, pool: fresh.pool, maxAmountA: c.quote.maxAmountA, maxAmountB: c.quote.maxAmountB, feePerOp, issuerFlags });
    // #17: dieselben Operationen wie bestaetigt, fehlende Trustlines nach Code und Issuer verglichen
    // (vorher nur die Anzahl). Heute sperrt jede fehlende Asset-Trustline schon als Problem; der
    // Vergleich sichert ab, falls diese Regel gelockert wird.
    const sameOps = freshCheck.needPoolTrust === c.check.needPoolTrust
      && sameAssetSet(freshCheck.missingTrustAssets, c.check.missingTrustAssets);
    if (!priceOk) return { changed: t('liquidity:deposit.priceChanged'), fresh };
    if (!sameOps || freshCheck.problems.length) return { changed: t('liquidity:dialog.checksChanged'), fresh };
    return { fresh, freshCheck };
  };

  // local: Multisig-Option "Alle Signaturen lokal eingeben" (Rueckweg zur Optionsauswahl).
  const handleSign = ({ local = false } = {}) => {
    const c = confirmed;
    const pair = sides.map((s) => labelOf(s.asset)).join(' / ');
    // Gebaut wird im Sende-Lock (guardedSubmit) mit der Sequence eines offenen Pins (adjustAccount).
    action.begin(c, async (server, collected, alive, adjustAccount) => {
      const v = await verifyFresh(server, c, data.feePerOp, adjustAccount);
      if (!alive()) return null;
      if (v.changed) {
        setConfirmed(null);
        return v;
      }
      assertSignerWeight(v.fresh.account, collected, 'liquidityPoolDeposit');
      if (!alive()) return null;
      const tx = buildDepositTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, check: v.freshCheck, quote: c.quote, feePerOp: data.feePerOp, network });
      return { tx };
    }, { local, onBackToSelection: local ? () => setOptionsOpen(true) : null, actionText: `${t('liquidity:deposit.title')}: ${pair}` });
  };

  // Multisig-Job und XDR-Export: gleiche Pruefung, Fee fuer spaeteres Einreichen
  // (deferred), Gueltigkeit aus den Einstellungen. Gebaut wird mit den
  // bestaetigten Werten, unsigniert.
  const unsignedWork = (c) => async (server, alive, adjustAccount) => {
    const feePerOp = await resolveFeePerOp(server, { deferred: true });
    const v = await verifyFresh(server, c, feePerOp, adjustAccount);
    if (!alive()) return null;
    if (v.changed) {
      setConfirmed(null);
      return v;
    }
    const timeoutSeconds = getMultisigTxTimeout({ immediateSubmit: false, multisigTimeoutSeconds });
    const tx = buildDepositTx({ account: v.fresh.buildAccount, pool: v.fresh.pool, check: v.freshCheck, quote: c.quote, feePerOp, network, timeoutSeconds });
    const pair = sides.map((s) => labelOf(s.asset)).join(' / ');
    return {
      tx,
      items: [
        { label: t('liquidity:job.source'), value: publicKey, wrap: true },
        { label: t('liquidity:job.network'), value: getNetworkConfig(network).label },
        { label: t('liquidity:job.pool'), value: `${pair} (${pool.poolId})`, wrap: true },
        ...sides.map((s) => ({
          label: t('liquidity:deposit.provide', { asset: nameOf(s.asset) }),
          hint: t('liquidity:deposit.provideHint'),
          value: formatAmountWithUnit(s.asset.equals(pool.assetA) ? c.quote.maxAmountA : c.quote.maxAmountB, labelOf(s.asset), locale),
        })),
        { label: t('liquidity:deposit.expectedShares'), hint: t('liquidity:deposit.expectedSharesHint'), value: sharesWithUnit(c.quote.expectedShares) },
        { label: t('liquidity:deposit.priceBounds'), value: priceRange(c.quote) },
        { label: t('liquidity:job.slippage'), value: `${formatSlippage(c.quote.slippageBps, locale)} %` },
        { label: t('liquidity:job.poolTrust'), value: t(v.freshCheck.needPoolTrust ? 'liquidity:job.poolTrustCreate' : 'liquidity:job.poolTrustExists') },
        // Fee des Jobs (deferred, mindestens 10x Basisgebuehr), nicht die Fee aus der Vorschau.
        { label: t('liquidity:job.maxFee'), hint: t('liquidity:job.maxFeeHint'), value: formatAmountWithUnit(BigInt(tx.fee), 'XLM', locale) },
        { label: t('liquidity:job.noteLabel'), value: t('liquidity:job.depositHint'), note: true },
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
    [t('liquidity:job.pool'), sides.map((s) => labelOf(s.asset)).join(' / ')],
    ...sides.map((s) => [
      t('liquidity:deposit.provide', { asset: nameOf(s.asset) }),
      formatAmountWithUnit(s.asset.equals(pool.assetA) ? confirmed.quote.maxAmountA : confirmed.quote.maxAmountB, labelOf(s.asset), locale),
      { hint: t('liquidity:deposit.provideHint') },
    ]),
    [t('liquidity:job.network'), getNetworkConfig(network).label],
  ] : [];

  // Fehlende Asset-Trustline: Dialog schliessen, die Trustline-Seite uebernimmt
  // mit vorausgefuelltem Asset. Waehrend eines Vorgangs bleibt der Dialog offen.
  const handleAddTrustline = (asset) => {
    onClose();
    openAddTrustline({ code: asset.getCode(), issuer: asset.getIssuer() });
  };

  let body;
  if (data.loading && !pool) body = <p className="text-xs">{t('liquidity:dialog.loading')}</p>;
  else if (data.error && !pool) body = <div className={NOTE_ERROR}>{data.error}</div>;
  else if (action.result) body = <ResultNote result={action.result} network={network} onClose={onClose} />;
  else if (pool.totalShares === 0n) body = <div className={NOTE_NEUTRAL}>{t('liquidity:deposit.emptyPool')}</div>;
  else {
    const statusText = quote && quote.status !== 'ok' ? t(`liquidity:deposit.status.${quote.status}`) : '';
    body = (
      <>
        <NativeLookalikeNotice assets={[pool.assetA, pool.assetB]} />
        <div className={NOTE_WARN} data-testid="deposit-risk">{t('liquidity:deposit.riskNote')}</div>
        {action.notice && <div className={NOTE_WARN} role="alert">{action.notice}</div>}
        <fieldset className="text-xs">
          <legend className="mb-1 font-semibold">{t('liquidity:deposit.inputSide')}</legend>
          <div className="flex gap-4">
            {sides.map((s, index) => (
              <label key={labelOf(s.asset)} className="inline-flex items-center gap-1">
                <input type="radio" name="deposit-side" checked={inputIndex === index} onChange={() => editInput(setInputIndex)(index)} />
                {nameOf(s.asset)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block text-xs">
          <span className="mb-1 block font-semibold">{t('liquidity:deposit.amount', { asset: labelOf(inputAsset) })}</span>
          <AmountInput value={amountInput} onChange={editInput(setAmountInput)} className={INPUT} />
        </label>
        {amountInput && amount === null && <div className={NOTE_ERROR}>{t('liquidity:dialog.invalidAmount')}</div>}
        <SummaryBox testId="deposit-summary" rows={[
          ...(quote ? sides.map((s) => [t('liquidity:deposit.provide', { asset: nameOf(s.asset) }), formatAmountWithUnit(amountOf(s.asset), labelOf(s.asset), locale), { hint: t('liquidity:deposit.provideHint') }]) : []),
          quote && [t('liquidity:deposit.expectedShares'), sharesWithUnit(quote.expectedShares), { hint: t('liquidity:deposit.expectedSharesHint'), glossary: 'poolShares' }],
          sharePreview && [t('liquidity:deposit.sharesAfter'), sharesWithUnit(sharePreview.after)],
          sharePreview && [t('liquidity:deposit.poolShareAfter'), `${formatSharePercentSig(sharePreview.shareAfter, locale)} %`, { hint: t('liquidity:deposit.poolShareAfterHint') }],
          check && check.reserveIncrease > 0n && [t('liquidity:deposit.reserveIncrease'), formatAmountWithUnit(check.reserveIncrease, 'XLM', locale)],
        ]} />
        <DetailsWithSlippage
          testId="deposit-details"
          slippageValue={slippageInput}
          onSlippageChange={editInput(setSlippageInput)}
          slippageValid={slippage.valid}
          rows={[
            [t('liquidity:deposit.currentPrice'), currentPrice],
            data.account && [t('liquidity:deposit.ownShares'), ownShares == null ? '—' : sharesWithUnit(ownShares)],
            quote?.minPrice && quote?.maxPrice && [t('liquidity:deposit.priceBounds'), priceRange(quote), { hint: t('liquidity:deposit.priceBoundsHint') }],
            check && [t('liquidity:dialog.fee'), formatAmountWithUnit(check.feeStroops, 'XLM', locale), { hint: t('liquidity:dialog.feeHint') }],
          ]}
        />
        {statusText && <div className={NOTE_NEUTRAL}>{statusText}</div>}
        {check && <CheckInfos infos={check.infos} pool={pool} />}
        {check && <CheckProblems problems={check.problems} pool={pool} onAddTrustline={action.processing ? undefined : handleAddTrustline} />}
        {reviewError && <div className={NOTE_ERROR}>{reviewError}</div>}
        <JobNotes jobError={action.jobError} jobCreated={action.jobConfirmed} />
        {confirmed ? (
          <>
            <OperationsPreview blocks={confirmed.blocks} legend={t('liquidity:dialog.legend', { a: labelOf(pool.assetA), b: labelOf(pool.assetB) })} />
            {multisig && <JobNotes hints={[t('liquidity:job.depositHint')]} />}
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
    <LiquidityDialogShell title={t('liquidity:deposit.title')} onClose={onClose} closeDisabled={action.processing} testId="deposit-dialog">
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
      <LiquidityResultDialog type="job" result={action.preparedJob} account={data.account} currentAccount={publicKey} operationType="liquidityPoolDeposit" onClose={onClose} />
      <LiquidityResultDialog type="xdr" result={action.exportedXdr} account={data.account} operationType="liquidityPoolDeposit" onClose={action.clearExportedXdr} />
    </LiquidityDialogShell>
  );
}
