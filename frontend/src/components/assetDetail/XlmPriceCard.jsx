// Kurs und Kursverlauf von XLM in der Waehrung der Kopfzeile (XLM-Detailseite, 04.12.). Beides ueber den SKM-Server
// (Kurs von Coinbase, Verlauf von CoinGecko, 18.12.2026); die Waehrung folgt der Auswahl dort (XlmPriceContext). Nur Anzeige, keine Bewertung: neutrale Farben,
// keine Kursrichtung in Rot oder Gruen. Eine dauerhafte Statusregion sagt Laden und Fehler an (wie KT-14/KT-19).
import React, { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import PriceChart from './PriceChart.jsx';
import LoadingStatus from './LoadingStatus.jsx';
import { useMarketFormat } from './marketFormat.js';
import useXlmPriceHistory from './useXlmPriceHistory.js';
import { useXlmPriceData } from '../../utils/xlmPriceContext.js';
import { priceRetryAt, subscribePriceCache, XLM_PRICE_PAIRS, xlmFiatPriceFormat } from '../../utils/useXlmPrice.js';
import { DAY_MS } from '../../utils/xlmPriceHistory.js';

const cardCls = 'rounded-xl border border-gray-200 bg-white p-4 shadow-xs dark:border-gray-700 dark:bg-gray-800';
const btnCls = 'rounded-md border border-gray-300 bg-white px-3 py-1 text-sm font-medium text-gray-800 hover:bg-gray-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700';

export default function XlmPriceCard({ network = 'PUBLIC' }) {
  const { t } = useTranslation(['wallet']);
  const price = useXlmPriceData();
  const pair = XLM_PRICE_PAIRS.find((p) => p.key === price?.selectedPair) || XLM_PRICE_PAIRS[0];
  const history = useXlmPriceHistory({ currency: pair.key });
  const fmt = useMarketFormat();
  // Alle Datumsformate mit derselben Region wie die Zahlen und die Kopfzeile (App-Sprache mit Browser-Region): sonst
  // steht bei en-GB 12/3/26 neben 15:05 (Review XD-36)
  const dateLocale = fmt.locale;
  // Zeitpunkt, ab dem die Kursabfrage wieder fragt. Als externe Quelle abonniert, damit eine Verlaengerung durch die
  // Kopfzeile oder einen anderen Tab sofort gilt (Review XD-48). Nach Ablauf neu zeichnen, damit keine vergangene
  // Uhrzeit stehen bleibt (Review XD-40)
  const retryAt = useSyncExternalStore(subscribePriceCache, () => priceRetryAt(), () => 0);
  const [, setRetryTick] = useState(0);
  useEffect(() => {
    if (!retryAt) return undefined;
    const id = setTimeout(() => setRetryTick((n) => n + 1), Math.max(0, retryAt - Date.now()) + 250);
    return () => clearTimeout(id);
  }, [retryAt]);
  const retryTime = retryAt
    ? new Intl.DateTimeFormat(dateLocale, { hour: '2-digit', minute: '2-digit' }).format(new Date(retryAt))
    : '';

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
    // Mit Uhrzeit, ab der wieder gefragt wird, statt in einigen Minuten (Review XD-33); ist sie vorbei, ohne Uhrzeit
    // (XD-40)
    reasonText = retryAt
      ? t('wallet:assetDetail.xlm.price.serverBackoffAt', { time: retryTime, defaultValue: 'Der Kursdienst hat zuletzt nicht geantwortet. SKM fragt deshalb erst ab etwa {{time}} wieder. Bitte dann aktualisieren.' })
      : t('wallet:assetDetail.xlm.price.serverBackoffOver', 'Der Kursdienst hat zuletzt nicht geantwortet. Du kannst den Verlauf jetzt aktualisieren.');
  } else if (history.rateLimited) {
    reasonText = t('wallet:assetDetail.xlm.price.serverRateLimited', 'Der Kursdienst begrenzt gerade die Anfragen. Bitte in einigen Minuten aktualisieren.');
  } else if (history.unavailable) {
    reasonText = t('wallet:assetDetail.xlm.price.serverUnavailable', 'Der Verlauf ist beim Kursdienst gerade nicht verfügbar. Bitte später aktualisieren.');
  } else {
    reasonText = t('wallet:assetDetail.xlm.price.serverFailed', 'Der Kursdienst hat nicht geantwortet. Bitte in einigen Minuten aktualisieren.');
  }
  // Fehler: nicht verfuegbar mit Grund. Aktualisieren im Backoff mit vorhandenen Daten: nur der Hinweis, die Kurve
  // bleibt (XD-14)
  let status = '';
  if (history.error) status = `${unavailableText} ${reasonText}`;
  else if (history.backoff && history.series) status = reasonText;
  // Begriffe passend zu CoinGecko: Kurse sind Durchschnitte, keine Schlusskurse einzelner Handelszeitraeume (XD-19)
  const chartLabels = useMemo(() => ({
    // Tageswerte: Spalte Tag (UTC), damit die Zeitzone auch in der Tabelle steht (Review XD-32)
    timeCol: history.daily ? t('wallet:assetDetail.xlm.price.dayColUtc', 'Tag (UTC)') : null,
    priceCol: (unit) => t('wallet:assetDetail.xlm.price.priceCol', { unit, defaultValue: 'Kurs ({{unit}})' }),
    single: (time, price, unit) => t('wallet:assetDetail.xlm.price.single', { time, price, unit, defaultValue: 'Nur ein Wert: {{time}}, Kurs {{price}} {{unit}}.' }),
  }), [t, history.daily]);
  const busy = history.loading;
  const chartSeries = useMemo(() => history.series || [], [history.series]);
  // Kurse im selben Format wie die Kopfzeile (4 bis 6 Nachkommastellen), damit Aktuell und der letzte Punkt gleich
  // aussehen (Review XD-10, XD-17)
  const fmtPrice = useMemo(() => {
    const nf = xlmFiatPriceFormat(fmt.locale);
    return (v) => (Number.isFinite(v) ? nf.format(v) : '–');
  }, [fmt.locale]);
  // Tageswerte von CoinGecko stehen auf 00:00 UTC und sind der Kurs zu Tagesbeginn, also der Schluss des Vortags; der
  // letzte Punkt ist der letzte verfuegbare Wert des Verlaufs (CoinGecko, eigener Stand; der aktuelle Kurs kommt von Coinbase,
  // Review XC-8). Beschriftung daher: Mitternacht als Datum des Vortags (wie die Tageswerte von
  // Horizon im Token-Verlauf, Review XD-3). Alle Punkte in UTC, auch der letzte mit Uhrzeit und Kennzeichen UTC: sonst
  // fehlt oestlich von UTC scheinbar ein Tag, westlich steht einer doppelt (Review XD-21).
  const dateTimeFormat = useMemo(() => {
    if (!history.daily) return fmt.date;
    const utc = new Intl.DateTimeFormat(dateLocale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
    return (v) => {
      if (v % DAY_MS === 0) return fmt.day(v - 1);
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? '–' : `${utc.format(d)} UTC`;
    };
  }, [history.daily, fmt, dateLocale]);
  // Stand im Tagesmodus im selben UTC-Format wie der letzte Punkt, sonst Ortszeit wie die Punkte (Review XD-26)
  const standFormat = useMemo(() => {
    if (!history.daily) return fmt.date;
    const utc = new Intl.DateTimeFormat(dateLocale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
    return (v) => `${utc.format(new Date(v))} UTC`;
  }, [history.daily, fmt, dateLocale]);
  const dailyHintId = useId();
  // Aktuell: Kurs, solange die Kopfzeile noch fragt Laedt, sonst ohne Wert nicht verfuegbar, im Backoff mit Uhrzeit
  // (Review XD-37). Laden haengt an loading, nicht an fehlendem Fehler: eine Antwort ohne Wert fuer die gewaehlte
  // Waehrung zeigte sonst dauerhaft Laedt (Review XD-47)
  let currentText;
  if (price?.value != null) currentText = price.priceDisplay;
  else if (price?.loading) currentText = t('wallet:assetDetail.market.loading', 'Lädt …');
  else if (retryTime) currentText = t('wallet:assetDetail.xlm.price.currentRetryAt', { time: retryTime, defaultValue: 'nicht verfügbar, neuer Versuch ab etwa {{time}}' });
  else currentText = t('wallet:assetDetail.market.unavailable', 'nicht verfügbar');

  return (
    <section className={cardCls} data-testid="xlm-price">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{t('wallet:assetDetail.xlm.price.title', { currency: pair.key, defaultValue: 'Kurs XLM in {{currency}}' })}</h2>
          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.currencyHint', 'Die Währung wählst du oben bei den Kursen.')}</p>
        </div>
      </div>

      {/* Aktueller Kurs aus der Kopfzeile, mit deren Stand; fehlt er, sagt die Karte das (Review XD-27, XD-30) */}
      <dl className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm" data-testid="xlm-price-current">
        <div>
          <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.current', 'Aktuell')}</dt>
          <dd className="font-mono text-gray-900 dark:text-gray-100">
            {currentText}
          </dd>
        </div>
        {price?.value != null && price.changeDisplay && (
          <div>
            <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.change24h', 'Änderung 24 h')}</dt>
            <dd className="font-mono text-gray-900 dark:text-gray-100">{price.changeDisplay}</dd>
          </div>
        )}
        {price?.value != null && price.updatedLabel && (
          <div>
            <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.xlm.price.currentAt', 'Stand des Kurses oben')}</dt>
            <dd className="font-mono text-gray-900 dark:text-gray-100" data-testid="xlm-price-current-at">{price.updatedLabel}</dd>
          </div>
        )}
      </dl>

      {network === 'TESTNET' && (
        <p className="mb-3 text-xs text-gray-600 dark:text-gray-300" data-testid="xlm-price-testnet">
          {t('wallet:assetDetail.xlm.price.testnet', 'Kurs von XLM im Mainnet. XLM im Testnet hat keinen Wert.')}
        </p>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white" data-testid="xlm-chart-title">
          {t('wallet:assetDetail.market.chart.title', { base: 'XLM', unit: pair.key, defaultValue: 'Kursverlauf ({{unit}} je 1 {{base}})' })}
        </h3>
        {/* Umbrechen statt ueber den Rand ragen (schmale Bildschirme, Review XD-31) */}
        <div className="flex max-w-full flex-wrap rounded-sm border border-gray-300 p-0.5 text-xs dark:border-gray-600" role="group" aria-label={t('wallet:assetDetail.market.range.label', 'Zeitraum')}>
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

      {/* Aktualisieren betrifft nur den Verlauf und steht deshalb bei ihm (Review XD-30). aria-disabled statt disabled:
          der fokussierte Knopf behaelt beim Laden den Fokus (wie KT-12). */}
      <div className="mb-2 flex justify-end">
        <button type="button" className={btnCls} onClick={() => { if (!busy) history.reload(); }} aria-disabled={busy ? 'true' : undefined} data-testid="xlm-price-reload">
          {busy ? t('wallet:assetDetail.market.loading', 'Lädt …') : t('wallet:assetDetail.xlm.price.reloadHistory', 'Verlauf aktualisieren')}
        </button>
      </div>
      {/* Sichtbarer Ladetext nur ohne Kurve: beim Aktualisieren bleibt die Kurve ruhig stehen, der Knopf sagt Laedt
          (Review XD-33); die Region sagt es in beiden Faellen an */}
      <LoadingStatus loading={busy} visible={!history.series} message={status} testId="xlm-price-status" />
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
          fmtVolume={fmt.amount}
          rangeLabel={rangeLabel}
          base="XLM"
          unit={pair.key}
          dateTimeFormat={dateTimeFormat}
          showVolume={false}
          labels={chartLabels}
          describedBy={history.daily ? dailyHintId : undefined}
        />
        {history.daily && (
          <p id={dailyHintId} className="mt-1 text-xs text-gray-500 dark:text-gray-400" data-testid="xlm-chart-daily-hint">
            {t('wallet:assetDetail.xlm.price.dailyHint', 'Tageswerte: Kurs um 00:00 UTC, beschriftet mit dem Tag davor; der letzte Wert ist der letzte verfügbare Wert des Verlaufs, ebenfalls in UTC.')}
          </p>
        )}
        </>
      ) : null}

      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
        {t('wallet:assetDetail.xlm.price.disclaimerSources', 'Kurs von Coinbase, Änderung 24 h und Verlauf von CoinGecko (Durchschnitt über viele Handelsplätze), keine Bewertung.')}
        {history.loadedAt && <> <span data-testid="xlm-price-stand">{t('wallet:assetDetail.xlm.price.historyUpdated', { time: standFormat(history.loadedAt), defaultValue: 'Verlauf Stand {{time}}.' })}</span></>}
      </p>
    </section>
  );
}
