import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../utils/amountFormat.js';
import PoolFacts from '../components/liquidity/PoolFacts.jsx';
import PoolFeeStats from '../components/liquidity/PoolFeeStats.jsx';
import PoolPriceHistory from '../components/liquidity/PoolPriceHistory.jsx';
import PoolExplainer from '../components/liquidity/PoolExplainer.jsx';
import { FactRow, NOTE_ERROR, NOTE_NEUTRAL } from '../components/liquidity/LiquidityDialogShell.jsx';
import usePoolLookup from '../components/liquidity/hooks/usePoolLookup.js';
import usePoolFeeStats from '../components/liquidity/hooks/usePoolFeeStats.js';
import usePoolPosition from '../components/liquidity/hooks/usePoolPosition.js';
import useLiquidityDialogHost from '../components/liquidity/useLiquidityDialogHost.jsx';
import { formatAmountWithUnit, formatSharePercent } from '../components/liquidity/formatPoolAmount.js';
import { formatAssetLabelWithIssuer } from '../components/trading/assetSearchUtils.js';
import { NETWORKS } from '../config/networks.js';
import { poolAssetLabels } from '../components/liquidity/poolAssetLabels.js';
import { navigateToPath } from '../utils/appNavigation.js';
import { buildPath } from '../utils/basePath.js';
import { parseLiquidityPoolDetailPath } from '../utils/liquidityPoolRoute.js';
import { positionFromBalance } from '../utils/stellar/liquidityPools.js';
import { btnClass } from '../components/ui/buttonStyles.js';
import { nativeXlmText } from '../utils/stellar/nativeLookalike.js';
import { NativeLookalikeNotice } from '../components/ui/AssetName.jsx';

/**
 * Ansicht eines einzelnen nativen Pools (/trading/pools/<Pool-ID>), verlinkbar, auch ohne Konto:
 * Pool-Fakten (wie im Finder) mit Einzahlen, die eigene Position mit Abheben und die Gebuehren der
 * letzten 7 und 30 Tage aus den Trades des Pools. Einzahlen und Abheben laufen ueber dieselben
 * Dialoge und denselben Sendeschutz wie die Liste (useLiquidityDialogHost); die Seite selbst sendet
 * nichts. Geladen wird beim Oeffnen und auf "Aktualisieren".
 */

// Titel mit eindeutigen Namen: ein Token namens XLM heisst nicht wie das native XLM (Review LG-10)
function poolTitleNames(pool, t) {
  const { labelA, labelB } = poolAssetLabels(pool.assetA, pool.assetB, { nativeLabel: nativeXlmText(t) });
  return { a: labelA, b: labelB };
}

function readPoolFromUrl() {
  return parseLiquidityPoolDetailPath(typeof window !== 'undefined' ? window.location.pathname : '');
}

function usePoolFromUrl() {
  const [route, setRoute] = useState(readPoolFromUrl);
  useEffect(() => {
    const apply = () => setRoute(readPoolFromUrl());
    window.addEventListener('popstate', apply);
    return () => window.removeEventListener('popstate', apply);
  }, []);
  return route;
}

function BackLink() {
  const { t } = useTranslation(['liquidity']);
  return (
    <a
      href={buildPath('trading/pools')}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigateToPath('trading/pools');
      }}
      className="text-sm text-blue-700 underline hover:no-underline dark:text-blue-300"
      data-testid="pool-view-back"
    >
      {t('liquidity:poolView.back')}
    </a>
  );
}

