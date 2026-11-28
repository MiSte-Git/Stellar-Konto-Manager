import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAmount, numberLocale } from '../../utils/amountFormat.js';
import { formatAssetPath } from './assetSearchUtils.js';
import AmountInput from '../AmountInput.jsx';
import HelpLabel from './HelpLabel.jsx';
import Collapsible from './Collapsible.jsx';
import SwapQuoteResult from './SwapQuoteResult.jsx';
import { btnClass } from '../ui/buttonStyles.js';

/**
 * "Trustline missing" section: limit input + reserve preview + "add
 * trustline" button, plus the combined trustline+swap sub-flow (preview a
 * strict-send path and, if it clears, add the trustline and swap in one
 * transaction). Extracted from AssetSearch.jsx (step 3 of the file-split)
 * without any behavior change - pure presentation, all state/handlers stay
 * in the container and are passed in as props.
 *
 * Only rendered by the container while trustlineStatus.state === 'missing'
 * && accountId - that condition itself stays in the container.
 *
 * swapAmount/swapSlippage/swapPreview are the SAME container state the main
 * SwapSection reads/writes (the combined flow reuses the "trustline present"
 * swap form's fields) - this is intentional shared state, not a duplicate.
 *
 * Entschlackung 28.11.: Reserve als ein Satz, Limit eingeklappt (Vorgabe bleibt), kombinierter Swap mit
 * automatischer Vorschau ueber SwapQuoteResult statt Knopf Preis pruefen.
 */
export default function TrustlineSection({
  trustlineLimit,
  onLimitChange,
  trustlineReserveSummary,
  amountFormatter,
  selectedAssetNeedsAuthorization,
  onAddTrustline,
  isSubmittingTrustline,
  pendingAmbiguousSubmission,
  swapAmount,
  onSwapAmountChange,
  swapSlippage,
  onSwapSlippageChange,
  onPreviewCombined,
  swapPreview,
  quoteState,
  canPreviewTrustlineSwap,
  selectedAssetAuthRequired,
  bestDestinationAmount,
  swapDestinationLabel,
  minimumDestinationAmount,
  quoteDetails,
  swapSourceAsset,
  swapDestinationAsset,
  onOpenTrustlineSwapModal,
  isSubmittingSwap,
  formatQuoteAge,
  formatPercent,
}) {
  const { t, i18n } = useTranslation(['trading', 'common']);
  const amountLocale = numberLocale(i18n);
  const reserveText = trustlineReserveSummary
    ? (trustlineReserveSummary.spendableAfterTrustline == null
      ? t('trading:assetSearch.trustlineFlow.reserveLineUnknown', {
        extra: amountFormatter.format(trustlineReserveSummary.extraReserve),
      })
      : t('trading:assetSearch.trustlineFlow.reserveLine', {
        extra: amountFormatter.format(trustlineReserveSummary.extraReserve),
        spendable: amountFormatter.format(trustlineReserveSummary.spendableAfterTrustline),
      }))
    : '';
  return (
    <section className="mt-4 rounded-sm border border-gray-200 bg-white p-3 dark:border-blue-900 dark:bg-blue-900/40">
      <h3 className="mb-2 text-sm font-semibold">
        {t('trading:assetSearch.trustlineFlow.title')}
      </h3>
      <p className="text-xs text-gray-700 dark:text-blue-100">{t('trading:assetSearch.trustlineFlow.intro')}</p>
      {reserveText && (
        <p className="mt-2 text-xs text-gray-700 dark:text-blue-100" data-testid="trustline-reserve-line">
          <HelpLabel label={reserveText} helpKey="trading:assetSearch.help.reserveIncrease" />
        </p>
      )}
      {selectedAssetNeedsAuthorization && (
        <p className="mt-3 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
          {t('trading:assetSearch.trustlineFlow.authRequiredHint')}
        </p>
      )}
      <div className="mt-3">
        <button
          type="button"
          onClick={onAddTrustline}
          disabled={isSubmittingTrustline || !!pendingAmbiguousSubmission}
          className={btnClass('primary')}
        >
          {isSubmittingTrustline
            ? t('common:main.processing')
            : t('trading:assetSearch.actions.trustlineAdd', 'Add trustline')}
        </button>
      </div>
      <Collapsible
        className="mt-3"
        headerClassName="text-xs"
        title={t('trading:assetSearch.trustlineConfirm.limit')}
        summary={trustlineLimit ? formatAmount(trustlineLimit, amountLocale) : ''}
        testId="trustline-limit-toggle"
      >
        <AmountInput
          id="trustline-limit-input"
          aria-label={t('trading:assetSearch.trustlineConfirm.limit')}
          value={trustlineLimit}
          onChange={onLimitChange}
          className="w-full max-w-xs rounded-sm border border-gray-300 px-3 py-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900"
        />
        <p className="mt-2 text-xs text-gray-700 dark:text-blue-100">
          {t('trading:assetSearch.trustlineFlow.limitHelp')}
        </p>
      </Collapsible>
      <div className="mt-4 border-t border-gray-200 pt-4 dark:border-gray-700">
        <h4 className="mb-2 text-sm font-semibold">{t('trading:assetSearch.trustlineFlow.combinedTitle')}</h4>
        {!canPreviewTrustlineSwap ? (
          <p className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
            {selectedAssetAuthRequired
              ? t('trading:assetSearch.trustlineFlow.authRequiredCombinedBlocked')
              : t('trading:assetSearch.trustlineFlow.combinedOnlyXlm')}
          </p>
        ) : (
          <>
            <label className="block text-xs">
              <span className="mb-1 block font-semibold">{t('trading:assetSearch.swapPreview.sendAmount', { asset: 'XLM' })}</span>
              <AmountInput
                value={swapAmount}
                onChange={onSwapAmountChange}
                className="w-full rounded-sm border border-gray-300 px-3 py-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900"
              />
            </label>
            <SwapQuoteResult
              testId="combined-quote"
              quoteState={quoteState}
              error={swapPreview.error}
              destinationAmount={bestDestinationAmount}
              minimumAmount={minimumDestinationAmount}
              sourceLabel="XLM"
              destinationLabel={swapDestinationLabel}
              slippage={swapSlippage}
              onSlippageChange={onSwapSlippageChange}
              quoteDetails={quoteDetails}
              route={swapPreview.path ? formatAssetPath(swapPreview.path.path, swapSourceAsset, swapDestinationAsset) : ''}
              refreshComparison={swapPreview.refreshComparison}
              amountFormatter={amountFormatter}
              formatQuoteAge={formatQuoteAge}
              formatPercent={formatPercent}
              onRefresh={onPreviewCombined}
              refreshDisabled={swapPreview.loading}
              actionLabel={isSubmittingSwap
                ? t('common:main.processing')
                : t('trading:assetSearch.trustlineFlow.combinedAction')}
              onAction={onOpenTrustlineSwapModal}
              actionDisabled={isSubmittingSwap || !!pendingAmbiguousSubmission}
            />
          </>
        )}
      </div>
    </section>
  );
}
