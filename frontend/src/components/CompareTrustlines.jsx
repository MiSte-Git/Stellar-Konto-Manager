import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import MenuHeader from './MenuHeader';
import AddressDropdown from './AddressDropdown.jsx';
import ClearInputButton from './ClearInputButton.jsx';
import { useRecentWalletOptions } from '../utils/useRecentWalletOptions.js';
import { getHorizonServerForNetwork, resolveOrValidatePublicKey } from '../utils/stellar/stellarUtils.js';
import { trustlineAssetKey } from '../utils/stellar/poolTrustlineUsage.js';
import usePoolTrustlineUsage from './liquidity/hooks/usePoolTrustlineUsage.js';
import { commonTrustlines, compareStatus } from './compareTrustlinesStatus.js';
import { btnClass } from './ui/buttonStyles.js';
import { isNativeLookalike } from '../utils/stellar/nativeLookalike.js';
import { FakeNativeBadge } from './wallet/ActivityWarnings.jsx';

// Trustlines vergleichen (TO-8): zeigt die Trustlines, die das geladene Konto und ein Zielkonto beide haben.
// Geloescht wird hier nichts. "In Meine Trustlines oeffnen" gibt die Schluessel (CODE:ISSUER) der loeschbaren weiter
// (Bestand 0, nicht an einen Liquidity Pool gebunden); main.jsx loest sie gegen die frisch geladene Liste auf.
// Pruefung, Signieren, Multisig und Sendeschutz laufen dort auf dem bestehenden Weg.
// Frueher fragte dieser Dialog den Secret Key im Klartext ab und sendete nichts (Attrappe, entfernt).
const shortAccount = (pk) => (pk ? `${pk.slice(0, 4)}…${pk.slice(-4)}` : '');

const STATUS_CLASS = {
  deletable: 'text-green-700 dark:text-green-300',
  hasBalance: 'text-gray-600 dark:text-gray-300',
  bound: 'text-amber-800 dark:text-amber-200',
  checking: 'text-gray-600 dark:text-gray-300',
  unknown: 'text-red-700 dark:text-red-300',
};

