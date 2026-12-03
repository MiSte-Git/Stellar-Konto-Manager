// Kursverlauf in der Token-Ansicht (Trading, 03.12.): eingeklappt wie Orderbook und Pools; geladen wird erst beim
// Aufklappen (der Inhalt der Collapsible ist vorher nicht im DOM). Derselbe Verlauf wie auf der Asset-Detailseite
// (PriceHistory, useAssetMarket), dazu ein Link zur Detailseite. Nur Anzeige, keine Bewertung des Tokens.
import React from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from './Collapsible.jsx';
import PriceHistory from '../assetDetail/PriceHistory.jsx';
import useAssetMarket from '../assetDetail/useAssetMarket.js';
import { useMarketFormat } from '../assetDetail/marketFormat.js';
import { navigateToPath } from '../../utils/appNavigation.js';
import { assetDetailSubpath, isValidAssetIdentity } from '../../utils/assetDetailRoute.js';

function HistoryBody({ code, issuer, network }) {
  const { t } = useTranslation(['trading', 'wallet']);
  const market = useAssetMarket({ code, issuer, network, enabled: true });
  const fmt = useMarketFormat();
  return (
    <div className="space-y-2" data-testid="trading-price-history-body">
      {market.error && (
        <p className="text-sm text-red-700 dark:text-red-400" role="alert">{t('wallet:assetDetail.market.loadError', 'Marktdaten konnten nicht geladen werden.')}</p>
      )}
      {!market.data && market.loading && (
        <p className="text-sm text-gray-600 dark:text-gray-300" aria-busy="true">{t('wallet:assetDetail.market.loading', 'Lädt …')}</p>
      )}
      {market.data && <PriceHistory market={market} code={code} fmt={fmt} />}
      <button
        type="button"
        className="text-xs text-blue-700 underline hover:no-underline dark:text-blue-300"
        onClick={() => navigateToPath(assetDetailSubpath(code, issuer))}
        data-testid="trading-price-history-details"
      >
        {t('trading:assetSearch.priceHistory.allDetails', 'Alle Details zum Token')}
      </button>
    </div>
  );
}

export default function TokenPriceHistory({ code, issuer, network }) {
  const { t } = useTranslation(['trading']);
  if (!isValidAssetIdentity(code, issuer)) return null;
  return (
    <Collapsible
      title={t('trading:assetSearch.priceHistory.title', 'Kursverlauf')}
      summary={t('trading:assetSearch.priceHistory.summary', 'in XLM')}
      testId="trading-price-history"
    >
      <HistoryBody code={code} issuer={issuer} network={network} />
    </Collapsible>
  );
}
