import React, { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';
import { formatAmountWithUnit, poolPairLabel } from './formatPoolAmount.js';
import PoolLink from './PoolLink.jsx';
import useLiquidityDialogHost from './useLiquidityDialogHost.jsx';
import { NOTE_ERROR, NOTE_NEUTRAL } from './LiquidityDialogShell.jsx';
import { btnClass } from '../ui/buttonStyles.js';
import { nativeXlmText } from '../../utils/stellar/nativeLookalike.js';

/**
 * Pool-Trustlines in "Meine Trustlines" (LP Stufe 3, Entscheidung Michael 24.11.): je Pool-Share-
 * Trustline des Kontos Paar, Shares und ein Link zur Pool-Ansicht; bei 0 Shares "Pool-Trustline
 * entfernen" ueber denselben Dialog und Sendeweg wie auf der Liquidity-Seite (useLiquidityDialogHost).
 * usage kommt aus usePoolTrustlineUsage der Seite. onChanged laedt Seite und Nutzung nach einem
 * Abschluss oder einem spaeter gemeldeten Ergebnis neu.
 */
export default function PoolTrustlinesPanel({ publicKey, network, usage, onChanged }) {
  const { t, i18n } = useTranslation(['liquidity', 'trustline']);
  const locale = numberLocale(i18n);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  // Ein Neuladen je Abschluss: refreshToken zaehlt bei Erfolg, Hintergrund-Ergebnis und Klaerung (Review TP-5a).
  const host = useLiquidityDialogHost({ publicKey, network, hasAccount: !!publicKey });
  const firstToken = useRef(host.refreshToken);
  useEffect(() => {
    if (host.refreshToken !== firstToken.current) onChangedRef.current?.();
  }, [host.refreshToken]);

  let body = null;
  if (usage.status === 'loading' && !usage.pools.length) {
    body = <p className="text-xs text-gray-600 dark:text-gray-300">{t('trustline:pool.loading')}</p>;
  } else if (usage.status === 'error') {
    body = (
      <div className={NOTE_ERROR} role="alert" data-testid="pool-usage-error">
        {t('trustline:pool.loadFailed')}{' '}
        <button type="button" onClick={usage.reload} className="underline hover:no-underline">{t('trustline:pool.retry')}</button>
      </div>
    );
  } else if (usage.pools.length) {
    body = (
      <ul className="space-y-2" data-testid="pool-trustlines">
        {usage.pools.map((entry) => (
          <li key={entry.poolId} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-gray-200 p-2 text-xs dark:border-gray-700" data-testid="pool-trustline-row">
            <div>
              <div className="font-semibold">{t('trustline:pool.pair', { pair: poolPairLabel(entry.pool, { nativeLabel: nativeXlmText(t) }) })}</div>
              <div>{formatAmountWithUnit(entry.shares, t('liquidity:units.shares'), locale)}</div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <PoolLink poolId={entry.poolId}>{t('trustline:pool.openView')}</PoolLink>
              {entry.shares === 0n ? (
                <button type="button" className={btnClass('secondary', 'sm')} onClick={() => host.openRemoveTrust(entry.poolId)} disabled={usage.status !== 'ready'}>
                  {t('liquidity:removeTrust.button')}
                </button>
              ) : (
                <span className="text-gray-600 dark:text-gray-300">{t('trustline:pool.hasShares')}</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    );
  }
  // Offener Dialog bleibt stehen, auch wenn nach dem Entfernen keine Pool-Trustline mehr da ist.
  if (!body && !host.background && !host.open) return null;

  return (
    <section className="mb-4 rounded-sm border border-gray-200 p-3 dark:border-gray-700" data-testid="pool-trustlines-panel">
      <h3 className="mb-1 text-base font-semibold">{t('trustline:pool.title')}</h3>
      <p className={`${NOTE_NEUTRAL} mb-2`}>{t('trustline:pool.intro')}</p>
      {host.notice}
      {host.background}
      {body}
      {host.dialogs}
    </section>
  );
}