function CompareTrustlines({
  sourcePublicKey,
  network,
  destinationPublicKey,
  setDestinationPublicKey,
  setError,
  setResults,
  loadTrustlines,
  onOpenInTrustlines,
  setMenuSelection,
  menuSelection,
  isLoading,
  setIsLoading,
}) {
  const { t } = useTranslation(['publicKey', 'common', 'trustline']);
  const [destNotFound, setDestNotFound] = useState(false);
  const [sameAccount, setSameAccount] = useState(false);
  // Ergebnis gehoert zu Netz, Quellkonto und Zielkonto; nach einem Wechsel oder einer Eingabe im Zielfeld verfaellt es.
  const [result, setResult] = useState(null);
  const requestRef = useRef(0);
  const { recentWalletOptions, removeRecentWalletOption, clearRecentWalletOptions } = useRecentWalletOptions();

  const viewKey = `${network}:${sourcePublicKey}`;
  const viewKeyRef = useRef(viewKey);
  viewKeyRef.current = viewKey;
  // Konto- oder Netzwechsel: Ergebnis verwerfen und laufende Vergleiche ungueltig machen (auch A -> B -> A, Review T8-5).
  useEffect(() => {
    requestRef.current += 1;
    setResult(null);
    setSameAccount(false);
    setDestNotFound(false);
  }, [viewKey]);
  const current = result && result.viewKey === viewKey ? result : null;
  const usage = usePoolTrustlineUsage(current && current.common.length > 0 ? sourcePublicKey : '', network);

  const handleCompare = async () => {
    let destinationKey;
    try {
      destinationKey = await resolveOrValidatePublicKey(destinationPublicKey);
    } catch {
      setError(t('publicKey:destination.error'));
      setDestNotFound(false);
      return;
    }

    const request = ++requestRef.current;
    const startedFor = viewKey;
    // Gilt nur, solange dieser Vergleich der neueste ist und Konto und Netz gleich geblieben sind (Review T8-6).
    const stillCurrent = () => request === requestRef.current && viewKeyRef.current === startedFor;
    setError('');
    setResults?.([]);
    setResult(null);
    setDestNotFound(false);
    // Vergleich mit dem eigenen Konto ergaebe "alle gemeinsam" und wuerde alle loeschbaren vorwaehlen (Review T8-4).
    if (destinationKey === sourcePublicKey) {
      setSameAccount(true);
      return;
    }
    setSameAccount(false);
    setIsLoading(true);
    try {
      // Server ausdruecklich fuer das Netz der Ansicht, wie die Pool-Pruefung (Review T8-6).
      const server = getHorizonServerForNetwork(network);
      const sourceTrustlines = await loadTrustlines(sourcePublicKey, server);
      let destTrustlines;
      try {
        destTrustlines = await loadTrustlines(destinationKey, server);
      } catch (e) {
        const msg = String(e?.message || '');
        if (/nicht gefunden|not found/i.test(msg)) {
          if (stillCurrent()) setDestNotFound(true);
          return;
        }
        throw e;
      }
      if (!stillCurrent()) return;
      setResult({ viewKey: startedFor, destination: destinationKey, common: commonTrustlines(sourceTrustlines, destTrustlines) });
    } catch (err) {
      if (stillCurrent()) setError(err.message);
    } finally {
      // isLoading ist der gemeinsame Zustand von main: auch nach einem Wechsel freigeben, nur nicht fuer einen neueren Lauf.
      if (request === requestRef.current || viewKeyRef.current !== startedFor) setIsLoading(false);
    }
  };

  const changeDestination = (next) => {
    setDestinationPublicKey(next);
    if (destNotFound) setDestNotFound(false);
    if (sameAccount) setSameAccount(false);
    // Ein Ergebnis gehoert zum verglichenen Zielkonto; mit neuer Eingabe verfaellt es (Review T8-5).
    if (result) {
      requestRef.current += 1;
      setResult(null);
    }
  };

  const rows = current ? current.common.map((tl) => ({ tl, status: compareStatus(tl, usage) })) : [];
  const deletable = rows.filter((r) => r.status === 'deletable').map((r) => r.tl);
  const netLabel = t(network === 'TESTNET' ? 'common:network.testnet' : 'common:network.mainnet');
  // Eine dauerhaft vorhandene Live-Region meldet Ergebnis und Pruefstand (Review T8-8).
  let liveText = '';
  if (sameAccount) liveText = t('trustline:compareView.sameAccount');
  else if (current && current.common.length === 0) liveText = t('trustline:noDuplicates');
  else if (current) {
    liveText = usage.status === 'ready'
      ? t('trustline:compareView.deletableCount', { count: deletable.length })
      : usage.status === 'error'
        ? t('trustline:compareView.usageFailed')
        : t('trustline:compareView.checking');
  }

  return (
    <div>
      <MenuHeader setMenuSelection={setMenuSelection} menuSelection={menuSelection} />
      <h2 className="text-center text-xl font-semibold">{t('trustline:compare')}</h2>
      <p className="my-2 text-sm text-gray-700 dark:text-gray-200">{t('trustline:compareView.intro')}</p>
      <label className="block mb-2" htmlFor="compare-destination">{t('publicKey:destination.input')}:</label>
      <AddressDropdown
        value={destinationPublicKey}
        onChange={changeDestination}
        onSelect={changeDestination}
        placeholder={t('common:addressPlaceholder.account')}
        options={recentWalletOptions}
        includeAccountList
        onRemoveOption={(entry) => removeRecentWalletOption(entry.value)}
        onClearOptions={clearRecentWalletOptions}
        inputClassName={`wallet-input w-full p-2 border rounded-sm pr-9 font-mono text-sm ${destNotFound ? 'border-red-500 ring-1 ring-red-400' : 'border-gray-300'}`}
        inputProps={{
          id: 'compare-destination',
          'aria-invalid': destNotFound || undefined,
          'aria-describedby': destNotFound ? 'compare-dest-not-found' : undefined,
          spellCheck: false,
          autoCorrect: 'off',
          autoCapitalize: 'off',
          autoComplete: 'off',
          inputMode: 'text',
        }}
        rightAdornment={destinationPublicKey ? (
          <ClearInputButton onClick={() => changeDestination('')} />
        ) : null}
      />
      <button
        type="button"
        onClick={handleCompare}
        className="mt-2 bg-blue-500 text-white px-4 py-2 rounded-sm hover:bg-blue-600"
        disabled={isLoading}
        aria-busy={isLoading || undefined}
      >
        {isLoading ? t('common:option.loading', 'Loading…') : t('trustline:compare')}
      </button>
      {destNotFound && (
        <div id="compare-dest-not-found" role="alert" className="text-center text-xs text-red-700 my-2 inline-block border border-red-500 rounded-sm px-2 py-0.5">
          {t('common:error.accountNotFoundInNetwork', { net: netLabel })}
        </div>
      )}

      <p className={liveText ? 'mt-4 text-sm' : 'sr-only'} role="status" aria-live="polite" data-testid="compare-summary">
        {liveText}
      </p>
      {current && usage.status === 'error' && (
        <button type="button" onClick={usage.reload} className={btnClass('secondary', 'sm')}>{t('trustline:pool.retry')}</button>
      )}

      {current && current.common.length > 0 && (
        <section className="mt-4 space-y-3" data-testid="compare-result" aria-labelledby="compare-result-title">
          <h3 id="compare-result-title" className="font-semibold">
            {t('trustline:compareView.found', { count: current.common.length, account: shortAccount(current.destination) })}
          </h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm" data-testid="compare-table" aria-labelledby="compare-result-title">
              <thead>
                <tr className="border-b border-gray-300 text-left dark:border-gray-600">
                  <th scope="col" className="py-1 pe-3">{t('trustline:compareView.colAsset')}</th>
                  <th scope="col" className="py-1 pe-3">{t('trustline:compareView.colIssuer')}</th>
                  <th scope="col" className="py-1 pe-3 text-right">{t('trustline:compareView.colBalance')}</th>
                  <th scope="col" className="py-1">{t('trustline:compareView.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ tl, status }) => (
                  <tr key={`${tl.assetCode}:${tl.assetIssuer}`} className="border-b border-gray-200 dark:border-gray-700" data-status={status}>
                    <th scope="row" className="py-1 pe-3 text-left font-semibold">{tl.assetCode}{isNativeLookalike(tl) && <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>}</th>
                    <td className="py-1 pe-3 font-mono text-xs break-all">{tl.assetIssuer}</td>
                    <td className="py-1 pe-3 text-right font-mono">{tl.assetBalance}</td>
                    <td className={`py-1 ${STATUS_CLASS[status]}`}>{t(`trustline:compareView.status.${status}`)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnClass('primary')}
              disabled={usage.status !== 'ready' || deletable.length === 0}
              onClick={() => onOpenInTrustlines(deletable.map((d) => trustlineAssetKey(d.assetCode, d.assetIssuer)))}
              data-testid="compare-open-trustlines"
            >
              {t('trustline:compareView.open', { count: deletable.length })}
            </button>
            <span className="text-xs text-gray-600 dark:text-gray-300">{t('trustline:compareView.openHint')}</span>
          </div>
        </section>
      )}
    </div>
  );
}

export default CompareTrustlines;
