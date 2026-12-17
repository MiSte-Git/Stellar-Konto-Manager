// Abgleich von menuSelection (main.jsx) mit der URL: welche Ansichten in der URL stehen, welche
// bei Konto- oder Netzwechsel zur Startseite fuehren, und wie Pfad und Ansicht ineinander uebergehen.
// Aus main.jsx herausgezogen, damit es sich ohne die ganze App testen laesst (Review PV-13).
import {
  buildPath,
  getMultisigJobId,
  isMultisigJobsListPath,
  isSettingsPath,
  isBatchPaymentPath,
  isTradingAssetsPath,
  isLiquidityPoolsPath,
} from './basePath.js';
import { isAssetDetailPath } from './assetDetailRoute.js';
import { isLiquidityPoolDetailPath } from './liquidityPoolRoute.js';
import { stripMultisigJobTokenFromUrl, takeMultisigJobToken } from '../components/multisig/multisigNavigation.js';
import { parseJobId } from './multisig/jobId.js';

// Navigation consolidation (finding #8): settings, trading assets and
// multisig jobs used to be reachable through two entirely separate
// mechanisms - App.jsx's URL-pathname routing (rendering standalone pages,
// unmounting Main and losing all of its in-memory wallet state) and this
// component's own menuSelection state (keeping Main mounted, no URL
// reflection at all). This component is now the single source of truth for
// those 3 features; the URL is only mirrored for deep-linking/back-forward/
// bookmarking, never a second place that independently decides what to render.
export const MANAGED_MENU_SELECTIONS = ['settings', 'tradingAssets', 'liquidityPools', 'liquidityPool', 'multisigJobs', 'assetDetail', 'batchPayment'];

// Ansichten, die nur das geladene Konto zeigen: Konto laden (auch dasselbe erneut) oder ein
// Netzwechsel fuehrt von dort zur Wallet-Startseite (Entscheidung 13.11.). Zahlung senden,
// Sammelzahlung und die uebrigen Seiten behalten Ansicht und Eingaben wie bisher.
export const HOME_ON_ACCOUNT_CHANGE = Object.freeze([
  'tradingAssets', 'assetDetail', 'liquidityPools', 'liquidityPool', 'balance', 'listAll', 'compare',
]);

export function readMenuStateFromUrl() {
  if (typeof window === 'undefined') return { menuSelection: null, activeJobId: null, activeJobToken: null };
  const pathname = window.location.pathname;
  const rawJobId = getMultisigJobId(pathname);
  if (rawJobId) {
    // Review SGG-9: alten Parameter token vor der ID-Entscheidung entfernen, auch bei ungueltiger ID.
    stripMultisigJobTokenFromUrl();
    // Review SGF-11: Pfad mit nicht gueltiger Job-ID (etwa kodierte Leerzeichen): Jobliste statt Detail, kein Abruf.
    const jobId = parseJobId(rawJobId);
    if (!jobId) return { menuSelection: 'multisigJobs', activeJobId: null, activeJobToken: null };
    return { menuSelection: 'multisigJobs', activeJobId: jobId, activeJobToken: takeMultisigJobToken(jobId) };
  }
  if (isMultisigJobsListPath(pathname)) {
    return { menuSelection: 'multisigJobs', activeJobId: null, activeJobToken: null };
  }
  if (isSettingsPath(pathname)) {
    return { menuSelection: 'settings', activeJobId: null, activeJobToken: null };
  }
  if (isBatchPaymentPath(pathname)) {
    return { menuSelection: 'batchPayment', activeJobId: null, activeJobToken: null };
  }
  if (isTradingAssetsPath(pathname)) {
    return { menuSelection: 'tradingAssets', activeJobId: null, activeJobToken: null };
  }
  if (isLiquidityPoolDetailPath(pathname)) {
    return { menuSelection: 'liquidityPool', activeJobId: null, activeJobToken: null };
  }
  if (isLiquidityPoolsPath(pathname)) {
    return { menuSelection: 'liquidityPools', activeJobId: null, activeJobToken: null };
  }
  if (isAssetDetailPath(pathname)) {
    return { menuSelection: 'assetDetail', activeJobId: null, activeJobToken: null };
  }
  return { menuSelection: null, activeJobId: null, activeJobToken: null };
}

export function pathForMenuState(menuSelection, activeJobId) {
  if (activeJobId) return buildPath(`multisig/jobs/${activeJobId}`);
  if (menuSelection === 'settings') return buildPath('settings');
  if (menuSelection === 'batchPayment') return buildPath('batch-payment');
  if (menuSelection === 'tradingAssets') return buildPath('trading/assets');
  if (menuSelection === 'liquidityPools') return buildPath('trading/pools');
  // Der Pool steht nur im Pfad: aktuellen Pfad behalten, solange er eine Pool-Ansicht ist
  if (menuSelection === 'liquidityPool') {
    const current = typeof window !== 'undefined' ? window.location.pathname : '';
    return isLiquidityPoolDetailPath(current) ? current : buildPath('trading/pools');
  }
  if (menuSelection === 'multisigJobs') return buildPath('multisig/jobs');
  // Das Asset steht nur im Pfad: aktuellen Pfad behalten, solange er eine Asset-Detailseite ist
  if (menuSelection === 'assetDetail') {
    const current = typeof window !== 'undefined' ? window.location.pathname : '';
    return isAssetDetailPath(current) ? current : buildPath('');
  }
  return null;
}
