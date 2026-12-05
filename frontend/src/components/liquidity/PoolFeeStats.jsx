import React, { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';
import { formatAssetLabelWithIssuer } from '../trading/assetSearchUtils.js';
import { formatAmountWithUnit, formatSharePercentSig } from './formatPoolAmount.js';
import { NOTE_ERROR, NOTE_NEUTRAL } from './LiquidityDialogShell.jsx';
import { poolAssetLabels } from './poolAssetLabels.js';
import { buildPath } from '../../utils/basePath.js';
import { navigateToPath } from '../../utils/appNavigation.js';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';

/** true, solange der erneute Versuch nach 429 noch warten soll; rendert neu, sobald die Zeit um ist. */
function useWaitUntil(at) {
  const [, setTick] = useState(0);
  const waiting = at > Date.now();
  useEffect(() => {
    if (!waiting) return undefined;
    const id = setTimeout(() => setTick((v) => v + 1), Math.max(0, at - Date.now()) + 20);
    return () => clearTimeout(id);
  }, [at, waiting]);
  return waiting;
}

/**
 * Kasten "Gebuehren im Pool" der Pool-Ansicht: was in den letzten 7 und 30 Tagen in den Pool getauscht
 * wurde, die Fee daraus, ihr Anteil an den aktuellen Reserven und, nur bei sicher abgedecktem Zeitraum,
 * die Hochrechnung aufs Jahr. Erklaerung und fester Hinweis (Vergangenheit, keine Zusage, Impermanent
 * Loss) stehen vor der Tabelle, damit kein Prozentwert ohne Einordnung zuerst gelesen wird (Review PV-11).
 * Keine Farbe, keine Wertung. Nur Lade- und Standmeldungen sind eine Live-Region, nicht die Tabelle.
 */
export default function PoolFeeStats({ stats, pool, onRetry }) {
  const { t, i18n } = useTranslation(['liquidity']);
  const locale = numberLocale(i18n);
  const headingId = useId();
  const retryWaiting = useWaitUntil(stats.retryAt || 0);
  const fmtDate = useMemo(() => {
    let df = null;
    try { df = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }); } catch { /* noop */ }
    return (ms) => (ms == null ? '–' : (df ? df.format(new Date(ms)) : new Date(ms).toISOString()));
  }, [locale]);

  // Spaltenkopf: 7 bzw. 30 Tage, oder der tatsaechlich geladene Zeitraum (grosser Pool, siehe poolStats.js)
  const periodLabel = (p) => {
    if (p.key !== 'loaded') return t(`liquidity:feeStats.period.${p.key}`);
    const fmt1 = (v) => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v);
    const hours = p.spanMs / (60 * 60 * 1000);
    if (hours >= 24) return t('liquidity:feeStats.period.loadedDays', { value: fmt1(hours / 24) });
    if (hours >= 1) return t('liquidity:feeStats.period.loadedHours', { value: fmt1(hours) });
    return t('liquidity:feeStats.period.loadedMinutes', { value: Math.max(1, Math.round(hours * 60)) });
  };
  const labelA = formatAssetLabelWithIssuer(pool.assetA);
  const labelB = formatAssetLabelWithIssuer(pool.assetB);
  // Eindeutige Namen wie im Rest der Pool-Ansicht (Review LG-10)
  const { labelA: codeA, labelB: codeB } = poolAssetLabels(pool.assetA, pool.assetB, { nativeLabel: nativeXlmText(t) });
  const feePercent = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(pool.feeBps / 100);

  let status = null;
  let body = null;
  if (stats.status === 'loading' || stats.status === 'idle') {
    status = t('liquidity:feeStats.loading', { pages: stats.pages, max: stats.maxPages });
  } else if (stats.status === 'error') {
    body = (
      <div className={NOTE_ERROR}>
        {stats.error === 'rateLimited' ? t('liquidity:feeStats.rateLimited') : t('liquidity:feeStats.loadFailed')}{' '}
        <button type="button" onClick={onRetry} disabled={retryWaiting} className="underline hover:no-underline disabled:no-underline">
          {retryWaiting ? t('liquidity:feeStats.retryWait') : t('liquidity:feeStats.retry')}
        </button>
      </div>
    );
    status = stats.error === 'rateLimited' ? t('liquidity:feeStats.rateLimited') : t('liquidity:feeStats.loadFailed');
  } else {
    const periods = stats.periods;
    // Mindestwerte (Zeitraum nicht ganz geladen oder unlesbare Eintraege) stehen mit "mindestens" in der Zelle.
    const atLeast = (p, text) => (p.minimum ? t('liquidity:feeStats.atLeast', { value: text }) : text);
    const amount = (p, v, unit) => atLeast(p, formatAmountWithUnit(v, unit, locale));
    const rows = [
      { key: 'trades', label: t('liquidity:feeStats.rows.trades'), cell: (p) => atLeast(p, p.tradeCount.toLocaleString(locale)) },
      { key: 'inA', label: t('liquidity:feeStats.rows.swappedIn', { asset: codeA }), cell: (p) => amount(p, p.inA, labelA) },
      { key: 'inB', label: t('liquidity:feeStats.rows.swappedIn', { asset: codeB }), cell: (p) => amount(p, p.inB, labelB) },
      { key: 'feeA', label: t('liquidity:feeStats.rows.fee', { asset: codeA }), cell: (p) => amount(p, p.feeA, labelA) },
      { key: 'feeB', label: t('liquidity:feeStats.rows.fee', { asset: codeB }), cell: (p) => amount(p, p.feeB, labelB) },
      {
        key: 'share',
        label: t('liquidity:feeStats.rows.reserveShare'),
        cell: (p) => (p.reserveShare == null
          ? t('liquidity:feeStats.notAvailable')
          : atLeast(p, t('liquidity:feeStats.percent', { value: formatSharePercentSig(p.reserveShare, locale) }))),
      },
      {
        key: 'annual',
        label: t('liquidity:feeStats.rows.annualized'),
        cell: (p) => (p.annualized == null
          ? t('liquidity:feeStats.noProjection')
          : t('liquidity:feeStats.percent', { value: formatSharePercentSig(p.annualized, locale) })),
        small: true,
      },
    ];
    const notes = [];
    const note = (id, text) => notes.push({ id, text });
    if (stats.clock === 'device') note('clock', t('liquidity:feeStats.notes.deviceClock'));
    if (stats.interrupted) {
      note('interrupted', t(stats.interruptedRateLimited ? 'liquidity:feeStats.notes.interruptedRateLimited' : 'liquidity:feeStats.notes.interrupted', { count: stats.loadedTrades.toLocaleString(locale) }));
    }
    periods.forEach((p) => {
      const period = periodLabel(p);
      if (p.key === 'loaded') {
        note(`${p.key}-loaded`, t('liquidity:feeStats.notes.loaded', { count: stats.loadedTrades.toLocaleString(locale), max: (stats.maxPages * stats.pageLimit).toLocaleString(locale), since: fmtDate(p.coveredSince) }));
      } else if (p.coverage === 'partial') {
        note(`${p.key}-partial`, t('liquidity:feeStats.notes.partial', { period, count: stats.loadedTrades.toLocaleString(locale), since: fmtDate(p.coveredSince) }));
      }
      if (p.unreadable > 0) note(`${p.key}-unreadable`, t('liquidity:feeStats.notes.unreadable', { period, count: p.unreadable }));
      if (p.historyStartsAt != null) note(`${p.key}-history`, t('liquidity:feeStats.notes.historyStarts', { period, date: fmtDate(p.historyStartsAt) }));
    });
    if (pool.reserveA <= 0n || pool.reserveB <= 0n) note('empty', t('liquidity:feeStats.notes.emptyPool'));
    status = t('liquidity:feeStats.asOf', { date: fmtDate(stats.at) });
    body = (
      <>
        <div
          className="overflow-x-auto focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500"
          tabIndex={0}
          role="region"
          aria-labelledby={headingId}
        >
          <table className="w-full text-left text-xs" data-testid="pool-fee-stats-table" aria-labelledby={headingId}>
            <thead>
              <tr className="border-b border-gray-200 dark:border-gray-700">
                <th scope="col" className="py-1 pr-3 font-semibold">{t('liquidity:feeStats.rows.label')}</th>
                {periods.map((p) => (
                  <th key={p.key} scope="col" className="py-1 pr-3 font-semibold">{periodLabel(p)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-b border-gray-100 dark:border-gray-800" data-testid={`pool-fee-row-${row.key}`}>
                  <th scope="row" className={`py-1 pr-3 font-normal ${row.small ? 'text-gray-600 dark:text-gray-300' : ''}`}>{row.label}</th>
                  {periods.map((p) => (
                    <td key={p.key} className={`py-1 pr-3 font-mono ${row.small ? 'text-gray-600 dark:text-gray-300' : ''}`}>{row.cell(p)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {notes.length > 0 && (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-gray-700 dark:text-gray-200" data-testid="pool-fee-notes">
            {notes.map((n) => <li key={n.id}>{n.text}</li>)}
          </ul>
        )}
      </>
    );
  }

  return (
    <section
      className="rounded-sm border border-gray-200 bg-white p-3 dark:border-blue-900 dark:bg-blue-900/40"
      data-testid="pool-fee-stats"
      aria-busy={stats.status === 'loading' || stats.status === 'idle'}
    >
      <h2 id={headingId} className="mb-2 text-lg font-semibold">{t('liquidity:feeStats.title')}</h2>
      <p className="mb-2 text-xs text-gray-700 dark:text-gray-200">{t('liquidity:feeStats.intro', { percent: feePercent })}</p>
      <p className="mb-3 text-xs text-gray-700 dark:text-gray-200">{t('liquidity:feeStats.howShown')}</p>
      <div className={`${NOTE_NEUTRAL} mb-3`} data-testid="pool-fee-disclaimer">
        <p>{t('liquidity:feeStats.disclaimerPast')}</p>
        <p className="mt-1">
          {t('liquidity:feeStats.disclaimerLoss')}{' '}
          <a
            href={`${buildPath('glossar')}#g-impermanentLoss`}
            onClick={(e) => {
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              navigateToPath('glossar#g-impermanentLoss');
            }}
            className="font-semibold text-blue-700 underline hover:no-underline dark:text-blue-300"
          >
            {t('liquidity:feeStats.glossaryLink')}
          </a>
        </p>
      </div>
      {body}
      <p className="mt-2 text-xs text-gray-600 dark:text-gray-300" role="status" data-testid="pool-fee-status">{status}</p>
    </section>
  );
}
