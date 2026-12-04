// Kurs und Kursverlauf von XLM in der Waehrung der Kopfzeile (XLM-Detailseite, 04.12.). Quelle CoinGecko wie die
// Kopfzeile; die Waehrung folgt der Auswahl dort (XlmPriceContext). Nur Anzeige, keine Bewertung: neutrale Farben,
// keine Kursrichtung in Rot oder Gruen. Eine dauerhafte Statusregion sagt Laden und Fehler an (wie KT-14/KT-19).
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import PriceChart from './PriceChart.jsx';
import LoadingStatus from './LoadingStatus.jsx';
import { useMarketFormat } from './marketFormat.js';
import useXlmPriceHistory from './useXlmPriceHistory.js';
import { useXlmPriceData } from '../../utils/xlmPriceContext.js';
import { XLM_PRICE_PAIRS, xlmFiatPriceFormat } from '../../utils/useXlmPrice.js';
import { DAY_MS } from '../../utils/xlmPriceHistory.js';

const cardCls = 'rounded-xl border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-700 dark:bg-gray-800';
const btnCls = 'rounded-md border border-gray-300 bg-white px-3 py-1 text-sm font-medium text-gray-800 hover:bg-gray-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700';

export default function XlmPriceCard({ network = 'PUBLIC' }) {
  const { t, i18n } = useTranslation(['wallet']);
  const price = useXlmPriceData();
  const pair = XLM_PRICE_PAIRS.find((p) => p.key === price?.selectedPair) || XLM_PRICE_PAIRS[0];
  const history = useXlmPriceHistory({ currency: pair.key });
  const fmt = useMarketFormat();

  const ranges = [
    ['24h', t('wallet:assetDetail.market.range.24h', '24 h')],
    ['7d', t('wallet:assetDetail.market.range.7d', '7 Tage')],
    ['30d', t('wallet:assetDetail.market.range.30d', '30 Tage')],
    ['90d', t('wallet:assetDetail.market.range.90d', '3 Monate')],
    ['180d', t('wallet:assetDetail.market.range.180d', '6 Monate')],
    ['365d', t('wallet:assetDetail.market.range.365d', '1 Jahr')],
  ];
  const rangeLabel = ranges.find(([k]) => k === history.range)?.[1] || '';

  const unavailableText = t('wallet:assetDetail.market.chart.unavailable', 'Kursverlauf für diesen Zeitraum nicht verfügbar.');
  let reasonText;
  if (history.backoff) {
    reasonText = t('wallet:assetDetail.xlm.price.backoff', 'CoinGecko hat zuletzt nicht geantwortet, SKM fragt deshalb erst in einigen Minuten wieder. Bitte dann aktualisieren.');
  } else if (history.rateLimited) {
    reasonText = t('wallet:assetDetail.xlm.price.rateLimited', 'CoinGecko begrenzt gerade die Anfragen von deiner Verbindung. Bitte in einigen Minuten aktualisieren.');
  } else {
    reasonText = t('wallet:assetDetail.xlm.price.failed', 'CoinGecko hat nicht geantwortet, oft wegen der Begrenzung der freien Abfragen. Bitte in einigen Minuten aktualisieren.');
  }
  // Fehler: nicht verfuegbar mit Grund. Aktualisieren im Backoff mit vorhandenen Daten: nur der Hinweis, die Kurve
  // bleibt (XD-14)
  let status = '';
  if (history.error) status = `${unavailableText} ${reasonText}`;
  else if (history.backoff && history.series) status = reasonText;
  // Begriffe passend zu CoinGecko: Kurse sind Durchschnitte, keine Schlusskurse einzelner Handelszeitraeume (XD-19)
  const chartLabels = useMemo(() => ({
    priceCol: (unit) => t('wallet:assetDetail.xlm.price.priceCol', { unit, defaultValue: 'Kurs ({{unit}})' }),
    single: (time, price, unit) => t('wallet:assetDetail.xlm.price.single', { time, price, unit, defaultValue: 'Nur ein Wert: {{time}}, Kurs {{price}} {{unit}}.' }),
  }), [t]);
  const busy = history.loading;
  const chartSeries = useMemo(() => history.series || [], [history.series]);
  // Kurse im selben Format wie die Kopfzeile (4 bis 6 Nachkommastellen), damit Aktuell und der letzte Punkt gleich
  // aussehen (Review XD-10, XD-17)
  const fmtPrice = useMemo(() => {
    const nf = xlmFiatPriceFormat(fmt.locale);
    return (v) => (Number.isFinite(v) ? nf.format(v) : '–');
  }, [fmt.locale]);
  // Tageswerte von CoinGecko stehen auf 00:00 UTC und sind der Kurs zu Tagesbeginn, also der Schluss des Vortags; der
  // letzte Punkt ist der aktuelle Kurs. Beschriftung daher: Mitternacht als Datum des Vortags (wie die Tageswerte von
  // Horizon im Token-Verlauf, Review XD-3). Alle Punkte in UTC, auch der letzte mit Uhrzeit und Kennzeichen UTC: sonst
  // fehlt oestlich von UTC scheinbar ein Tag, westlich steht einer doppelt (Review XD-21).
  const dateTimeFormat = useMemo(() => {
    if (!history.daily) return fmt.date;
    const utc = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
    return (v) => {
      if (v % DAY_MS === 0) return fmt.day(v - 1);
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? '–' : `${utc.format(d)} UTC`;
    };
  }, [history.daily, fmt, i18n.language]);

  return (
    <section className={cardCls} data-testid="xlm-price">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{t('wallet:assetDetail.xlm.price.title', { currency: pair.key, defaultValue: 'Kurs XLM in {{currency}}' })}</h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.currencyHint', 'Die Währung wählst du oben in der Kopfzeile.')}</p>
        </div>
        {/* aria-disabled statt disabled: der fokussierte Knopf behaelt beim Laden den Fokus (wie KT-12) */}
        <button type="button" className={btnCls} onClick={() => { if (!busy) history.reload(); }} aria-disabled={busy ? 'true' : undefined} data-testid="xlm-price-reload">
          {busy ? t('wallet:assetDetail.market.loading', 'Lädt …') : t('wallet:assetDetail.market.reload', 'Aktualisieren')}
        </button>
      </div>

      {price?.value != null && (
        <dl className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="xlm-price-current">
          <div>
            <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.current', 'Aktuell')}</dt>
            <dd className="font-mono text-gray-900 dark:text-gray-100">{price.priceDisplay}</dd>
          </div>
          {price.changeDisplay && (
            <div>
              <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.change24h', 'Änderung 24 h')}</dt>
              <dd className="font-mono text-gray-900 dark:text-gray-100">{price.changeDisplay}</dd>
            </div>
          )}
        </dl>
      )}

      {network === 'TESTNET' && (
        <p className="mb-3 text-xs text-gray-600 dark:text-gray-300" data-testid="xlm-price-testnet">
          {t('wallet:assetDetail.xlm.price.testnet', 'Kurs von XLM im Mainnet. XLM im Testnet hat keinen Wert.')}
        </p>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white" data-testid="xlm-chart-title">
          {t('wallet:assetDetail.market.chart.title', { base: 'XLM', unit: pair.key, defaultValue: 'Kursverlauf ({{unit}} je 1 {{base}})' })}
        </h3>
        <div className="inline-flex rounded-sm border border-gray-300 p-0.5 text-xs dark:border-gray-600" role="group" aria-label={t('wallet:assetDetail.market.range.label', 'Zeitraum')}>
          {ranges.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={history.range === key}
              onClick={() => history.setRange(key)}
              className={`rounded-sm px-2 py-0.5 font-medium ${history.range === key ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <LoadingStatus loading={busy} message={status} testId="xlm-price-status" />
      {history.error ? (
        <div className="space-y-1" data-testid="xlm-chart-error">
          <p className="text-sm text-gray-600 dark:text-gray-300">{unavailableText}</p>
          <p className="text-xs text-amber-800 dark:text-amber-200">{reasonText}</p>
        </div>
      ) : history.series ? (
        <>
        {history.backoff && (
          <p className="mb-2 text-xs text-amber-800 dark:text-amber-200" data-testid="xlm-price-backoff">{reasonText}</p>
        )}
        <PriceChart
          series={chartSeries}
          fmtPrice={fmtPrice}
          fmtXlm={fmt.amount}
          rangeLabel={rangeLabel}
          base="XLM"
          unit={pair.key}
          dateTimeFormat={dateTimeFormat}
          showVolume={false}
          labels={chartLabels}
        />
        {history.daily && (
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400" data-testid="xlm-chart-daily-hint">
            {t('wallet:assetDetail.xlm.price.dailyHint', 'Tageswerte: Kurs um 00:00 UTC, beschriftet mit dem Tag davor; der letzte Wert ist der aktuelle Kurs, ebenfalls in UTC.')}
          </p>
        )}
        </>
      ) : null}

      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
        {t('wallet:assetDetail.xlm.price.disclaimer', 'Kurse von CoinGecko (Durchschnitt über viele Handelsplätze), keine Bewertung.')}
        {history.loadedAt && <> {t('wallet:assetDetail.market.updated', { time: fmt.date(history.loadedAt), defaultValue: 'Stand {{time}}.' })}</>}
      </p>
    </section>
  );
}