function OwnPosition({ publicKey, notFound, accountLoading, pool, position, onWithdraw, onRemoveTrust }) {
  const { t, i18n } = useTranslation(['liquidity']);
  const locale = numberLocale(i18n);
  let body;
  if (accountLoading || position.status === 'loading') {
    body = <p className="text-xs text-gray-600 dark:text-gray-300" aria-busy="true">{t('liquidity:poolView.position.loading')}</p>;
  } else if (!publicKey) {
    body = <p className="text-xs text-gray-600 dark:text-gray-300">{t('liquidity:poolView.position.noAccount')}</p>;
  } else if (notFound || position.status === 'accountNotFound') {
    body = <p className="text-xs text-gray-600 dark:text-gray-300">{t('liquidity:poolView.position.accountNotFound')}</p>;
  } else if (position.status === 'error') {
    body = (
      <div className={NOTE_ERROR} role="alert">
        {t('liquidity:poolView.position.loadFailed')}{' '}
        <button type="button" onClick={position.reload} className="underline hover:no-underline">{t('liquidity:positions.retry')}</button>
      </div>
    );
  } else if (position.status === 'noTrustline') {
    body = <p className="text-xs text-gray-600 dark:text-gray-300">{t('liquidity:poolView.position.none')}</p>;
  } else if (position.status === 'found') {
    const pos = positionFromBalance(position.balance, pool);
    const labelA = formatAssetLabelWithIssuer(pool.assetA);
    const labelB = formatAssetLabelWithIssuer(pool.assetB);
    // Eindeutige Namen wie im Rest der Pool-Ansicht (Review LG-10)
    const names = poolAssetLabels(pool.assetA, pool.assetB, { nativeLabel: nativeXlmText(t) });
    body = (
      <>
        {pos.shares === 0n && <p className="mb-2 text-xs text-gray-600 dark:text-gray-300">{t('liquidity:positions.zeroShares')}</p>}
        <dl className="grid gap-x-6 text-xs sm:grid-cols-2" data-testid="pool-view-position">
          <FactRow label={t('liquidity:positions.shares')} glossaryTerm="poolShares" value={formatAmountWithUnit(pos.shares, t('liquidity:units.shares'), locale)} />
          <FactRow label={t('liquidity:positions.sharePercent')} value={t('liquidity:positions.sharePercentValue', { percent: formatSharePercent(pos.sharePercent, locale) })} />
          <FactRow label={t('liquidity:positions.value', { asset: names.labelA })} value={formatAmountWithUnit(pos.amountA, labelA, locale)} />
          <FactRow label={t('liquidity:positions.value', { asset: names.labelB })} value={formatAmountWithUnit(pos.amountB, labelB, locale)} />
        </dl>
        {pos.shares > 0n && (
          <button type="button" onClick={onWithdraw} className={`${btnClass('secondary')} mt-3`}>
            {t('liquidity:positions.withdraw')}
          </button>
        )}
        {pos.shares === 0n && (
          <button type="button" onClick={onRemoveTrust} className={`${btnClass('secondary')} mt-3`}>
            {t('liquidity:removeTrust.button')}
          </button>
        )}
      </>
    );
  } else {
    body = null;
  }
  return (
    <section className="rounded-sm border border-gray-200 bg-white p-3 dark:border-blue-900 dark:bg-blue-900/40" data-testid="pool-view-own">
      <h2 className="mb-2 text-lg font-semibold">{t('liquidity:poolView.position.title')}</h2>
      {body}
    </section>
  );
}

