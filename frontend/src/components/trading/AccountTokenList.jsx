import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { amountFormatter, numberLocale } from '../../utils/amountFormat.js';
import ClearInputButton from '../ClearInputButton.jsx';
import { matchesAssetQuery, matchesOnlyByHomeDomain, queryUsesHomeDomain } from '../../utils/stellar/assetFilter.js';
import useIssuerHomeDomains from '../../utils/useIssuerHomeDomains.js';
import HomeDomainFilterNote from '../HomeDomainFilterNote.jsx';
import { DEFAULT_HIDE_OPTIONS, isTokenHidden, tokenKey, tokensFromAccount } from './accountTokens.js';
import useTokenFlags from './hooks/useTokenFlags.js';
import { shortenKey } from './assetSearchUtils.js';
import { looksLikeNativeCode } from '../../utils/stellar/activity.js';
import { FakeNativeBadge } from '../wallet/ActivityWarnings.jsx';

const btnCls = 'rounded-sm border border-gray-300 px-2 py-1 text-xs font-medium hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800';

/**
 * Token suchen und handeln, Modus Im Konto: alle Token des geladenen Kontos mit Saldo, lokal filterbar
 * (assetFilter.js, auch nach Home-Domain des Issuers ueber useIssuerHomeDomains), je Token Details (Asset-Detailseite) und Handeln (Detailansicht im Trading).
 * Ausblende-Filter (Saldo 0, kein Marktpreis gegen XLM, SCAM-Eintrag bei StellarExpert) ist
 * standardmaessig aus; geprueft wird erst, wenn er an ist. Nur Anzeige, sendet nichts.
 * Suchtext und Ausblende-Filter koennen von aussen gefuehrt werden (query/onQueryChange, hide/onHideChange), damit
 * sie beim Wechsel zu Auf der Blockchain und zurueck erhalten bleiben (AssetSearch teilt den Suchtext mit der
 * Blockchain-Suche). Ohne diese Props haelt die Liste beides selbst.
 */
