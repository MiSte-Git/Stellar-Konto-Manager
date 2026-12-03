// Kursverlauf in der Token-Ansicht (Trading, 03.12.): eingeklappt wie Orderbook und Pools; geladen wird erst beim
// Aufklappen (der Inhalt der Collapsible ist vorher nicht im DOM). Derselbe Verlauf wie auf der Asset-Detailseite
// (PriceHistory), aber nur die Reihe aus den Aggregationen, ohne Orderbuch und Pfadsuche (Review KT-3). Dazu ein Link
// zur Detailseite. Nur Anzeige, keine Bewertung des Tokens.
import React from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from './Collapsible.jsx';
import PriceHistory from '../assetDetail/PriceHistory.jsx';
import LoadingStatus from '../assetDetail/LoadingStatus.jsx';
import useAssetMarket from '../assetDetail/useAssetMarket.js';
import { useMarketFormat } from '../assetDetail/marketFormat.js';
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

function HistoryBody({ code, issuer, network }) {
  const { t } = useTranslation(['trading', 'wallet']);
  const market = useAssetMarket({ code, issuer, network, enabled: true, seriesOnly: true });
  const fmt = useMarketFormat();
  const canReload = market.error || market.seriesError;
  return (
    <div className="space-y-2" data-testid="trading-price-history-body">
      {market.error && (
        <p className="text-sm text-red-700 dark:text-red-400" role="alert">{t('trading:assetSearch.priceHistory.loadError', 'Kursverlauf konnte nicht geladen werden.')}</p>
      )}
      {/* Nur der Verlauf wird geladen, er kommt ganz oder gar nicht (loadAssetSeries): ein 429 kommt ueber den
          Gesamtfehler oder ueber die Tageswerte von 30 Tagen bis 1 Jahr (Review KT-9). */}
      {(market.rateLimited || market.seriesRateLimited) && (
        <p className="text-sm text-amber-800 dark:text-amber-200" role="status" data-testid="trading-price-history-rate-limited">
          {t('trading:assetSearch.priceHistory.rateLimited', 'Horizon begrenzt gerade die Anfragen von deiner Verbindung, der Kursverlauf ist deshalb nicht verfügbar. Bitte in einigen Minuten aktualisieren.')}
        </p>
      )}
      {canReload && (
        <button
          type="button"
          className="rounded-sm border border-gray-300 px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
          onClick={market.reload}
          disabled={market.loading}
          data-testid="trading-price-history-reload"
        >
          {market.loading ? t('wallet:assetDetail.market.loading', 'Lädt …') : t('wallet:assetDetail.market.reload', 'Aktualisieren')}
        </button>
      )}
      <LoadingStatus loading={!market.data && market.loading} testId="trading-price-history-status" />
      {market.data && <PriceHistory market={market} code={code} fmt={fmt} pairTitle />}
      <DetailsLink code={code} issuer={issuer}>
        {t('trading:assetSearch.priceHistory.allDetails', 'Alle Details zum Token')}
      </DetailsLink>
    </div>
  );
}

export default function TokenPriceHistory({ code, issuer, network }) {
  const { t } = useTranslation(['trading']);
  if (!isValidAssetIdentity(code, issuer)) return null;
  return (
    <Collapsible
      title={t('trading:assetSearch.priceHistory.title', 'Kursverlauf')}
      summary={t('trading:assetSearch.priceHistory.summary', 'gegen XLM')}
      testId="trading-price-history"
    >
      <HistoryBody code={code} issuer={issuer} network={network} />
    </Collapsible>
  );
}
