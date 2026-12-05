// Token suchen, Auf der Blockchain, Domain eingeben (Entscheidung Michael 29.11.): was die Domain in ihrer
// stellar.toml nennt (GET /api/trade/domain, services/domainListing.js und api/domainListing.php), Token aus
// [[CURRENCIES]] und Konten aus ACCOUNTS.
//
// Nur Fakten, nie ein Urteil (AGENTS Regel 4): Die Liste ist die Aussage der Domain, und jedes Konto traegt seine
// Home-Domain selbst ein. Deshalb steht je Zeile die zweite Richtung daneben, die Home-Domain des Kontos laut
// Horizon (utils/useIssuerHomeDomains.js): gleich wie die gesuchte Domain, eine andere, keine oder nicht ladbar.
// Farben nur neutral. Auswaehlen oeffnet die Token-Ansicht wie ein Suchtreffer (dort die ueblichen Pruefungen).
import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import useIssuerHomeDomains from '../../utils/useIssuerHomeDomains.js';
import { cachedIssuerHomeDomain } from '../../utils/stellar/issuerHomeDomains.js';
import { formatAssetLabel, shortenKey } from './assetSearchUtils.js';
import { isNativeLookalike } from '../../utils/stellar/nativeLookalike.js';
import { FakeNativeBadge } from '../wallet/ActivityWarnings.jsx';

function HomeDomainCell({ account, domain, network, domains, t }) {
  // Stand aus dem Cache (vom Hook geladen); domains ist der Stand des Hooks fuer diese Liste
  const entry = cachedIssuerHomeDomain(network, account);
  if (!entry) return <span className="text-gray-500 dark:text-gray-400">{t('trading:domainListing.homeDomain.loading')}</span>;
  if (entry.status === 'error') return <span data-testid="domain-listing-home-failed">{t('trading:domainListing.homeDomain.failed')}</span>;
  if (entry.status === 'missing') return <span data-testid="domain-listing-home-missing">{t('trading:domainListing.homeDomain.missing')}</span>;
  const own = domains[account] || '';
  if (!own) return <span data-testid="domain-listing-home-none">{t('trading:domainListing.homeDomain.none')}</span>;
  if (own === domain) {
    return <span data-testid="domain-listing-home-same">{t('trading:domainListing.homeDomain.same', { domain: own })}</span>;
  }
  return (
    <span data-testid="domain-listing-home-other">
      {t('trading:domainListing.homeDomain.other', { domain: own })}
    </span>
  );
}

