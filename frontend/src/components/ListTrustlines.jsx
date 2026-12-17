// src/components/ListTrustlines.jsx
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { normalizeNetworkId, passphraseFor, readStoredNetworkId } from '../config/networks.js';
import { assertFlowNetwork, isFlowNetworkCurrent } from '../utils/globalNetwork.js';
import { useTranslation } from 'react-i18next';
import { amountFormatter, numberLocale } from '../utils/amountFormat.js';
import DialogShell, { DialogCloseButton } from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import { JOB_CREATE_TIMEOUT_MS } from '../utils/multisig/jobCreateTimeout.js';
import { LOAD_IN_LOCK_TIMEOUT_MS, runWithLoadTimeout } from '../utils/submitGuard/loadTimeout.js';
import { 
  validateSecretKey, 
  loadTrustlines, 
  deleteTrustlinesInChunks 
} from '../utils/stellar/stellarUtils';
import SecretKeyModal from './SecretKeyModal';
import MenuHeader from './MenuHeader';
import ErrorModal from './ErrorModal';
import { 
  isSelected, 
  areAllSelected,
  toggleTrustlineSelection
} from '../utils/stellar/trustlineUtils.js';
import ProgressBar from "../components/ProgressBar.jsx";
import { formatElapsedMmSs, formatLocalDateTime } from '../utils/datetime';
import { useSettings } from '../utils/useSettings';
import { formatErrorForUi } from '../utils/formatErrorForUi.js';
import { getLockEpoch, rememberAfterSuccess } from '../utils/sessionSecrets.js';
import { getRequiredThreshold } from '../utils/getRequiredThreshold.js';
import { getHorizonServerForNetwork } from '../utils/stellar/stellarUtils.js';
import AddTrustlineModal from './AddTrustlineModal.jsx';
import usePoolTrustlineUsage from './liquidity/hooks/usePoolTrustlineUsage.js';
import PoolTrustlinesPanel from './liquidity/PoolTrustlinesPanel.jsx';
import PoolLink from './liquidity/PoolLink.jsx';
import { poolPairLabel } from './liquidity/formatPoolAmount.js';
import { loadPoolTrustlineUsage, trustlineAssetKey } from '../utils/stellar/poolTrustlineUsage.js';
import { consumePendingTrustlineAsset } from '../utils/appNavigation.js';
import { TransactionBuilder, Operation, Asset } from '@stellar/stellar-sdk';
import MultisigPrepareDialog from './MultisigPrepareDialog.jsx';
import { submitReasonText } from '../utils/multisig/submitReason.js';
import { readCreatedJobId } from '../utils/multisig/jobId.js';
import { apiUrl } from '../utils/apiBase.js';
import { backendErrorMessage } from '../utils/multisigErrors.js';
import { resolveFeePerOp } from '../utils/stellar/fees.js';
import { getMultisigTxTimeout } from '../utils/getMultisigTxTimeout.js';
import { txHashHex } from '../utils/stellar/txHash.js';
import { needsMultipleSignatures } from '../utils/stellar/isMultisigAccount.js';
import { attachSignatures } from '../utils/signers/signTransaction.js';
import { collectEffectiveSigners } from '../utils/multisig/jobRevocation.js';
import useOperationGuard from '../utils/useOperationGuard.js';
import { isNativeLookalike, nativeXlmText } from '../utils/stellar/nativeLookalike.js';
import { FakeNativeBadge } from './wallet/ActivityWarnings.jsx';
import AssetName from './ui/AssetName.jsx';
// import { refreshSinceCursor } from '../utils/stellar/syncUtils';

// Auswahl fuer Multisig: alle Signaturen lokal sammeln und senden oder nur einen Job anlegen.
function SignModeChoice({ t, onDirect, onPrepare, busy = false }) {
  return (
    <div className="grid gap-3">
      <div className="border rounded-sm p-3">
        <div className="font-semibold mb-1">{t('multisig:confirm.testModeTitle')}</div>
        <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">{t('multisig:confirm.testModeDescription')}</p>
        <button
          type="button"
          onClick={onDirect}
          disabled={busy}
          className={`w-full ${btnClass('danger')}`}
        >
          {t('multisig:confirm.testModeButton')}
        </button>
      </div>
      <div className="border rounded-sm p-3">
        <div className="font-semibold mb-1">{t('multisig:confirm.prepareTitle')}</div>
        <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">{t('multisig:confirm.prepareDescription')}</p>
        <button
          type="button"
          onClick={onPrepare}
          disabled={busy}
          className={`w-full ${btnClass('secondary')}`}
        >
          {t('multisig:confirm.prepareButton')}
        </button>
      </div>
    </div>
  );
}

