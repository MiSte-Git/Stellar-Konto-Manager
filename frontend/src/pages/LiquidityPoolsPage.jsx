import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import PoolPositions from '../components/liquidity/PoolPositions.jsx';
import PoolFinder from '../components/liquidity/PoolFinder.jsx';
import PoolExplainer from '../components/liquidity/PoolExplainer.jsx';
import usePoolLookup from '../components/liquidity/hooks/usePoolLookup.js';
import useLiquidityDialogHost from '../components/liquidity/useLiquidityDialogHost.jsx';
import { readPoolIdFromSearch, syncPoolSearchParam } from '../components/liquidity/liquidityNavigation.js';
import { NETWORKS } from '../config/networks.js';
import { navigateToPath } from '../utils/appNavigation.js';
import { liquidityPoolDetailSubpath } from '../utils/liquidityPoolRoute.js';

/**
 * Liquidity Pools: eigene Positionen und Pool-Suche fuer native Stellar Pools,
 * Einzahlen und Abheben direkt signiert (Stufe 2a) oder bei Multisig-Konten als Multisig-Job (Stufe 2b).
 *
 * publicKey/notFound/accountLoading kommen aus main.jsx (dieselben Werte wie
 * fuer die AccountGate der anderen Seiten). Nur "Meine Positionen" braucht ein
 * Konto; "Pool finden" funktioniert auch ohne.
 *
 * ?pool=<64 hex> waehlt beim Oeffnen einen Pool vor; ungueltige Werte werden
 * ignoriert. Die Ansicht eines einzelnen Pools liegt unter /trading/pools/<id>
 * (LiquidityPoolDetailPage), "Pool-Details anzeigen" und der Link im Finder fuehren dorthin.
 *
 * Dialoge, Sendeschutz und Hintergrund-Ergebnis teilt die Seite mit der Pool-Ansicht
 * (useLiquidityDialogHost).
 */
export default function LiquidityPoolsPage({ publicKey = '', notFound = false, accountLoading = false, network = 'PUBLIC' }) {
  const { t } = useTranslation(['liquidity']);
  const lookup = usePoolLookup(network);
  const [mode, setMode] = useState('pair');
  const [poolIdInput, setPoolIdInput] = useState('');
  const [lastLookupMode, setLastLookupMode] = useState('pair');
  const [firstAsset, setFirstAsset] = useState(null);
  const hasAccount = !!publicKey && !notFound && !accountLoading;
  const { lookupById, lookupByAssets } = lookup;
  const lookupPoolIdRef = useRef('');
  lookupPoolIdRef.current = lookup.pool?.poolId || '';
  const host = useLiquidityDialogHost({
    publicKey,
    network,
    hasAccount,
    onDone: (poolId) => { if (lookupPoolIdRef.current === poolId) lookupById(poolId); },
  });

  const showPoolById = useCallback((poolId) => {
    setMode('id');
    setPoolIdInput(poolId);
    setLastLookupMode('id');
    setFirstAsset(null);
    lookupById(poolId);
  }, [lookupById]);

  // Query-Param nur beim Oeffnen bzw. bei Vor/Zurueck auswerten, nicht bei
  // jedem Netzwechsel (der setzt die Suche zurueck). Andere popstate-Ereignisse
  // mit unveraendertem ?pool= ueberschreiben eine laufende Suche nicht.
  const showPoolByIdRef = useRef(showPoolById);
  showPoolByIdRef.current = showPoolById;
  useEffect(() => {
    let lastApplied = '';
    const applyFromUrl = () => {
      const id = readPoolIdFromSearch();
      if (id && id !== lastApplied) showPoolByIdRef.current(id);
      lastApplied = id;
    };
    applyFromUrl();
    window.addEventListener('popstate', applyFromUrl);
    return () => window.removeEventListener('popstate', applyFromUrl);
  }, []);

  // ?pool= nachfuehren (Buendel 2): gefundener Pool in die URL, nach Zuruecksetzen oder nicht gefunden
  // wieder heraus. Erst nach der ersten Suche, damit ?pool= beim Oeffnen nicht vor dem Laden verschwindet;
  // waehrend des Ladens und bei Netzfehlern bleibt die URL, wie sie ist.
  const lookedUpRef = useRef(false);
  const foundPoolId = lookup.status === 'found' ? (lookup.pool?.poolId || '') : '';
  useEffect(() => {
    if (lookup.status !== 'idle') lookedUpRef.current = true;
    if (!lookedUpRef.current) return;
    if (lookup.status === 'found') syncPoolSearchParam(foundPoolId);
    else if (lookup.status === 'idle' || lookup.status === 'notFound') syncPoolSearchParam('');
  }, [lookup.status, foundPoolId]);

  const openPoolView = (poolId) => navigateToPath(liquidityPoolDetailSubpath(poolId));

  return (
    <div className="max-w-4xl mx-auto p-4 space-y-4 text-left">
      <div>
        <h1 className="text-2xl font-bold text-center">{t('liquidity:page.title')}</h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{t('liquidity:page.intro')}</p>
        <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
          {t('liquidity:page.network')}: {NETWORKS[network]?.label || network}
        </p>
      </div>
      <PoolExplainer />
      {host.notice}
      {host.background}
      <PoolPositions
        publicKey={publicKey}
        notFound={notFound}
        accountLoading={accountLoading}
        network={network}
        onShowDetails={openPoolView}
        onWithdraw={host.openWithdraw}
        onRemoveTrust={host.openRemoveTrust}
        refreshToken={host.refreshToken}
      />
      <PoolFinder
        network={network}
        lookup={lookup}
        mode={mode}
        onModeChange={setMode}
        poolIdInput={poolIdInput}
        onPoolIdInputChange={setPoolIdInput}
        onLookupId={() => {
          setLastLookupMode('id');
          setFirstAsset(null);
          lookupById(poolIdInput);
        }}
        onLookupPair={(a, b) => {
          setLastLookupMode('pair');
          setFirstAsset(a);
          lookupByAssets(a, b);
        }}
        lastLookupMode={lastLookupMode}
        firstAsset={firstAsset}
        hasAccount={hasAccount}
        onDeposit={(pool, first) => host.openDeposit(pool.poolId, first)}
        onOpenPoolView={openPoolView}
      />
      {host.dialogs}
    </div>
  );
}