export default function DomainListing({ listing, network, onSelectAsset }) {
  const { t } = useTranslation(['trading', 'common']);
  const currencies = useMemo(() => (Array.isArray(listing?.currencies) ? listing.currencies : []), [listing]);
  const accounts = useMemo(() => (Array.isArray(listing?.accounts) ? listing.accounts : []), [listing]);
  const all = useMemo(() => [...currencies.map((c) => c.assetIssuer), ...accounts], [currencies, accounts]);
  const loaded = listing?.status === 'loaded';
  const homeDomains = useIssuerHomeDomains(all, network, loaded);
  if (!listing) return null;
  const domain = listing.domain;

  if (!loaded) {
    const errorKey = `trading:assetSearch.facts.toml.errors.${listing.error}`;
    return (
      <section className="space-y-2 text-sm" data-testid="domain-listing">
        <h3 className="font-semibold">{t('trading:domainListing.title', { domain })}</h3>
        <p role="alert" className="rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200" data-testid="domain-listing-failed">
          {t('trading:domainListing.failed', { domain })}{' '}
          {t(errorKey, { defaultValue: t('trading:assetSearch.facts.toml.failed') })}
        </p>
      </section>
    );
  }

  // Netz der Datei nur als Kennung vom Backend, nie ihr Freitext (Review HD-1)
  const fileNetworkName = {
    public: t('trading:domainListing.network.names.public'),
    testnet: t('trading:domainListing.network.names.testnet'),
    futurenet: t('trading:domainListing.network.names.futurenet'),
  }[listing.fileNetwork] || t('trading:domainListing.network.names.unknown');
  const networkNote = listing.networkMatches === true
    ? null
    : listing.networkMatches === false
      ? t('trading:domainListing.network.other', { network: fileNetworkName })
      : t('trading:domainListing.network.none');

  return (
    <section className="space-y-3 text-sm" data-testid="domain-listing">
      <div>
        <h3 className="font-semibold">{t('trading:domainListing.title', { domain })}</h3>
        <p className="break-all font-mono text-xs text-gray-600 dark:text-gray-300">{listing.url}</p>
      </div>
      <p className="rounded-sm border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200" data-testid="domain-listing-note">
        {t('trading:domainListing.note', { domain })}
      </p>
      {networkNote && (
        <p className="text-xs text-gray-700 dark:text-gray-200" data-testid="domain-listing-network">
          {networkNote}
        </p>
      )}
      {homeDomains.pending > 0 && (
        <p className="text-xs text-gray-600 dark:text-gray-300" role="status" data-testid="domain-listing-pending">
          {t('trading:domainListing.homeDomain.pending', { done: homeDomains.total - homeDomains.pending, total: homeDomains.total })}
        </p>
      )}

      <div>
        <h4 className="font-semibold">{t('trading:domainListing.currencies.title', { count: currencies.length })}</h4>
        {currencies.length === 0 ? (
          <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="domain-listing-no-currencies">{t('trading:domainListing.currencies.none')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs" data-testid="domain-listing-currencies">
              <caption className="sr-only">{t('trading:domainListing.currencies.title', { count: currencies.length })}</caption>
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <th scope="col" className="py-1 pr-3">{t('trading:domainListing.columns.code')}</th>
                  <th scope="col" className="py-1 pr-3">{t('trading:domainListing.columns.issuer')}</th>
                  <th scope="col" className="py-1 pr-3">{t('trading:domainListing.columns.homeDomainIssuer')}</th>
                  <th scope="col" className="py-1"><span className="sr-only">{t('trading:domainListing.columns.action')}</span></th>
                </tr>
              </thead>
              <tbody>
                {currencies.map((c) => (
                  <tr key={`${c.assetCode}:${c.assetIssuer}`} className="border-b border-gray-100 dark:border-gray-800" data-testid="domain-listing-currency">
                    <th scope="row" className="py-1 pr-3 font-semibold">{c.assetCode}{isNativeLookalike(c) && <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>}</th>
                    <td className="py-1 pr-3 font-mono" title={c.assetIssuer}>{shortenKey(c.assetIssuer)}</td>
                    <td className="py-1 pr-3"><HomeDomainCell account={c.assetIssuer} domain={domain} network={network} domains={homeDomains.domains} t={t} /></td>
                    <td className="py-1">
                      <button
                        type="button"
                        className="rounded-sm border border-gray-300 px-2 py-1 font-medium hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800"
                        onClick={() => onSelectAsset({ assetCode: c.assetCode, assetIssuer: c.assetIssuer })}
                        aria-label={t('trading:domainListing.selectAria', { code: formatAssetLabel(c) })}
                      >
                        {t('trading:domainListing.select')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listing.truncated?.currencies && (
          <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="domain-listing-truncated-currencies">{t('trading:domainListing.truncated', { max: currencies.length })}</p>
        )}
      </div>

      <div>
        <h4 className="font-semibold">{t('trading:domainListing.accounts.title', { count: accounts.length })}</h4>
        {accounts.length === 0 ? (
          <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="domain-listing-no-accounts">{t('trading:domainListing.accounts.none')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs" data-testid="domain-listing-accounts">
              <caption className="sr-only">{t('trading:domainListing.accounts.title', { count: accounts.length })}</caption>
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  <th scope="col" className="py-1 pr-3">{t('trading:domainListing.columns.account')}</th>
                  <th scope="col" className="py-1">{t('trading:domainListing.columns.homeDomainAccount')}</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc} className="border-b border-gray-100 dark:border-gray-800" data-testid="domain-listing-account">
                    <th scope="row" className="break-all py-1 pr-3 font-mono font-normal">{acc}</th>
                    <td className="py-1"><HomeDomainCell account={acc} domain={domain} network={network} domains={homeDomains.domains} t={t} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listing.truncated?.accounts && (
          <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="domain-listing-truncated-accounts">{t('trading:domainListing.truncated', { max: accounts.length })}</p>
        )}
      </div>
      {listing.skipped > 0 && (
        <p className="text-xs text-gray-600 dark:text-gray-300" data-testid="domain-listing-skipped">{t('trading:domainListing.skipped', { count: listing.skipped })}</p>
      )}
    </section>
  );
}
