import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import MenuHeader from './MenuHeader';
import AddressDropdown from './AddressDropdown.jsx';
import ClearInputButton from './ClearInputButton.jsx';
import { useRecentWalletOptions } from '../utils/useRecentWalletOptions.js';
import { resolveOrValidatePublicKey } from '../utils/stellar/stellarUtils.js';
import usePoolTrustlineUsage from './liquidity/hooks/usePoolTrustlineUsage.js';
import { commonTrustlines, compareStatus } from './compareTrustlinesStatus.js';
import { btnClass } from './ui/buttonStyles.js';

// Trustlines vergleichen (TO-8): zeigt die Trustlines, die das geladene Konto und ein Zielkonto beide haben.
// Geloescht wird hier nichts. "In Meine Trustlines oeffnen" waehlt dort die loeschbaren vor (Bestand 0, nicht an
// einen Liquidity Pool gebunden); Pruefung, Signieren, Multisig und Sendeschutz laufen auf dem bestehenden Weg.
// Frueher fragte dieser Dialog den Secret Key im Klartext ab und sendete nichts (Attrappe, entfernt).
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
  // Ergebnis gehoert zu Netz und Quellkonto; nach einem Wechsel wird es nicht mehr gezeigt.
  const [result, setResult] = useState(null);
  const requestRef = useRef(0);
  const { recentWalletOptions, removeRecentWalletOption, clearRecentWalletOptions } = useRecentWalletOptions();

  const viewKey = `${network}:${sourcePublicKey}`;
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
    setError('');
    setResults?.([]);
    setResult(null);
    setDestNotFound(false);
    setIsLoading(true);
    try {
      const sourceTrustlines = await loadTrustlines(sourcePublicKey);
      let destTrustlines;
      try {
        destTrustlines = await loadTrustlines(destinationKey);
      } catch (e) {
        const msg = String(e?.message || '');
        if (/nicht gefunden|not found/i.test(msg)) {
          if (request === requestRef.current) setDestNotFound(true);
          return;
        }
        throw e;
      }
      if (request !== requestRef.current) return;
      setResult({ viewKey: startedFor, destination: destinationKey, common: commonTrustlines(sourceTrustlines, destTrustlines) });
    } catch (err) {
      if (request === requestRef.current) setError(err.message);
    } finally {
      if (request === requestRef.current) setIsLoading(false);
    }
  };

  const rows = current ? current.common.map((tl) => ({ tl, status: compareStatus(tl, usage) })) : [];
  const deletable = rows.filter((r) => r.status === 'deletable').map((r) => r.tl);
  const netLabel = network === 'TESTNET' ? 'Testnet' : 'Mainnet';

  return (
    <div>
      <MenuHeader setMenuSelection={setMenuSelection} menuSelection={menuSelection} />
      <h2 className="text-center text-xl font-semibold">{t('trustline:compare')}</h2>
      <p className="my-2 text-sm text-gray-700 dark:text-gray-200">{t('trustline:compareView.intro')}</p>
      <label className="block mb-2">{t('publicKey:destination.input')}:</label>
      <AddressDropdown
        value={destinationPublicKey}
        onChange={(next) => { setDestinationPublicKey(next); if (destNotFound) setDestNotFound(false); }}
        onSelect={(next) => { setDestinationPublicKey(next); if (destNotFound) setDestNotFound(false); }}
        placeholder="e.g., GBZVTOY..."
        options={recentWalletOptions}
        accountPicker
        onRemoveOption={(entry) => removeRecentWalletOption(entry.value)}
        onClearOptions={clearRecentWalletOptions}
        inputClassName={`wallet-input w-full p-2 border rounded-sm pr-9 font-mono text-sm ${destNotFound ? 'border-red-500 ring-1 ring-red-400' : 'border-gray-300'}`}
        inputProps={{
          spellCheck: false,
          autoCorrect: 'off',
          autoCapitalize: 'off',
          autoComplete: 'off',
          inputMode: 'text',
        }}
        rightAdornment={destinationPublicKey ? (
          <ClearInputButton onClick={() => setDestinationPublicKey('')} />
        ) : null}
      />
      <button
        type="button"
        onClick={handleCompare}
        className="mt-2 bg-blue-500 text-white px-4 py-2 rounded-sm hover:bg-blue-600"
        disabled={isLoading}
      >
        {isLoading ? t('common:option.loading', 'Loading…') : t('trustline:compare')}
      </button>
      {destNotFound && (
        <div className="text-center text-xs text-red-700 my-2 inline-block border border-red-500 rounded-sm px-2 py-0.5">
          {t('common:error.accountNotFoundInNetwork', { net: netLabel })}
        </div>
      )}

      {current && current.common.length === 0 && (
        <p className="mt-4 text-sm" role="status" data-testid="compare-none">{t('trustline:noDuplicates')}</p>
      )}

      {current && current.common.length > 0 && (
        <section className="mt-4 space-y-3" data-testid="compare-result" aria-labelledby="compare-result-title">
          <h3 id="compare-result-title" className="font-semibold">
            {t('trustline:compareView.found', { count: current.common.length })}
          </h3>
          <p className="text-sm" role="status" data-testid="compare-summary">
            {usage.status === 'ready'
              ? t('trustline:compareView.deletableCount', { count: deletable.length })
              : usage.status === 'error'
                ? t('trustline:compareView.usageFailed')
                : t('trustline:compareView.checking')}
            {usage.status === 'error' && (
              <>
                {' '}
                <button type="button" onClick={usage.reload} className="underline hover:no-underline">{t('trustline:pool.retry')}</button>
              </>
            )}
          </p>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm" data-testid="compare-table">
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
                    <td className="py-1 pe-3 font-semibold">{tl.assetCode}</td>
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
              onClick={() => onOpenInTrustlines(deletable)}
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