function ListTrustlines({
  trustlines,
  itemsPerPage,
  currentPage,
  sortColumn,
  sortDirection,
  onSort,
  filters,
  onFilterChange,
  selectedTrustlines,
  onToggleAll,
  setSelectedTrustlines,
  results,
  setResults,
  setMenuSelection,
  menuSelection,
  publicKey,
  setTrustlines, 
  isProcessing,
  deleteProgress,
  setIsProcessing,
  setDeleteProgress,
  setInfoMessage,
  network,
}) {
  const { t, i18n } = useTranslation(['common', 'trustline', 'errors', 'multisig']);
  const numLocale = numberLocale(i18n);
  // Netz eines Ablaufs: das von main.jsx heruntergereichte, sonst (aeltere Aufrufer) das
  // gespeicherte. Wird einmal am Anfang jedes Ablaufs festgelegt; Server, Konto und
  // Passphrase stammen dann alle daraus.
  const viewNetwork = normalizeNetworkId(network) || readStoredNetworkId();
  const { decimalsMode, multisigTimeoutSeconds } = useSettings();
  const [paginated, setPaginated] = useState([]);
  const [showOverviewModal, setShowOverviewModal] = useState(false);
  const [showSecretModal, setShowSecretModal] = useState(false);
  const [overviewSort, setOverviewSort] = useState({ column: 'assetCode', direction: 'asc' });
  // Steuert die Anzeige eines Ladeindikators beim Löschvorgang
  //const [isProcessing, setIsProcessing] = useState(false);
  // Fehlerausgabe im Secret-Key-Modal
  const [modalError, setModalError] = useState('');
  const [statusMessages, setStatusMessages] = useState([]);
  // Ergebnisse für Info- oder Fehlermeldungen nach Löschaktionen
  const [errorMessage, setErrorMessage] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [addPrefill, setAddPrefill] = useState(null);
  const [pendingAdd, setPendingAdd] = useState(null);
  const [pendingAction, setPendingAction] = useState(null); // 'delete' | 'add'
  const [preparedTx, setPreparedTx] = useState(null);
  // Multisig-Konto: vor dem Anlegen waehlen, ob lokal signiert oder ein Job angelegt wird.
  const [showAddChoice, setShowAddChoice] = useState(false);
  const [accountInfo, setAccountInfo] = useState(null);
  const thresholdsForModal = useMemo(() => accountInfo?.thresholds || null, [accountInfo]);
  const signersForModal = useMemo(() => accountInfo?.signers || [], [accountInfo]);
  const requiredThreshold = useMemo(
    () => getRequiredThreshold('changeTrust', thresholdsForModal),
    [thresholdsForModal]
  );
  const delProg = useMemo(() => {
    const p = deleteProgress?.total ? deleteProgress.current / deleteProgress.total : 0;
    return { progress: isProcessing ? p : 0, phase: isProcessing ? 'chunkDone' : 'idle', page: 0, etaMs: 0 };
  }, [deleteProgress, isProcessing]);
  const [delElapsedMs, setDelElapsedMs] = useState(0);
  const delStartedAtRef = useRef(0);
  // LP Stufe 3: an eine Pool-Share-Trustline gebundene Asset-Trustlines (sichtbar, nicht waehlbar).
  // Nur bei 'ready' ist das bekannt; sonst wird keine Asset-Trustline zum Loeschen angeboten.
  const [usageToken, setUsageToken] = useState(0);
  const poolUsage = usePoolTrustlineUsage(publicKey, viewNetwork, usageToken);
  const usageReady = poolUsage.status === 'ready';
  const boundPoolsOf = (tl) => (usageReady ? poolUsage.bound.get(trustlineAssetKey(tl.assetCode, tl.assetIssuer)) || null : null);
  const isBound = (tl) => !!boundPoolsOf(tl);

  // Aus dem Einzahlen-Dialog der Liquidity Pools: Dialog mit Asset vorausgefuellt oeffnen.
  useEffect(() => {
    const prefill = consumePendingTrustlineAsset();
    if (!prefill) return;
    setAddPrefill(prefill);
    setPendingAdd(null);
    setPendingAction('add');
    setShowAddModal(true);
  }, []);

  const balanceFmt = useMemo(() => {
    const isAuto = decimalsMode === 'auto';
    const n = isAuto ? undefined : Math.max(0, Math.min(7, Number(decimalsMode)));
    // exakt ohne Gleitkomma (Tausendertrenner, 26.11.)
    return amountFormatter(numLocale, {
      minimumFractionDigits: isAuto ? 0 : n,
      maximumFractionDigits: isAuto ? 7 : n,
    });
  }, [numLocale, decimalsMode]);

  // Account laden für Thresholds/Signer
  useEffect(() => {
    let cancelled = false;
    async function loadAccountInfo() {
      if (!publicKey) return;
      try {
        const server = getHorizonServerForNetwork(viewNetwork);
        const acct = await server.loadAccount(publicKey);
        if (!cancelled) setAccountInfo(acct);
      } catch {
        if (!cancelled) setAccountInfo(null);
      }
    }
    loadAccountInfo();
    return () => { cancelled = true; };
    // Bei Netzwechsel neu laden: Signer und Thresholds gehoeren zum Netz.
  }, [publicKey, viewNetwork]);

  // Konto und Netz der aktuellen Ansicht und ob sie noch steht: ein Ablauf, der vor einem Konto- oder Netzwechsel
  // begonnen hat, schreibt danach nichts mehr in die Liste (Review TO-9, AGENTS.md Regel 10).
  const viewKeyRef = useRef('');
  viewKeyRef.current = `${viewNetwork}:${publicKey}`;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const flowStillCurrent = (flowKey) => mountedRef.current && viewKeyRef.current === flowKey;
  // isProcessing liegt in main.jsx. Nur diese Instanz setzt es, und nur solange sie steht; haengt sie mitten im
  // Lauf aus, gibt sie es frei. Sonst erbt die neue Ansicht (anderes Konto) Waechter und Sperre (Review AB-8).
  const ownProcessingRef = useRef(false);
  const setProcessing = (value) => {
    if (!mountedRef.current) return;
    ownProcessingRef.current = !!value;
    setIsProcessing(value);
  };
  useEffect(() => () => {
    if (ownProcessingRef.current) {
      ownProcessingRef.current = false;
      setIsProcessing(false);
    }
  }, [setIsProcessing]);

  const reloadTrustlinesForCurrentAccount = async () => {
    const flowKey = `${viewNetwork}:${publicKey}`;
    // Mit dem Netz der Ansicht, nicht ueber den Default-Pfad (gespeichertes Netz)
    const refreshed = await loadTrustlines(publicKey, getHorizonServerForNetwork(viewNetwork), { includeOps: true, ttlMs: 0 });
    if (!flowStillCurrent(flowKey)) return;
    setTrustlines(refreshed);
    setUsageToken((v) => v + 1);
  };
  const sameTrustline = (a, b) => a.assetCode === b.assetCode && a.assetIssuer === b.assetIssuer;

  const submitChangeTrustTx = async ({ asset, limit, collectedSigners }) => {
    const net = viewNetwork;
    const server = getHorizonServerForNetwork(net);
    const account = await server.loadAccount(publicKey);
    const thresholds = account?.thresholds || {};
    const required = getRequiredThreshold('changeTrust', thresholds);
    const horizonSigners = account?.signers || [];
    // F-15 (Review Fable): Gewicht und Signaturen nur von Keys, die laut Horizon Signer mit Gewicht sind
    // (collectEffectiveSigners, wie Widerruf, Liquidity und Claimable). Vorher wurde jeder eingegebene Key
    // signiert; ein Key ohne Gewicht fuehrte zu tx_bad_auth_extra statt zu einer klaren Meldung.
    const { signers: effectiveSigners, weight: current } = collectEffectiveSigners(collectedSigners, horizonSigners);
    if (current <= 0) throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
    if (current < required) throw Object.assign(new Error('submitTransaction.failed:multisig.insufficientWeight'), { required, current });

    const fee = await resolveFeePerOp(server);
    const txb = new TransactionBuilder(account, {
      fee,
      networkPassphrase: passphraseFor(net),
    });
    txb.addOperation(Operation.changeTrust({ asset, limit }));
    const tx = txb.setTimeout(60).build();
    // Nach den Horizon-Aufrufen: gilt das Netz des Ablaufs noch?
    assertFlowNetwork(net);
    // K3: Signierfehler werfen statt verschlucken (vorher kam der Fehler erst als tx_bad_auth vom Netz).
    attachSignatures(tx, effectiveSigners);
    if (import.meta.env.MODE !== 'production') {
      try {
        console.debug('multisig changeTrust signing', {
          required,
          current,
          signers: (Array.isArray(collectedSigners) ? collectedSigners : []).map((s) => ({
            publicKey: s.publicKey,
            weight: horizonSigners.find((sg) => sg.key === s.publicKey || sg.public_key === s.publicKey)?.weight || 0
          })),
          asset: asset.getCode ? asset.getCode() : '',
        });
      } catch { /* noop */ }
    }
    return server.submitTransaction(tx);
  };

  useEffect(() => {
    let id = null;
    const active = isProcessing && deleteProgress?.total > 0;
    if (active) {
      if (!delStartedAtRef.current) delStartedAtRef.current = Date.now();
      id = setInterval(() => setDelElapsedMs(Date.now() - delStartedAtRef.current), 1000);
    } else {
      delStartedAtRef.current = 0;
      setDelElapsedMs(0);
    }
    return () => id && clearInterval(id);
  }, [isProcessing, deleteProgress?.total]);

  useEffect(() => {
    let filtered = trustlines.filter((tl) => {
      return (
        (!filters.assetCode || tl.assetCode.toLowerCase().includes(filters.assetCode.toLowerCase())) &&
        (!filters.assetIssuer || tl.assetIssuer.toLowerCase().includes(filters.assetIssuer.toLowerCase())) &&
        (!filters.createdAt || tl.createdAt?.toLowerCase().includes(filters.createdAt.toLowerCase()))
      );
    });

    // Optional: nur Trustlines mit Guthaben 0 anzeigen
    if (filters.zeroOnly) {
      filtered = filtered.filter(tl => parseFloat(tl.assetBalance) === 0);
    }

    filtered.sort((a, b) => {
      const isAsc = sortDirection === 'asc' ? 1 : -1;
      if (sortColumn === 'assetCode') {
        return a.assetCode.localeCompare(b.assetCode) * isAsc;
      } else if (sortColumn === 'assetBalance') {
        return (parseFloat(a.assetBalance) - parseFloat(b.assetBalance)) * isAsc;
      } else if (sortColumn === 'assetIssuer') {
        return a.assetIssuer.localeCompare(b.assetIssuer) * isAsc;
      } else if (sortColumn === 'createdAt') {
        // Unbekannte oder ungueltige Daten (z. B. Text unknown) zaehlen als 0, nicht als NaN
        const timeOf = (tl) => { const n = new Date(tl.createdAt || 0).getTime(); return Number.isNaN(n) ? 0 : n; };
        return (timeOf(a) - timeOf(b)) * isAsc;
      }
      // Ignore 'selected' sort to avoid jumping rows
      return 0;
    });

    const start = currentPage * itemsPerPage;
    const end = start + itemsPerPage;
    setPaginated(filtered.slice(start, end));
  }, [trustlines, filters, sortColumn, sortDirection, currentPage, itemsPerPage, selectedTrustlines]);

  useEffect(() => {
    console.log('[DEBUG] Komponente ListTrustlines wurde geladen.');
  }, []); // <-- keine Abhängigkeit

  // Escape: alle Dialoge dieser Seite laufen ueber DialogShell (Secret-Key-Dialog seit B3), kein eigener Listener mehr.

  // kind 'delete': ausgewaehlte Trustlines loeschen; 'add': Trustline aus pendingAdd anlegen.
  // Job anlegen laeuft (wie Review DC-3 in Multisig verwalten): Knoepfe und Schliessen gesperrt, kein zweiter Job.
  const [prepareBusy, setPrepareBusy] = useState(false);
  // Buendel 5 Teil A: Trustlines anlegen oder loeschen (isProcessing aus main.jsx) oder Job bauen laeuft
  useOperationGuard(isProcessing || prepareBusy);
  const prepareBusyRef = useRef(false);
  const overviewCancelRef = useRef(null);
  const addChoiceCancelRef = useRef(null);
  const cancelOverview = () => { setShowOverviewModal(false); setPendingAction(null); };
  const cancelAddChoice = () => { setShowAddChoice(false); setPendingAdd(null); setPendingAction(null); };
  const handlePrepareMultisig = async (kind = 'delete') => {
    if (prepareBusyRef.current) return;
    prepareBusyRef.current = true;
    setPrepareBusy(true);
    try {
      await prepareMultisigJob(kind);
    } finally {
      prepareBusyRef.current = false;
      setPrepareBusy(false);
    }
  };

  const prepareMultisigJob = async (kind = 'delete') => {
    const isAdd = kind === 'add';
    try {
      if (isAdd && !pendingAdd) return;
      if (!isAdd && deletableOverview.length === 0) {
        setErrorMessage(t('common:trustlines.deleteConfirm', 'Ausgewählte Trustlines löschen?'));
        return;
      }
      const addCode = isAdd ? String(pendingAdd.code ?? '').trim() : '';
      const addIssuer = isAdd ? String(pendingAdd.issuer ?? '').trim() : '';
      const addLimit = isAdd ? String(pendingAdd.limit ?? '').trim() : '';
      const net = viewNetwork;
      const server = getHorizonServerForNetwork(net);
      // Laden mit Zeitlimit: haengt Horizon, waere der Dialog sonst dauerhaft gesperrt.
      const { account, fee, liveUsage } = await runWithLoadTimeout(async () => {
        // Loeschen: frisch pruefen, ob eine gewaehlte Trustline inzwischen an einen Pool gebunden ist; das
        // dabei frisch geladene Konto dient auch als Quelle (ein Laden statt zwei, Review TP-5f).
        let usage = null;
        if (!isAdd) {
          try {
            usage = await loadPoolTrustlineUsage(server, publicKey);
          } catch (cause) {
            throw Object.assign(new Error('trustline:pool.deleteBlocked'), { code: 'pool_usage_unavailable', cause });
          }
        }
        return {
          account: usage ? usage.account : await server.loadAccount(publicKey),
          // Multisig-Job: wird erst spaeter eingereicht
          fee: await resolveFeePerOp(server, { deferred: true }),
          liveUsage: usage,
        };
      }, null, LOAD_IN_LOCK_TIMEOUT_MS);
      if (!isAdd && deletableOverview.some((tl) => liveUsage.bound.has(trustlineAssetKey(tl.assetCode, tl.assetIssuer)))) {
        setUsageToken((v) => v + 1);
        setErrorMessage(t('trustline:pool.boundChanged'));
        return;
      }
      const txb = new TransactionBuilder(account, {
        fee,
        networkPassphrase: passphraseFor(net),
      });
      if (isAdd) {
        txb.addOperation(Operation.changeTrust({
          asset: new Asset(addCode, addIssuer),
          ...(addLimit ? { limit: addLimit } : {}),
        }));
      } else {
        deletableOverview.forEach((tl) => {
          txb.addOperation(Operation.changeTrust({
            asset: new Asset(tl.assetCode, tl.assetIssuer),
            limit: '0',
          }));
        });
      }
      // Multisig-Job: muss so lange gueltig bleiben, bis die anderen Signer signiert haben
      // (Einstellung Multisig-Timeout), nicht nur 60 Sekunden wie beim Direktversand.
      const txTimeout = getMultisigTxTimeout({
        immediateSubmit: false,
        localSubmitTimeoutSeconds: 60,
        multisigTimeoutSeconds,
      });
      const tx = txb.setTimeout(txTimeout).build();
      const hashHex = txHashHex(tx);
      const xdr = tx.toXDR();
      // Kein Job mit einer Transaktion aus einem inzwischen verlassenen Netz.
      assertFlowNetwork(net);
      let job = null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), JOB_CREATE_TIMEOUT_MS);
      try {
        const r = await fetch(apiUrl('multisig/jobs'), {
          method: 'POST',
          signal: controller.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            network: net === 'TESTNET' ? 'testnet' : 'public',
            accountId: publicKey,
            txXdr: xdr,
          }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(backendErrorMessage(data?.error, 'multisig.jobs.create_failed'));
        job = data;
      } catch (e) {
        setErrorMessage(controller.signal.aborted ? t('multisig:errors.jobCreateTimeout') : formatErrorForUi(t, e));
        return;
      } finally {
        clearTimeout(timer);
      }
      // Review SGG-10: nur eine gueltige, eindeutige Job-ID (gemeinsame Regel readCreatedJobId). Ohne sie kann der Job
      // angelegt sein: offener Ausgang statt create_failed, Hash und XDR lokal, keine Werte aus der Antwort.
      const jobId = readCreatedJobId(job);
      const outcomeNoId = !jobId;
      const jobHash = hashHex;
      const jobXdr = (!outcomeNoId && typeof job?.txXdrCurrent === 'string' && job.txXdrCurrent) || xdr;

      setPreparedTx({
        id: jobId,
        hash: jobHash,
        xdr: jobXdr,
        outcomeNoId,
        // Unsigniert angelegt, das Backend sendet hier nicht; Status trotzdem aus der Antwort (R-2).
        status: outcomeNoId ? '' : (job?.status || ''),
        submitReason: outcomeNoId ? '' : submitReasonText(job?.submittedResult),
        summary: {
          title: t('multisig:prepare.title'),
          subtitle: t('multisig:prepare.subtitle'),
          items: [
            { label: t('publicKey:source', 'Quelle'), value: publicKey },
            isAdd
              ? { label: t('trustline:add.title'), value: `${addCode}:${addIssuer}` }
              : { label: t('trustline:delete'), value: `${deletableOverview.length}` },
            // Die Pool-Pruefung gilt fuer den Zeitpunkt des Anlegens (Review TO-4).
            !isAdd ? { label: t('trustline:pool.jobHintLabel'), value: t('trustline:pool.jobHint') } : null,
            { label: t('common:networkLabel', 'Netzwerk'), value: net },
            jobId ? { label: t('multisig:detail.idLabel', 'Job-ID'), value: jobId } : null,
          ].filter(Boolean),
        },
      });
      setShowOverviewModal(false);
      setShowAddChoice(false);
      if (isAdd) { setPendingAdd(null); setPendingAction(null); }
    } catch (e) {
      // Pool-Nutzung nicht ladbar: fester Text statt roher Schluessel (Review TP-3), kein Job.
      setErrorMessage(e?.code === 'pool_usage_unavailable' ? t('trustline:pool.deleteBlocked') : formatErrorForUi(t, e));
    }
  };



  /**
   * Führt eine echte Trustline-Löschung durch, nach Validierung der gesammelten Signer.
   * Zeigt Erfolg oder Fehler im UI an.
   */
  const handleDeleteReal = async (signerKeypairs, { collected = [], remember = false } = {}) => {
    const lockEpoch = getLockEpoch();
    const flowKey = `${viewNetwork}:${publicKey}`;
    try {
      delStartedAtRef.current = Date.now();
      const signerList = Array.isArray(signerKeypairs) ? signerKeypairs : [signerKeypairs];
      const primary = signerList?.[0];
      const sec = primary?.secret ? primary.secret() : (typeof primary === 'string' ? primary : '');
      // Formatprüfung des ersten Secret Keys
      if (sec) validateSecretKey(sec);

      const hasAccountData = !!(accountInfo?.thresholds && accountInfo?.signers);
      if (hasAccountData) {
        const required = getRequiredThreshold('changeTrust', accountInfo?.thresholds);
        const current = signerList.reduce((acc, kp) => {
          try {
            const pub = kp.publicKey();
            const s = (accountInfo?.signers || []).find((sg) => sg.key === pub || sg.public_key === pub);
            const w = Number(s?.weight || 0);
            return acc + (w > 0 ? w : 0);
          } catch { return acc; }
        }, 0);
        if (current <= 0) throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
        if (current < required) throw Object.assign(new Error('submitTransaction.failed:multisig.insufficientWeight'), { required, current });
      }

      // 🔍 Nur Trustlines ohne Guthaben und ohne Pool-Bindung weiterverarbeiten (Pool-Nutzung muss
      // bekannt sein; deleteTrustlinesInChunks prueft sie vor jedem Block noch einmal frisch).
      if (!usageReady) throw new Error('trustline:pool.notChecked');
      const deletableTrustlines = selectedTrustlines.filter(
        (tl) => parseFloat(tl.assetBalance) === 0 && !isBound(tl)
      );

      // 💬 Hinweis anzeigen, wenn Trustlines übersprungen werden
      const skippedCount = selectedTrustlines.filter((tl) => parseFloat(tl.assetBalance) !== 0).length;
      if (skippedCount > 0) {
        setInfoMessage(t('common:trustlines.skippedDueToBalance', { count: skippedCount }));
      }

      // Wenn nichts löschbar ist, Dialog schließen
      if (deletableTrustlines.length === 0) {
        setModalError(t('trustline:deleted.notFound'));
        setProcessing(false);
        return;
      }

      // UI vorbereiten
      setProcessing(true);
      setModalError('');

      if (deletableTrustlines.length === 0) {
        setModalError(t('trustline:deleted.notFound'));
        setProcessing(false);
        return;
      }

      const onProgress = ({ processed, total /*, phase*/ }) => {
        setDeleteProgress({ current: processed, total });
      };

      // Nur Trustlines löschen, die noch im aktuellen Trustlines-Array vorkommen
      const stillValid = deletableTrustlines.filter(tl =>
        trustlines.some(current =>
          current.assetCode === tl.assetCode &&
          current.assetIssuer === tl.assetIssuer
        )
      );

      if (stillValid.length === 0) {
        setModalError(t('trustline:deleted.notFound'));
        setProcessing(false);
        return;
      }

      // Fortschrittsanzeige vorbereiten
      setDeleteProgress({ current: 0, total: stillValid.length });

      // Trustlines wirklich löschen via Horizon. Inzwischen an einen Pool gebundene laesst die Funktion aus
      // und meldet sie (Review TP-1).
      const skippedBound = [];
      const deleted = await deleteTrustlinesInChunks({
        signerKeypairs,
        trustlines: deletableTrustlines,
        onProgress,
        accountPublicKey: publicKey,
        network: viewNetwork,
        server: getHorizonServerForNetwork(viewNetwork),
        onSkippedBound: (list) => skippedBound.push(...list),
        isCancelled: () => !mountedRef.current,
      });
      // Ausgehaengt: nichts merken und nichts mehr anzeigen (AGENTS.md Regel 10, Review AB-3/AB-5).
      if (!mountedRef.current) return;
      // Gesendet: Keys merken, wenn der Haken gesetzt war (scheitert das Merken, bleibt das Loeschen gueltig).
      if (await rememberAfterSuccess(publicKey, collected, remember, viewNetwork, lockEpoch) === 'insecure') {
        setInfoMessage(t('secretKey:remember.insecureContextError'));
      }
      await reloadTrustlinesForCurrentAccount();
      // Konto oder Netz inzwischen gewechselt: keine Meldung und keine Auswahl des alten Kontos (Review TO-9).
      if (!flowStillCurrent(flowKey)) return;

      // Erfolgsmeldung: die tatsaechlich geloeschten, dazu die ausgelassenen gebundenen (Review TP-1).
      const count = Number(deleted?.length || 0);
      setStatusMessages([
        t('trustline:deleted.success', { count }),
        skippedBound.length ? t('trustline:pool.boundSkippedLive', { count: skippedBound.length }) : '',
      ].filter(Boolean));
      setResults([]);

      // UI zurücksetzen
      setProcessing(false);      
      onFilterChange({ ...filters }); // Optional: filter neu anwenden
      setSelectedTrustlines((prev) =>
        prev.filter(tl => !deleted.some(d =>
          d.assetCode === tl.assetCode && d.assetIssuer === tl.assetIssuer
        ))
      );
      setShowSecretModal(false);
      setPendingAction(null);
    } catch (err) {
      // Ausgehaengt abgebrochen (Review AB-3): niemand sieht eine Meldung, nichts weiter tun.
      if (!mountedRef.current) return;
      const rawMsg = String(err?.message || '');
      const translatedOriginal = t(rawMsg, rawMsg);
      const { formatted, detail } = formatErrorForUi(t, err, { returnParts: true });

      console.error('[ERROR]', formatted);

      // Horizon liefert die Ergebniscodes in response.data.extras.result_codes, nicht in der Meldung.
      const opCodes = err?.response?.data?.extras?.result_codes?.operations;
      const cannotDelete = (Array.isArray(opCodes) && opCodes.includes('op_cannot_delete'))
        || detail.includes('op_cannot_delete') || rawMsg.includes('op_cannot_delete');
      // Feste Texte statt roher Schluessel oder Codes (Review TP-1, TP-3, TP-5d)
      let errorText = formatted;
      if (cannotDelete) errorText = t('trustline:pool.cannotDelete');
      else if (err?.code === 'pool_bound') errorText = t('trustline:pool.boundNow');
      else if (err?.code === 'pool_usage_unavailable' || rawMsg === 'trustline:pool.notChecked') errorText = t(rawMsg === 'trustline:pool.notChecked' ? 'trustline:pool.notChecked' : 'trustline:pool.deleteBlocked');
      const skippedBoundText = Array.isArray(err?.skippedBound) && err.skippedBound.length
        ? t('trustline:pool.boundSkippedLive', { count: err.skippedBound.length })
        : '';
      if (cannotDelete || err?.code === 'pool_bound' || err?.code === 'pool_usage_unavailable' || skippedBoundText) setUsageToken((v) => v + 1);

      // Teilerfolg (z. B. Netzwechsel nach dem ersten Block): Geloeschte aus Liste und
      // Auswahl entfernen und anzeigen, wie viele erledigt und wie viele offen sind.
      const partialDeleted = Array.isArray(err?.deleted) ? err.deleted : [];
      if (partialDeleted.length) {
        const total = Number(err.total) || partialDeleted.length;
        const isDeleted = (tl) => partialDeleted.some((d) => sameTrustline(d, tl));
        if (flowStillCurrent(`${viewNetwork}:${publicKey}`)) {
          setTrustlines((prev) => (Array.isArray(prev) ? prev.filter((tl) => !isDeleted(tl)) : prev));
          setSelectedTrustlines((prev) => prev.filter((tl) => !isDeleted(tl)));
        }
        setDeleteProgress?.(null);
        const partialText = t('trustline:deleted.partial', { done: partialDeleted.length, total, open: Math.max(0, total - partialDeleted.length) });
        setModalError([partialText, errorText, skippedBoundText].filter(Boolean).join(' '));
        setStatusMessages([partialText, errorText, skippedBoundText].filter(Boolean));
        setResults([]);
        // Gleiches Netz: zusaetzlich frisch laden. Nach einem Netzwechsel nicht, die Liste
        // des neuen Netzes laedt main.jsx selbst.
        if (isFlowNetworkCurrent(viewNetwork)) {
          try { await reloadTrustlinesForCurrentAccount(); } catch { /* lokale Bereinigung reicht */ }
        }
        return;
      }

      if (rawMsg === 'secretKey.mismatch') {
        setModalError(translatedOriginal);
        alert(translatedOriginal);
      } else {
        setModalError(errorText);
      }

      if (errorText !== formatted) {
        // Pool-Bindung, nicht ladbare Pool-Nutzung oder op_cannot_delete: fester Hinweis, nichts weiter.
        // "Nichts geloescht" nur hier, nicht beim Teilerfolg (Review TO-3).
        if (cannotDelete) {
          const text = `${errorText} ${t('trustline:pool.cannotDeleteNothing')}`;
          setModalError(text);
          setStatusMessages([text]);
          setResults([]);
          return;
        }
        setStatusMessages([errorText]);
        setResults([]);
        return;
      }
      if (
        detail.includes('op_invalid_limit') ||
        detail.includes('op_has_balance') ||
        detail.includes('op_has_trustline_offer')
      ) {
        setErrorMessage(formatted); // ➜ öffnet ErrorModal
      }

      setStatusMessages([formatted]);
      setResults([]);
    } finally {
      setProcessing(false);
      delStartedAtRef.current = 0;
      setDelElapsedMs(0);
    }
  };

  const handleCreateTrustline = async (collectedSigners, remember = false) => {
    const lockEpoch = getLockEpoch();
    try {
      setProcessing(true);
      setModalError('');
      if (!pendingAdd) {
        if (import.meta.env.MODE !== 'production') {
          console.error('[Trustline create] missing pendingAdd', { pendingAdd });
        }
        return;
      }
      const codeStr = String(pendingAdd.code ?? '').trim();
      const issuerStr = String(pendingAdd.issuer ?? '').trim();
      const limitStr = String(pendingAdd.limit ?? '').trim();
      if (import.meta.env.MODE !== 'production') {
        console.debug('[AddTrustline create payload]', { code: codeStr, issuer: issuerStr, limit: limitStr });
      }
      const asset = new Asset(codeStr, issuerStr);
      await submitChangeTrustTx({ asset, limit: String(limitStr), collectedSigners });
      // Ausgehaengt: nichts merken (AGENTS.md Regel 10, Review AB-5).
      if (!mountedRef.current) return;
      if (await rememberAfterSuccess(publicKey, collectedSigners, remember, viewNetwork, lockEpoch) === 'insecure') {
        setInfoMessage(t('secretKey:remember.insecureContextError'));
      }

      setStatusMessages([t('trustline:add.success', { code: codeStr, issuer: issuerStr, count: 1 })]);
      setResults([]);
      await reloadTrustlinesForCurrentAccount();
      setShowSecretModal(false);
      setPendingAdd(null);
      setPendingAction(null);
      setShowAddModal(false);
    } catch (err) {
      const formatted = formatErrorForUi(t, err);
      setModalError(formatted);
      setStatusMessages([formatted]);
      setResults([]);
      if (import.meta.env.MODE !== 'production') {
        console.error('[AddTrustline exception]', err);
      }
    } finally {
      setProcessing(false);
    }
  };


  const handleSortOverview = (column) => {
    const direction = overviewSort.column === column ? (overviewSort.direction === 'asc' ? 'desc' : 'asc') : 'asc';
    setOverviewSort({ column, direction });
  };

  // Nur Trustlines ohne Guthaben und ohne Pool-Bindung anzeigen; ohne bekannte Pool-Nutzung keine.
  const deletableOverview = usageReady
    ? selectedTrustlines.filter((tl) => parseFloat(tl.assetBalance) === 0 && !isBound(tl))
    : [];
  const boundSelectedCount = selectedTrustlines.filter((tl) => parseFloat(tl.assetBalance) === 0 && isBound(tl)).length;
  // Fuer Alle waehlen: gebundene nie, ohne bekannte Pool-Nutzung gar keine.
  const selectablePaginated = usageReady ? paginated.filter((tl) => !isBound(tl)) : [];

  const sortedOverview = [...deletableOverview].sort((a, b) => {
    const isAsc = overviewSort.direction === 'asc' ? 1 : -1;
    if (overviewSort.column === 'assetCode') {
      return a.assetCode.localeCompare(b.assetCode) * isAsc;
    } else if (overviewSort.column === 'assetBalance') {
      return (parseFloat(a.assetBalance) - parseFloat(b.assetBalance)) * isAsc;
    } else if (overviewSort.column === 'assetIssuer') {
      return a.assetIssuer.localeCompare(b.assetIssuer) * isAsc;
    }
    return 0;
  });

  const handleToggleFromOverview = (tl) => {
    const stillSelected = selectedTrustlines.filter(item => !(item.assetCode === tl.assetCode && item.assetIssuer === tl.assetIssuer));
    setSelectedTrustlines(stillSelected);
  };

  return (
    <div className="mt-4">
      {/* Menükopf mit Zurück-Button + aktuelle Ansicht */}
      <MenuHeader setMenuSelection={setMenuSelection} menuSelection={menuSelection} />
      {/* Menütitel anzeigen */}
      <h2 className="text-center text-xl font-semibold">{t('trustline:all')}</h2>
      {/* Fortschritt der Löschung an der Spitze */}
      <div className="mb-3">
        <ProgressBar {...delProg} />
        <div className="text-xs text-gray-500 mt-1">
          {t('common:progress.elapsed', { time: formatElapsedMmSs(delElapsedMs) })}
        </div>
      </div>

      { (statusMessages.length > 0 || results.length > 0) && (
        <div className="mt-4 text-sm text-blue-600 dark:text-blue-400">
          {(statusMessages.length ? statusMessages : results).map((msg, idx) => <p key={idx}>{msg}</p>)}
        </div>
      )}
 
      {/* Infoleiste: Wallet, Anzahl, Modusauswahl */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center bg-gray-500 rounded-sm p-3 text-sm mb-4">
        <div className="flex items-center gap-2 text-gray-700 dark:text-gray-300 mb-2 sm:mb-0 flex-wrap">
          <span>{t('trustline:all')}: {trustlines.length}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => onFilterChange('zeroOnly', false)}
              className={`px-3 py-1 rounded-sm border ${!filters.zeroOnly ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}
            >
              Alle anzeigen
            </button>
            <button
              type="button"
              onClick={() => { onFilterChange('zeroOnly', true); onSort('assetBalance'); }}
              className={`px-3 py-1 rounded-sm border ${filters.zeroOnly ? 'bg-blue-600 text-white' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}
            >
              Nur löschbare
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-4 items-center">
          {/* 🗑️ Löschen-Button */}
          {selectedTrustlines.length > 0 && (
            <div className="ml-2">
              <button
                onClick={() => { setPendingAction('delete'); setShowOverviewModal(true); }}
                disabled={!usageReady || deletableOverview.length === 0}
                className="ml-4 px-4 py-1 bg-red-600 text-white rounded-sm hover:bg-red-700"
              >
                {t('trustline:delete')}
              </button>
            </div>
          )}
          <div className="ml-2">
            <button
              type="button"
              onClick={() => { setAddPrefill(null); setShowAddModal(true); setPendingAdd(null); setPendingAction('add'); }}
              className="px-4 py-1 bg-green-600 text-white rounded-sm hover:bg-green-700"
            >
              {t('trustline:add.button')}
            </button>
          </div>
        </div>
      </div>
      <p className="text-sm text-gray-600 dark:text-gray-300 mb-2">
        {t('trustline:onlyZeroBalanceInfo')}
      </p>
      {poolUsage.status === 'loading' && (
        <p className="mb-2 text-sm text-gray-600 dark:text-gray-300" data-testid="pool-usage-loading">{t('trustline:pool.checking')}</p>
      )}
      {poolUsage.status === 'error' && (
        <p className="mb-2 text-sm text-red-700 dark:text-red-300" role="alert">{t('trustline:pool.deleteBlocked')}</p>
      )}
      <PoolTrustlinesPanel
        publicKey={publicKey}
        network={viewNetwork}
        usage={poolUsage}
        onChanged={() => { reloadTrustlinesForCurrentAccount().catch(() => setUsageToken((v) => v + 1)); }}
      />
      <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
        <thead>
          <tr>
            <th className="px-4 py-2 text-left">
              <input
                type="checkbox"
                checked={selectablePaginated.length > 0 && areAllSelected(selectablePaginated, selectedTrustlines)}
                disabled={!usageReady || selectablePaginated.length === 0}
                onChange={(e) => {
                  e.stopPropagation();
                  onToggleAll(selectablePaginated);
                  // UX: Nach "Alle" automatisch Guthaben-Sortierung und nur Guthaben=0 anzeigen
                  onSort('assetBalance');
                  onFilterChange('zeroOnly', true);
                }}
              />
            </th>
            <th
              className="px-4 py-2 cursor-pointer text-left"
              onClick={() => onSort('assetCode')}
            >
              {t('common:asset.code', 'Asset code')}
            </th>
            <th
              className="px-4 py-2 cursor-pointer text-left"
              onClick={() => onSort('assetBalance')}
            >
              {t('common:asset.balance', 'Balance')}
            </th>
            <th
              className="px-4 py-2 cursor-pointer text-left"
              onClick={() => onSort('assetIssuer')}
            >
              {t('common:asset.issuer', 'Issuer')}
            </th>
            <th
              className="px-4 py-2 cursor-pointer text-left"
              onClick={() => onSort('createdAt')}
            >
              {t('common:asset.creationDate', 'Created at')}
            </th>
          </tr>
        </thead>
        <tbody>
          {paginated.map((tl) => {
            const boundPools = boundPoolsOf(tl);
            return (
            <tr key={`${tl.assetCode}__${tl.assetIssuer}`} className="border-b border-gray-200 dark:border-gray-700" data-testid={boundPools ? 'trustline-row-bound' : undefined}>
              <td className="px-4 py-2 text-center align-middle">
                <input
                  type="checkbox"
                  checked={isSelected(tl, selectedTrustlines)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    e.stopPropagation();
                    if (boundPools) return;
                    if (parseFloat(tl.assetBalance) !== 0) {
                      alert(t('trustline:nonZeroBalance'));
                      return;
                    }
                    setSelectedTrustlines(prev => toggleTrustlineSelection(tl, prev));
                  }}
                  disabled={!!boundPools}
                  aria-label={boundPools ? t('trustline:pool.boundCheckbox', { code: tl.assetCode }) : undefined}
                  className={parseFloat(tl.assetBalance) !== 0 || boundPools ? 'opacity-50' : ''}
                  title={boundPools ? t('trustline:pool.boundTitle') : (parseFloat(tl.assetBalance) !== 0 ? t('trustline:nonZeroBalance') : '')}
                />
              </td>
              <td className="px-4 py-2">
                {tl.assetCode}
                {/* Code wie XLM: Abzeichen, Herausgeber in der eigenen Spalte (XLM-Lookalikes 05.12.) */}
                {isNativeLookalike(tl) && <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>}
                {boundPools && (
                  <div className="mt-1 text-xs text-gray-600 dark:text-gray-300" data-testid="trustline-bound-hint">
                    {t('trustline:pool.boundTo')}{' '}
                    {boundPools.map((entry, i) => (
                      <React.Fragment key={entry.poolId}>
                        {i > 0 && ', '}
                        <PoolLink poolId={entry.poolId}>{t('trustline:pool.pair', { pair: poolPairLabel(entry.pool, { nativeLabel: nativeXlmText(t) }) })}</PoolLink>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </td>
              <td className="px-4 py-2">{balanceFmt.format(Number(tl.assetBalance || 0))}</td>
              <td className="px-4 py-2">{tl.assetIssuer}</td>
              <td className="px-4 py-2">{formatLocalDateTime(tl.createdAt) || t('errors:asset.creationDateUnknown', 'Unknown creation date')}</td>
            </tr>
            );
          })}
        </tbody>
      </table>
      
      {selectedTrustlines.length > 0 && (
        <div className="mt-4 flex justify-center">
          <button
            onClick={() => { setPendingAction('delete'); setShowOverviewModal(true); }}
            disabled={!usageReady || deletableOverview.length === 0}
            className="px-4 py-2 bg-red-600 text-white rounded-sm hover:bg-red-700"
          >
            {t('trustline:delete')}
          </button>
        </div>
      )}

      {usageReady && selectedTrustlines.length - deletableOverview.length - boundSelectedCount > 0 && (
        <p className="mb-2 text-sm text-yellow-600 dark:text-yellow-400">
          {t('common:trustlines.skippedDueToBalance', {
            count: selectedTrustlines.length - deletableOverview.length - boundSelectedCount,
          })}
        </p>
      )}
      {boundSelectedCount > 0 && (
        <p className="mb-2 text-sm text-yellow-600 dark:text-yellow-400" data-testid="trustline-bound-skipped">
          {t('trustline:pool.boundSkipped', { count: boundSelectedCount })}
        </p>
      )}

      {showOverviewModal && (
        // Loeschen bestaetigen (Regel 10): Fokus auf Abbrechen unten rechts; die zwei Wege bleiben als Karten im Inhalt.
        // Waehrend ein Job angelegt wird, sind Schliessen und beide Wege gesperrt.
        <DialogShell
          title={t('common:option.confirm.action.title', 'Confirm action')}
          onClose={cancelOverview}
          closeDisabled={prepareBusy}
          size="3xl"
          initialFocusRef={overviewCancelRef}
          testId="trustline-delete-overview"
          actions={(
            <DialogCloseButton buttonRef={overviewCancelRef}>
              {t('common:option.cancel', 'Abbrechen')}
            </DialogCloseButton>
          )}
        >
            <p className="mb-4 text-sm text-gray-700 dark:text-gray-300">
              {t('common:trustlines.deleteConfirm', 'Ausgewählte Trustlines löschen?')}
            </p>

            <table className="w-full text-sm mb-4">
              <thead>
                <tr>
                  <th className="px-2 py-1 cursor-pointer" onClick={() => handleSortOverview('assetCode')}>
                    {t('common:asset.code', 'Asset code')}
                  </th>
                  <th className="px-2 py-1 cursor-pointer" onClick={() => handleSortOverview('assetBalance')}>
                    {t('common:asset.balance', 'Balance')}
                  </th>
                  <th className="px-2 py-1 cursor-pointer" onClick={() => handleSortOverview('assetIssuer')}>
                    {t('common:asset.issuer', 'Issuer')}
                  </th>
                  <th className="px-2 py-1">{t('common:option.delete', 'Delete')}</th>
                </tr>
              </thead>
              <tbody>
                {sortedOverview.map((tl, idx) => (
                  <tr key={idx}>
                    <td className="px-2 py-1"><AssetName asset={tl} label={tl.assetCode} /></td>
                    <td className="px-2 py-1">{balanceFmt.format(Number(tl.assetBalance || 0))}</td>
                    <td className="px-2 py-1 font-mono text-xs break-all">{tl.assetIssuer}</td>
                    <td className="px-2 py-1">
                      <button
                        type="button"
                        className="text-red-600 hover:underline disabled:opacity-50 disabled:no-underline"
                        onClick={() => handleToggleFromOverview(tl)}
                        disabled={prepareBusy}
                      >
                        {t('common:option.delete', 'Delete')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-6">
              <p className="text-sm text-red-700 dark:text-red-300 mb-3">
                {t('common:trustlines.deleteConfirm', 'Ausgewählte Trustlines löschen?')}
              </p>
              {!usageReady && (
                <p className="mb-3 text-sm text-gray-600 dark:text-gray-300" data-testid="overview-pool-checking">
                  {t(poolUsage.status === 'error' ? 'trustline:pool.deleteBlocked' : 'trustline:pool.checking')}
                </p>
              )}
              <SignModeChoice
                t={t}
                busy={prepareBusy || !usageReady || deletableOverview.length === 0}
                onDirect={() => {
                  setShowOverviewModal(false);
                  setPendingAction('delete');
                  setShowSecretModal(true);
                }}
                onPrepare={() => handlePrepareMultisig('delete')}
              />
            </div>
        </DialogShell>
      )}

      {showAddModal && (
        <AddTrustlineModal
          initialCode={addPrefill?.code}
          initialIssuer={addPrefill?.issuer}
          onSubmit={(payload) => {
            setPendingAdd(payload);
            setPendingAction('add');
            setShowAddModal(false);
            // Auswahl nur, wenn kein einzelner Signer die changeTrust-Schwelle allein erreicht.
            if (needsMultipleSignatures(accountInfo, requiredThreshold)) setShowAddChoice(true);
            else setShowSecretModal(true);
          }}
          onCancel={() => { setShowAddModal(false); setPendingAdd(null); setPendingAction(null); }}
        />
      )}

      {showAddChoice && pendingAdd && (
        <DialogShell
          title={t('trustline:add.title')}
          onClose={cancelAddChoice}
          closeDisabled={prepareBusy}
          size="xl"
          initialFocusRef={addChoiceCancelRef}
          testId="trustline-add-choice"
          actions={(
            <DialogCloseButton buttonRef={addChoiceCancelRef}>
              {t('common:option.cancel', 'Abbrechen')}
            </DialogCloseButton>
          )}
        >
            <p className="mb-4 text-sm text-gray-700 dark:text-gray-300 break-all">
              <span className="font-semibold">{String(pendingAdd.code ?? '').trim()}</span>
              {' '}
              <span className="font-mono text-xs">{String(pendingAdd.issuer ?? '').trim()}</span>
            </p>
            <SignModeChoice
              t={t}
              busy={prepareBusy}
              onDirect={() => {
                setShowAddChoice(false);
                setPendingAction('add');
                setShowSecretModal(true);
              }}
              onPrepare={() => handlePrepareMultisig('add')}
            />
        </DialogShell>
      )}

      {showSecretModal && (
        <SecretKeyModal
          onConfirm={(collected, remember) => {
            if (pendingAction === 'add') {
              handleCreateTrustline(collected, remember);
            } else {
              handleDeleteReal(collected.map((s) => s.keypair), { collected, remember });
            }
          }}
          onCancel={() => { setShowSecretModal(false); setPendingAction(null); }}
          errorMessage={modalError}
          isProcessing={isProcessing}               // ⬅️ Fortschritt aktiv?
          deleteProgress={deleteProgress}           // ⬅️ Aktueller Fortschritt
          thresholds={thresholdsForModal}
          signers={signersForModal}
          operationType="changeTrust"
          network={viewNetwork}
          requiredThreshold={requiredThreshold}
          account={accountInfo}
        />
      )}

      {isProcessing && (
        <p className="text-blue-600 text-sm mt-2">{t('common:main.processing')}</p>
      )}
      {isProcessing && deleteProgress && (
        <p className="text-sm text-blue-500 mt-2">
          {t('common:trustlines.deleted.deletingProgress', {
            current: deleteProgress.current,
            total: deleteProgress.total,
          })}
        </p>
      )}
      <ErrorModal
        message={errorMessage}
        onClose={() => setErrorMessage('')}
      />
      {preparedTx && (
        <MultisigPrepareDialog
          open={!!preparedTx}
          onClose={() => setPreparedTx(null)}
          hash={preparedTx.hash}
          xdr={preparedTx.xdr}
          summary={preparedTx.summary}
          jobStatus={preparedTx.status}
          submitReason={preparedTx.submitReason}
          outcomeNoId={!!preparedTx.outcomeNoId}
        />
      )}
  </div>
  );
}

export default ListTrustlines;
