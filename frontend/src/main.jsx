// import trustlineLogo from './assets/Trustline-Logo.jpg';
import './i18n'; // Initialisiert die Sprachunterstützung
import { useTranslation } from 'react-i18next';
import DialogShell from './components/ui/DialogShell.jsx';
import { btnClass } from './components/ui/buttonStyles.js';
import JobDetailDialog from './components/multisig/JobDetailDialog.jsx';
import { readStoredNetworkId } from './config/networks.js';
import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { Link } from 'react-router-dom';
import { BACKEND_URL } from './config';
import { getHorizonServerForNetwork, loadTrustlines, handleSourceSubmit as submitSourceInput, resolveOrValidateAccount, extractMuxedIdFromAddress } from './utils/stellar/stellarUtils.js';
import { loadRecentWalletsFromStorage, normalizeStoredWallet, walletLookupKey, isTestnetOnlyRecent, needsTestnetCheck } from './utils/recentWallets.js';
import { runLimited } from './utils/limitConcurrency.js';
import TestnetOnlyHint from './components/TestnetOnlyHint.jsx';
import { useTrustedWallets } from './utils/useTrustedWallets.js';
import { createWalletInfoMap, findWalletInfo } from './utils/walletInfo.js';
import AddressDropdown from './components/AddressDropdown.jsx';
import ClearInputButton from './components/ClearInputButton.jsx';
import { testnetLabelFor } from './utils/stellar/accountUtils.js';
import { requiresGAccount, isIdentityMode } from './utils/accountMode.js';
import { setIdentityWriteState } from './utils/identityWriteGuard.js';
import { requestNavigation } from './utils/navigationGuard.js';
import {
  INPUT_HISTORY_CHANGED_EVENT,
  RECENT_WALLETS_KEY,
  clearHistoryKey,
  removeRecentWallet,
  writeHistoryArray,
} from './utils/inputHistory.js';
import { buildPath } from './utils/basePath.js';

function migrateLegacyStorageKeys() {
  if (typeof window === 'undefined') return;
  try {
    const ls = window.localStorage;
    const ss = window.sessionStorage;

    if (ls.getItem('STM_NETWORK') && !ls.getItem('SKM_NETWORK')) {
      ls.setItem('SKM_NETWORK', ls.getItem('STM_NETWORK'));
    }
    // STM_HORIZON_URL wird bewusst nicht mehr nach SKM_HORIZON_URL migriert
    // (eigene Horizon-URL nur noch im Dev-Modus, CSP Backlog P1.2), nur entfernt.
    if (ls.getItem('STM_NET_INIT') && !ls.getItem('SKM_NET_INIT')) {
      ls.setItem('SKM_NET_INIT', ls.getItem('STM_NET_INIT'));
    }

    if (ss.getItem('STM_PREV_PATH') && !ss.getItem('SKM_PREV_PATH')) {
      ss.setItem('SKM_PREV_PATH', ss.getItem('STM_PREV_PATH'));
    }

    ls.removeItem('STM_NETWORK');
    ls.removeItem('STM_HORIZON_URL');
    ls.removeItem('STM_NET_INIT');
    ss.removeItem('STM_PREV_PATH');
  } catch {
    /* noop */
  }
}

import App from './App.jsx';
import { confirmAutoClear } from './utils/confirmAutoClear.js';
import AccountGate from './components/AccountGate.jsx';
import { ACCOUNT_FREE_PAGES, MAIN_MENU_NAV } from './config/mainNavigation.js';
import { HOME_ON_ACCOUNT_CHANGE, MANAGED_MENU_SELECTIONS, pathForMenuState, readMenuStateFromUrl } from './utils/mainMenuRoutes.js';
import { installCrossTabNetworkSync, networkFromEvent, setGlobalNetwork } from './utils/globalNetwork.js';
import { emitAccountSelected } from './utils/accountBus.js';

import { clearMultisigJobTokens } from './components/multisig/multisigNavigation.js';
import { SESSION_LOCKED_EVENT } from './utils/sessionSecrets.js';
import IdentityHeaderRows from './components/groupfund/IdentityHeaderRows.jsx';
import MultisigHeaderBadge from './components/MultisigHeaderBadge.jsx';
import { consumePendingMainView, consumePendingTradingAsset, consumePendingTrustlineAsset, navigateToPath, setPendingTradingAsset, publishActiveAccount, publishActiveMainView, setMainMounted } from './utils/appNavigation.js';
import ListTrustlines from './components/ListTrustlines';
import { pendingSelectionStep, resolvePendingSelection, selectionOwner } from './utils/pendingTrustlineSelection.js';
import ResultDisplay from './components/ResultDisplay';
import CompareTrustlines from './components/CompareTrustlines';
import './index.css'; // Enthält @tailwind + dein echtes Styling
import { isForeignScriptError } from './utils/opaqueScriptError.js';
import { BALANCE_REFRESH_EVENT } from './utils/balanceRefresh.js';
import {
  toggleAllTrustlines,
  toggleTrustlineSelection
} from './utils/stellar/trustlineUtils';
import { 
  handleSort
} from './utils/uiHelpers.js';
import XlmByMemoPanel from './components/XlmByMemoPanel';
import { formatAmount, numberLocale } from './utils/amountFormat.js';
const XlmByMemoPage      = lazy(() => import('./pages/XlmByMemoPage'));
const GroupfundPage      = lazy(() => import('./pages/GroupfundPage.jsx'));
const InvestedTokensPage = lazy(() => import('./pages/InvestedTokensPage'));
const SettingsPage       = lazy(() => import('./pages/SettingsPage.jsx'));
const MultisigCreatePage = lazy(() => import('./pages/MultisigCreatePage.jsx'));
// Menues, die ein existierendes (geladenes) Konto voraussetzen.
// Kontodaten fuer das Multisig-Abzeichen im Kopf, gebunden an Konto und Netz der Abfrage.
function headerMetaOf(publicKey, network, summary) {
  if (!summary || !publicKey) return null;
  return { publicKey, network, signers: summary.signers, thresholds: summary.thresholds };
}

const ACCOUNT_REQUIRED_MENUS = new Set(['listAll', 'compare', 'xlmByMemo', 'groupfund', 'payments', 'balance', 'sendPayment', 'muxed', 'multisigEdit']);
const MultisigEditPage   = lazy(() => import('./pages/MultisigEditPage.jsx'));
const BalancePage        = lazy(() => import('./pages/BalancePage.jsx'));
const WalletHome         = lazy(() => import('./pages/WalletHome.jsx'));
const ReceivePage        = lazy(() => import('./pages/ReceivePage.jsx'));
const SendPaymentPage    = lazy(() => import('./pages/SendPaymentPage.jsx'));
const BatchPaymentPage   = lazy(() => import('./pages/BatchPaymentPage.jsx'));
const FeedbackPage       = lazy(() => import('./pages/FeedbackPage.jsx'));
const MuxedAccountsPage  = lazy(() => import('./pages/MuxedAccountsPage.jsx'));
const MultisigJobList    = lazy(() => import('./pages/MultisigJobList.jsx'));
const TradingAssetsPage  = lazy(() => import('./pages/TradingAssetsPage.jsx'));
const LiquidityPoolsPage = lazy(() => import('./pages/LiquidityPoolsPage.jsx'));
const LiquidityPoolDetailPage = lazy(() => import('./pages/LiquidityPoolDetailPage.jsx'));
const AssetDetailPage = lazy(() => import('./pages/AssetDetailPage.jsx'));


migrateLegacyStorageKeys();
confirmAutoClear();
// Netzwechsel aus anderen Tabs wie einen Wechsel in diesem Tab behandeln
installCrossTabNetworkSync();

if (typeof window !== 'undefined') {
  window.stmSelectAccount = (address, opts) => emitAccountSelected(address, { forceReload: !!(opts && opts.force) });
}

// Ensure default network is PUBLIC on first load only; avoid re-emitting during remounts in dev
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    const alreadyInit = window.localStorage.getItem('SKM_NET_INIT') === '1';
    if (!alreadyInit) {
      window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.localStorage.setItem('SKM_NET_INIT', '1');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    }
  }
} catch { /* noop */ }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

const isDev = import.meta.env.MODE !== 'production';

