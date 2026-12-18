import React from 'react';
import { useTranslation } from 'react-i18next';

const BOX_CLASS =
  'inline-flex h-9 items-center gap-2 rounded-lg border border-gray-200 bg-white px-2.5 text-sm dark:border-gray-700 dark:bg-gray-900';
// Schmale Leiste unter der Titelleiste (Handy/Tablet): ohne Rahmen, kleinere Schrift.
const COMPACT_CLASS = 'inline-flex min-w-0 items-center gap-1.5 text-xs';

function trendClassOf(trend) {
  if (trend === 'up') return 'text-emerald-600 dark:text-emerald-400';
  if (trend === 'down') return 'text-red-600 dark:text-red-400';
  return 'text-gray-500 dark:text-gray-400';
}

function arrowOf(trend) {
  if (trend === 'up') return '▲';
  if (trend === 'down') return '▼';
  return '•';
}

/** Ein Kurs (Label, Preis, 24h-Veraenderung). */
function Quote({ label, loading, quote, compact }) {
  // Laden betrifft nur einen Kurs ohne Wert: ein gueltiger Kurs bleibt mit Trend stehen, ein Platzhalter steht ohne
  // Trend (Review XC3-5)
  const placeholder = loading && quote.value == null;
  return (
    <>
      <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{label}</span>
      {/* Ohne aria-live: Jede Kursaenderung wuerde sonst auf jeder Seite angesagt, mitten in Eingaben (Review XD-42).
          Der Kurs ist lesbar, wenn man hinnavigiert; ruhig steht er auf der XLM-Seite unter Aktuell. */}
      <span className="whitespace-nowrap font-semibold tabular-nums text-gray-900 dark:text-white">
        {placeholder ? '…' : quote.priceDisplay}
      </span>
      {!placeholder && quote.changeDisplay && (
        <span
          className={`whitespace-nowrap text-xs tabular-nums ${trendClassOf(quote.trend)}`}
          title={quote.changeDisplay}
        >
          {arrowOf(quote.trend)}
          <span className={compact ? 'hidden min-[400px]:inline' : ''}> {quote.changeDisplay}</span>
        </span>
      )}
    </>
  );
}

/**
 * Kompakte Kursanzeige (ueber den SKM-Server: Kurs von Coinbase, 24h-Veraenderung von CoinGecko): XLM plus ein zweites Feld mit XRP in
 * derselben Waehrung. Die Waehrung waehlt man ueber PriceCurrencyMenu.
 * Die Daten kommen aus useXlmPrice (einmal in AppLayout aufgerufen).
 * compact: schmale Darstellung fuer die Kursleiste unter der Titelleiste.
 * @param {{ price: ReturnType<typeof import('../../utils/useXlmPrice.js').useXlmPrice>, className?: string, compact?: boolean }} props
 */
export default function XlmPriceTicker({ price, className = '', compact = false }) {
  const { t } = useTranslation(['common']);
  if (!price) return null;
  const { loading, error, value, priceDisplay, changeDisplay, trend, updatedLabel, xrp, staleNote } = price;

  const source = t('common:xlmPrice.sourceServer', 'Kurs: Coinbase, Änderung 24 h: CoinGecko');
  const updated = (time) => t('common:xlmPrice.updated', { time, defaultValue: 'aktualisiert {{time}}' });
  // XRP hat einen eigenen Stand; weicht er ab, steht er getrennt da, im Tooltip und als eigene Uhrzeit (Review XC-2).
  // Uhrzeiten nur zu einem gezeigten Kurs (XC-7).
  const xrpOwnTime = !!xrp?.updatedLabel && xrp.updatedLabel !== updatedLabel;
  const times = [
    updatedLabel ? (xrpOwnTime ? `XLM ${updated(updatedLabel)}` : updated(updatedLabel)) : '',
    xrpOwnTime ? `XRP ${updated(xrp.updatedLabel)}` : '',
  ].filter(Boolean).join(' · ');
  // Ein Fehler betrifft XLM; ein verfuegbarer XRP-Kurs behaelt seine Uhrzeit (Review XC2-3)
  const unavailable = t('common:xlmPrice.unavailable', 'Kurs nicht verfügbar');
  const tooltip = error
    ? [xrpOwnTime ? `XLM ${unavailable}` : unavailable, source, xrpOwnTime ? `XRP ${updated(xrp.updatedLabel)}` : ''].filter(Boolean).join(' · ')
    : times
      ? `${source} · ${times}`
      : source;
  const staleMark = (note, label, testId) => (compact ? (
    <span data-testid={testId} title={note} className="whitespace-nowrap text-[11px] tabular-nums text-amber-700 dark:text-amber-300">
      <span aria-hidden="true">{label}</span>
      <span className="sr-only">{note}</span>
    </span>
  ) : (
    <span data-testid={testId} className="whitespace-nowrap text-[11px] text-amber-700 dark:text-amber-300">{note}</span>
  ));
  const xlmStaleShown = !loading && !error && !!staleNote;
  // Uhrzeit von XRP nur, wenn sie nicht schon bei XLM steht
  // XRP behaelt Uhrzeit auch, waehrend XLM neu laedt (Review XC3-5)
  const xrpStaleShown = !!xrp?.staleNote && (xrpOwnTime || !xlmStaleShown);

  const box = compact ? COMPACT_CLASS : BOX_CLASS;
  return (
    <div
      data-testid="xlm-price-ticker"
      title={tooltip}
      className={`inline-flex items-center ${compact ? 'flex-wrap gap-x-3 gap-y-0.5' : 'gap-2'} ${className}`}
    >
      <div className={box}>
        <Quote label="XLM" loading={loading} quote={{ value, priceDisplay, changeDisplay, trend }} compact={compact} />
        {xlmStaleShown && xrpOwnTime && staleMark(staleNote, updatedLabel, 'xlm-price-stale')}
      </div>
      {xrp && (
        <div data-testid="xrp-price-ticker" className={box}>
          <Quote label="XRP" loading={loading} quote={xrp} compact={compact} />
          {xrpStaleShown && staleMark(xrp.staleNote, xrp.updatedLabel, 'xrp-price-stale')}
        </div>
      )}
      {/* Aelter als 2 Minuten: Uhrzeit sichtbar, nicht nur im Tooltip (Entscheidung Michael 18.12.). In der schmalen
          Leiste nur die Uhrzeit, der volle Text steht im Tooltip und fuer Screenreader (Michael 18.12., Handy). */}
      {/* Gleicher Stand fuer beide: eine Uhrzeit hinter beiden Kursen; abweichend: je Kurs in seinem Feld (XC-2) */}
      {xlmStaleShown && !xrpOwnTime && staleMark(staleNote, updatedLabel, 'xlm-price-stale')}
    </div>
  );
}