export default function AccountTokenList({
  account, accountId, accountLoading = false, accountError = '', network, onTrade, onOpenDetails,
  query: queryProp, onQueryChange, hide: hideProp, onHideChange,
}) {
  const { t, i18n } = useTranslation(['trading', 'common']);
  const numLocale = numberLocale(i18n);
  const [ownQuery, setOwnQuery] = useState('');
  const [ownHide, setOwnHide] = useState(DEFAULT_HIDE_OPTIONS);
  const query = typeof onQueryChange === 'function' ? (queryProp ?? '') : ownQuery;
  const setQuery = typeof onQueryChange === 'function' ? onQueryChange : setOwnQuery;
  const hide = typeof onHideChange === 'function' ? (hideProp ?? DEFAULT_HIDE_OPTIONS) : ownHide;
  const setHide = (update) => {
    if (typeof onHideChange === 'function') onHideChange(typeof update === 'function' ? update(hide) : update);
    else setOwnHide(update);
  };
  const active = hide.mode !== 'all';
  const tokens = useMemo(() => tokensFromAccount(account), [account]);
  const flags = useTokenFlags(tokens, network, {
    scam: active && hide.scam,
    market: active && hide.noMarket,
  });

  const nf = useMemo(() => {
    return amountFormatter(numLocale, { maximumFractionDigits: 7 });
  }, [numLocale]);
  const fmt = (v) => nf.format(v);

  // Home-Domain des Issuers fuer den Filter (bei jedem Text ausser CODE:ISSUER, Entscheidung Michael 29.11.).
  // Die Liste reicht die Token ohne Domain an onTrade und onOpenDetails weiter.
  const usesDomain = queryUsesHomeDomain(query);
  const homeDomains = useIssuerHomeDomains(useMemo(() => tokens.map((tk) => tk.issuer), [tokens]), network, usesDomain);
  const withDomain = (tk) => ({ ...tk, homeDomain: homeDomains.domains[tk.issuer] || '' });
  const matching = useMemo(
    () => tokens.filter((tk) => matchesAssetQuery({ ...tk, homeDomain: homeDomains.domains[tk.issuer] || '' }, query)),
    [tokens, query, homeDomains],
  );
  const visible = useMemo(() => matching.filter((tk) => !isTokenHidden(tk, hide, flags)), [matching, hide, flags]);
  const hiddenCount = matching.length - visible.length;
  const pending = active && [
    ...(hide.scam ? Object.values(flags.scam) : []),
    ...(hide.noMarket ? Object.values(flags.market) : []),
  ].filter((v) => v === 'loading').length;

  if (!accountId) {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-300" data-testid="account-tokens-noaccount">
        {t('trading:accountTokens.noAccount', 'Kein Konto geladen. Lade oben ein Konto oder suche auf der Blockchain.')}
      </p>
    );
  }
  if (!account && accountError) {
    return (
      <p className={`text-sm ${accountError === 'notFound' ? 'text-gray-600 dark:text-gray-300' : 'text-red-700 dark:text-red-400'}`} data-testid="account-tokens-error" role={accountError === 'notFound' ? undefined : 'alert'}>
        {accountError === 'notFound'
          ? t('trading:accountTokens.notFound', 'Dieses Konto existiert in diesem Netz nicht. Suche auf der Blockchain oder wähle ein anderes Konto.')
          : t('trading:accountTokens.loadError', 'Token des Kontos konnten nicht geladen werden.')}
      </p>
    );
  }
  if (!account) {
    return (
      <p className="text-sm text-gray-600 dark:text-gray-300" aria-busy={accountLoading ? 'true' : undefined}>
        {t('trading:accountTokens.loading', 'Token des Kontos werden geladen …')}
      </p>
    );
  }

  const setOpt = (key) => (e) => setHide((prev) => ({ ...prev, [key]: e.target.checked }));

  return (
    <section className="space-y-3" data-testid="account-tokens">
      <div className="relative">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('trading:accountTokens.filterPlaceholder', 'Token im Konto filtern: Code, Issuer, Home-Domain oder CODE:ISSUER')}
          aria-label={t('trading:accountTokens.filterLabel', 'Token im Konto filtern')}
          data-testid="account-tokens-filter"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          className="w-full rounded-sm border border-gray-300 px-3 py-2 pr-9 font-mono text-sm dark:border-gray-700 dark:bg-gray-900"
        />
        {query && <ClearInputButton onClick={() => setQuery('')} />}
      </div>
      {usesDomain && (
        <HomeDomainFilterNote
          status={homeDomains}
          anyByDomain={visible.some((tk) => matchesOnlyByHomeDomain(withDomain(tk), query))}
          testIdPrefix="account-tokens-domain"
        />
      )}

      <div className="rounded-sm border border-gray-200 px-3 py-2 text-xs dark:border-gray-700">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{t('trading:accountTokens.hide.modeLabel', 'Filter')}:</span>
          <div className="inline-flex rounded-sm border border-gray-300 p-0.5 dark:border-gray-600" role="group" aria-label={t('trading:accountTokens.hide.modeLabel', 'Filter')}>
            {[
              ['all', t('trading:accountTokens.hide.modeAll', 'Alle zeigen')],
              ['hide', t('trading:accountTokens.hide.modeHide', 'Ausblenden')],
              ['only', t('trading:accountTokens.hide.modeOnly', 'Nur diese zeigen')],
            ].map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={hide.mode === mode}
                onClick={() => setHide((prev) => ({ ...prev, mode }))}
                data-testid={`account-tokens-mode-${mode}`}
                className={`rounded-sm px-2 py-0.5 font-medium ${hide.mode === mode ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {active && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <label className="inline-flex items-center gap-1">
              <input type="checkbox" checked={hide.scam} onChange={setOpt('scam')} data-testid="account-tokens-hide-scam" />
              {t('trading:accountTokens.hide.scam', 'Mit Warn-Tag bei StellarExpert (malicious oder unsafe)')}
            </label>
            <label className="inline-flex items-center gap-1">
              <input type="checkbox" checked={hide.zero} onChange={setOpt('zero')} data-testid="account-tokens-hide-zero" />
              {t('trading:accountTokens.hide.zero', 'Saldo 0')}
            </label>
            <label className="inline-flex items-center gap-1">
              <input type="checkbox" checked={hide.noMarket} onChange={setOpt('noMarket')} data-testid="account-tokens-hide-market" />
              {t('trading:accountTokens.hide.noMarket', 'Kein Pfad nach XLM (kein Marktpreis)')}
            </label>
          </div>
        )}
        {active && pending > 0 && (
          <p className="mt-1 text-gray-600 dark:text-gray-300" data-testid="account-tokens-pending">
            {t('trading:accountTokens.hide.pending', { count: pending, defaultValue: 'Prüfe noch {{count}} Einträge …' })}
          </p>
        )}
        {active && (
          <p className="mt-1 text-gray-500 dark:text-gray-400">
            {hide.mode === 'only'
              ? t('trading:accountTokens.hide.noteOnly', 'Gezeigt werden nur Token mit sicherem Befund. Nicht prüfbare Token fehlen hier. Der StellarExpert-Eintrag ist ein Hinweis eines Drittanbieters, kein Echtheitsbeweis.')
              : t('trading:accountTokens.hide.note', 'Ausgeblendet wird nur bei sicherem Befund. Nicht prüfbare Token bleiben sichtbar. Der StellarExpert-Eintrag ist ein Hinweis eines Drittanbieters, kein Echtheitsbeweis.')}
          </p>
        )}
      </div>

      <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="account-tokens-count">
        {hide.mode === 'only'
          ? t('trading:accountTokens.countOnly', { shown: visible.length, total: tokens.length, defaultValue: '{{shown}} von {{total}} Token passen zum Filter' })
          : hiddenCount > 0
          ? t('trading:accountTokens.countHidden', { shown: visible.length, total: tokens.length, hidden: hiddenCount, defaultValue: '{{shown}} von {{total}} Token, {{hidden}} ausgeblendet' })
          : t('trading:accountTokens.count', { shown: visible.length, total: tokens.length, defaultValue: '{{shown}} von {{total}} Token' })}
      </p>

      {tokens.length === 0 ? (
        <p className="text-sm text-gray-600 dark:text-gray-300" data-testid="account-tokens-empty">
          {t('trading:accountTokens.none', 'Dieses Konto hat noch keine Token. Suche auf der Blockchain, um einen zu finden.')}
        </p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-gray-600 dark:text-gray-300" data-testid="account-tokens-nomatch">
          {t('trading:accountTokens.noMatch', 'Kein Token passt zum Filter.')}
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-sm border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
          {visible.map((tk) => {
            const scamFlag = flags.scam[tk.issuer] === 'yes';
            const noMarket = flags.market[tokenKey(tk)] === 'no';
            return (
              <li key={tokenKey(tk)} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid="account-token">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 font-semibold">
                    <span data-testid="account-token-code">{tk.code}</span>
                    {looksLikeNativeCode({ code: tk.code, isNative: false }) && <FakeNativeBadge />}
                    {scamFlag && (
                      <span className="rounded-sm bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-300">
                        {t('trading:accountTokens.badge.scam', 'Warn-Tag bei StellarExpert')}
                      </span>
                    )}
                    {noMarket && (
                      <span className="rounded-sm bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                        {t('trading:accountTokens.badge.noMarket', 'Kein Pfad nach XLM')}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-xs text-gray-500 dark:text-gray-400" title={tk.issuer}>{shortenKey(tk.issuer)}</div>
                  {matchesOnlyByHomeDomain(withDomain(tk), query) && (
                    <div className="truncate font-mono text-xs text-gray-600 dark:text-gray-300" data-testid="account-token-domain">
                      {t('common:homeDomainFilter.rowLabel', 'Home-Domain laut Issuer-Konto')}: {homeDomains.domains[tk.issuer]}
                    </div>
                  )}
                </div>
                <div className="tabular-nums">{fmt(tk.balance)}</div>
                <div className="flex gap-1">
                  {onOpenDetails && (
                    <button type="button" className={btnCls} onClick={() => onOpenDetails(tk)} aria-label={t('trading:accountTokens.detailsAria', { code: tk.code, defaultValue: 'Details zu {{code}}' })}>
                      {t('trading:accountTokens.details', 'Details')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="rounded-sm bg-blue-600 px-2 py-1 text-xs font-semibold text-white hover:bg-blue-700"
                    onClick={() => onTrade(tk)}
                    aria-label={t('trading:accountTokens.tradeAria', { code: tk.code, defaultValue: '{{code}} handeln' })}
                  >
                    {t('trading:accountTokens.trade', 'Handeln')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