export default function LiquidityPoolDetailPage({ publicKey = '', notFound = false, accountLoading = false, network = 'PUBLIC' }) {
  const { t } = useTranslation(['liquidity']);
  const route = usePoolFromUrl();
  const valid = !!route && !route.invalid;
  const poolId = valid ? route.poolId : '';
  const lookup = usePoolLookup(network);
  const { lookupById } = lookup;
  const [reloadToken, setReloadToken] = useState(0);
  const hasAccount = !!publicKey && !notFound && !accountLoading;
  const host = useLiquidityDialogHost({
    publicKey,
    network,
    hasAccount,
    resetKey: poolId,
    onDone: (donePoolId) => { if (donePoolId === poolId) lookupById(poolId); },
  });

  useEffect(() => {
    if (poolId) lookupById(poolId);
  }, [poolId, network, lookupById]);

  // Beim Neuladen (Aktualisieren, nach Einzahlen oder Abheben) bleibt der zuletzt geladene Stand
  // desselben Pools im selben Netz stehen, statt die Ansicht kurz leer zu zeigen. Netz- oder Poolwechsel,
  // nicht gefunden und Ladefehler verwerfen ihn.
  const viewKey = `${network}:${poolId}`;
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (lookup.status === 'found' && lookup.network === network && lookup.pool?.poolId === poolId) setShown({ key: viewKey, pool: lookup.pool });
    else if (lookup.status !== 'loading') setShown(null);
  }, [lookup.status, lookup.network, lookup.pool, poolId, network, viewKey]);
  const pool = shown?.key === viewKey ? shown.pool : null;
  const feeStats = usePoolFeeStats(network, pool, reloadToken);
  const position = usePoolPosition(hasAccount ? publicKey : '', network, pool ? poolId : '', reloadToken + host.refreshToken);

  const handleRefresh = () => {
    lookupById(poolId);
    setReloadToken((v) => v + 1);
  };

  const netLabel = NETWORKS[network]?.label || network;

  if (!valid) {
    return (
      <div className="max-w-4xl mx-auto p-4 space-y-4 text-left" data-testid="pool-view-invalid">
        <BackLink />
        <h1 className="text-2xl font-bold">{t('liquidity:poolView.title')}</h1>
        <p className={NOTE_ERROR} role="alert">{t('liquidity:poolView.invalid')}</p>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto p-4 space-y-4 text-left" data-testid="pool-view">
      <BackLink />
      <div>
        <h1 className="text-2xl font-bold">
          {pool
            ? t('liquidity:poolView.titlePair', poolTitleNames(pool, t))
            : t('liquidity:poolView.title')}
        </h1>
        <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
          {t('liquidity:page.network')}: {netLabel}
        </p>
        <p className="mt-1 break-all font-mono text-xs text-gray-600 dark:text-gray-300">{poolId}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={lookup.status === 'loading'}
            className={btnClass('secondary')}
          >
            {t('liquidity:poolView.refresh')}
          </button>
          <span className="text-xs text-gray-600 dark:text-gray-300">{t('liquidity:poolView.refreshHint')}</span>
        </div>
      </div>
      {/* Ein Asset des Pools heisst wie XLM: Tatsache sichtbar oben, nicht eingeklappt (XLM-Lookalikes 05.12.) */}
      {pool && <NativeLookalikeNotice assets={[pool.assetA, pool.assetB]} />}
      <PoolExplainer feeBps={pool?.feeBps} />
      {host.notice}
      {host.background}
      {lookup.status === 'loading' && !pool && <p className={NOTE_NEUTRAL}>{t('liquidity:finder.loading')}</p>}
      {lookup.status === 'notFound' && (
        <p className={NOTE_NEUTRAL} data-testid="pool-view-not-found">{t('liquidity:poolView.notFound', { network: netLabel })}</p>
      )}
      {lookup.status === 'error' && (
        <div className={NOTE_ERROR} role="alert">
          {t('liquidity:finder.loadFailed')}{' '}
          <button type="button" onClick={() => lookupById(poolId)} className="underline hover:no-underline">{t('liquidity:finder.retry')}</button>
        </div>
      )}
      {pool && (
        <>
          <OwnPosition
            publicKey={publicKey}
            notFound={notFound}
            accountLoading={accountLoading}
            pool={pool}
            position={position}
            onWithdraw={() => host.openWithdraw(poolId)}
            onRemoveTrust={() => host.openRemoveTrust(poolId)}
          />
          <PoolFacts pool={pool} firstAsset={null} network={network} hasAccount={hasAccount} onDeposit={(p) => host.openDeposit(p.poolId, null)} />
          <PoolFeeStats stats={feeStats} pool={pool} onRetry={() => setReloadToken((v) => v + 1)} />
          <PoolPriceHistory pool={pool} network={network} />
        </>
      )}
      {host.dialogs}
    </div>
  );
}
