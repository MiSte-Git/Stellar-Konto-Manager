// Kursverlauf in der Token-Ansicht (Trading, 03.12.): eingeklappt wie Orderbook und Pools; geladen wird erst beim
// Aufklappen (der Inhalt der Collapsible ist vorher nicht im DOM). Derselbe Verlauf wie auf der Asset-Detailseite
// (PriceHistory), aber nur die Reihe aus den Aggregationen, ohne Orderbuch und Pfadsuche (Review KT-3). Dazu ein Link
// zur Detailseite. Nur Anzeige, keine Bewertung des Tokens.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from './Collapsible.jsx';
import PriceHistory from '../assetDetail/PriceHistory.jsx';
import LoadingStatus from '../assetDetail/LoadingStatus.jsx';
import useAssetMarket from '../assetDetail/useAssetMarket.js';
import { useMarketFormat } from '../assetDetail/marketFormat.js';
import { chartStatusText } from '../assetDetail/priceHistoryStatus.js';
import { DialogExitLink } from '../ui/DialogShell.jsx';
import { navigateToPath } from '../../utils/appNavigation.js';
import { assetDetailPath, assetDetailSubpath, isValidAssetIdentity } from '../../utils/assetDetailRoute.js';

// Link zur Detailseite (Review KT-1, KT-5): echter Link, im Dialog mit dessen Sperre (DialogExitLink, Regel 10).
function DetailsLink({ code, issuer, children }) {
  return (
    <DialogExitLink
      href={assetDetailPath(code, issuer)}
      onAction={() => navigateToPath(assetDetailSubpath(code, issuer))}
      className="text-xs text-blue-700 underline hover:no-underline dark:text-blue-300"
      testId="trading-price-history-details"
    >
      {children}
    </DialogExitLink>
  );
}

function HistoryBody({ code, issuer, network, onStatus }) {
  const { t } = useTranslation(['trading', 'wallet']);
  const market = useAssetMarket({ code, issuer, network, enabled: true, seriesOnly: true });
  const fmt = useMarketFormat();
  const loadErrorText = t('trading:assetSearch.priceHistory.loadError', 'Kursverlauf konnte nicht geladen werden.');
  // Nur der Verlauf wird geladen, er kommt ganz oder gar nicht (loadAssetSeries): oben steht deshalb nur der
  // Gesamtfehler; ein 429 bei den Tageswerten zeigt PriceHistory an der Stelle des Verlaufs (Review KT-9, KT-14).
  const rateLimitedText = t('trading:assetSearch.priceHistory.rateLimited', 'Horizon begrenzt gerade die Anfragen von deiner Verbindung, der Kursverlauf ist deshalb nicht verfügbar. Bitte in einigen Minuten aktualisieren.');
  const loadingText = t('wallet:assetDetail.market.loading', 'Lädt …');
  const busy = market.loading || market.seriesLoading;
  const canReload = market.error || market.seriesError;

  // Text fuer die Statusregion in TokenPriceHistory (ausserhalb der Collapsible, Review KT-15)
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
      data-testid="trading-price-history-body"
      ref={bodyRef}
      tabIndex={-1}
      role="group"
      aria-label={t('trading:assetSearch.priceHistory.title', 'Kursverlauf')}
    >
      {market.error && (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid="trading-price-history-error">{loadErrorText}</p>
      )}
      {market.error && market.rateLimited && (
        <p className="text-sm text-amber-800 dark:text-amber-200" data-testid="trading-price-history-rate-limited">{rateLimitedText}</p>
      )}
      {showReload && (
        <button
          type="button"
          className="rounded-sm border border-gray-300 px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
          onClick={() => { if (!busy) market.reload(); }}
          onFocus={() => { reloadHasFocus.current = true; }}
          onBlur={onReloadBlur}
          aria-disabled={busy ? 'true' : undefined}
          data-testid="trading-price-history-reload"
        >
          {busy ? loadingText : t('wallet:assetDetail.market.reload', 'Aktualisieren')}
        </button>
      )}
      <LoadingStatus loading={!market.data && market.loading} announce={false} />
      {market.data && <PriceHistory market={market} code={code} fmt={fmt} pairTitle />}
      <DetailsLink code={code} issuer={issuer}>
        {t('trading:assetSearch.priceHistory.allDetails', 'Alle Details zum Token')}
      </DetailsLink>
    </div>
  );
}

export default function TokenPriceHistory({ code, issuer, network }) {
  const { t } = useTranslation(['trading']);
  // Statusregion dauerhaft, auch zugeklappt: beim Aufklappen steht sie schon leer im DOM, bevor Laedt kommt (KT-15).
  const [status, setStatus] = useState('');
  if (!isValidAssetIdentity(code, issuer)) return null;
  return (
    <>
      <span role="status" className="sr-only" data-testid="trading-price-history-status">{status}</span>
      <Collapsible
        title={t('trading:assetSearch.priceHistory.title', 'Kursverlauf')}
        summary={t('trading:assetSearch.priceHistory.summary', 'gegen XLM')}
        testId="trading-price-history"
      >
        <HistoryBody code={code} issuer={issuer} network={network} onStatus={setStatus} />
      </Collapsible>
    </>
  );
}
