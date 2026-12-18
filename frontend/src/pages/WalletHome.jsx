import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatAmount, numberLocale } from '../utils/amountFormat.js';

import NavIcon from '../components/layout/NavIcon.jsx';
import RecentActivity from '../components/wallet/RecentActivity.jsx';
import ClaimableBalancesPanel from '../components/wallet/ClaimableBalancesPanel.jsx';
import IdentityRoundCard from '../components/groupfund/IdentityRoundCard.jsx';
import { getHorizonServerForNetwork } from '../utils/stellar/stellarUtils.js';
import { ADDRESS_COMPARE_CHARS, computeWalletSummary, shortenAddress } from '../utils/stellar/walletSummary.js';
import { looksLikeNativeCode } from '../utils/stellar/activity.js';
import { useSettings } from '../utils/useSettings.js';
import { loadGroupfundPrefs, saveGroupfundPrefs } from '../utils/groupfundPrefs.js';
import { useXlmPriceData } from '../utils/xlmPriceContext.js';
import { assetDetailSubpath, XLM_DETAIL_SUBPATH } from '../utils/assetDetailRoute.js';
import { liquidityPoolDetailSubpath } from '../utils/liquidityPoolRoute.js';
import useWalletPoolValues from '../components/wallet/useWalletPoolValues.js';
import { matchesAssetQuery, matchesOnlyByHomeDomain, queryUsesHomeDomain } from '../utils/stellar/assetFilter.js';
import useIssuerHomeDomains from '../utils/useIssuerHomeDomains.js';
import HomeDomainFilterNote from '../components/HomeDomainFilterNote.jsx';
import ClearInputButton from '../components/ClearInputButton.jsx';
import { fromStroops } from '../utils/stellar/liquidityPools.js';
import { getAssetCode } from '../components/trading/assetSearchUtils.js';
import { FakeNativeBadge } from '../components/wallet/ActivityWarnings.jsx';
import { poolAssetLabels } from '../components/liquidity/poolAssetLabels.js';
import { hasNativeLookalike, nativeXlmText } from '../utils/stellar/nativeLookalike.js';
import { readStoredNetworkId } from '../config/networks.js';
import { readFavorites, toggleFavorite } from '../utils/wallet/favoriteAssets.js';
import useTokenSwapValues from '../components/wallet/useTokenSwapValues.js';
import { swapValueKey } from '../utils/stellar/tokenSwapValue.js';

// Paar eines Pools mit eindeutigen Namen wie in der Pool-Ansicht (Review NL-6)
function poolPairNames(a, b, t) {
  const { labelA, labelB } = poolAssetLabels(a, b, { nativeLabel: nativeXlmText(t) });
  return `${labelA} / ${labelB}`;
}

// Einheiten fuer den Gegenwert: Token wie XLM mit Herausgeber, natives XLM als Einheit schlicht XLM (wie LG-3), damit
// 10 XLM + 20 XLM nicht wie 30 XLM gelesen wird (Review NL-9)
function poolValueText(t, fmt, v) {
  const { labelA, labelB } = poolAssetLabels(v.pool.assetA, v.pool.assetB);
  return t('wallet:home.poolValue', {
    a: `${fmt(Number(fromStroops(v.position.amountA)), { min: 0, max: 7 })} ${labelA}`,
    b: `${fmt(Number(fromStroops(v.position.amountB)), { min: 0, max: 7 })} ${labelB}`,
    defaultValue: 'Gegenwert ≈ {{a}} + {{b}}',
  });
}


// Gleiche Auslegung wie Kopf und Zahlung senden (readStoredNetworkId, Review SFY-11).
function readNetwork() {
  return readStoredNetworkId() === 'TESTNET' ? 'TESTNET' : 'PUBLIC';
}

const ASSETS_OPEN_KEY = 'skm.wallet.assetsOpen';
const POOLS_OPEN_KEY = 'skm.wallet.poolsOpen';

const EMPTY_STATE = { loading: false, error: '', notFound: false, account: null };

/** Laedt das Konto (nur loadAccount, keine Zahlungsliste) und folgt Netzwechseln. */
function useAccountOverview(publicKey, reloadToken) {
  const [network, setNetwork] = React.useState(readNetwork);
  const [state, setState] = React.useState(EMPTY_STATE);

  React.useEffect(() => {
    // Gespeichertes Netz, nicht das Detail des Events (Review SFX-10).
    const handler = () => setNetwork(readNetwork());
    window.addEventListener('stm-network-changed', handler);
    return () => window.removeEventListener('stm-network-changed', handler);
  }, []);

  React.useEffect(() => {
    if (!publicKey) {
      setState(EMPTY_STATE);
      return undefined;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: '', notFound: false }));
    const server = getHorizonServerForNetwork(network);
    server
      .loadAccount(publicKey)
      .then((account) => {
        if (!cancelled) setState({ loading: false, error: '', notFound: false, account });
      })
      .catch((err) => {
        if (cancelled) return;
        const status = err?.response?.status || err?.status;
        setState({
          loading: false,
          account: null,
          notFound: status === 404,
          error: status === 404 ? '' : String(err?.message || err || ''),
        });
      });
    return () => { cancelled = true; };
  }, [publicKey, network, reloadToken]);

  return { ...state, network };
}