function Main() {
	//console.log('main.jsx In function Main');
  const { t, i18n } = useTranslation(['common', 'quiz', 'learn', 'glossary', 'legal']);
  const { wallets } = useTrustedWallets();
  // Innerhalb der Main-Funktion (nach useState-Aufrufen):
  const [trustlines, setTrustlines] = useState([]);
  const [trustlinesOwner, setTrustlinesOwner] = useState('');
  const [selectedTrustlines, setSelectedTrustlines] = useState([]);
  const [filters, setFilters] = useState({ assetCode: '', assetIssuer: '', createdAt: '', zeroOnly: false });
  const [sortColumn, setSortColumn] = useState('assetCode');
  const [sortDirection, setSortDirection] = useState('asc');
  const [currentPage, setCurrentPage] = useState(0);
  const ITEMS_PER_PAGE = 333;const [menuSelection, setMenuSelectionState] = useState(() => readMenuStateFromUrl().menuSelection);
  // Jeder Wechsel der Ansicht laeuft hierueber: Hat die aktuelle Seite einen
  // Navigationswaechter angemeldet (z. B. Neues Konto erstellen mit ungesichertem Secret
  // Key), erst nach Rueckfrage. Bei Abbrechen bleibt die Ansicht samt State.
  const menuSelectionRef = useRef(menuSelection);
  menuSelectionRef.current = menuSelection;
  // before: Vormerkungen fuer die Zielansicht (Vorbelegung, Asset, Kontowechsel). Laeuft erst mit
  // dem Wechsel, bei Bleiben nie (Review C5-3); ohne Wechsel (gleiche Ansicht) sofort.
  const setMenuSelection = useCallback((next, { before } = {}) => {
    const prev = menuSelectionRef.current;
    const value = typeof next === 'function' ? next(prev) : next;
    const runBefore = () => { try { before?.(); } catch { /* noop */ } };
    if (value === prev) { runBefore(); return; }
    // Mit Waechter erst nach Trotzdem verlassen im Dialog der App (spaeter oder gar nicht)
    requestNavigation(() => {
      runBefore();
      menuSelectionRef.current = value;
      setMenuSelectionState(value);
    });
  }, []);
  const autoRestoredRef = useRef(false);
  // Shared "latest wins" token for the wallet-identity operations below
  // (handleHeaderApply, revalidateActiveWallet, auto-restore),
  // since they all write overlapping state (sourcePublicKey, xlmBalance, notFound, error, ...).
  const walletOpRequestRef = useRef(0);

  const [sourcePublicKey, setSourcePublicKey] = useState('');
  const [sourceMuxedAddress, setSourceMuxedAddress] = useState('');
  const [destinationPublicKey, setDestinationPublicKey] = useState('');
  // Globaler Header: Wallet-Selector (Komfortvariante)
  const [recentWallets, setRecentWallets] = useState(() => loadRecentWalletsFromStorage());
  
  const [walletHeaderInput, setWalletHeaderInput] = useState('');
  const [results, setResults] = useState([]);
  // Fehler getrennt nach Herkunft, damit einer den anderen nicht ueberschreibt:
  // 'account' = Laden/Aufloesen des Kontos im Wallet-Kopf, 'script' = window.onerror,
  // 'page' = Fehler der Seiten. Seiten ohne Kontobezug zeigen keine Kontofehler.
  // setError(msg, origin): setzt die Meldung dieser Herkunft; setError('', origin) loescht nur
  // diese, setError('', 'all') alle.
  const [errors, setErrors] = useState({});
  const setError = useCallback((msg, origin = 'page') => {
    setErrors((prev) => {
      if (origin === 'all') return msg ? prev : {};
      if (!msg && !prev[origin]) return prev;
      const next = { ...prev };
      if (msg) next[origin] = msg; else delete next[origin];
      return next;
    });
  }, []);
  const [notFound, setNotFound] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [identityGuard, setIdentityGuard] = useState({ open: false, nextAction: '' });
  const identityGuardConfirmRef = useRef(null);
  // Job-Detail-Dialog (components/multisig/JobDetailDialog.jsx) schliessen. Die Liste laedt der Effekt unten neu,
  // auch wenn das Detail ueber Browser-Zurueck zugeht (Review DE-5).
  const closeActiveJob = () => {
    setActiveJobId(null); setActiveJobToken(null); setActiveJobListEntry(null);
  };
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [showSecretInfo, setShowSecretInfo] = useState(false);
  const [activeJobId, setActiveJobId] = useState(() => readMenuStateFromUrl().activeJobId);
  const [activeJobToken, setActiveJobToken] = useState(() => readMenuStateFromUrl().activeJobToken);
  // Stand des Jobs laut Liste (Status, Pruefflags, ledgerCheckedAt, createdAt, txHash), bevor die Detailansicht ihn
  // selbst geladen hat. Review SGE-1, SGE-3: ein Objekt mit der Job-ID; ein Wechsel auf eine andere ID (auch ueber
  // Browser-Zurueck oder -Vorwaerts) verwirft es, damit nie der Stand eines anderen Jobs angezeigt wird.
  const [activeJobListEntry, setActiveJobListEntry] = useState(null);
  // Erhoeht beim Schliessen eines Jobs, damit die Jobliste den neuen Status laedt.
  const [jobListRefresh, setJobListRefresh] = useState(0);
  // Job-Detail ging zu (Schliessen oder Browser-Zurueck): Job-Liste neu laden (Review DE-5).
  const prevActiveJobIdRef = useRef(activeJobId);
  useEffect(() => {
    if (prevActiveJobIdRef.current && !activeJobId) setJobListRefresh((n) => n + 1);
    prevActiveJobIdRef.current = activeJobId;
  }, [activeJobId]);
  // Dev/Testnet toggle state synced with localStorage
  // Gleich beim ersten Render aus dem gespeicherten Netz, nicht erst im Effekt: sonst
  // laden ListTrustlines und andere kurz aus dem Mainnet, obwohl Testnet gewaehlt ist.
  const [devTestnet, setDevTestnet] = useState(() => readStoredNetworkId() === 'TESTNET');
   // Send Payment initial values (e.g., for donation)
  const [sendInit, setSendInit] = useState(null);
  const [refreshToken, setRefreshToken] = useState(0);
   // Session secret key presence
   const [xlmBalance, setXlmBalance] = useState(null);
   const [xlmBalanceLoading, setXlmBalanceLoading] = useState(false);
   // Signer und Schwellen des geladenen Kontos fuer das Multisig-Abzeichen, gebunden an Konto und Netz.
   const [headerMeta, setHeaderMeta] = useState(null);

  const walletInfoMap = useMemo(() => createWalletInfoMap(wallets), [wallets]);
  const trimmedHeaderInput = (walletHeaderInput || '').trim();
  const headerLookupKey = useMemo(() => {
    // M-Adresse: Label des Basiskontos; sonst die Eingabe wie eingegeben.
    return trimmedHeaderInput ? walletLookupKey(trimmedHeaderInput) : sourcePublicKey;
  }, [trimmedHeaderInput, sourcePublicKey]);
  const headerWalletInfo = findWalletInfo(walletInfoMap, headerLookupKey) || findWalletInfo(walletInfoMap, sourcePublicKey);
  const accountMode = useMemo(
    () => (isIdentityMode(sourceMuxedAddress) ? 'identity' : 'account'),
    [sourceMuxedAddress]
  );
  const sourceMuxedId = useMemo(() => {
    if (!sourceMuxedAddress) return '';
    try {
      return extractMuxedIdFromAddress(sourceMuxedAddress);
    } catch {
      return '';
    }
  }, [sourceMuxedAddress]);
  const recentWalletOptions = useMemo(() => {
    return recentWallets
      .map((entry) => {
        const publicKey = entry?.publicKey || '';
        if (!publicKey) return null;
        const info = findWalletInfo(walletInfoMap, walletLookupKey(publicKey)) || {};
        return {
          value: publicKey,
          label: info.label || '',
          isTestnet: !!entry?.isTestnet,
        };
      })
      .filter(Boolean);
  }, [recentWallets, walletInfoMap]);
  const headerFederationDisplay = trimmedHeaderInput && trimmedHeaderInput.includes('*')
    ? trimmedHeaderInput
    : (headerWalletInfo?.federation || '');
  const headerLabel = headerWalletInfo?.label || '';
  const headerCompromised = !!headerWalletInfo?.compromised;
  const headerDeactivated = !!headerWalletInfo?.deactivated;
  useEffect(() => {
    // Do not force network again here; App.jsx listens and shows banner
    setDevTestnet(readStoredNetworkId() === 'TESTNET');
  }, []);

  // App-Shell: aktives Konto fuer den Signier-Status in der Titelleiste melden
  useEffect(() => {
    publishActiveAccount(sourcePublicKey);
    return () => publishActiveAccount('');
  }, [sourcePublicKey]);

  const handleSortClick = (column) => {
    handleSort(column, sortColumn, sortDirection, setSortColumn, setSortDirection);
  };
  const handleFilterUpdate = (key, value) => {
    handleFilterChange(key, value, filters, setFilters, setCurrentPage);
  };

  const handleToggleTrustline = (tl) => {
    if (parseFloat(tl.assetBalance) !== 0) return;
    setSelectedTrustlines(prev => {
      const next = toggleTrustlineSelection(tl, prev);
      try {
        const wasSelected = prev.some(s => s.assetCode === tl.assetCode && s.assetIssuer === tl.assetIssuer);
        if (isDev) console.debug('[Toggle One]', tl.assetCode, tl.assetIssuer, 'wasSelected?', wasSelected, '-> newLen', next.length);
      } catch { /* noop */ }
      return next;
    });
  };

  const [isProcessing, setIsProcessing] = useState(false);
  const [deleteProgress, setDeleteProgress] = useState(null);
  const [infoMessage, setInfoMessage] = useState('');

  // Auto-hide info messages
  useEffect(() => {
    if (!infoMessage) return;
    const id = setTimeout(() => setInfoMessage(''), 4000);
    return () => clearTimeout(id);
  }, [infoMessage]);

  // Clear info on new transaction start
  useEffect(() => {
    const handler = () => setInfoMessage('');
    window.addEventListener('stm-transaction-start', handler);
    return () => window.removeEventListener('stm-transaction-start', handler);
  }, []);

  // Clear info block whenever page changes or account switches
  useEffect(() => { setInfoMessage(''); }, [menuSelection]);
  useEffect(() => { setInfoMessage(''); }, [sourcePublicKey]);
  // #10: Job-Tokens gehoeren zum Arbeitskontext; beim Kontowechsel vergessen (erster Render zaehlt nicht).
  const tokenAccountRef = useRef(sourcePublicKey);
  useEffect(() => {
    if (tokenAccountRef.current === sourcePublicKey) return;
    tokenAccountRef.current = sourcePublicKey;
    clearMultisigJobTokens();
    // Review SGF-2: auch die aktive Kopie des Navigationstokens (Prop des Job-Details) gehoert zum Konto.
    setActiveJobToken(null);
  }, [sourcePublicKey]);
  // Review SGF-2: Sperren entzieht den Zugriff auch ueber das aktive Navigationstoken, nicht nur ueber die Map.
  useEffect(() => {
    const onLocked = () => setActiveJobToken(null);
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, []);
 
   // Kürzlich verwendete Wallets aus localStorage laden
  const persistRecent = useCallback((list) => {
    // F-4: ueber writeHistoryArray (kein Eintrag mit Secret Key), still wie bisher.
    writeHistoryArray(RECENT_WALLETS_KEY, list, { silent: true });
  }, []);

  useEffect(() => {
    const syncRecentWallets = (event) => {
      const keys = event?.detail?.keys;
      if (Array.isArray(keys) && !keys.includes(RECENT_WALLETS_KEY)) return;
      setRecentWallets(loadRecentWalletsFromStorage());
    };
    window.addEventListener(INPUT_HISTORY_CHANGED_EVENT, syncRecentWallets);
    window.addEventListener('storage', syncRecentWallets);
    return () => {
      window.removeEventListener(INPUT_HISTORY_CHANGED_EVENT, syncRecentWallets);
      window.removeEventListener('storage', syncRecentWallets);
    };
  }, []);

  // Testnet-Etikett im Kontoverlauf setzen und nach sieben Tagen auffrischen (Buendel 2: vorher nur einmal
  // gesetzt, nach einem Testnet-Reset oder einem neuen Mainnet-Konto falsch). Netzfehler aendern kein
  // bestehendes Etikett; hoechstens drei Konten gleichzeitig.
  useEffect(() => {
    let cancelled = false;
    async function ensureRecentFlags() {
      const now = Date.now();
      if (!recentWallets.some((entry) => needsTestnetCheck(entry, now))) return;
      try {
        const annotated = [...recentWallets];
        await runLimited(recentWallets.map((entry, idx) => ({ entry, idx })), async ({ entry, idx }) => {
          if (!needsTestnetCheck(entry, now)) return;
          let flag = null;
          try {
            flag = await testnetLabelFor(walletLookupKey(entry.publicKey));
          } catch {
            flag = null;
          }
          if (flag === null) {
            if (typeof entry.isTestnet !== 'boolean') annotated[idx] = { ...entry, isTestnet: false };
            return;
          }
          annotated[idx] = { ...entry, isTestnet: flag, testnetCheckedAt: now };
        }, { limit: 3, isCancelled: () => cancelled });
        const changed = annotated.some((entry, idx) => entry !== recentWallets[idx]);
        if (!cancelled && changed) {
          setRecentWallets(annotated);
          persistRecent(annotated);
        }
      } catch { /* noop */ }
    }
    ensureRecentFlags();
    return () => { cancelled = true; };
  }, [recentWallets, persistRecent]);

  const addRecent = useCallback((pk) => {
    const trimmed = (pk || '').trim();
    if (!trimmed) return;
    setRecentWallets(prev => {
      const filtered = prev.filter(entry => entry?.publicKey !== trimmed);
      const next = [{ publicKey: trimmed, isTestnet: undefined }, ...filtered].slice(0, 20);
      persistRecent(next);
      return next;
    });
  }, [persistRecent]);


  // Konto-Ansicht verlassen (HOME_ON_ACCOUNT_CHANGE). Ueber setMenuSelection, also mit Waechter.
  const leaveAccountView = () => {
    if (HOME_ON_ACCOUNT_CHANGE.includes(menuSelectionRef.current)) setMenuSelection(null);
  };

  // Review AB-2 (Entscheidung Michael 29.11., Variante a): Konto- und Netzwechsel im Kopf laufen mit angemeldetem
  // Navigationswaechter erst nach Trotzdem verlassen. Bei Bleiben bleibt alles, wie es ist; das Eingabefeld zeigt
  // wieder das aktive Konto.
  const activeHeaderDisplay = sourceMuxedAddress || sourcePublicKey || '';
  function handleHeaderApply(inputOverride) {
    const input = (inputOverride ?? walletHeaderInput ?? '').trim();
    if (!input) return;
    requestNavigation(
      () => { void applyHeaderAccount(input); },
      () => setWalletHeaderInput(activeHeaderDisplay),
    );
  }
  function switchHeaderNetwork(nextId) {
    requestNavigation(() => {
      // Massgeblich ist, was gespeichert wurde (Review SFR-7): scheitert das Schreiben, bleibt der Schalter beim alten Netz.
      setDevTestnet(setGlobalNetwork(nextId) === 'TESTNET');
    });
  }

  async function applyHeaderAccount(input) {
    leaveAccountView();
    const requestId = ++walletOpRequestRef.current;
    setIsLoading(true);
    setError('', 'account');
    let resolved = null;
    try {
      resolved = await resolveOrValidateAccount(input);
      const displayInput = resolved.muxedAddress || resolved.accountId;
      // Phase 1: nur leichte Konto-Zusammenfassung (verhindert Burst beim bloßen Laden)
      const { publicKey, summary } = await submitSourceInput(resolved.accountId, t, devTestnet ? 'TESTNET' : 'PUBLIC', { includeTrustlines: false });
      if (walletOpRequestRef.current !== requestId) return;
      setSourcePublicKey(publicKey);
      setSourceMuxedAddress(resolved.muxedAddress || '');
      setWalletHeaderInput(displayInput);
      try { window.localStorage?.setItem('SKM_LAST_ACCOUNT', displayInput); } catch { /* noop */ }
      // XLM direkt aus summary
      setXlmBalance(summary?.xlmBalance ?? null);
      setHeaderMeta(headerMetaOf(publicKey, devTestnet ? 'TESTNET' : 'PUBLIC', summary));
      addRecent(displayInput);
      setNotFound(false);
      setRefreshToken(prev => prev + 1);
      // Trustlines werden erst geladen, wenn der Nutzer „Alle anzeigen“ oder andere Funktionen öffnet
    } catch (err) {
      if (walletOpRequestRef.current !== requestId) return;
      const msg = String(err?.message || '');
      const isNotFound = /nicht gefunden|not found/i.test(msg);
      setError(msg, 'account');
      setNotFound(isNotFound);
      // Nicht existierendes Konto trotzdem als aktive Adresse uebernehmen, damit
      // Seiten nicht weiter das zuvor geladene Konto anzeigen.
      if (isNotFound && resolved?.accountId) {
        setSourcePublicKey(resolved.accountId);
        setSourceMuxedAddress(resolved.muxedAddress || '');
        setXlmBalance(null);
        setHeaderMeta(null);
        setRefreshToken(prev => prev + 1);
      }
    } finally {
      if (walletOpRequestRef.current === requestId) setIsLoading(false);
    }
  }

  const switchToBaseAccount = useCallback(() => {
    if (!sourcePublicKey) return;
    setSourceMuxedAddress('');
    setWalletHeaderInput(sourcePublicKey);
    try { window.localStorage?.setItem('SKM_LAST_ACCOUNT', sourcePublicKey); } catch { /* noop */ }
    addRecent(sourcePublicKey);
  }, [sourcePublicKey, addRecent]);

  // before: Vormerkungen des Aufrufers (z. B. Asset fuer Token suchen), laufen nur mit dem Wechsel.
  const handleMenuSelect = useCallback((value, { before } = {}) => {
    const next = (value ?? '').trim();
    if (!next) return;
    const runBefore = () => { try { before?.(); } catch { /* noop */ } };
    // App-Shell: "home" = Wallet-Startseite (keine Unteransicht)
    if (next === 'home') {
      setMenuSelection(null, { before: () => { runBefore(); setSendInit(null); } });
      return;
    }
    const actionTarget = next === 'donate' ? 'sendPayment' : next;
    const prepare = next === 'donate'
      ? () => { runBefore(); setSendInit({ recipient: 'GBXKZ5LITZS5COXM5275MQCTRKEK5M2UVR3GARY35OKH32WUMVL67X7M', amount: 5, memoText: `Spende ${t('common:main.title')}` }); }
      : () => { runBefore(); setSendInit(null); };
    if (isIdentityMode(sourceMuxedAddress) && requiresGAccount(actionTarget)) {
      setIdentityGuard({ open: true, nextAction: actionTarget, before: prepare });
      return;
    }
    setMenuSelection(actionTarget, { before: prepare });
  }, [sourceMuxedAddress, t, setSendInit, setMenuSelection]);

  // Sendewege ausserhalb des Menues (LP, Claimable, Sammel-Tausch) zeigen im Identitaetsmodus
  // denselben Hinweis; nach dem Wechsel bleibt die Seite stehen (nextAction leer).
  useEffect(() => {
    setIdentityWriteState(isIdentityMode(sourceMuxedAddress), () => setIdentityGuard({ open: true, nextAction: '' }));
    return () => setIdentityWriteState(false, null);
  }, [sourceMuxedAddress]);

  const closeIdentityGuard = useCallback(() => {
    consumePendingTrustlineAsset();
    consumePendingTradingAsset();
    setIdentityGuard({ open: false, nextAction: '' });
  }, []);

  const confirmIdentityGuard = useCallback(() => {
    const next = identityGuard.nextAction;
    const before = identityGuard.before;
    setIdentityGuard({ open: false, nextAction: '' });
    if (!next) { switchToBaseAccount(); return; }
    // Kontowechsel und Vormerkungen erst mit dem Wechsel: Bleibt der Nutzer, bleibt das Konto
    setMenuSelection(next, { before: () => { switchToBaseAccount(); before?.(); } });
  }, [identityGuard.nextAction, identityGuard.before, switchToBaseAccount, setMenuSelection]);

  // Revalidate active wallet when other parts toggle network
  const revalidateActiveWallet = useCallback(async () => {
    if (!sourcePublicKey) return;
    const requestId = ++walletOpRequestRef.current;
    setIsLoading(true);
    setXlmBalanceLoading(true);
    setError('', 'account');
    try {
      const net = readStoredNetworkId();
      // Nur leichte Zusammenfassung nach Netzwechsel neu laden
      const { publicKey, summary } = await submitSourceInput(sourcePublicKey, t, net, { includeTrustlines: false });
      if (walletOpRequestRef.current !== requestId) return;
      setSourcePublicKey(publicKey);
      setXlmBalance(summary?.xlmBalance ?? null);
      setHeaderMeta(headerMetaOf(publicKey, net, summary));
      setNotFound(false);
      setRefreshToken(prev => prev + 1);
    } catch (err) {
      if (walletOpRequestRef.current !== requestId) return;
      const msg = String(err?.message || '');
      const isNotFound = /nicht gefunden|not found/i.test(msg);
      setError(msg, 'account');
      setNotFound(isNotFound);
      if (isNotFound) {
        setXlmBalance(null);
        setHeaderMeta(null);
      }
    } finally {
      if (walletOpRequestRef.current === requestId) {
        setIsLoading(false);
        setXlmBalanceLoading(false);
      }
    }
  }, [sourcePublicKey, t, setError]);

  useEffect(() => {
    const handler = () => { revalidateActiveWallet(); };
    window.addEventListener('stm-trigger-recheck', handler);
    return () => window.removeEventListener('stm-trigger-recheck', handler);
  }, [revalidateActiveWallet]);

  // Nur den XLM-Saldo in der Kopfzeile neu lesen, z. B. nach einer gesendeten Zahlung.
  // Bewusst ohne refreshToken/isLoading: die offene Seite (Ergebnisdialog) darf nicht neu
  // gemountet werden. Ein Fehler hier aendert nichts an der Anzeige.
  useEffect(() => {
    const handler = async (e) => {
      const accountId = e?.detail?.accountId || '';
      if (!sourcePublicKey || (accountId && accountId !== sourcePublicKey)) return;
      try {
        const net = readStoredNetworkId();
        const { publicKey, summary } = await submitSourceInput(sourcePublicKey, t, net, { includeTrustlines: false });
        if (publicKey === sourcePublicKey && summary?.xlmBalance != null) setXlmBalance(summary.xlmBalance);
        // Signer koennen sich geaendert haben (z. B. nach Multisig verwalten).
        if (publicKey === sourcePublicKey && summary) setHeaderMeta(headerMetaOf(publicKey, net, summary));
      } catch (err) {
        console.warn('[SKM] header balance refresh failed', err);
      }
    };
    window.addEventListener(BALANCE_REFRESH_EVENT, handler);
    return () => window.removeEventListener(BALANCE_REFRESH_EVENT, handler);
  }, [sourcePublicKey, t]);

  // Keep header checkbox (devTestnet) in sync with global network changes
  useEffect(() => {
    const handler = (e) => {
      // Gleiche Auswertung wie useGlobalNetwork (Netz-Anzeige, Neues Konto erstellen)
      setDevTestnet(networkFromEvent(e) === 'TESTNET');
      if (HOME_ON_ACCOUNT_CHANGE.includes(menuSelectionRef.current)) setMenuSelection(null);
      setInfoMessage('');
      // Fehler des vorherigen Netzes (z. B. Konto nicht gefunden) gilt nach dem Wechsel nicht mehr
      setError('', 'all');
      setNotFound(false);
      // Konto im neuen Netz neu pruefen (setzt notFound/Saldo korrekt)
      revalidateActiveWallet();
      // Invalidate trustlines cache owner on network change
      setTrustlinesOwner('');
    };
    window.addEventListener('stm-network-changed', handler);
    // Initialize once from storage without emitting
    setDevTestnet(readStoredNetworkId() === 'TESTNET');
    return () => window.removeEventListener('stm-network-changed', handler);
  }, [revalidateActiveWallet, setError, setMenuSelection]);

  // Navigation consolidation (finding #8): reacts to the URL changing outside
  // of this component's own control - browser back/forward, or App.jsx's own
  // pushState+popstate buttons (e.g. the Settings button in the top bar). Only
  // touches menuSelection/activeJobId when the URL is (or was) one of the 3
  // synced paths, so it never clobbers an unrelated in-app selection (e.g.
  // "payments") when some other part of the app navigates for its own reasons
  // (Glossar, Discover, ...).
  useEffect(() => {
    const applyFromUrl = () => {
      const next = readMenuStateFromUrl();
      setMenuSelection((prev) => (next.menuSelection !== null || MANAGED_MENU_SELECTIONS.includes(prev) ? next.menuSelection : prev));
      setActiveJobId(next.activeJobId);
      setActiveJobToken(next.activeJobToken);
      setActiveJobListEntry((prev) => (prev && next.activeJobId && prev.id === next.activeJobId ? prev : null));
    };
    window.addEventListener('popstate', applyFromUrl);
    return () => window.removeEventListener('popstate', applyFromUrl);
  }, [setMenuSelection]);

  // The other direction: mirrors menuSelection/activeJobId changes back into
  // the URL, so deep-linking/bookmarking/back-forward keep working for these
  // 3 features without a second, independent rendering path (App.jsx used to
  // have its own standalone routes for the same 3 pages, which unmounted this
  // entire component - and all of its in-memory wallet state - whenever the
  // URL changed; that duplication is gone, this is now the only place that
  // decides what to render for them).
  useEffect(() => {
    try {
      const target = pathForMenuState(menuSelection, activeJobId);
      const current = window.location.pathname;
      if (target) {
        if (current !== target) {
          window.history.pushState({}, '', target);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }
      } else if (readMenuStateFromUrl().menuSelection !== null) {
        const home = buildPath('');
        window.history.pushState({}, '', home);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    } catch { /* noop */ }
  }, [menuSelection, activeJobId]);

  // Listen for menu open requests from the app shell (TopBar/Sidebar)
  useEffect(() => {
    // detail: Ansicht als Text, oder { id, before } mit Vormerkung, die erst mit dem Wechsel laeuft
    const openMenu = (e) => {
      const d = e?.detail;
      const target = typeof d === 'string' ? d : (d && typeof d.id === 'string' ? d.id : '');
      const before = d && typeof d === 'object' && typeof d.before === 'function' ? d.before : undefined;
      if (target) handleMenuSelect(target, { before });
    };
    window.addEventListener('stm:openMenu', openMenu);
    return () => window.removeEventListener('stm:openMenu', openMenu);
  }, [handleMenuSelect]);

  // App-Shell: Main-Mount melden und eine vorgemerkte Ansicht uebernehmen
  // (Sidebar-Klick von einer Seite aus, auf der Main nicht gemountet war).
  // Trustlines vergleichen (TO-8): loeschbare gemeinsame Trustlines in Meine Trustlines vorwaehlen. Nur vormerken
  // (Schluessel und Besitzer) und navigieren; uebernommen wird erst, wenn Meine Trustlines offen und frisch geladen ist
  // (Effekt unten, utils/pendingTrustlineSelection.js). Bricht die Navigation ab, verfaellt die Vormerkung.
  const [pendingSelection, setPendingSelection] = useState(null);
  const openTrustlinesWithSelection = useCallback((keys) => {
    const owner = selectionOwner(devTestnet ? 'TESTNET' : 'PUBLIC', sourcePublicKey);
    if (!owner) return;
    // Erst mit dem Wechsel vormerken (Review C5-3): Bleibt der Nutzer, bleibt alles, wie es war.
    handleMenuSelect('listAll', {
      before: () => {
        setPendingSelection({ owner, keys: Array.isArray(keys) ? keys : [] });
        // Liste frisch laden, damit die Auswahl gegen den aktuellen Stand aufgeloest wird (Review T8-3).
        setTrustlinesOwner('');
      },
    });
  }, [devTestnet, sourcePublicKey, handleMenuSelect]);

  useEffect(() => {
    const network = devTestnet ? 'TESTNET' : 'PUBLIC';
    const owner = selectionOwner(network, sourcePublicKey);
    const loadedOwner = trustlinesOwner ? selectionOwner(network, trustlinesOwner) : '';
    const step = pendingSelectionStep(pendingSelection, { owner, menuSelection, loadedOwner });
    if (step === 'drop') setPendingSelection(null);
    if (step !== 'apply') return;
    setSelectedTrustlines(resolvePendingSelection(pendingSelection.keys, trustlines));
    setFilters({ assetCode: '', assetIssuer: '', createdAt: '', zeroOnly: false });
    setCurrentPage(0);
    setResults([]);
    setPendingSelection(null);
  }, [pendingSelection, menuSelection, sourcePublicKey, devTestnet, trustlinesOwner, trustlines]);

  // Eine Auswahl gehoert zu Konto und Netz: nach einem Wechsel nichts mitnehmen (Review T8-1).
  useEffect(() => {
    setSelectedTrustlines([]);
  }, [sourcePublicKey, devTestnet]);

  const handleMenuSelectRef = useRef(handleMenuSelect);
  handleMenuSelectRef.current = handleMenuSelect;
  useEffect(() => {
    setMainMounted(true);
    const pending = consumePendingMainView();
    if (pending) handleMenuSelectRef.current(pending);
    return () => {
      setMainMounted(false);
      publishActiveMainView(null);
    };
  }, []);

  // App-Shell: aktive Ansicht fuer die Markierung in der Sidebar melden
  useEffect(() => {
    publishActiveMainView(menuSelection);
  }, [menuSelection]);

  // Lazy-load trustlines when needed by specific views
  useEffect(() => {
    const needsTrustlines = ['listAll','compare'].includes(menuSelection);
    if (!needsTrustlines) return;
    if (!sourcePublicKey) return;
    if (trustlinesOwner === sourcePublicKey && trustlines.length >= 0) {
      // Already loaded for this account (including empty list)
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    (async () => {
      try {
        const server = getHorizonServerForNetwork(devTestnet ? 'TESTNET' : 'PUBLIC');
        const tls = await loadTrustlines(sourcePublicKey, server);
        if (cancelled) return;
        setTrustlines(tls);
        setTrustlinesOwner(sourcePublicKey);
      } catch (e) {
        if (cancelled) return;
        setError(String(e?.message || ''), 'account');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [menuSelection, sourcePublicKey, devTestnet, trustlinesOwner, trustlines.length, setError]);

  // Entlaedt nur das Konto, das gewaehlte Netz bleibt: Wer danach eine andere Adresse
  // eingibt, arbeitet im selben Netz weiter. Laufende Ladevorgaenge werden verworfen.
  const unloadActiveWallet = useCallback(() => {
    walletOpRequestRef.current += 1;
    setIsLoading(false);
    setXlmBalanceLoading(false);
    setNotFound(false);
    setInfoMessage('');
    setSourcePublicKey('');
    setSourceMuxedAddress('');
    try { window.localStorage?.removeItem('SKM_LAST_ACCOUNT'); } catch { /* noop */ }
    setTrustlines([]);
    setTrustlinesOwner('');
    setSelectedTrustlines([]);
    setResults([]);
    setDestinationPublicKey('');
    setError('', 'all');
    setXlmBalance(null);
    setHeaderMeta(null);
  }, [setError]);

  const handleRecentRemove = useCallback((value) => {
    const key = (value || '').trim();
    if (!key) return;
    const next = removeRecentWallet(key).map(normalizeStoredWallet).filter(Boolean);
    setRecentWallets(next);
  }, []);

  const handleRecentClear = useCallback(() => {
    clearHistoryKey(RECENT_WALLETS_KEY);
    setRecentWallets([]);
  }, []);

  // Aktuelle Wallet automatisch in "Zuletzt verwendet" aufnehmen
  useEffect(() => {
    if (sourcePublicKey || sourceMuxedAddress) {
      addRecent(sourceMuxedAddress || sourcePublicKey);
    }
  }, [sourcePublicKey, sourceMuxedAddress, addRecent]);

  // Global error handler
  useEffect(() => {
    const previousOnError = window.onerror;
    const handleError = (message, source, lineno, colno, error) => {
      // Fehler fremder Skripte (Erweiterung, Blocker, eingebaute Wallet): nur loggen, nicht anzeigen.
      const assetPrefix = new URL(`${import.meta.env.BASE_URL || '/'}assets/`, window.location.origin).href;
      if (isForeignScriptError({ message, source, lineno, colno, error, assetPrefix, dev: !!import.meta.env.DEV })) {
        console.warn('Ignored script error from outside SKM', { message, source, lineno, colno });
        if (typeof previousOnError === 'function') {
          try { previousOnError(message, source, lineno, colno, error); } catch { /* noop */ }
        }
        return true;
      }
      console.error('Global error:', { message, source, lineno, colno, error });
      setError(`Script error: ${message} at ${source}:${lineno}:${colno}${error ? ' - ' + error.message : ''}`, 'script');
      if (typeof previousOnError === 'function') {
        try { previousOnError(message, source, lineno, colno, error); } catch { /* noop */ }
      }
      return true; // Prevent default browser error handling
    };
    window.onerror = handleError;
    return () => { window.onerror = previousOnError; };
  }, [setError]);

  // Handle scroll for Back to Top button
  useEffect(() => {
    const handleScroll = () => {
      setShowBackToTop(window.scrollY > 200);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);
  
  useEffect(() => {
    if (!isDev) return;
    console.log('[menuSelection]', JSON.stringify(menuSelection));
    console.debug('[DEBUG] useEffect check: menuSelection is', menuSelection);
  }, [menuSelection]);

  // Auto-restore zuletzt geladenes Konto
  useEffect(() => {
    if (sourcePublicKey || autoRestoredRef.current) return;
    let stored = '';
    try { stored = window.localStorage?.getItem('SKM_LAST_ACCOUNT') || ''; } catch { stored = ''; }
    const trimmed = stored.trim();
    if (!trimmed) return;
    autoRestoredRef.current = true;
    let cancelled = false;
    let finished = false;
    const requestId = ++walletOpRequestRef.current;
    (async () => {
      setIsLoading(true);
      setError('', 'account');
      let resolved = null;
      try {
        const net = readStoredNetworkId();
        resolved = await resolveOrValidateAccount(trimmed);
        const displayInput = resolved.muxedAddress || resolved.accountId;
        const { publicKey, summary } = await submitSourceInput(resolved.accountId, t, net, { includeTrustlines: false });
        if (cancelled || walletOpRequestRef.current !== requestId) return;
        setSourcePublicKey(publicKey);
        setSourceMuxedAddress(resolved.muxedAddress || '');
        setWalletHeaderInput(displayInput);
        setXlmBalance(summary?.xlmBalance ?? null);
        setHeaderMeta(headerMetaOf(publicKey, net, summary));
        setNotFound(false);
        setRefreshToken(prev => prev + 1);
      } catch (err) {
        if (cancelled || walletOpRequestRef.current !== requestId) return;
        const msg = String(err?.message || '');
        const isNotFound = /nicht gefunden|not found/i.test(msg);
        setError(msg, 'account');
        setNotFound(isNotFound);
        if (isNotFound && resolved?.accountId) {
          setSourcePublicKey(resolved.accountId);
          setSourceMuxedAddress(resolved.muxedAddress || '');
          setWalletHeaderInput(resolved.muxedAddress || resolved.accountId);
          setXlmBalance(null);
          setHeaderMeta(null);
        }
      } finally {
        finished = true;
        if (!cancelled && walletOpRequestRef.current === requestId) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      // StrictMode (Dev) raeumt den ersten Lauf sofort auf, ebenso ein Wechsel von t: Hat seitdem kein
      // anderer Ladevorgang begonnen und ist dieser nicht fertig, darf der naechste Lauf das Konto erneut
      // wiederherstellen; sonst blieben das Konto leer und isLoading haengen (Pool-Ansicht "wird geladen"
      // ohne Konto, Sichtpruefung 27.11.). Ein fertiger Lauf bleibt einmalig (kein erneutes Laden nach Entladen).
      if (!finished && walletOpRequestRef.current === requestId) {
        autoRestoredRef.current = false;
        setIsLoading(false);
      }
    };
  }, [sourcePublicKey, t, setError]);

  // Kontoabhaengige Seiten nur mit existierendem Konto rendern (sonst AccountGate).
  // Bewusst nicht gegated: receive (Adresse zum Aktivieren anzeigen), Startseite,
  // multisigJobs, createAccount, tradingAssets, settings, feedback.
  // liquidityPools gated nur den Bereich "Meine Positionen" selbst (Pool finden geht ohne Konto).
  const accountGateActive = !!menuSelection
    && ACCOUNT_REQUIRED_MENUS.has(menuSelection)
    && (!sourcePublicKey || notFound);
  // Waehrend das Konto beim Start noch geladen wird, keinen Hinweis aufblitzen lassen.
  let headerBalanceText = '—';
  if (xlmBalanceLoading) headerBalanceText = t('common:loading', 'Loading…');
  // Tausendertrenner nach numberLocale wie ueberall (26.11.)
  else if (sourcePublicKey) headerBalanceText = xlmBalance != null ? formatAmount(xlmBalance, numberLocale(i18n), { fallback: `${xlmBalance}` }) : t('wallet:unfunded', 'Unfunded');

  const showAccountGate = accountGateActive && !(isLoading && !sourcePublicKey);
  // Seiten ohne Kontobezug (z. B. Neues Konto erstellen): kein Wallet-Kopf
  const hideWalletHeader = ACCOUNT_FREE_PAGES.includes(menuSelection);
  // Auf der Groupfund-Seite sagt der Hinweis alles: keine zweite und dritte Meldung dazu.
  const notFoundOnlyInGate = showAccountGate && notFound && menuSelection === 'groupfund';
  // Der Kopf zeigt nicht gefunden nur einmal: das Badge neben der Adresse reicht,
  // die gleichlautende Kontofehlerzeile entfaellt (27.11., Buendel 3).
  const hideAccountNotFoundLine = notFound && /nicht gefunden|not found/i.test(String(errors.account || ''));
  const accountGateTitle = React.useMemo(() => {
    const nav = MAIN_MENU_NAV.find((item) => item.id === menuSelection);
    return nav ? t(nav.labelKey) : '';
  }, [menuSelection, t]);

  // Sichtbare Fehlermeldungen mit Herkunft (Reihenfolge: Konto, Seite, Script).
  const errorItems = React.useMemo(() => {
    const format = (raw) => {
      const base = t('submitTransaction:failed', 'Transaction failed');
      if (raw.startsWith('submitTransaction.failed:')) {
        const detail = raw.slice('submitTransaction.failed:'.length);
        return base + ': ' + t(detail, detail);
      }
      return t(raw, raw);
    };
    return ['account', 'page', 'script']
      .filter((origin) => errors[origin])
      .map((origin) => ({ origin, text: format(String(errors[origin])) }));
  }, [errors, t]);

  // Filter-Update
  const handleFilterChange = useCallback((key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setCurrentPage(0); // Bei Filterwechsel auf Seite 1 zurück
  }, []);

  // Alle auf aktueller Seite toggeln
  const handleToggleAll = useCallback((paginatedList) => {
    setSelectedTrustlines((prevSelected) => {
      const next = toggleAllTrustlines(paginatedList, prevSelected);
      // Debug
      try {
        const deletable = paginatedList.filter(t => parseFloat(t.assetBalance) === 0).length;
        if (isDev) console.debug('[Toggle All] pageItems', paginatedList.length, 'deletable', deletable, 'before', prevSelected.length, 'after', next.length);
      } catch { /* noop */ }
      return next;
    });
  }, []);

  return (
    <Suspense fallback={<div className="flex items-center justify-center min-h-[200px] text-gray-400 text-sm"><span className="animate-pulse">...</span></div>}>
     <>
      {/* Wallet-Kopf nur auf Seiten mit Kontobezug; das Konto bleibt im State erhalten */}
      {!hideWalletHeader && (
      <div className="max-w-4xl mx-auto px-4 pt-4 text-center mt-4-500" style={{ paddingBottom: 'max(1rem, calc(2rem + env(safe-area-inset-bottom)))' }}>
        {/* 🌍 Global: Titel & Info */}
        <div className="relative mb-2">
          {sourcePublicKey && (
            <div className="mt-1 text-xs text-center flex flex-wrap items-center justify-center gap-2">
              <span className={`inline-block px-2 py-0.5 rounded-sm font-semibold ${accountMode === 'identity' ? 'bg-amber-200 text-amber-900' : 'bg-blue-100 text-blue-800'}`}>
                {accountMode === 'identity'
                  ? t('common:accountMode.identity', 'Muxed Identity')
                  : t('common:accountMode.account', 'G account')}
              </span>
              <MultisigHeaderBadge
                meta={headerMeta}
                publicKey={sourcePublicKey}
                network={devTestnet ? 'TESTNET' : 'PUBLIC'}
                onOpen={() => setMenuSelection('multisigEdit')}
              />
            </div>
          )}
          {infoMessage && (
            <div className="mt-2 text-sm bg-green-100 dark:bg-green-900/30 border border-green-300/60 text-green-800 dark:text-green-200 rounded-sm p-2 inline-block">
              {infoMessage}
            </div>
          )}
        </div>
        <p className="mb-2 text-sm text-gray-700 dark:text-blue-200 rounded-sm border border-gray-200 dark:border-gray-500">
          {t('secretKey:info')}
          <button type="button" onClick={()=>setShowSecretInfo(true)} className="ml-2 px-2 py-0.5 text-blue-700 underline">
            {t('createAccount:info.more')}
          </button>
        </p>
        {/* Fixierter Wallet-Header – immer sichtbar */}
        <div className="sticky top-14 z-30 bg-white/90 dark:bg-gray-900/90 backdrop-blur-sm border-b rounded-b px-3 py-2 mb-2">
          <form onSubmit={(e) => { e.preventDefault(); handleHeaderApply(); }} className="max-w-4xl mx-auto mb-0">
            <div className="flex items-center justify-between mb-1">
              <label className="block font-bold text-sm">{t('publicKey:label')}</label>
              <label className="inline-flex items-center gap-2 text-xs text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={devTestnet}
                  onChange={(e)=>{ switchHeaderNetwork(e.target.checked ? 'TESTNET' : 'PUBLIC'); }}
                />
                {t('menu:devTestnet', 'Testnet (für Entwickler)')}
              </label>
            </div>
            <AddressDropdown
              value={walletHeaderInput}
              onChange={(next) => setWalletHeaderInput(next)}
              onSelect={(next) => { setWalletHeaderInput(next); handleHeaderApply(next); }}
              placeholder={t('publicKey:placeholder')}
              options={recentWalletOptions}
              includeAccountList
              onRemoveOption={(entry) => handleRecentRemove(entry.value)}
              onClearOptions={handleRecentClear}
              inputClassName={`wallet-input w-full border ${notFound ? 'border-red-500 ring-1 ring-red-400' : (devTestnet ? 'border-yellow-500 ring-1 ring-yellow-400' : 'border-gray-300')} rounded-sm p-2 pr-9 font-mono text-base md:text-sm`}
              inputProps={{
                spellCheck: false,
                autoCorrect: 'off',
                autoCapitalize: 'off',
                autoComplete: 'off',
                inputMode: 'text',
              }}
              rightAdornment={walletHeaderInput ? (
                <ClearInputButton onClick={() => { setWalletHeaderInput(''); unloadActiveWallet(); leaveAccountView(); }} />
              ) : null}
            />
            <div className="mt-2 text-xs text-gray-700 dark:text-gray-300">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-start gap-x-4 gap-y-1">
                {/* Links: Föderationsadresse & Label linksbündig */}
                <div className="min-w-0 space-y-0.5 text-left">
                  <div>
                    <span className="font-semibold">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span>{' '}
                    {headerFederationDisplay
                      ? <span className="font-mono break-all">{headerFederationDisplay}</span>
                      : <span className="italic text-gray-500">{t('wallet:federationDisplay.none', 'Keine Föderationsadresse definiert')}</span>}
                  </div>
                  <div>
                    <span className="font-semibold">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span>{' '}
                    {headerLabel ? headerLabel : <span className="text-gray-400">—</span>}
                  </div>

                  {headerCompromised && (
                    <div className="text-red-600 dark:text-red-400 font-semibold">
                      {t('wallet:flag.compromised', 'Warning: This wallet is marked as compromised in your trusted list.')}
                    </div>
                  )}

                  {headerDeactivated && (
                    <div className="text-amber-600 dark:text-amber-400 font-medium">
                      {t('wallet:flag.deactivated', 'Note: This wallet is marked as deactivated in your trusted list.')}
                    </div>
                  )}
                  {sourceMuxedAddress && sourcePublicKey && (
                    <IdentityHeaderRows
                      key={`${devTestnet ? 'TESTNET' : 'PUBLIC'}:${sourcePublicKey}`}
                      publicKey={sourcePublicKey}
                      muxedAddress={sourceMuxedAddress}
                      muxedId={sourceMuxedId}
                      network={devTestnet ? 'TESTNET' : 'PUBLIC'}
                      balanceText={headerBalanceText}
                      accountMissing={notFound}
                    />
                  )}
                </div>

                {/* Rechts: XLM-Kontostand als Label (rechtsbündig), ohne Überlagerung auf Mobil.
                    Im Identitaetsmodus steht er beim Basis-G-Konto. */}
                {!sourceMuxedAddress && (
                  <div className="text-right">
                    <span className="font-semibold">{t('wallet:xlmBalance', 'XLM')}:</span>{' '}
                    <span className="font-mono">{headerBalanceText}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-2 justify-start">
              {/* Linke Buttons */}
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isLoading || !walletHeaderInput.trim()}
                  className="bg-blue-600 text-white px-3 py-1 text-sm rounded-sm hover:bg-blue-700 disabled:opacity-50"
                  title={t('publicKey:loadHint', 'Normalerweise nicht nötig: Auswahl aus der Liste oder Enter lädt das Konto automatisch. Nutze diesen Button als Fallback oder um den Kontostand neu zu laden.')}
                >
                  {t('publicKey:load')}
                </button>
                {sourceMuxedAddress && (
                  <button
                    type="button"
                    onClick={switchToBaseAccount}
                    className="px-3 py-2 rounded-sm border border-amber-300 text-amber-900 hover:bg-amber-50 dark:hover:bg-gray-800"
                  >
                    {t('common:accountMode.switchToBase', 'Switch to base account')}
                  </button>
                )}
              </div>
            </div>

          </form>
        </div>
        {sourcePublicKey && (
          <>
            <p className="mb-1 pb-1 text-sm text-gray-700 dark:text-gray-200 font-mono break-all">
              {t('publicKey:source')}: {sourcePublicKey}
            </p>
            {notFound && !notFoundOnlyInGate && (
              <div className="text-center text-xs text-red-700 mb-3 inline-block border border-red-500 rounded-sm px-2 py-0.5">
                {t('errors:accountNotFoundInNetwork', { net: devTestnet ? 'Testnet' : 'Mainnet' })}
              </div>
            )}
            {notFound && !notFoundOnlyInGate && !devTestnet && isTestnetOnlyRecent(recentWallets, sourcePublicKey) && (
              <TestnetOnlyHint onSwitch={() => switchHeaderNetwork('TESTNET')} />
            )}
          </>
        )}

        {!notFoundOnlyInGate && errorItems.filter((e) => !hideAccountNotFoundLine || e.origin !== 'account').map((e) => (
          <p key={e.origin} className="text-red-500 mt-4" data-testid={`main-error-${e.origin}`}>{e.text}</p>
        ))}
      </div>
      )}
      {/* Ohne Wallet-Kopf nur Fehler ohne Kontobezug (z. B. Script-Fehler aus window.onerror) anzeigen.
          Kontofehler bleiben im State und erscheinen wieder, sobald der Wallet-Kopf zu sehen ist. */}
      {hideWalletHeader && errorItems.some((e) => e.origin !== 'account') && (
        <div className="max-w-4xl mx-auto px-4 pt-4 text-center">
          {errorItems.filter((e) => e.origin !== 'account').map((e) => (
            <p key={e.origin} className="text-red-500 mt-4" data-testid="main-error">{e.text}</p>
          ))}
        </div>
      )}

      {showAccountGate && (
        <AccountGate
          title={accountGateTitle}
          publicKey={sourcePublicKey}
          notFound={!!sourcePublicKey && notFound}
          netName={devTestnet ? 'Testnet' : 'Mainnet'}
          neutralNotFoundText={menuSelection === 'groupfund'
            ? t('groupfund:notFoundInNetwork', { net: devTestnet ? 'Testnet' : 'Mainnet' })
            : ''}
        />
      )}

      {/* Menüansicht anzeigen (z.B. ListAll) */}
      {menuSelection === 'listAll' && !accountGateActive && (
        sourcePublicKey ? (
          <div className="max-w-6xl mx-auto px-3">
            {errorItems.map((e) => <p key={e.origin} className="text-sm text-gray-400">{e.text}</p>)}
            <ListTrustlines
              key={refreshToken}
              network={devTestnet ? 'TESTNET' : 'PUBLIC'}
              trustlines={trustlines}
              itemsPerPage={ITEMS_PER_PAGE}
              currentPage={currentPage}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              onSort={handleSortClick}
              filters={filters}
              onFilterChange={handleFilterUpdate}
              selectedTrustlines={selectedTrustlines}
              setSelectedTrustlines={setSelectedTrustlines}
              onToggleTrustline={handleToggleTrustline}
              onToggleAll={handleToggleAll}
              results={results}
              setResults={setResults}
              setMenuSelection={setMenuSelection}
              menuSelection={menuSelection}
              publicKey={sourcePublicKey}
              setTrustlines={setTrustlines}
              setIsProcessing={setIsProcessing}
              isProcessing={isProcessing}
              deleteProgress={deleteProgress}
              setDeleteProgress={setDeleteProgress}
              setInfoMessage={setInfoMessage}
            />
          </div>
        ) : (
          <div className="my-8 text-center text-sm text-gray-700 dark:text-gray-200">
            <div className="text-center mb-2"><h2 className="text-xl font-semibold">{t('trustline:all')}</h2></div>
            {t('investedTokens:hintEnterPublicKey')}
          </div>
        )
      )}
      {menuSelection === 'compare' && !accountGateActive && (
        sourcePublicKey ? (
          <div className="max-w-6xl mx-auto px-3">
            <CompareTrustlines
              key={refreshToken}
              sourcePublicKey={sourcePublicKey}
              network={devTestnet ? 'TESTNET' : 'PUBLIC'}
              destinationPublicKey={destinationPublicKey}
              setDestinationPublicKey={setDestinationPublicKey}
              setResults={setResults}
              setError={setError}
              setMenuSelection={setMenuSelection}
              menuSelection={menuSelection}
              loadTrustlines={loadTrustlines}
              onOpenInTrustlines={openTrustlinesWithSelection}
              isLoading={isLoading}
              setIsLoading={setIsLoading}
            />
          </div>
        ) : (
          <div className="my-8 text-center text-sm text-gray-700 dark:text-gray-200">
            <div className="text-center mb-2"><h2 className="text-xl font-semibold">{t('trustline:compare')}</h2></div>
            {t('investedTokens:hintEnterPublicKey')}
          </div>
        )
      )}
      {menuSelection === 'xlmByMemo' && !accountGateActive && (
        sourcePublicKey ? (
          <XlmByMemoPage
            key={`${devTestnet ? 'TESTNET' : 'PUBLIC'}:${refreshToken}`}
            publicKey={sourcePublicKey}
            network={devTestnet ? 'TESTNET' : 'PUBLIC'}
            onBack={() => setMenuSelection(null)}  // oder null, wie du magst
          />
        ) : (
          <div className="my-8 text-center text-sm text-gray-700 dark:text-gray-200">
            <div className="text-center mb-2"><h2 className="text-xl font-semibold">{t('xlmByMemo:page.title')}</h2></div>
            {t('xlmByMemo:page.noPublicKey')}
          </div>
        )
      )}
      {menuSelection === 'payments' && !accountGateActive && (
        <div className="max-w-6xl mx-auto px-3">
          <InvestedTokensPage
            key={`${devTestnet ? 'TESTNET' : 'PUBLIC'}:${refreshToken}`}
            publicKey={sourcePublicKey}
            network={devTestnet ? 'TESTNET' : 'PUBLIC'}
            onBack={() => setMenuSelection(null)}
          />
        </div>
      )}
      {menuSelection === 'tradingAssets' && (
        <div className="max-w-6xl mx-auto px-3">
          <TradingAssetsPage
            account={sourceMuxedAddress || sourcePublicKey || ''}
            accountLoading={isLoading && !sourcePublicKey}
          />
        </div>
      )}
      {menuSelection === 'liquidityPools' && (
        <div className="max-w-6xl mx-auto px-3">
          <LiquidityPoolsPage
            publicKey={sourcePublicKey}
            notFound={notFound}
            accountLoading={isLoading && !sourcePublicKey}
            network={devTestnet ? 'TESTNET' : 'PUBLIC'}
          />
        </div>
      )}
      {menuSelection === 'liquidityPool' && (
        <div className="max-w-6xl mx-auto px-3">
          <LiquidityPoolDetailPage
            publicKey={sourcePublicKey}
            notFound={notFound}
            accountLoading={isLoading && !sourcePublicKey}
            network={devTestnet ? 'TESTNET' : 'PUBLIC'}
          />
        </div>
      )}
      {menuSelection === 'assetDetail' && (
        <AssetDetailPage
          publicKey={sourcePublicKey}
          network={devTestnet ? 'TESTNET' : 'PUBLIC'}
          onBack={() => setMenuSelection(null)}
          onTrade={(asset) => {
            handleMenuSelect('tradingAssets', { before: () => setPendingTradingAsset(asset) });
          }}
          onManageTrustlines={() => handleMenuSelect('listAll')}
        />
      )}
      {/* Wallet-Startseite: ohne Unteransicht */}
      {!menuSelection && (
        <WalletHome
          key={refreshToken}
          publicKey={sourcePublicKey}
          muxedAddress={sourceMuxedAddress}
          onAction={handleMenuSelect}
          onOpenRoute={(path) => navigateToPath(path)}
        />
      )}
      {menuSelection === 'receive' && (
        <ReceivePage publicKey={sourcePublicKey} muxedAddress={sourceMuxedAddress} />
      )}
      {menuSelection === 'balance' && !accountGateActive && (
        <BalancePage
          key={refreshToken}
          publicKey={sourcePublicKey}
          muxedAddress={sourceMuxedAddress}
          onBack={() => setMenuSelection(null)}
        />
      )}
      {menuSelection === 'sendPayment' && !accountGateActive && (
        <SendPaymentPage
          publicKey={sourcePublicKey}
          onBack={() => setMenuSelection(null)}
          initial={sendInit}
        />
      )}
      {menuSelection === 'batchPayment' && (
        <BatchPaymentPage />
      )}
      {menuSelection === 'groupfund' && !accountGateActive && sourcePublicKey && (
        <GroupfundPage
          key={`${devTestnet ? 'TESTNET' : 'PUBLIC'}:${sourcePublicKey}`}
          publicKey={sourcePublicKey}
          muxedAddress={sourceMuxedAddress}
          network={devTestnet ? 'TESTNET' : 'PUBLIC'}
        />
      )}
      {menuSelection === 'muxed' && !accountGateActive && (
        <MuxedAccountsPage publicKey={sourcePublicKey} onBack={() => setMenuSelection(null)} />
      )}
      {menuSelection === 'feedback' && (
        <div className="max-w-6xl mx-auto px-3">
          <FeedbackPage onBack={() => setMenuSelection(null)} />
        </div>
      )}
      {menuSelection === 'settings' && (
        <SettingsPage
          key={refreshToken}
          publicKey={sourcePublicKey}
          onBack={() => setMenuSelection(null)}
        />
      )}
      {menuSelection === 'createAccount' && (
        <MultisigCreatePage />
      )}
      {menuSelection === 'multisigEdit' && !accountGateActive && (
        <MultisigEditPage key={refreshToken} defaultPublicKey={sourcePublicKey} />
      )}
      {menuSelection === 'multisigJobs' && (
        <div className="max-w-5xl mx-auto px-3">
          <MultisigJobList
            refreshKey={jobListRefresh}
            publicKey={sourcePublicKey}
            onBack={() => setMenuSelection(null)}
            onOpenDetail={(id, entry) => { setActiveJobId(id); setActiveJobToken(null); setActiveJobListEntry(entry && entry.id === id ? entry : null); }}
          />
        </div>
      )}
       
       {menuSelection &&
       !['listAll','compare','xlmByMemo','groupfund','payments','tradingAssets','liquidityPools','liquidityPool','assetDetail','settings','createAccount','multisigEdit','multisigJobs','balance','sendPayment','batchPayment','receive','feedback','muxed'].includes(menuSelection) && (
         <div className="p-3 text-sm text-red-600">
           {t('menu:unknown', { value: String(menuSelection) }, 'Unbekannte Menüauswahl')}
         </div>
      )}

     {results.length > 0 && (
        <ResultDisplay
          results={results}
          sortColumn={sortColumn}
          sortDirection={sortDirection}
          onSort={handleSortClick}
          currentPage={currentPage}
          itemsPerPage={ITEMS_PER_PAGE}
        />
      )}

      <div className="mt-8 text-center text-xs text-gray-600 dark:text-gray-300">
        <Link to="/legal" className="hover:underline">
          {t('legal:footer.imprintLink')}
        </Link>
      </div>

      {showBackToTop && !showSecretInfo && (
        <button
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          className="fixed right-4 bg-blue-500 text-white px-4 py-2 rounded-sm hover:bg-blue-600 z-20 shadow-lg"
          style={{ bottom: 'max(4rem, calc(4rem + env(safe-area-inset-bottom)))' }}
          aria-label={t('navigation:backToTop')}
        >
          {t('navigation:backToTop')}
        </button>
      )}

      {identityGuard.open && (
        // Wechsel zum Basis-Konto ist harmlos (keine Signatur): Fokus auf der Hauptaktion.
        <DialogShell
          title={t('common:accountMode.guardTitle', 'Muxed identity is read-only')}
          onClose={closeIdentityGuard}
          initialFocusRef={identityGuardConfirmRef}
          testId="identity-guard-dialog"
          actions={(
            <>
              <button type="button" onClick={closeIdentityGuard} className={btnClass('secondary')}>
                {t('common:option.cancel', 'Abbrechen')}
              </button>
              <button type="button" ref={identityGuardConfirmRef} onClick={confirmIdentityGuard} className={btnClass('primary')}>
                {t('common:accountMode.switchToBase', 'Switch to base account')}
              </button>
            </>
          )}
        >
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {t('common:accountMode.guardText', 'This action needs the base G account. Switch to the base account to continue.')}
          </p>
        </DialogShell>
      )}
      

      {showSecretInfo && (
        <DialogShell
          title={t('createAccount:info.keysOnPage.title')}
          onClose={() => setShowSecretInfo(false)}
          testId="secret-info-dialog"
          actions={(
            <button type="button" onClick={() => setShowSecretInfo(false)} className={btnClass('primary')}>{t('common:close')}</button>
          )}
        >
          <p className="text-sm whitespace-pre-line text-gray-700 dark:text-gray-300">{t('createAccount:info.keysOnPage.text')}</p>
        </DialogShell>
      )}
      {activeJobId && (
        <JobDetailDialog
          key={activeJobId}
          jobId={activeJobId}
          accessToken={activeJobToken}
          currentPublicKey={sourcePublicKey}
          listJob={activeJobListEntry && activeJobListEntry.id === activeJobId ? activeJobListEntry : null}
          onClose={closeActiveJob}
        />
      )}
    </>
    </Suspense>
  );
}

export default Main;
