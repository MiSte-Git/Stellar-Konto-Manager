// Kursverlauf eines Tokens gegen XLM (oder im Pool gegen das zweite Asset) mit Zeitraum und Umkehren (aus AssetMarketCard ausgelagert, 03.12.): auf der
// Asset-Detailseite und eingeklappt in der Token-Ansicht im Trading. market: Ergebnis von useAssetMarket.
// pairTitle (Trading, Review KT-5): Kopf nur mit dem Paar, weil der Knopf der Collapsible schon Kursverlauf sagt.
// Ansagen macht der Aufrufer ueber eine Region, die schon vor den Daten steht (Trading: ausserhalb der Collapsible,
// Detailseite: in der Karte; Review KT-15, KT-19); hier nur der sichtbare Ladetext.
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PriceChart from './PriceChart.jsx';
import LoadingStatus from './LoadingStatus.jsx';
import { chartRateLimitedText } from './priceHistoryStatus.js';
import { invertSeries } from '../../utils/stellar/assetMarket.js';

// counterCode: Name des Gegenwerts (XLM, beim Pool-Paar ohne XLM das zweite Asset, LP-Graph 05.12.). counterNative:
// ob der Gegenwert natives XLM ist; daran haengen die XLM-Texte und das Volumenformat, nie am Namen (Review LG-1).
export default function PriceHistory({ market, code, counterCode = 'XLM', counterNative = true, fmt, pairTitle = false }) {
  const { t } = useTranslation(['wallet']);
  const [inverted, setInverted] = useState(false);
  const chartSeries = useMemo(() => (inverted ? invertSeries(market.series) : market.series), [inverted, market.series]);
  const ranges = [
    ['24h', t('wallet:assetDetail.market.range.24h', '24 h')],
    ['7d', t('wallet:assetDetail.market.range.7d', '7 Tage')],
    ['30d', t('wallet:assetDetail.market.range.30d', '30 Tage')],
    ['90d', t('wallet:assetDetail.market.range.90d', '3 Monate')],
    ['180d', t('wallet:assetDetail.market.range.180d', '6 Monate')],
    ['365d', t('wallet:assetDetail.market.range.365d', '1 Jahr')],
  ];
  // Umkehren (nur der Verlauf): XLM je 1 Token oder Token je 1 XLM, z. B. bei USDC der Kurs von XLM in USDC.
  const base = inverted ? counterCode : code;
  const unit = inverted ? code : counterCode;
  const rangeLabel = ranges.find(([k]) => k === market.range)?.[1] || '';

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {pairTitle ? (
            <p className="text-sm font-medium text-gray-900 dark:text-white" data-testid="asset-chart-title">{t('wallet:assetDetail.market.chart.pair', { base, unit, defaultValue: '{{unit}} je 1 {{base}}' })}</p>
          ) : (
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white" data-testid="asset-chart-title">{t('wallet:assetDetail.market.chart.title', { base, unit, defaultValue: 'Kursverlauf ({{unit}} je 1 {{base}})' })}</h3>
          )}
          <button
            type="button"
            onClick={() => setInverted((v) => !v)}
            className="rounded-sm border border-gray-300 px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
            data-testid="asset-chart-invert"
          >
            <span aria-hidden="true">⇄ </span>{t('wallet:assetDetail.market.chart.showIn', { unit: base, defaultValue: 'In {{unit}} anzeigen' })}
          </button>
        </div>
        <div className="flex max-w-full flex-wrap rounded-sm border border-gray-300 p-0.5 text-xs dark:border-gray-600" role="group" aria-label={t('wallet:assetDetail.market.range.label', 'Zeitraum')}>
          {ranges.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={market.range === key}
              onClick={() => market.setRange(key)}
              className={`rounded-sm px-2 py-0.5 font-medium ${market.range === key ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <LoadingStatus loading={!!market.seriesLoading} announce={false} />
      {market.seriesLoading ? null : market.seriesError ? (
        <div className="space-y-1">
          <p className="text-sm text-gray-600 dark:text-gray-300">{t('wallet:assetDetail.market.unavailable', 'nicht verfügbar')}</p>
          {/* 429 bei den Tageswerten: Hinweis an der Stelle des Verlaufs, nicht oben in der Karte (Review KT-14) */}
          {market.seriesRateLimited && (
            <p className="text-xs text-amber-800 dark:text-amber-200" data-testid="asset-chart-rate-limited">{chartRateLimitedText(t)}</p>
          )}
        </div>
      ) : (
        <PriceChart series={chartSeries} fmtPrice={fmt.price} rangeLabel={rangeLabel} base={base} unit={unit} volumeUnit={counterCode} volumeNative={counterNative} fmtVolume={counterNative ? fmt.amount : fmt.volume} dateTimeFormat={market.daily ? fmt.day : fmt.date} />
      )}
      {inverted && (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400" data-testid="asset-chart-volume-note">{counterNative
          ? t('wallet:assetDetail.market.chart.volumeStaysXlm', 'Das Volumen bleibt in XLM.')
          : t('wallet:assetDetail.market.chart.volumeStaysUnit', { unit: counterCode, defaultValue: 'Das Volumen bleibt in {{unit}}.' })}</p>
      )}
    </div>
  );
}