function AssetAvatar({ label, native = false }) {
  const text = (label || '?').slice(0, native ? 3 : 2).toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
        native
          ? 'bg-linear-to-br from-sky-400 to-indigo-600 text-white'
          : 'bg-gray-100 text-gray-600 ring-1 ring-inset ring-gray-200 dark:bg-gray-700 dark:text-gray-200 dark:ring-gray-600'
      }`}
    >
      {text}
    </span>
  );
}

function ActionButton({ icon, label, onClick, primary = false }) {
  const cls = primary
    ? 'border-0 bg-blue-600 text-white hover:bg-blue-700 dark:hover:bg-blue-500'
    : 'border border-gray-200 bg-white text-gray-800 hover:border-gray-300 hover:bg-gray-50 ' +
      'dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:border-gray-500 dark:hover:bg-gray-800';
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex flex-col items-center justify-center gap-1 rounded-xl px-2 py-2.5 text-xs font-semibold shadow-xs sm:flex-row sm:gap-2 sm:px-4 sm:text-sm transition-colors focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 ${cls}`}
    >
      <NavIcon name={icon} className="h-4 w-4" />
      {label}
    </button>
  );
}

const cardCls =
  'rounded-2xl border border-gray-200 bg-white shadow-xs dark:border-gray-700 dark:bg-gray-800/70';

const DISCOVER_TILES = [
  { id: 'quiz', to: 'quiz', emoji: '🧠', titleKey: 'home:learn.quiz_title', fallback: 'Wissen testen' },
  { id: 'scam', to: 'learn/scam-simulator', emoji: '🛡️', titleKey: 'home:learn.scam_title', fallback: 'Gefahren erkennen' },
  { id: 'story', to: 'story', emoji: '🌟', titleKey: 'home:learn.story_title', fallback: 'Lumios Abenteuer' },
];

/**
 * Spielerischer Einstieg in "Stellar entdecken" fuer den Leerzustand der Startseite.
 * @param {{ onOpenRoute: (path: string) => void }} props
 */
function DiscoverTeaser({ onOpenRoute }) {
  const { t } = useTranslation(['wallet', 'home']);
  return (
    <section
      data-testid="wallet-home-discover"
      className="relative mt-4 overflow-hidden rounded-2xl border border-violet-200 bg-linear-to-br from-violet-50 via-sky-50 to-amber-50 p-6 shadow-xs sm:p-8 dark:border-violet-500/30 dark:from-violet-950/60 dark:via-gray-900 dark:to-sky-950/50"
    >
      <span aria-hidden="true" className="pointer-events-none absolute -right-4 -top-6 select-none text-8xl opacity-20 sm:text-9xl">✨</span>
      <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center">
        <div aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-white text-4xl shadow-xs motion-safe:animate-bounce dark:bg-gray-800" style={{ animationDuration: '2.5s' }}>
          🚀
        </div>
        <div className="min-w-0 flex-1">
          <span className="inline-block rounded-full bg-violet-600/10 px-2.5 py-0.5 text-xs font-semibold text-violet-700 dark:bg-violet-400/15 dark:text-violet-300">
            {t('wallet:home.empty.discover.badge', 'Neu bei Stellar?')}
          </span>
          <h2 className="mt-2 text-xl font-semibold text-gray-900 dark:text-white">
            {t('wallet:home.empty.discover.title', 'Stellar spielerisch entdecken')}
          </h2>
          <p className="mt-1 max-w-xl text-sm leading-relaxed text-gray-600 dark:text-gray-300">
            {t('wallet:home.empty.discover.text', 'Quiz, Scam-Simulator und eine Story mit Lumio – lern Stellar ganz entspannt kennen, ohne Risiko und ohne echtes Geld.')}
          </p>
        </div>
      </div>
      <div className="relative mt-5 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {DISCOVER_TILES.map((tile) => (
          <button
            key={tile.id}
            type="button"
            onClick={() => onOpenRoute(tile.to)}
            className="group flex items-center gap-3 rounded-xl border border-white/70 bg-white/80 px-3 py-2.5 text-left text-sm font-semibold text-gray-800 shadow-xs transition hover:-translate-y-0.5 hover:bg-white hover:shadow-md focus:outline-hidden focus-visible:ring-2 focus-visible:ring-violet-500 dark:border-gray-700 dark:bg-gray-800/80 dark:text-gray-100 dark:hover:bg-gray-800"
          >
            <span aria-hidden="true" className="text-2xl leading-none transition-transform group-hover:scale-125">{tile.emoji}</span>
            <span className="min-w-0">{t(tile.titleKey, tile.fallback)}</span>
          </button>
        ))}
      </div>
      <div className="relative mt-5">
        <button
          type="button"
          onClick={() => onOpenRoute('discover')}
          className="inline-flex items-center gap-2 rounded-xl border-0 bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-violet-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2 dark:hover:bg-violet-500 dark:focus-visible:ring-offset-gray-900"
        >
          <span aria-hidden="true">🎮</span>
          {t('wallet:home.empty.discover.cta', 'Los geht’s')}
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </section>
  );
}

/**
 * Wallet-Startseite: Guthaben, Aktionen und Asset-Liste des geladenen Kontos.
 * @param {{ publicKey?: string, muxedAddress?: string, onAction: (id: string) => void, onOpenRoute?: (path: string) => void }} props
 */
