// Kursverlauf in der Token-Ansicht (Trading, 03.12.): eingeklappt wie Orderbook und Pools; geladen wird erst beim
// Aufklappen (der Inhalt der Collapsible ist vorher nicht im DOM). Derselbe Verlauf wie auf der Asset-Detailseite
// (PriceHistory), aber nur die Reihe aus den Aggregationen, ohne Orderbuch und Pfadsuche (Review KT-3). Dazu ein Link
// zur Detailseite. Nur Anzeige, keine Bewertung des Tokens.
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from './Collapsible.jsx';
import PriceHistoryPanel from '../assetDetail/PriceHistoryPanel.jsx';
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
  const { t } = useTranslation(['trading']);
  return (
    <PriceHistoryPanel code={code} issuer={issuer} network={network} onStatus={onStatus} testIdPrefix="trading-price-history">
      <DetailsLink code={code} issuer={issuer}>
        {t('trading:assetSearch.priceHistory.allDetails', 'Alle Details zum Token')}
      </DetailsLink>
    </PriceHistoryPanel>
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
