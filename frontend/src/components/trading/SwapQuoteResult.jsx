import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAmount, numberLocale } from '../../utils/amountFormat.js';
import HelpLabel from './HelpLabel.jsx';
import RatePair from './RatePair.jsx';
import Collapsible from './Collapsible.jsx';
import { btnClass } from '../ui/buttonStyles.js';

/**
 * Ergebnis der Swap-Vorschau (Entschlackung 28.11.): gross, was man erhaelt, darunter der Mindestbetrag und die
 * Hauptaktion. Kurse, Route, Hops, Alter und die Slippage-Eingabe liegen eingeklappt unter Details.
 *
 * quoteState: 'idle' (kein Betrag), 'pending' (Abfrage laeuft oder Eingabe neuer als die Vorschau),
 * 'ready' (Vorschau passt zur Eingabe), 'error'. Die Aktion ist nur bei 'ready' frei (fail-closed).
 */
export default function SwapQuoteResult({
  quoteState,
  error,
  destinationAmount,
  minimumAmount,
  sourceLabel,
  destinationLabel,
  slippage,
  onSlippageChange,
  quoteDetails,
  route,
  refreshComparison,
  amountFormatter,
  formatQuoteAge,
  formatPercent,
  onRefresh,
  refreshDisabled,
  actionLabel,
  onAction,
  actionDisabled,
  actionVariant = 'primary',
  idleText,
  testId = 'swap-quote',
}) {
  const { t, i18n } = useTranslation(['trading', 'common']);
  const locale = numberLocale(i18n);
  const ready = quoteState === 'ready';
  return (
    <div className="mt-3 text-xs text-gray-700 dark:text-blue-100" data-testid={testId}>
      <div className="rounded-sm border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950" aria-live="polite">
        <div className="text-xs font-semibold text-gray-700 dark:text-blue-100">
          {t('trading:assetSearch.swapPreview.youReceive')}
        </div>
        {ready && (
          <div className="mt-1 break-all font-mono text-2xl font-semibold text-gray-900 dark:text-white" data-testid={`${testId}-amount`}>
            {formatAmount(destinationAmount, locale)} {destinationLabel}
          </div>
        )}
        {quoteState === 'pending' && (
          <div className="mt-1 text-lg text-gray-600 dark:text-blue-200" data-testid={`${testId}-pending`}>
            {t('trading:assetSearch.swapPreview.calculating')}
          </div>
        )}
        {quoteState === 'idle' && (
          <div className="mt-1 text-sm text-gray-600 dark:text-blue-200">
            {idleText || t('trading:assetSearch.swapPreview.enterAmount')}
          </div>
        )}
        {quoteState === 'error' && (
          <div role="alert" className="mt-1 rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
            {error}
          </div>
        )}
        {ready && (
          <div className="mt-1 text-gray-700 dark:text-blue-100" data-testid={`${testId}-minimum`}>
            {minimumAmount
              ? t('trading:assetSearch.swapPreview.atLeast', {
                amount: formatAmount(minimumAmount, locale),
                asset: destinationLabel,
                slippage,
              })
              : t('trading:assetSearch.swapPreview.minimumMissing')}
          </div>
        )}
        {refreshComparison && (
          <div className="mt-2 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100">
            <span className="font-semibold">{t('trading:assetSearch.swapPreview.refreshComparison')}: </span>
            <span className="font-mono">
              {refreshComparison.previousDestinationAmount} {'->'} {refreshComparison.latestDestinationAmount} {destinationLabel}
              {' '}({formatPercent(refreshComparison.deltaPercent)})
            </span>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={onAction} disabled={actionDisabled || !ready} className={btnClass(actionVariant)}>
            {actionLabel}
          </button>
          {onRefresh && (quoteState === 'ready' || quoteState === 'error') && (
            <button type="button" onClick={onRefresh} disabled={refreshDisabled} className={btnClass('secondary', 'sm')}>
              {t('trading:assetSearch.swapPreview.recalculate')}
            </button>
          )}
        </div>
      </div>
      <Collapsible
        className="mt-3"
        headerClassName="text-xs"
        title={t('trading:assetSearch.swapPreview.details')}
        summary={t('trading:assetSearch.swapPreview.slippageSummary', { value: slippage })}
        testId={`${testId}-details`}
      >
        <label className="block max-w-[10rem] text-xs">
          <span className="mb-1 block font-semibold">
            <HelpLabel label={t('trading:assetSearch.swapPreview.slippage')} helpKey="trading:assetSearch.help.slippage" />
          </span>
          <input
            value={slippage}
            onChange={(event) => onSlippageChange(event.target.value)}
            className="w-full rounded-sm border border-gray-300 px-3 py-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900"
            inputMode="decimal"
          />
        </label>
        {ready && quoteDetails && (
          <dl className="mt-3 grid gap-2 sm:grid-cols-2">
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.effectiveRate')} helpKey="trading:assetSearch.help.effectiveRate" /></dt>
              <dd className="font-mono">
                <RatePair base={sourceLabel} quote={destinationLabel} rate={quoteDetails.effectiveRate} inverse={quoteDetails.effectiveRateInverse} locale={locale} testId="swap-effective-rate" />
              </dd>
            </div>
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.minimumRate')} helpKey="trading:assetSearch.help.minimumRate" /></dt>
              <dd className="font-mono">
                {quoteDetails.minimumRate
                  ? <RatePair base={sourceLabel} quote={destinationLabel} rate={quoteDetails.minimumRate} inverse={quoteDetails.minimumRateInverse} locale={locale} testId="swap-minimum-rate" />
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.slippageBuffer')} helpKey="trading:assetSearch.help.slippageBuffer" /></dt>
              <dd className="font-mono">
                {quoteDetails.slippageBuffer != null ? `${amountFormatter.format(Math.max(0, quoteDetails.slippageBuffer))} ${destinationLabel}` : '—'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.quoteAge')} helpKey="trading:assetSearch.help.quoteAge" /></dt>
              <dd className="font-mono">{formatQuoteAge(quoteDetails.ageSeconds)}</dd>
            </div>
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.route')} helpKey="trading:assetSearch.help.route" /></dt>
              <dd className="font-mono">{route}</dd>
            </div>
            <div>
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.hops')} helpKey="trading:assetSearch.help.hops" /></dt>
              <dd className="font-mono">{quoteDetails.hops}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-semibold"><HelpLabel label={t('trading:assetSearch.swapPreview.routeDetailed')} helpKey="trading:assetSearch.help.routeDetailed" /></dt>
              <dd className="break-all font-mono">{quoteDetails.detailedRoute}</dd>
            </div>
          </dl>
        )}
      </Collapsible>
    </div>
  );
}