// Tauschwert eines Tokens (utils/stellar/tokenSwapValue.js): erzielbarer Betrag in XLM ueber die DEX und dessen
// Gegenwert in der Waehrung der Kopfzeile. Kein Wert bei Bestand 0; ohne Markt oder bei Fehler ein neutraler Hinweis.
function SwapValueLine({ value, fmt, fiat }) {
  const { t } = useTranslation(['wallet']);
  if (value.status === 'none') return null;
  let text;
  if (value.status === 'ok') {
    const money = fiat(Number(value.xlm));
    text = t('wallet:home.swapValue.ok', { xlm: fmt(value.xlm, { min: 0, max: 7 }) }) + (money ? ` · ≈ ${money}` : '');
  } else if (value.status === 'loading') {
    text = t('wallet:home.swapValue.loading');
  } else if (value.status === 'noMarket') {
    text = t('wallet:home.swapValue.noMarket');
  } else {
    text = t('wallet:home.swapValue.unavailable');
  }
  return <div className="text-xs tabular-nums text-gray-600 dark:text-gray-300" data-testid="wallet-home-swap-value">{text}</div>;
}

// Stern-Knopf je Zeile: Favorit an oder aus. Neutrale Farbe, keine Aussage ueber das Token (AGENTS.md Regel 4).
function FavoriteToggle({ asset, active, name, onToggle }) {
  const { t } = useTranslation(['wallet']);
  const label = active ? t('wallet:home.favorite.remove', { name }) : t('wallet:home.favorite.add', { name });
  return (
    <button
      type="button"
      onClick={() => onToggle(asset)}
      aria-pressed={active}
      aria-label={label}
      title={label}
      data-testid="wallet-home-favorite-toggle"
      className={`shrink-0 rounded-md border-0 bg-transparent px-1.5 py-1 text-base leading-none hover:bg-gray-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-gray-700 ${active ? 'text-blue-600 dark:text-blue-300' : 'text-gray-400 dark:text-gray-500'}`}
    >
      <span aria-hidden="true">{active ? '★' : '☆'}</span>
    </button>
  );
}

