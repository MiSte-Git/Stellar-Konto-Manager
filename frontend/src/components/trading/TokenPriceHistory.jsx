// Kursverlauf in der Token-Ansicht (Trading, 03.12.): eingeklappt wie Orderbook und Pools; geladen wird erst beim
// Aufklappen (der Inhalt der Collapsible ist vorher nicht im DOM). Derselbe Verlauf wie auf der Asset-Detailseite
// (PriceHistory), aber nur die Reihe aus den Aggregationen, ohne Orderbuch und Pfadsuche (Review KT-3). Dazu ein Link
// zur Detailseite. Nur Anzeige, keine Bewertung des Tokens.
import React from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from './Collapsible.jsx';
import PriceHistory from '../assetDetail/PriceHistory.jsx';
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
        <p className="text-sm text-red-700 dark:text-red-400" role="alert">{t('wallet:assetDetail.market.loadError', 'Marktdaten konnten nicht geladen werden.')}</p>
      )}
      {(market.rateLimited || market.data?.rateLimited) && (
        <p className="text-sm text-amber-800 dark:text-amber-200" role="status" data-testid="trading-price-history-rate-limited">
          {t('wallet:assetDetail.market.rateLimited', 'Horizon begrenzt gerade die Anfragen von deiner Verbindung, ein Teil der Marktdaten fehlt deshalb. Bitte in einigen Minuten aktualisieren.')}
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
      {!market.data && market.loading && (
        <p className="text-sm text-gray-600 dark:text-gray-300" role="status" aria-busy="true">{t('wallet:assetDetail.market.loading', 'Lädt …')}</p>
      )}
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
