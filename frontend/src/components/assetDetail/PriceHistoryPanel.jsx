// Inhalt eines eingeklappten Kursverlaufs (aus TokenPriceHistory ausgelagert, LP-Graph 05.12.): Trading (Token gegen
// XLM) und Pool-Ansicht (Paar des Pools). Laedt nur die Reihe aus den Aggregationen (seriesOnly, Review KT-3), meldet
// den Text fuer die Statusregion des Aufrufers (onStatus) und haelt Aktualisieren und Fokus wie im Trading (KT-12,
// KT-18). counter: Gegenwert { code, issuer } statt XLM, counterCode sein Name in der Anzeige, codeLabel der Name
// des Basis-Assets (sonst code). children: Fusszeile,
// z. B. ein Link. testIdPrefix: Praefix der data-testid (trading-price-history, pool-price-history).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PriceHistory from './PriceHistory.jsx';
import LoadingStatus from './LoadingStatus.jsx';
import useAssetMarket from './useAssetMarket.js';
import { useMarketFormat } from './marketFormat.js';
import { chartStatusText } from './priceHistoryStatus.js';

export default function PriceHistoryPanel({ code, issuer, network, counter = null, counterCode = 'XLM', codeLabel = '', onStatus, testIdPrefix, children }) {
  const { t } = useTranslation(['trading', 'wallet']);
  const market = useAssetMarket({ code, issuer, network, enabled: true, seriesOnly: true, counter });
  const fmt = useMarketFormat();
  const tid = (suffix) => `${testIdPrefix}-${suffix}`;
  const loadErrorText = t('trading:assetSearch.priceHistory.loadError', 'Kursverlauf konnte nicht geladen werden.');
  // Nur der Verlauf wird geladen, er kommt ganz oder gar nicht (loadAssetSeries): oben steht deshalb nur der
  // Gesamtfehler; ein 429 bei den Tageswerten zeigt PriceHistory an der Stelle des Verlaufs (Review KT-9, KT-14).
  const rateLimitedText = t('trading:assetSearch.priceHistory.rateLimited', 'Horizon begrenzt gerade die Anfragen von deiner Verbindung, der Kursverlauf ist deshalb nicht verfügbar. Bitte in einigen Minuten aktualisieren.');
  const loadingText = t('wallet:assetDetail.market.loading', 'Lädt …');
  const busy = market.loading || market.seriesLoading;
  const canReload = market.error || market.seriesError;

  // Text fuer die Statusregion des Aufrufers (ausserhalb der Collapsible, Review KT-15)
  let status = '';
  if (!market.data && market.loading) status = loadingText;
  else if (market.error) status = market.rateLimited ? `${loadErrorText} ${rateLimitedText}` : loadErrorText;
  else if (market.data) status = chartStatusText(t, market);
  useEffect(() => { onStatus(status); }, [status, onStatus]);
  useEffect(() => () => onStatus(''), [onStatus]);

  // Aktualisieren (Review KT-12, KT-18): bleibt waehrend des Neuladens stehen (aria-disabled statt disabled, sonst
  // verliert der fokussierte Knopf den Fokus). Verschwindet er nach dem Laden, waehrend er noch den Fokus hatte, geht
  // der Fokus auf den gewaehlten Zeitraum. Hat der Nutzer den Knopf vorher verlassen, wird nichts verschoben.
  const [reloadKept, setReloadKept] = useState(false);
  useEffect(() => {
    if (canReload) setReloadKept(true);
    else if (!busy) setReloadKept(false);
  }, [canReload, busy]);
  const showReload = canReload || (reloadKept && busy);
  const bodyRef = useRef(null);
  const reloadHasFocus = useRef(false);
  // Blur, solange der Knopf noch im DOM ist: der Nutzer hat ihn verlassen (Klick daneben, Fensterwechsel). Feuert ein
  // Browser beim Entfernen ein blur, ist der Knopf nach der Microtask nicht mehr verbunden; dann gilt der Fokus als
  // noch am Knopf.
  const onReloadBlur = (e) => {
    const el = e.currentTarget;
    queueMicrotask(() => { if (el.isConnected) reloadHasFocus.current = false; });
  };
  useLayoutEffect(() => {
    if (showReload || !reloadHasFocus.current) return;
    reloadHasFocus.current = false;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active && active !== document.body) return;
    const target = bodyRef.current?.querySelector('[aria-pressed="true"]') || bodyRef.current;
    target?.focus();
  }, [showReload]);

  return (
    // Rueckfall-Ziel des Fokus (ohne Zeitraum-Knopf): mit Namen und sichtbarem Fokusrahmen (Review KT-18)
    <div
      className="space-y-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      data-testid={tid('body')}
      ref={bodyRef}
      tabIndex={-1}
      role="group"
      aria-label={t('trading:assetSearch.priceHistory.title', 'Kursverlauf')}
    >
      {market.error && (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid={tid('error')}>{loadErrorText}</p>
      )}
      {market.error && market.rateLimited && (
        <p className="text-sm text-amber-800 dark:text-amber-200" data-testid={tid('rate-limited')}>{rateLimitedText}</p>
      )}
      {showReload && (
        <button
          type="button"
          className="rounded-sm border border-gray-300 px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
          onClick={() => { if (!busy) market.reload(); }}
          onFocus={() => { reloadHasFocus.current = true; }}
          onBlur={onReloadBlur}
          aria-disabled={busy ? 'true' : undefined}
          data-testid={tid('reload')}
        >
          {busy ? loadingText : t('wallet:assetDetail.market.reload', 'Aktualisieren')}
        </button>
      )}
      <LoadingStatus loading={!market.data && market.loading} announce={false} />
      {market.data && <PriceHistory market={market} code={codeLabel || code} counterCode={counterCode} counterNative={!counter} fmt={fmt} pairTitle />}
      {children}
    </div>
  );
}