export default function WalletHome({ publicKey, muxedAddress, onAction, onOpenRoute }) {
  const { t, i18n } = useTranslation(['wallet', 'menu', 'network', 'common', 'groupfund']);
  const { decimalsMode } = useSettings();
  const price = useXlmPriceData();
  const [reloadToken, setReloadToken] = React.useState(0);
  const [scanRefreshToken, setScanRefreshToken] = React.useState(0);
  // Assets standardmaessig eingeklappt (bei vielen Trustlines sonst langes Scrollen); Wahl pro Browser merken.
  const [assetsOpen, setAssetsOpen] = React.useState(() => {
    try { return window.localStorage?.getItem(ASSETS_OPEN_KEY) === '1'; } catch { return false; }
  });
  // Pool-Karte: bei mehreren Pools per Pfeil aufklappbar wie Assets und Claimable Balances.
  // Standard offen (die Karte soll Pools sichtbar machen), Wahl pro Browser gemerkt.
  const [poolsOpen, setPoolsOpen] = React.useState(() => {
    try { return window.localStorage?.getItem(POOLS_OPEN_KEY) !== '0'; } catch { return true; }
  });
  const togglePools = () => {
    setPoolsOpen((prev) => {
      const next = !prev;
      try { window.localStorage?.setItem(POOLS_OPEN_KEY, next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  };
  const toggleAssets = () => {
    setAssetsOpen((prev) => {
      const next = !prev;
      try { window.localStorage?.setItem(ASSETS_OPEN_KEY, next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  };
  const { loading, error, notFound, account, network } = useAccountOverview(publicKey, reloadToken);
  const summary = React.useMemo(() => computeWalletSummary(account), [account]);
  // Pool-Anteile stehen in einer eigenen, immer sichtbaren Karte (Entscheidung 13.11.): immer laden
  const poolValues = useWalletPoolValues(account, network, !muxedAddress);
  const poolAssets = React.useMemo(() => (summary?.assets || []).filter((a) => a.isPool), [summary]);
  // Favoriten je Konto und Netz (utils/wallet/favoriteAssets.js), bei Konto- oder Netzwechsel neu gelesen.
  const [favorites, setFavorites] = React.useState(() => new Set());
  React.useEffect(() => { setFavorites(readFavorites(network, publicKey)); }, [network, publicKey]);
  const onToggleFavorite = React.useCallback((asset) => {
    setFavorites(toggleFavorite(network, publicKey, asset.key));
  }, [network, publicKey]);
  const [assetQuery, setAssetQuery] = React.useState('');
  // Filter auch nach Home-Domain des Issuers (Entscheidung Michael 29.11.: bei jedem Text ausser CODE:ISSUER)
  const tokenIssuers = React.useMemo(() => (summary?.assets || []).filter((a) => !a.isPool).map((a) => a.issuer), [summary]);
  const homeDomains = useIssuerHomeDomains(tokenIssuers, network, queryUsesHomeDomain(assetQuery));
  const xlmRowName = React.useMemo(() => (
    hasNativeLookalike((summary?.assets || []).filter((a) => !a.isPool).map((a) => ({ code: a.code, issuer: a.issuer })))
      ? nativeXlmText(t)
      : 'XLM'
  ), [summary, t]);
  const filterAssets = React.useMemo(() => (summary?.assets || []).map((asset) => ({
    ...asset,
    homeDomain: asset.isPool ? '' : (homeDomains.domains[asset.issuer] || ''),
    pairCodes: asset.isPool && poolValues[asset.issuer]?.status === 'loaded'
      ? [getAssetCode(poolValues[asset.issuer].pool.assetA), getAssetCode(poolValues[asset.issuer].pool.assetB)]
      : [],
  })), [summary, poolValues, homeDomains]);
  const shownAssets = React.useMemo(() => filterAssets.filter((asset) => matchesAssetQuery(asset, assetQuery)), [filterAssets, assetQuery]);
  const favoriteAssets = React.useMemo(() => filterAssets.filter((asset) => favorites.has(asset.key)), [filterAssets, favorites]);
  // Tauschwert nur fuer sichtbare Token-Zeilen (aufgeklappt: gefilterte Liste, eingeklappt: Favoriten).
  const swapValues = useTokenSwapValues(network, assetsOpen ? shownAssets : favoriteAssets);
  const anyByDomain = shownAssets.some((asset) => matchesOnlyByHomeDomain(asset, assetQuery));
  const showXlmRow = matchesAssetQuery({ code: 'XLM', issuer: '', isNative: true }, assetQuery);

  // Zahlen nach App-Sprache, exakt ohne Gleitkomma (Tausendertrenner, 26.11.)
  const locale = numberLocale(i18n);
  const fmt = React.useCallback((value, { min = 0, max = 7 } = {}) => {
    const fixed = decimalsMode && decimalsMode !== 'auto' ? Number(decimalsMode) : null;
    const opts = fixed == null
      ? { minFractionDigits: min, maxFractionDigits: max }
      : { minFractionDigits: fixed, maxFractionDigits: fixed };
    return formatAmount(value, locale, { ...opts, fallback: String(value ?? '') });
  }, [decimalsMode, locale]);

  const fiat = React.useCallback((xlmAmount) => {
    if (!price || price.value == null || xlmAmount == null) return null;
    try {
      const f = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return `${price.symbol}${f.format(xlmAmount * price.value)}`;
    } catch {
      return null;
    }
  }, [locale, price]);

  // Name einer Zeile fuer den Favoriten-Knopf: Token mit gekuerztem Issuer (gleiche Codes unterscheidbar), Pool mit
  // Paar oder gekuerzter ID.
  const assetRowName = (asset) => (asset.isPool
    ? (poolValues[asset.issuer]?.status === 'loaded'
      ? poolPairNames(poolValues[asset.issuer].pool.assetA, poolValues[asset.issuer].pool.assetB, t)
      : shortenAddress(asset.issuer, 6, 6))
    : `${asset.code} (${shortenAddress(asset.issuer, ADDRESS_COMPARE_CHARS, ADDRESS_COMPARE_CHARS)})`);

  // Klick auf eine Zeile oeffnet die Details (Maus); Knoepfe in der Zeile (Stern, Details) behalten ihre Wirkung.
  // Tastatur und Screenreader nutzen den Details-Knopf (keine verschachtelten Bedienelemente).
  const rowCls = (clickable) => `flex items-center gap-3 px-5 py-3${clickable ? ' cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40' : ''}`;
  const rowClick = (open) => (e) => {
    if (!onOpenRoute || e.target.closest('button, a, input, select, textarea')) return;
    open();
  };

  // XLM-Zeile, auch bei eingeklappter Karte sichtbar (Michael 18.12.2026).
  const renderXlmRow = () => (
    <li key="native" className={rowCls(!!onOpenRoute)} onClick={rowClick(() => onOpenRoute?.(XLM_DETAIL_SUBPATH))} data-testid="wallet-home-xlm-row">
      <AssetAvatar label="XLM" native />
      <div className="min-w-0 flex-1">
        {/* XLM (nativ), sobald in der Liste ein Token mit einem Code wie XLM steht (Entscheidung 05.12., Review NL-6) */}
        <div className="text-sm font-semibold text-gray-900 dark:text-white" data-testid="wallet-home-xlm-name">{xlmRowName}</div>
        <div className="text-xs text-gray-500 dark:text-gray-400">Stellar Lumens</div>
      </div>
      <div className="text-right">
        <div className="text-sm font-semibold tabular-nums text-gray-900 dark:text-white">{fmt(summary.xlmText ?? summary.xlm, { min: 2, max: 7 })}</div>
        {fiat(summary.xlm) && (
          <div className="text-xs tabular-nums text-gray-500 dark:text-gray-400">≈ {fiat(summary.xlm)}</div>
        )}
      </div>
      {onOpenRoute && (
        // XLM-Detailseite mit Kursverlauf in der Waehrung der Kopfzeile (04.12.)
        <button
          type="button"
          onClick={() => onOpenRoute(XLM_DETAIL_SUBPATH)}
          data-testid="wallet-home-xlm-details"
          aria-label={t('wallet:home.xlmDetailsAria', 'Details zu XLM (Stellar Lumens)')}
          className="shrink-0 rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
        >
          {t('wallet:home.assetDetails', 'Details')}
        </button>
      )}
    </li>
  );

  // Eine Zeile der Assets-Karte (volle Liste und Favoriten bei eingeklappter Karte).
  const renderAssetRow = (asset, query) => (
    <li
      key={asset.key}
      className={rowCls(!!onOpenRoute)}
      onClick={rowClick(() => onOpenRoute?.(asset.isPool ? liquidityPoolDetailSubpath(asset.issuer) : assetDetailSubpath(asset.code, asset.issuer)))}
      data-testid="wallet-home-asset-row"
    >
      <AssetAvatar label={asset.isPool ? 'LP' : asset.code} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-gray-900 dark:text-white">
          <span className="truncate">
            {asset.isPool
              ? (poolValues[asset.issuer]?.status === 'loaded'
                ? t('wallet:home.poolPair', {
                  pair: poolPairNames(poolValues[asset.issuer].pool.assetA, poolValues[asset.issuer].pool.assetB, t),
                  defaultValue: 'Pool {{pair}}',
                })
                : t('wallet:home.poolShares', 'Liquiditätspool-Anteile'))
              : asset.code}
          </span>
          {(asset.isPool
            ? poolValues[asset.issuer]?.status === 'loaded' && [poolValues[asset.issuer].pool.assetA, poolValues[asset.issuer].pool.assetB]
              .some((a) => looksLikeNativeCode({ code: getAssetCode(a), isNative: a.isNative() }))
            : looksLikeNativeCode({ code: asset.code, isNative: false })) && (
            <FakeNativeBadge />
          )}
        </div>
        <div className="truncate font-mono text-xs text-gray-500 dark:text-gray-400" title={asset.issuer}>
          {asset.isPool
            ? `${t('wallet:home.pool', 'Pool')} ${shortenAddress(asset.issuer, 6, 6)}`
            : `${t('wallet:home.issuer', 'Herausgeber')} ${shortenAddress(asset.issuer)}`}
        </div>
        {!asset.isPool && swapValues[swapValueKey(network, asset)] && (
          <SwapValueLine value={swapValues[swapValueKey(network, asset)]} fmt={fmt} fiat={fiat} />
        )}
        {matchesOnlyByHomeDomain(asset, query) && (
          <div className="truncate font-mono text-xs text-gray-600 dark:text-gray-300" data-testid="wallet-home-asset-domain">
            {t('common:homeDomainFilter.rowLabel', 'Home-Domain laut Issuer-Konto')}: {asset.homeDomain}
          </div>
        )}
        {asset.isPool && poolValues[asset.issuer] && (
          <div className="text-xs tabular-nums text-gray-600 dark:text-gray-300" data-testid="wallet-home-pool-value">
            {poolValues[asset.issuer].status === 'loaded'
              ? poolValueText(t, fmt, poolValues[asset.issuer])
              : poolValues[asset.issuer].status === 'loading'
                ? t('wallet:home.poolValueLoading', 'Gegenwert wird geladen …')
                : t('wallet:home.poolValueUnavailable', 'Gegenwert nicht verfügbar')}
          </div>
        )}
      </div>
      <div className="text-right text-sm font-semibold tabular-nums text-gray-900 dark:text-white">
        {fmt(asset.balanceText ?? asset.balance, { min: 0, max: 7 })}
        {asset.isPool && (
          <div className="text-xs font-medium text-gray-500 dark:text-gray-400">{t('wallet:home.poolSharesUnit', 'Shares')}</div>
        )}
      </div>
      <FavoriteToggle asset={asset} active={favorites.has(asset.key)} name={assetRowName(asset)} onToggle={onToggleFavorite} />
    {asset.isPool && onOpenRoute && (
        <button
          type="button"
          onClick={() => onOpenRoute(liquidityPoolDetailSubpath(asset.issuer))}
          // Eigener Name je Pool wie bei Token und XLM, sonst hoeren Screenreader mehrmals nur Details (Review
          // XD-49). Paar mit eindeutigen Namen wie sichtbar (Review NL-9), sonst die gekuerzte Pool-ID.
          aria-label={t('wallet:home.poolDetailsAria', {
            pool: poolValues[asset.issuer]?.status === 'loaded'
              ? poolPairNames(poolValues[asset.issuer].pool.assetA, poolValues[asset.issuer].pool.assetB, t)
              : shortenAddress(asset.issuer, 6, 6),
            defaultValue: 'Details zu Pool {{pool}}',
          })}
          data-testid="wallet-home-pool-details"
          className="shrink-0 rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
        >
          {t('wallet:home.assetDetails', 'Details')}
        </button>
      )}
      {!asset.isPool && onOpenRoute && (
        <button
          type="button"
          onClick={() => onOpenRoute(assetDetailSubpath(asset.code, asset.issuer))}
          data-testid="wallet-home-asset-details"
          // Token mit einem Code wie XLM: Issuer im Namen (Begriff wie ueberall in der UI, XD-16), damit er nicht wie das native XLM heisst (Review XD-7)
          aria-label={looksLikeNativeCode({ code: asset.code, isNative: false })
            ? t('wallet:home.assetDetailsAriaToken', { code: asset.code, issuer: shortenAddress(asset.issuer, ADDRESS_COMPARE_CHARS, ADDRESS_COMPARE_CHARS), defaultValue: 'Details zu {{code}} (Token, Issuer {{issuer}})' })
            : t('wallet:home.assetDetailsAria', { code: asset.code, defaultValue: 'Details zu {{code}}' })}
          className="shrink-0 rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
        >
          {t('wallet:home.assetDetails', 'Details')}
        </button>
      )}
    </li>
  );

  // Details fuehren immer zur Muxed-ID dieser Adresse, auch wenn zuletzt ein Memo gewaehlt war.
  const openGroupfund = () => {
    saveGroupfundPrefs(network, publicKey, { ...loadGroupfundPrefs(network, publicKey), mode: 'muxed' });
    onAction?.('groupfund');
  };

  const netName = network === 'TESTNET' ? t('network:testnet', 'Testnet') : t('network:mainnet', 'Mainnet');

  // Leerzustand: noch kein Konto geladen
  if (!publicKey) {
    return (
      <div className="mx-auto max-w-4xl px-4 pb-10 text-left">
        <section className={`${cardCls} p-6 sm:p-8`} data-testid="wallet-home-empty">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400">
            <NavIcon name="wallet" className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-xl font-semibold text-gray-900 dark:text-white">
            {t('wallet:home.empty.title', 'Noch kein Konto geladen')}
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-gray-600 dark:text-gray-300">
            {t('wallet:home.empty.text', 'Gib oben deinen Public Key oder eine Föderationsadresse ein. Zum Ansehen reicht der Public Key, für Transaktionen brauchst du später deinen Secret Key.')}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <ActionButton icon="plusCircle" label={t('menu:createAccount', 'Neues Konto erstellen')} onClick={() => onAction?.('createAccount')} />
          </div>
        </section>
        {onOpenRoute && <DiscoverTeaser onOpenRoute={onOpenRoute} />}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 pb-10 text-left" data-testid="wallet-home">
      {/* Guthaben + Aktionen */}
      <section className={`${cardCls} p-5 sm:p-6`}>
        <div className="flex items-start justify-between gap-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
            {muxedAddress ? t('groupfund:summary.titleMuxed') : t('wallet:home.balance', 'Guthaben')}
          </div>
          <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onAction?.('balance')}
            className="rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
          >
            {t('wallet:home.actions.details', 'Kontodetails')}
          </button>
          <button
            type="button"
            onClick={() => {
              setReloadToken((v) => v + 1);
              setScanRefreshToken((v) => v + 1);
            }}
            disabled={loading}
            aria-label={t('wallet:home.refresh', 'Aktualisieren')}
            title={t('wallet:home.refresh', 'Aktualisieren')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border-0 bg-transparent p-0 text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-gray-700 dark:hover:text-gray-200"
          >
            <NavIcon name="refresh" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          </div>
        </div>

        {notFound ? (
          <div className="mt-3" data-testid="wallet-home-notfound">
            <div className="text-lg font-semibold text-gray-900 dark:text-white">
              {t('wallet:home.notFound.title', 'Konto noch nicht aktiviert')}
            </div>
            <p className="mt-1 max-w-xl text-sm text-gray-600 dark:text-gray-300">
              {t('wallet:home.notFound.text', {
                net: netName,
                defaultValue: 'Dieses Konto existiert im {{net}} noch nicht. Es wird aktiv, sobald es eine erste Einzahlung in XLM erhält.',
              })}
            </p>
          </div>
        ) : error && !summary ? (
          <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">
            {t('wallet:home.loadError', 'Kontodaten konnten nicht geladen werden.')}
          </p>
        ) : !summary ? (
          <div className="mt-3 space-y-2" aria-busy="true">
            <div className="h-9 w-56 animate-pulse rounded-lg bg-gray-200 dark:bg-gray-700" />
            <div className="h-4 w-32 animate-pulse rounded-sm bg-gray-200 dark:bg-gray-700" />
          </div>
        ) : muxedAddress ? (
          <IdentityRoundCard
            key={`${network}:${publicKey}`}
            publicKey={publicKey}
            muxedAddress={muxedAddress}
            network={network}
            locale={locale}
            summary={summary}
            fmt={fmt}
            fiat={fiat}
            refreshToken={scanRefreshToken}
            onOpenDetails={openGroupfund}
          />
        ) : (
          <>
            <div className="mt-2 flex flex-wrap items-baseline gap-x-2">
              <span className="text-3xl font-semibold tabular-nums tracking-tight text-gray-900 sm:text-4xl dark:text-white" data-testid="wallet-home-xlm">
                {fmt(summary.xlmText ?? summary.xlm, { min: 2, max: 7 })}
              </span>
              <span className="text-lg font-medium text-gray-500 dark:text-gray-400">XLM</span>
            </div>
            <div className="mt-1 min-h-5 text-sm tabular-nums text-gray-500 dark:text-gray-400">
              {fiat(summary.xlm) ? `≈ ${fiat(summary.xlm)}` : ''}
            </div>
            <dl className="mt-4 grid max-w-md grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:home.available', 'Verfügbar')}</dt>
                <dd className="mt-0.5 font-medium tabular-nums text-gray-900 dark:text-gray-100">
                  {fmt(summary.available, { min: 2, max: 7 })} XLM
                </dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500 dark:text-gray-400" title={t('wallet:home.reservedHint', 'Mindestreserve des Netzwerks (pro Trustline, Angebot oder Signer) plus XLM in offenen Verkaufsangeboten. Dieser Betrag kann nicht gesendet werden.')}>
                  {t('wallet:home.reserved', 'Reserviert')}
                  <span aria-hidden="true" className="ml-1 cursor-help text-gray-400">ⓘ</span>
                </dt>
                <dd className="mt-0.5 font-medium tabular-nums text-gray-900 dark:text-gray-100">
                  {fmt(summary.minReserve + summary.sellingLiabilities, { min: 1, max: 7 })} XLM
                </dd>
              </div>
            </dl>
          </>
        )}

        {muxedAddress && (
          <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {t('wallet:home.muxedNote')}
          </p>
        )}

        <div className="mt-5 grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
          <ActionButton primary icon="send" label={muxedAddress ? t('wallet:home.actions.sendFromBase') : t('wallet:home.actions.send', 'Senden')} onClick={() => onAction?.('sendPayment')} />
          <ActionButton icon="receive" label={muxedAddress ? t('wallet:home.actions.receiveOnMuxed') : t('wallet:home.actions.receive', 'Empfangen')} onClick={() => onAction?.('receive')} />
          <ActionButton icon="swap" label={muxedAddress ? t('wallet:home.actions.swapFromBase') : t('wallet:home.actions.swap', 'Tauschen')} onClick={() => onAction?.('tradingAssets')} />
        </div>
        {muxedAddress && (
          <p className="mt-2 text-xs text-gray-600 dark:text-gray-300" data-testid="identity-actions-hint">{t('wallet:home.actions.identityHint')}</p>
        )}
      </section>

      {/* Liquidity Pools: eigene Karte, immer sichtbar */}
      {summary && !muxedAddress && poolAssets.length > 0 && (
        <section className={`${cardCls} mt-4 overflow-hidden`} data-testid="wallet-home-pools">
          <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-3 dark:border-gray-700">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
              {poolAssets.length > 1 ? (
                <button
                  type="button"
                  onClick={togglePools}
                  aria-expanded={poolsOpen}
                  aria-controls="wallet-home-pool-list"
                  data-testid="wallet-home-pools-toggle"
                  className="inline-flex items-center gap-2 rounded-md border-0 bg-transparent p-0 text-sm font-semibold text-gray-900 hover:text-blue-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-white dark:hover:text-blue-300"
                >
                  <span aria-hidden="true" className={`inline-block transition-transform ${poolsOpen ? 'rotate-90' : ''}`}>▸</span>
                  {t('wallet:home.poolsTitle', 'Liquidity Pools')}
                  <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">{poolAssets.length}</span>
                </button>
              ) : (
                <>
                  {t('wallet:home.poolsTitle', 'Liquidity Pools')}
                  <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">{poolAssets.length}</span>
                </>
              )}
            </h2>
            <button
              type="button"
              onClick={() => onAction?.('liquidityPools')}
              className="rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
            >
              {t('wallet:home.poolsManage', 'Liquidity Pools öffnen')}
            </button>
          </div>
          {poolAssets.length > 1 && !poolsOpen && (
            <p className="px-5 py-3 text-xs text-gray-600 dark:text-gray-300" data-testid="wallet-home-pools-collapsed">
              {t('wallet:home.poolsCollapsed', { count: poolAssets.length, defaultValue: '{{count}} Pools. Zum Anzeigen aufklappen.' })}
            </p>
          )}
          {(poolAssets.length === 1 || poolsOpen) && (
          <ul id="wallet-home-pool-list" className="divide-y divide-gray-100 dark:divide-gray-700/70">
            {poolAssets.map((asset) => {
              const v = poolValues[asset.issuer];
              const loaded = v?.status === 'loaded';
              const sides = loaded ? [v.pool.assetA, v.pool.assetB] : [];
              const fake = sides.some((a) => looksLikeNativeCode({ code: getAssetCode(a), isNative: a.isNative() }));
              return (
                <li key={asset.key} className="flex items-center gap-3 px-5 py-3" data-testid="wallet-home-pool-card-row">
                  <AssetAvatar label="LP" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-gray-900 dark:text-white">
                      <span>
                        {loaded
                          // Namen wie in der Pool-Ansicht: XLM (nativ) neben einem Lookalike, Token mit Herausgeber (Review NL-6)
                          ? t('wallet:home.poolPair', { pair: poolPairNames(sides[0], sides[1], t), defaultValue: 'Pool {{pair}}' })
                          : t('wallet:home.poolShares', 'Liquiditätspool-Anteile')}
                      </span>
                      {fake && <FakeNativeBadge />}
                    </div>
                    <div className="text-xs tabular-nums text-gray-600 dark:text-gray-300">
                      {loaded
                        ? poolValueText(t, fmt, v)
                        : v?.status === 'error'
                          ? t('wallet:home.poolValueUnavailable', 'Gegenwert nicht verfügbar')
                          : t('wallet:home.poolValueLoading', 'Gegenwert wird geladen …')}
                    </div>
                  </div>
                  <div className="text-right text-sm font-semibold tabular-nums text-gray-900 dark:text-white">
                    {fmt(asset.balanceText ?? asset.balance, { min: 0, max: 7 })}
                    <div className="text-xs font-medium text-gray-500 dark:text-gray-400">{t('wallet:home.poolSharesUnit', 'Shares')}</div>
                  </div>
                  {onOpenRoute && (
                    <button
                      type="button"
                      onClick={() => onOpenRoute(liquidityPoolDetailSubpath(asset.issuer))}
                      className="shrink-0 rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
                    >
                      {t('wallet:home.assetDetails', 'Details')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          )}
        </section>
      )}

      {/* Assets */}
      {summary && (
        <section className={`${cardCls} mt-4 overflow-hidden`} data-testid="wallet-home-assets">
          <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-3 dark:border-gray-700">
            <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
              <button
                type="button"
                onClick={toggleAssets}
                aria-expanded={assetsOpen}
                aria-controls="wallet-home-asset-list"
                className="inline-flex items-center gap-2 rounded-md border-0 bg-transparent p-0 text-sm font-semibold text-gray-900 hover:text-blue-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-white dark:hover:text-blue-300"
              >
                <span aria-hidden="true" className={`inline-block transition-transform ${assetsOpen ? 'rotate-90' : ''}`}>▸</span>
                {muxedAddress ? t('wallet:home.assetsBase') : t('wallet:home.assets', 'Assets')}
                <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">
                  {summary.assets.length + 1}
                </span>
              </button>
            </h2>
            <button
              type="button"
              onClick={() => onAction?.('listAll')}
              className="rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200"
            >
              {t('wallet:home.manageTrustlines', 'Trustlines verwalten')}
            </button>
          </div>
          {!assetsOpen && (
            // XLM und Favoriten bleiben bei eingeklappter Karte sichtbar (Michael 18.12.2026).
            <ul className="divide-y divide-gray-100 border-b border-gray-100 dark:divide-gray-700/70 dark:border-gray-700/70" data-testid="wallet-home-favorites" aria-label={t('wallet:home.favorite.listLabel')}>
              {renderXlmRow()}
              {favoriteAssets.map((asset) => renderAssetRow(asset, ''))}
            </ul>
          )}
          {!assetsOpen && summary.assets.length - favoriteAssets.length > 0 && (
            <p className="px-5 py-3 text-xs text-gray-600 dark:text-gray-300" data-testid="wallet-home-assets-collapsed">
              {t('wallet:home.favorite.collapsedRest', { count: summary.assets.length - favoriteAssets.length })}
            </p>
          )}
          {!assetsOpen && favoriteAssets.length > 0 && (
            <p className="border-t border-gray-100 bg-gray-50 px-5 py-2.5 text-xs text-gray-500 dark:border-gray-700/70 dark:bg-gray-900/40 dark:text-gray-400">
              {t('wallet:home.tokenNoteSwap')}
            </p>
          )}
          {assetsOpen && (
          <>
          <div className="border-b border-gray-100 px-5 py-2 dark:border-gray-700/70">
            <div className="relative">
              <input
                type="text"
                value={assetQuery}
                onChange={(e) => setAssetQuery(e.target.value)}
                placeholder={t('wallet:home.assetSearch.placeholder', 'Assets filtern: Code, Issuer, Home-Domain oder CODE:ISSUER')}
                aria-label={t('wallet:home.assetSearch.label', 'Assets filtern')}
                data-testid="wallet-home-asset-search"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-1.5 pr-9 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
              />
              {assetQuery && <ClearInputButton onClick={() => setAssetQuery('')} />}
            </div>
            {assetQuery.trim() && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400" data-testid="wallet-home-asset-search-count">
                {t('wallet:home.assetSearch.count', { shown: shownAssets.length + (showXlmRow ? 1 : 0), total: summary.assets.length + 1, defaultValue: '{{shown}} von {{total}} Assets' })}
              </p>
            )}
            {queryUsesHomeDomain(assetQuery) && (
              <HomeDomainFilterNote status={homeDomains} anyByDomain={anyByDomain} testIdPrefix="wallet-home-domain" />
            )}
          </div>
          <ul id="wallet-home-asset-list" className="divide-y divide-gray-100 dark:divide-gray-700/70">
            {showXlmRow && renderXlmRow()}
            {shownAssets.map((asset) => renderAssetRow(asset, assetQuery))}
          </ul>
          {assetQuery.trim() && shownAssets.length === 0 && !showXlmRow && (
            <p className="px-5 py-3 text-xs text-gray-500 dark:text-gray-400" data-testid="wallet-home-asset-search-empty">
              {t('wallet:home.assetSearch.empty', 'Kein Asset passt zum Filter.')}
            </p>
          )}
          {summary.assets.length === 0 && (
            <p className="border-t border-gray-100 px-5 py-3 text-xs text-gray-500 dark:border-gray-700/70 dark:text-gray-400">
              {t('wallet:home.noTrustlines', 'Noch keine Trustlines. Um andere Token zu halten, brauchst du zuerst eine Trustline dafür.')}
            </p>
          )}
          <p className="border-t border-gray-100 bg-gray-50 px-5 py-2.5 text-xs text-gray-500 dark:border-gray-700/70 dark:bg-gray-900/40 dark:text-gray-400">
            {t('wallet:home.tokenNoteSwap')}
          </p>
          </>
          )}
        </section>
      )}

      {/* Claimable Balances */}
      {summary && (
        <ClaimableBalancesPanel
          publicKey={publicKey}
          account={account}
          network={network}
          available={summary.available}
          fmt={fmt}
          locale={locale}
          reloadToken={reloadToken}
          onClaimed={() => setReloadToken((v) => v + 1)}
        />
      )}

      {/* Letzte Aktivitaet */}
      {summary && (
        <RecentActivity
          publicKey={publicKey}
          muxedAddress={muxedAddress}
          network={network}
          reloadToken={reloadToken}
          locale={locale}
          fmt={fmt}
          onShowAll={() => onAction?.('balance')}
        />
      )}
    </div>
  );
}
