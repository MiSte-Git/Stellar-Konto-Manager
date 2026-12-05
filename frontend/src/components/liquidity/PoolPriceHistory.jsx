// Kursverlauf des Pool-Paars in der Pool-Ansicht (LP-Graph, Plan 04.12., umgesetzt 05.12.): eingeklappt wie im
// Trading, geladen wird erst beim Aufklappen (trade_aggregations ist auf dem oeffentlichen Horizon eng begrenzt).
// Quelle sind die Aggregationen des Paars, also alle Trades auf Stellar (Orderbuch und Pools zusammen), nicht nur
// dieser Pool; Horizon hat keine Zeitreihe je Pool (Entscheidung 04.12.: keine Reserven- oder Anteilshistorie).
// Nur Anzeige, keine Bewertung (Regel 4).
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Collapsible from '../trading/Collapsible.jsx';
import PriceHistoryPanel from '../assetDetail/PriceHistoryPanel.jsx';
import { pairKey, poolPricePair } from './poolPricePair.js';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';

export default function PoolPriceHistory({ pool, network }) {
  const { t } = useTranslation(['liquidity']);
  // Statusregion dauerhaft, auch zugeklappt: beim Aufklappen steht sie schon leer im DOM (wie Trading, Review KT-15)
  const [status, setStatus] = useState('');
  const pair = poolPricePair(pool, { nativeLabel: nativeXlmText(t) });
  if (!pair) return null;
  const { base, counter, baseLabel, counterLabel, labelA, labelB } = pair;
  return (
    <section
      className="rounded-sm border border-gray-200 bg-white p-3 dark:border-blue-900 dark:bg-blue-900/40"
      data-testid="pool-price-history-section"
    >
      <span role="status" className="sr-only" data-testid="pool-price-history-status">{status}</span>
      <Collapsible
        title={t('liquidity:poolView.priceHistory.title', 'Kursverlauf des Paars')}
        // Kopfzeile neutral mit dem Paar in Pool-Reihenfolge, die Richtung steht im Titel des Verlaufs und kann sich
        // beim Umkehren aendern (Review LG-2, wie Trading KT-5)
        summary={t('liquidity:poolView.priceHistory.summary', { a: labelA, b: labelB, defaultValue: '{{a}} / {{b}}' })}
        headerClassName="text-lg"
        testId="pool-price-history"
      >
        <p className="mb-2 text-xs text-gray-700 dark:text-gray-200" data-testid="pool-price-history-note">
          {t('liquidity:poolView.priceHistory.note', 'Der Kurs stammt aus allen Trades dieses Paars auf Stellar, im Orderbuch und in Liquidity Pools zusammen, nicht nur aus diesem Pool. Ein Verlauf der Reserven oder deines Anteils ist nicht enthalten.')}
        </p>
        <PriceHistoryPanel
          key={`${network}|${pairKey(base, counter)}`}
          code={base.code}
          issuer={base.issuer}
          counter={counter}
          codeLabel={baseLabel}
          counterCode={counterLabel}
          network={network}
          onStatus={setStatus}
          testIdPrefix="pool-price-history"
        />
      </Collapsible>
    </section>
  );
}
