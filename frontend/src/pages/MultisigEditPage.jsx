import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { passphraseFor, readStoredNetworkId } from '../config/networks.js';
import { assertFlowNetwork, useGlobalNetwork } from '../utils/globalNetwork.js';
import { useTranslation } from 'react-i18next';
import { JOB_CREATE_TIMEOUT_MS } from '../utils/multisig/jobCreateTimeout.js';
import DialogShell, { DialogCloseButton } from '../components/ui/DialogShell.jsx';
import { btnClass } from '../components/ui/buttonStyles.js';
import SecretKeyModal from '../components/SecretKeyModal.jsx';
import MultiSigHelpDialog from '../components/multisig/MultiSigHelpDialog.jsx';
import MultisigPrepareDialog from '../components/MultisigPrepareDialog.jsx';
import { submitReasonText } from '../utils/multisig/submitReason.js';
import { readCreatedJobId } from '../utils/multisig/jobId.js';
import MultisigConfigForm from '../components/multisig/MultisigConfigForm.jsx';
import { getHorizonServerForNetwork } from '../utils/stellar/stellarUtils.js';
import { getRequiredThreshold } from '../utils/getRequiredThreshold.js';
import { getMultisigTxTimeout } from '../utils/getMultisigTxTimeout.js';
import { validateMultisigConfig } from '../utils/validateMultisigConfig.js';
import { getMultisigSafetyCheck } from '../utils/getMultisigSafetyCheck.js';
import { Operation, TransactionBuilder, StrKey } from '@stellar/stellar-sdk';
import { findInvalidSignerKey, isInteractiveSigner, isValidSignerKey } from '../utils/signers/signerRules.js';
import { needsMultipleSignatures } from '../utils/stellar/isMultisigAccount.js';
import { apiUrl } from '../utils/apiBase.js';
import { backendErrorMessage } from '../utils/multisigErrors.js';
import { useRecentWalletOptions } from '../utils/useRecentWalletOptions.js';
import { getLockEpoch, getSessionSecret, rememberAfterSuccess } from '../utils/sessionSecrets.js';
import { useSettings } from '../utils/useSettings.js';
import { formatValidUntil } from '../utils/multisig/formatValidUntil.js';
import { resolveFeePerOp } from '../utils/stellar/fees.js';
import { txHashHex } from '../utils/stellar/txHash.js';
import { keypairFromSecret } from '../utils/signers/keyMaterial.js';
import { attachSignatures, toCollectedSigner } from '../utils/signers/signTransaction.js';
import { formatErrorForUi } from '../utils/formatErrorForUi.js';
import useOperationGuard from '../utils/useOperationGuard.js';
import {
  ESTIMATED_FEE_PER_OP_STROOPS, checkSignerReserve, hasReadableReserveData, loadBaseReserveStroops, newSignerKeys, planSetOptionsOps,
} from '../utils/multisig/signerReserve.js';
import { BASE_RESERVE_STROOPS } from '../utils/stellar/liquidityChecks.js';
import { fromStroops } from '../utils/stellar/liquidityPools.js';
import { formatAmount, numberLocale } from '../utils/amountFormat.js';

// Felder fuer die Reserve-Pruefung aus einem frisch geladenen Konto uebernehmen, Signer und Schwellen (Eingaben) nicht
// (Review D5-1, D5-9). Nur fuer dasselbe Konto.
function mergeReserveFields(prev, acct, pk) {
  if (!prev || !acct || (prev.account_id || prev.id) !== pk) return prev;
  return {
    ...prev,
    balances: acct.balances,
    subentry_count: acct.subentry_count,
    num_sponsoring: acct.num_sponsoring,
    num_sponsored: acct.num_sponsored,
  };
}

// Same rationale as SendPaymentPage.jsx: a transaction that gets submitted
// immediately after signing (test-mode direct submit) only needs to survive
// the round-trip to Horizon, but one prepared for a distributed, asynchronous
// multisig job (handlePrepareMultisig) must stay valid long enough for other
// signers to load, sign, and merge it - governed by the user's configured
// multisigTimeoutSeconds (default 24h) instead.
const LOCAL_SUBMIT_TIMEOUT_SECONDS = 180;

function clampByte(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(255, Math.trunc(v)));
}

// Nur Anzeige: Das Netz dieser Seite ist das globale Netz (Wallet-Kopf), es gibt
// keinen eigenen Schalter mehr. So stammen Konto und Transaktion immer aus dem
// Netz, das auch der Wallet-Kopf und die Kopfleiste zeigen.
function NetworkInfo({ value }) {
  const { t } = useTranslation(['common']);
  const isTestnet = value === 'TESTNET';
  return (
    <div
      data-testid="multisig-edit-network"
      className={`flex flex-wrap items-center gap-3 mb-4 p-2 border rounded-sm ${isTestnet ? 'border-yellow-500 ring-1 ring-yellow-400' : ''}`}
    >
      <span
        data-testid="multisig-edit-network-badge"
        className={`inline-block text-white text-xs font-semibold px-2 py-0.5 rounded-sm ${isTestnet ? 'bg-yellow-500' : 'bg-emerald-600'}`}
      >
        {isTestnet ? t('common:badges.testnet') : t('common:badges.mainnet')}
      </span>
      <span className="text-xs text-gray-600 dark:text-gray-400">{t('common:multisigEdit.networkHint')}</span>
    </div>
  );
}

export default function MultisigEditPage({ defaultPublicKey = '' }) {
  const { t, i18n } = useTranslation(['network', 'common', 'multisigConfig', 'publicKey', 'multisig', 'glossary']);
  const { recentWalletOptions, removeRecentWalletOption, clearRecentWalletOptions } = useRecentWalletOptions();
  const { multisigTimeoutSeconds } = useSettings();

  const [network] = useGlobalNetwork();
  // Server, Konto und Passphrase aus demselben Netz.
  const server = useMemo(() => getHorizonServerForNetwork(network), [network]);
  const passphrase = passphraseFor(network);

  // use global wallet (defaultPublicKey) from header; no local input
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [showSecretModal, setShowSecretModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const confirmCancelRef = useRef(null);
  // Job anlegen laeuft (Review DC-3): Knoepfe und Schliessen gesperrt, ein zweiter Klick legt keinen zweiten Job an.
  const [jobBusy, setJobBusy] = useState(false);
  // Senden der Aenderungen (nicht das Laden des Kontos), fuer den Navigationswaechter
  const [submitting, setSubmitting] = useState(false);
  // Buendel 5 Teil A: Senden oder Job bauen laeuft: vor dem Verlassen nachfragen
  useOperationGuard(submitting || jobBusy);
  const jobBusyRef = useRef(false);
  // Zuletzt beim Bauen gelesen: Base Reserve des Netzes und Fee je Operation (fuer die Anzeige, Review D5-1/D5-2)
  const [ledgerBaseReserve, setLedgerBaseReserve] = useState(null);
  const [lastFeePerOp, setLastFeePerOp] = useState(null);
  // Ansicht steht noch? Haengt sie mitten im Ablauf aus (Kontowechsel, Trotzdem verlassen), wird nichts mehr
  // gesendet, kein Job angelegt und nichts gemerkt (AGENTS.md Regel 10, Review AB-4).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const cancelConfirmModal = () => { setShowConfirmModal(false); setPendingAction(null); };
  const [preparedTx, setPreparedTx] = useState(null);
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [currentAccount, setCurrentAccount] = useState(null); // Snapshot der aktuellen Kettenwerte fürs Signieren

  // Account state
  const [masterWeight, setMasterWeight] = useState(1);
  const [signers, setSigners] = useState([]); // [{key, weight}], excludes master
  // Startwerte = Stellar-Default eines neuen Kontos; nach dem Laden gelten die On-Chain-Werte.
  const [lowT, setLowT] = useState(0);
  const [medT, setMedT] = useState(0);
  const [highT, setHighT] = useState(0);
  const thresholdsForModal = useMemo(() => ({
    low_threshold: clampByte(lowT),
    med_threshold: clampByte(medT),
    high_threshold: clampByte(highT),
  }), [lowT, medT, highT]);
  const signersForModal = useMemo(() => {
    const pk = (defaultPublicKey || '').trim();
    const master = pk ? [{ public_key: pk, weight: clampByte(masterWeight) }] : [];
    const others = (signers || []).map((s) => ({
      public_key: (s.key || '').trim(),
      weight: clampByte(s.weight),
    })).filter((s) => !!s.public_key);
    return [...master, ...others];
  }, [defaultPublicKey, masterWeight, signers]);

  const getSessionSecretForAccount = useCallback(async (pk) => {
    if (!pk) return '';
    return getSessionSecret(pk, pk);
  }, []);
  const requiredThreshold = useMemo(
    () => getRequiredThreshold('setOptions', currentAccount?.thresholds || thresholdsForModal),
    [currentAccount, thresholdsForModal]
  );
  // ADR 0007 wie in den anderen Ablaeufen: Den Job gibt es nur, wenn kein einzelner Signer die High-Schwelle allein
  // erreicht. Massgeblich ist das Konto im Netz vor der Aenderung (das Netz prueft die aktuellen Schwellen). Ohne
  // geladenen Kontostand beide Wege wie bisher.
  const offerJob = useMemo(
    () => !currentAccount || needsMultipleSignatures(currentAccount, requiredThreshold),
    [currentAccount, requiredThreshold]
  );

  const sumWeights = useMemo(() => {
    const sw = signers.reduce((acc, s) => acc + clampByte(s.weight || 0), 0) + clampByte(masterWeight);
    return sw;
  }, [signers, masterWeight]);

  const thLowErr = lowT > sumWeights;
  const thMedErr = medT > sumWeights;
  const thHighErr = highT > sumWeights;
  const safetyCheck = useMemo(() => {
    return getMultisigSafetyCheck({
      t,
      currentAccount,
      defaultPublicKey,
      masterWeight,
      signers,
      thresholds: {
        low: lowT,
        med: medT,
        high: highT,
      },
    });
  }, [currentAccount, defaultPublicKey, highT, lowT, masterWeight, medT, signers, t]);
  const hasSafetyErrors = safetyCheck.errors.length > 0;
  // Buendel 5 Teil D: Reserve fuer neue Signer plus Fee gegen verfuegbares XLM (Schaetzung der Fee mit der
  // Mindestgebuehr je moeglicher Operation; beim Bauen wird mit frischem Konto und echter Fee erneut geprueft).
  // Operationen gezaehlt wie beim Bauen (planSetOptionsOps, Review D5-4), Fee je Operation die letzte echte aus dem
  // Bauen, sonst die Mindestgebuehr; Base Reserve die zuletzt vom Ledger gelesene (Review D5-2). Mit lesbaren
  // Kontodaten zaehlt auch ohne neue Signer die Fee (Review D5-3), sonst sperrt erst das Bauen.
  const reserveCheck = useMemo(() => {
    const pk = (defaultPublicKey || '').trim();
    const planned = (signers || []).map((s) => ({ key: (s.key || '').trim(), weight: clampByte(s.weight) }))
      .filter((s) => s.key && isValidSignerKey(s.key));
    const added = newSignerKeys(currentAccount, planned);
    const plannedMap = new Map(planned.map((p) => [p.key, p.weight]));
    const currentSigners = new Map((currentAccount?.signers || [])
      .filter((sg) => sg.key !== pk && isInteractiveSigner(sg)).map((sg) => [sg.key, clampByte(sg.weight)]));
    const currentMaster = clampByte((currentAccount?.signers || []).find((sg) => sg.key === pk)?.weight ?? 1);
    const ops = currentAccount
      ? planSetOptionsOps({
        currentMaster,
        plannedMaster: clampByte(masterWeight),
        currentSigners,
        plannedSigners: plannedMap,
        currentThresholds: currentAccount.thresholds,
        plannedThresholds: { low: clampByte(lowT), med: clampByte(medT), high: clampByte(highT) },
      }).length
      : planned.length * 2 + 3;
    const feePerOp = lastFeePerOp && lastFeePerOp > ESTIMATED_FEE_PER_OP_STROOPS ? lastFeePerOp : ESTIMATED_FEE_PER_OP_STROOPS;
    return checkSignerReserve(currentAccount, {
      newSigners: added.length,
      feeStroops: feePerOp * BigInt(ops),
      baseReserve: ledgerBaseReserve || BASE_RESERVE_STROOPS,
      requireFee: hasReadableReserveData(currentAccount),
    });
  }, [currentAccount, defaultPublicKey, highT, lastFeePerOp, ledgerBaseReserve, lowT, masterWeight, medT, signers]);
  const reserveBlocked = reserveCheck.status !== 'ok';
  // Text zur Reserve-Pruefung: Betraege nach Sprache formatiert (Review D5-6), Fee getrennt genannt; die Anzeige vor
  // dem Bauen rechnet mit geschaetzter Fee und sagt das (ca.), das Bauen mit der echten (Review D5-5).
  const reserveText = useCallback((check, { estimate }) => {
    if (check.status === 'unknown') return t('common:multisigEdit.reserve.unknown');
    const locale = numberLocale(i18n);
    const xlm = (stroops) => formatAmount(fromStroops(stroops), locale);
    const values = { count: check.newSigners, reserve: xlm(check.reserve), fee: xlm(check.fee), available: xlm(check.available), missing: xlm(check.missing) };
    const base = check.newSigners > 0 ? 'insufficient' : 'feeInsufficient';
    return t(`common:multisigEdit.reserve.${base}${estimate ? 'Estimate' : ''}`, values);
  }, [i18n, t]);
  const hasLockoutRisks = safetyCheck.risks.length > 0;
  const saveBlockedByRisk = hasLockoutRisks && !riskAcknowledged;

  // Load account. Nur das Ergebnis des letzten Aufrufs zaehlt: Nach schnellem
  // Netzwechsel (A -> B -> A) darf ein spaet eintreffendes Konto aus B nicht die
  // Werte fuer A ueberschreiben.
  const loadRequestRef = useRef(0);
  const loadAccount = useCallback(async () => {
    const pk = (defaultPublicKey || '').trim();
    if (!pk) return;
    const requestId = ++loadRequestRef.current;
    setLoading(true);
    setError('');
    setInfo('');
    setCurrentAccount(null);
    try {
      const acct = await server.loadAccount(pk);
      if (loadRequestRef.current !== requestId) return;
      setCurrentAccount(acct);
      const ms = (acct.signers || []).find(s => s.key === pk);
      const others = (acct.signers || []).filter(s => s.key !== pk && isInteractiveSigner(s));
      setMasterWeight(clampByte(ms?.weight ?? 1));
      setSigners(others.map(s => ({ key: s.key, weight: clampByte(s.weight || 0) })));
      // Immer die tatsächlichen On-Chain-Werte anzeigen (neues Konto: 0/0/0), kein Fallback.
      setLowT(clampByte(acct.thresholds?.low_threshold ?? 0));
      setMedT(clampByte(acct.thresholds?.med_threshold ?? 0));
      setHighT(clampByte(acct.thresholds?.high_threshold ?? 0));
      setInfo(t('common:multisigEdit.loaded', { count: others.length }));
    } catch (e) {
      if (loadRequestRef.current !== requestId) return;
      setError(String(e?.message || e));
    } finally {
      if (loadRequestRef.current === requestId) setLoading(false);
    }
  }, [defaultPublicKey, server, t]);

  // Globaler Netzwechsel bei offener Seite: Eingaben fuer das alte Netz (Signer,
  // Gewichte, Thresholds) nicht auf das neue Netz anwenden. Seite auf Standard
  // zuruecksetzen, offene Dialoge schliessen; der Effekt darunter laedt danach das
  // Konto aus dem neuen Netz. Muss vor dem Lade-Effekt stehen.
  const [networkNotice, setNetworkNotice] = useState('');
  const lastNetworkRef = useRef(network);
  useEffect(() => {
    if (lastNetworkRef.current === network) return;
    lastNetworkRef.current = network;
    loadRequestRef.current += 1; // laufendes Laden aus dem alten Netz verwerfen
    setCurrentAccount(null);
    setLedgerBaseReserve(null);
    setLastFeePerOp(null);
    setMasterWeight(1);
    setSigners([]);
    setLowT(0);
    setMedT(0);
    setHighT(0);
    setShowConfirmModal(false);
    setShowSecretModal(false);
    setPendingAction(null);
    setRiskAcknowledged(false);
    setError('');
    setInfo('');
    setLoading(false);
    setNetworkNotice(t('common:multisigEdit.networkChanged'));
  }, [network, t]);

  useEffect(() => {
    if (defaultPublicKey) loadAccount();
  }, [defaultPublicKey, network, loadAccount]);

  // Editing handlers
  function updateSignerKey(i, val) {
    const arr = [...signers];
    arr[i] = { ...arr[i], key: (val || '').trim() };
    setSigners(arr);
  }
  function updateSignerWeight(i, val) {
    const arr = [...signers];
    arr[i] = { ...arr[i], weight: clampByte(val) };
    setSigners(arr);
  }
  function removeSignerRow(i) {
    setSigners(prev => prev.filter((_, idx) => idx !== i));
  }
  function handleSignerCountChange(val) {
    const next = Math.max(0, Math.min(20, Number(val) || 0));
    setSigners((prev) => {
      if (prev.length === next) return prev;
      if (prev.length < next) {
        return [...prev, ...Array.from({ length: next - prev.length }, () => ({ key: '', weight: 1 }))];
      }
      return prev.slice(0, next);
    });
  }

  // Build and submit transaction
  const buildSetOptionsTx = useCallback(async (collectedSigners, { signTx = false, requireSigners = false, immediateSubmit = false } = {}) => {
    const pk = (defaultPublicKey || '').trim();
    if (!pk) { throw new Error(t('publicKey:invalid')); }
    // Netz der Seite muss das gespeicherte globale Netz sein (sonst stammten
    // Eingaben und Konto aus einem anderen Netz als die Transaktion).
    if (readStoredNetworkId() !== network) {
      throw new Error(t('common:multisigEdit.networkChanged'));
    }
    if (hasSafetyErrors) {
      throw new Error('submitTransaction.failed:' + 'multisig.invalidConfig');
    }
    // Ungueltige Signer nie stillschweigend weglassen (auch nicht ueber andere Aufrufwege).
    if (findInvalidSignerKey(signers)) {
      throw new Error(t('common:multisigEdit.validation.signerKeyInvalid'));
    }

    const acct = await server.loadAccount(pk);
    const required = getRequiredThreshold('setOptions', acct.thresholds) || clampByte(acct.thresholds?.high_threshold ?? highT);
    const current = Array.isArray(collectedSigners)
      ? collectedSigners.reduce((acc, s) => acc + clampByte(s?.weight || 0), 0)
      : 0;
    if (requireSigners && current <= 0) {
      throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
    }
    if (requireSigners && current < required) {
      throw Object.assign(new Error('submitTransaction.failed:multisig.insufficientWeight'), { required, current });
    }
    const fee = await resolveFeePerOp(server, { deferred: !immediateSubmit });
    // Base Reserve vom Ledger (Review D5-2); nicht lesbar: nichts bauen (fail-closed).
    let baseReserve;
    try {
      baseReserve = await loadBaseReserveStroops(server);
    } catch {
      throw new Error(t('common:multisigEdit.reserve.baseUnavailable'));
    }
    // Anzeige mit dem frischen Stand nachfuehren, damit sie nach einer Sperre nicht wieder freigibt (Review D5-1).
    setCurrentAccount((prev) => mergeReserveFields(prev, acct, pk));
    setLedgerBaseReserve(baseReserve);
    setLastFeePerOp(BigInt(Math.max(0, Math.trunc(Number(fee) || 0))));

    const currentMaster = (acct.signers || []).find(s => s.key === pk)?.weight ?? 1;
    const currentMap = new Map();
    (acct.signers || []).forEach(s => { if (s.key !== pk && isInteractiveSigner(s)) currentMap.set(s.key, s.weight); });
    const plannedMap = new Map();
    (signers || []).forEach(s => { const k = (s.key || '').trim(); if (k && isValidSignerKey(k)) plannedMap.set(k, clampByte(s.weight)); });
    const plannedMaster = clampByte(masterWeight);
    const plannedThresholds = { low: clampByte(lowT), med: clampByte(medT), high: clampByte(highT) };

    const plannedSigners = [
      { key: pk, weight: plannedMaster },
      ...Array.from(plannedMap.entries()).map(([key, weight]) => ({ key, weight })),
    ];
    const sanity = validateMultisigConfig(plannedSigners, plannedThresholds);
    if (!sanity.valid) {
      if (import.meta.env.MODE !== 'production') {
        console.warn('multisig invalid config', { reason: sanity.reason, thresholds: plannedThresholds, signers: plannedSigners });
      }
      throw new Error('submitTransaction.failed:' + 'multisig.invalidConfig');
    }

    const sumW = clampByte(plannedMaster) + Array.from(plannedMap.values()).reduce((a, b) => a + clampByte(b), 0);
    if (plannedThresholds.low > sumW || plannedThresholds.med > sumW || plannedThresholds.high > sumW) {
      throw new Error(t('common:multisigEdit.error.thresholdTooHigh'));
    }

    const txb = new TransactionBuilder(acct, { fee, networkPassphrase: passphrase });
    // Reihenfolge in planSetOptionsOps: Master hoch, hinzufuegen/erhoehen, entfernen/senken, Schwellen, Master runter.
    // Die Reserve-Pruefung setzt "zuerst hinzufuegen" voraus.
    planSetOptionsOps({
      currentMaster: clampByte(currentMaster),
      plannedMaster,
      currentSigners: currentMap,
      plannedSigners: plannedMap,
      currentThresholds: acct.thresholds,
      plannedThresholds,
    }).forEach((opts) => txb.addOperation(Operation.setOptions(opts)));

    const txTimeout = getMultisigTxTimeout({
      immediateSubmit,
      localSubmitTimeoutSeconds: LOCAL_SUBMIT_TIMEOUT_SECONDS,
      multisigTimeoutSeconds,
    });
    const tx = txb.setTimeout(txTimeout).build();
    // Buendel 5 Teil D: mit frischem Konto und echter Fee vor dem Signieren (direkt und Job), fail-closed
    const fresh = checkSignerReserve(acct, {
      newSigners: newSignerKeys(acct, Array.from(plannedMap.entries()).map(([key, weight]) => ({ key, weight }))).length,
      feeStroops: BigInt(tx.fee),
      baseReserve,
      requireFee: true,
    });
    if (fresh.status !== 'ok') throw new Error(reserveText(fresh, { estimate: false }));
    // Nach den Horizon-Aufrufen und vor dem Signieren erneut: gilt das Netz noch? Auch ohne
    // Signatur (Job), damit kein Ergebnis des alten Netzes herauskommt.
    assertFlowNetwork(network, t('createAccount:networkChanged.funderAborted'));
    if (signTx && Array.isArray(collectedSigners) && collectedSigners.length > 0) {
      // K3: Signierfehler werfen statt verschlucken.
      attachSignatures(tx, collectedSigners);
      if (import.meta.env.MODE !== 'production') {
        console.debug('multisig setOptions signing', {
          required,
          current,
          signers: (collectedSigners || []).map((s) => ({ publicKey: s.publicKey, weight: s.weight })),
        });
      }
    }
    return { tx, plannedThresholds, plannedMaster, plannedSigners, currentMaster: clampByte(currentMaster) };
  }, [defaultPublicKey, hasSafetyErrors, highT, lowT, masterWeight, medT, multisigTimeoutSeconds, network, passphrase, reserveText, server, signers, t]);

  async function submitChanges(collectedSigners, remember = false) {
    const lockEpoch = getLockEpoch();
    setShowSecretModal(false);
    setLoading(true);
    setSubmitting(true);
    setError('');
    setInfo('');
    try {
      const planned = buildPlannedChanges();
      const { tx } = await buildSetOptionsTx(collectedSigners, { signTx: true, requireSigners: true, immediateSubmit: true });
      if (!mountedRef.current) return;
      const res = await server.submitTransaction(tx);
      // Gesendet, aber ausgehaengt: niemand sieht das Ergebnis, nichts merken.
      if (!mountedRef.current) return;
      const savedText = t('common:multisigEdit.saved', { hash: res?.hash || res?.id || '' });
      setInfo(savedText);
      // Gespeichert: Keys merken, wenn der Haken gesetzt war. Ein Key, der gerade entfernt wurde, wird im
      // Key-Dialog nicht mehr vorbelegt (nur aktuelle Signer mit Gewicht).
      if (await rememberAfterSuccess(defaultPublicKey, collectedSigners, remember, network, lockEpoch) === 'insecure') {
        setInfo(`${savedText} ${t('secretKey:remember.insecureContextError')}`);
      }
      // Update local snapshot so new signers/weights are recognized for further actions
      const pk = (defaultPublicKey || '').trim();
      const updatedSigners = [
        { key: pk, weight: clampByte(masterWeight) },
        ...signers.map((s) => ({ key: (s.key || '').trim(), weight: clampByte(s.weight) })).filter((s) => s.key),
      ];
      const specialSigners = (currentAccount?.signers || [])
        .filter((s) => !isInteractiveSigner(s))
        .map((s) => ({ key: s.key, weight: clampByte(s.weight || 0), type: s.type }));
      setCurrentAccount({
        account_id: pk,
        signers: [...updatedSigners, ...specialSigners],
        thresholds: {
          low_threshold: clampByte(planned.thresholds.low),
          med_threshold: clampByte(planned.thresholds.med),
          high_threshold: clampByte(planned.thresholds.high),
        },
      });
      // Salden fuer die Reserve-Pruefung im Hintergrund nachladen, sonst meldet die naechste Aenderung "Kontodaten
      // fehlen" (Review D5-9). Scheitert das, bleibt es bei diesem Hinweis (fail-closed).
      server.loadAccount(pk)
        .then((freshAcct) => { if (mountedRef.current) setCurrentAccount((prev) => mergeReserveFields(prev, freshAcct, pk)); })
        .catch(() => {});
    } catch (e) {
      const msg = String(e?.message || e);
      // Horizon liefert den Grund nur in result_codes, nicht in der Meldung des SDK.
      const codes = e?.response?.data?.extras?.result_codes;
      const opCodes = Array.isArray(codes?.operations) ? codes.operations : [];
      const txCode = typeof codes?.transaction === 'string' ? codes.transaction : '';
      if (opCodes.includes('op_low_reserve')) {
        setError(t('errors:submitTransaction.failed.multisig.lowReserve'));
      } else if (msg.includes('tx_bad_auth') || txCode.startsWith('tx_bad_auth')) {
        setError(t('errors:submitTransaction.failed.multisig.txBadAuth'));
      } else {
        // Schluessel mit Praefix submitTransaction.failed: (z. B. signingFailed, insufficientWeight)
        // uebersetzt anzeigen wie auf den anderen Seiten, nicht als rohen Schluessel.
        setError(formatErrorForUi(t, e));
      }
    } finally {
      setLoading(false);
      setSubmitting(false);
    }
  }

  function handleSave() {
    setNetworkNotice('');
    const pk = (defaultPublicKey || '').trim();
    if (!StrKey.isValidEd25519PublicKey(pk)) {
      setError(t('publicKey:invalid'));
      return;
    }
    if (hasSafetyErrors) {
      setError(t('common:multisigEdit.error.safetyBlocked'));
      return;
    }
    // validate signer keys (optional: allow empty rows)
    if (findInvalidSignerKey(signers)) {
      setError(t('common:multisigEdit.validation.signerKeyInvalid'));
      return;
    }
    setPendingAction('save');
    setRiskAcknowledged(false);
    setShowConfirmModal(true);
  }

  const handleConfirmTestMode = useCallback(() => {
    if (hasSafetyErrors) {
      setError(t('common:multisigEdit.error.safetyBlocked'));
      return;
    }
    if (saveBlockedByRisk) return;
    setShowConfirmModal(false);
    setShowSecretModal(true);
  }, [hasSafetyErrors, saveBlockedByRisk, t]);

  const prepareMultisigJob = useCallback(async () => {
    if (hasSafetyErrors) {
      setError(t('common:multisigEdit.error.safetyBlocked'));
      return;
    }
    if (saveBlockedByRisk) return;
    try {
      const { tx, plannedThresholds, plannedMaster, plannedSigners, currentMaster } = await buildSetOptionsTx(null, { signTx: false, requireSigners: false });
      if (!mountedRef.current) return;
      const hashHex = txHashHex(tx);
      let preparedTx = tx;
      const pk = (defaultPublicKey || '').trim();
      const initialCollected = [];
      const sessionSecret = await getSessionSecretForAccount(pk);
      if (!mountedRef.current) return;
      // Zwischen Bau und hier lag ein await: Netz noch das des Ablaufs?
      assertFlowNetwork(network, t('createAccount:networkChanged.funderAborted'));
      if (sessionSecret) {
        // Bewusst optional (Plan 8.2, Stelle 9): Die Erstsignatur mit dem gemerkten Key ist Komfort.
        // Scheitert sie, wird der Job unsigniert angelegt, initialCollected bleibt leer, und jeder
        // Signer signiert im Job-Detail. attachSignatures laesst preparedTx dann unveraendert.
        try {
          const kp = keypairFromSecret(sessionSecret);
          attachSignatures(preparedTx, [toCollectedSigner(kp)]);
          // Gewicht laut aktuellem Konto, nicht laut Plan: Die Signatur zaehlt fuer die Schwelle von heute
          // (nur Hinweis ans Backend, das live prueft).
          initialCollected.push({ publicKey: kp.publicKey(), weight: currentMaster });
        } catch (e) {
          console.warn('Session secret sign failed', e);
        }
      }
      const xdr = preparedTx.toXDR();
      let job = null;
      // Zeitlimit (DC-3): Ohne Antwort ist offen, ob der Job angelegt wurde; Hinweis auf die Job-Liste statt still neu.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), JOB_CREATE_TIMEOUT_MS);
      try {
        const r = await fetch(apiUrl('multisig/jobs'), {
          method: 'POST',
          signal: controller.signal,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            network: network === 'TESTNET' ? 'testnet' : 'public',
            accountId: (defaultPublicKey || '').trim(),
            txXdr: xdr,
            signers: plannedSigners.map((s) => ({ publicKey: s.key, weight: s.weight })),
            requiredWeight: plannedThresholds?.med ?? null,
            clientCollected: initialCollected,
          }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          if (data?.error === 'timebound_too_long') {
            throw new Error(t('multisig:errors.timeboundTooLong', {
              maxDays: Math.round((data?.maxAllowedSeconds || 604800) / 86400),
              defaultValue: 'Das Zeitfenster ist zu lang. Bitte die Multisig-Timeout-Einstellung auf maximal {{maxDays}} Tage reduzieren.',
            }));
          }
          throw new Error(backendErrorMessage(data?.error, 'multisig.jobs.create_failed'));
        }
        job = data;
      } catch (err) {
        if (!mountedRef.current) return;
        setError(controller.signal.aborted ? t('multisig:errors.jobCreateTimeout') : formatErrorForUi(t, err));
        return;
      } finally {
        clearTimeout(timer);
      }
      if (!mountedRef.current) return;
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
        // R-2: Erreicht die Erstsignatur die Schwelle, sendet das Backend beim Anlegen.
        status: outcomeNoId ? '' : (job?.status || ''),
        submitReason: outcomeNoId ? '' : submitReasonText(job?.submittedResult),
        summary: {
          title: t('multisig:prepare.title'),
          subtitle: t('multisig:prepare.subtitle'),
          items: [
            { label: t('publicKey:source', 'Quelle'), value: (defaultPublicKey || '').trim() },
            { label: t('multisigConfig:masterWeight'), value: String(plannedMaster) },
            { label: t('multisigConfig:thresholdLow'), value: String(plannedThresholds.low) },
            { label: t('multisigConfig:thresholdMed'), value: String(plannedThresholds.med) },
            { label: t('multisigConfig:thresholdHigh'), value: String(plannedThresholds.high) },
            { label: t('multisigEdit:signers', 'Signer'), value: String(plannedSigners.length) },
            { label: t('common:networkLabel', 'Netzwerk'), value: network },
            { label: t('multisig:detail.validUntil.label', 'Gültig bis'), value: formatValidUntil(tx?.timeBounds?.maxTime, i18n.language, t) },
            jobId ? { label: t('multisig:detail.idLabel', 'Job-ID'), value: jobId } : null,
            // Review D5-13: Reserve jetzt geprueft, beim Einreichen zaehlt der dann aktuelle Stand
            { label: t('common:multisigEdit.reserve.jobNoteLabel'), value: t('common:multisigEdit.reserve.jobNote') },
          ].filter(Boolean),
        },
      });
    } catch (err) {
      setError(formatErrorForUi(t, err));
    } finally {
      setShowConfirmModal(false);
    }
  }, [buildSetOptionsTx, defaultPublicKey, getSessionSecretForAccount, hasSafetyErrors, i18n.language, network, saveBlockedByRisk, t]);

  const handlePrepareMultisig = useCallback(async () => {
    if (jobBusyRef.current) return;
    jobBusyRef.current = true;
    setJobBusy(true);
    try {
      await prepareMultisigJob();
    } finally {
      jobBusyRef.current = false;
      setJobBusy(false);
    }
  }, [prepareMultisigJob]);

  const buildPlannedChanges = useCallback(() => {
    const pk = (defaultPublicKey || '').trim();
    const plannedMap = new Map();
    (signers || []).forEach(s => { const k = (s.key || '').trim(); if (k && isValidSignerKey(k)) plannedMap.set(k, clampByte(s.weight)); });
    const plannedThresholds = { low: clampByte(lowT), med: clampByte(medT), high: clampByte(highT) };
    const currentMaster = clampByte(masterWeight);
    const changes = [];
    changes.push({ type: 'set_threshold', thresholds: plannedThresholds });
    changes.push({ type: 'set_master_weight', weight: currentMaster });
    plannedMap.forEach((w, key) => {
      changes.push({ type: 'set_signer', accountId: key, weight: w });
    });
    return { accountId: pk, changes, thresholds: plannedThresholds, masterWeight: currentMaster };
  }, [defaultPublicKey, lowT, medT, highT, masterWeight, signers]);

  const securityGuaranteeText = t('common:multisigEdit.securityGuarantee.text');
  const securityGuaranteeParts = securityGuaranteeText.split('{link}');
  const securityGuaranteeBefore = securityGuaranteeParts[0] || '';
  const securityGuaranteeAfter = securityGuaranteeParts[1] || '';

  return (
    <div className="max-w-4xl mx-auto p-4">
      <div className="mb-4 flex flex-wrap items-center justify-center gap-3 text-center">
        <h2 className="text-xl font-semibold">{t('common:multisigEdit.title')}</h2>
        <button
          type="button"
          onClick={() => setIsHelpOpen(true)}
          className="inline-flex items-center gap-2 rounded-sm border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm text-blue-800 transition hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100"
        >
          <span aria-hidden="true">ℹ️</span>
          <span>{t('glossary:multisig.help.linkLabel')}</span>
        </button>
      </div>

      <p className="text-sm text-gray-600 dark:text-gray-300 mb-3">{t('common:multisigEdit.hint')}</p>
      <details className="mb-4 border border-blue-200 bg-blue-50 dark:border-blue-900 dark:bg-blue-950 rounded-sm p-3">
        <summary className="text-sm font-semibold text-blue-900 dark:text-blue-100 cursor-pointer">
          {t('common:multisigEdit.securityGuarantee.title')}
        </summary>
        <p className="text-xs text-blue-900/80 dark:text-blue-100/80 mt-2 whitespace-pre-line">
          {securityGuaranteeBefore}
          {securityGuaranteeText.includes('{link}') && (
            <a
              href="https://lab.stellar.org"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline underline-offset-2 text-blue-900 dark:text-blue-100"
            >
              {t('common:multisigEdit.securityGuarantee.linkLabel')}
            </a>
          )}
          {securityGuaranteeAfter}
        </p>
      </details>

      <NetworkInfo value={network} />
      {networkNotice && (
        <p data-testid="multisig-edit-network-notice" className="mb-3 text-sm text-amber-800 dark:text-amber-200 border border-amber-300 bg-amber-50 dark:bg-amber-900/30 rounded-sm p-2">
          {networkNotice}
        </p>
      )}

      <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">{t('common:multisigEdit.noteMaxSigners')}</p>

      <div className="bg-white dark:bg-gray-800 rounded-sm border p-4 mb-4">

        <MultisigConfigForm
          signersTitle={t('multisigConfig:signersTitle')}
          titleAs="h4"
          titleClassName="font-semibold mb-1"
          signersInfo={t('multisigConfig:signersInfo')}
          showSignerCount
          signerCount={signers.length}
          signerCountMin={0}
          signerCountMax={20}
          onSignerCountChange={handleSignerCountChange}
          signerCountLabel={t('multisigConfig:signersCount')}
          signerCountLimitLabel={t('multisigConfig:signersCountLimit')}
          signerCountLimitTitle={t('multisigConfig:signersCountLimit')}
          signers={signers}
          signerOptions={recentWalletOptions}
          onRemoveSignerOption={removeRecentWalletOption}
          onClearSignerOptions={clearRecentWalletOptions}
          signerWeightHeaderLabel={t('common:multisigEdit.weight', 'Gewicht')}
          signerPlaceholder="G..."
          onSignerKeyChange={updateSignerKey}
          onSignerWeightChange={updateSignerWeight}
          signerWeightTooltip={t('multisigConfig:tooltips.signerWeight')}
          signerWeightInputClassName="border rounded-sm px-2 py-1 text-sm w-20"
          onRemoveSigner={removeSignerRow}
          removeSignerLabel={t('common:option.delete')}
          showSignerTypeNote
          signerTypeNote={t('multisigConfig:signerTypeNote')}
          signerTypeLinkLabel={t('multisigConfig:signerTypeLink')}
          signerTypeLinkUrl="https://lab.stellar.org"
          masterWeight={masterWeight}
          onMasterWeightChange={(value) => setMasterWeight(clampByte(value))}
          masterWeightLabel={t('multisigConfig:masterWeight')}
          masterWeightInputClassName="border rounded-sm px-2 py-1 text-sm w-24"
          thresholdsLabel={t('multisigConfig:threshold')}
          thresholdLabels={{
            low: t('multisigConfig:thresholdLow'),
            med: t('multisigConfig:thresholdMed'),
            high: t('multisigConfig:thresholdHigh'),
          }}
          thresholdTooltips={{
            low: t('multisigConfig:tooltips.low'),
            med: t('multisigConfig:tooltips.med'),
            high: t('multisigConfig:tooltips.high'),
          }}
          thresholdValues={{ low: lowT, med: medT, high: highT }}
          thresholdErrors={{ low: thLowErr, med: thMedErr, high: thHighErr }}
          onThresholdChange={(kind, value) => {
            if (kind === 'low') setLowT(clampByte(value));
            if (kind === 'med') setMedT(clampByte(value));
            if (kind === 'high') setHighT(clampByte(value));
          }}
          thresholdInputClassName="border rounded-sm px-2 py-1 w-16"
          thresholdUnitsLabel={t('multisigConfig:units.signatures')}
          thresholdLevelsHint={t('multisigConfig:thresholdLevelsHint')}
          thresholdSumText={t('multisigConfig:thresholdSum', { sum: sumWeights })}
          thresholdTooHighText={t('multisigConfig:thresholdTooHigh')}
          safetyErrors={safetyCheck.errors}
          safetyWarnings={safetyCheck.warnings}
          safetyErrorTitle={t('multisigConfig:safety.errorTitle')}
          safetyWarningTitle={t('multisigConfig:safety.warningTitle')}
        />
      </div>

      <div className="flex gap-2">
        <button onClick={handleSave} disabled={loading || thLowErr || thMedErr || thHighErr || hasSafetyErrors || reserveBlocked} className="bg-green-600 text-white px-4 py-2 rounded-sm hover:bg-green-700 disabled:opacity-50">{t('common:multisigEdit.save')}</button>
        <button onClick={loadAccount} disabled={loading || !(defaultPublicKey||'').trim()} className="px-4 py-2 rounded-sm border hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-50">{t('common:multisigEdit.reload')}</button>
      </div>

      {reserveBlocked && !loading && (
        <p className="mt-3 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" role="status" data-testid="multisig-reserve-hint">
          {reserveText(reserveCheck, { estimate: true })}
        </p>
      )}
      {info && <p className="mt-3 text-sm text-green-700 dark:text-green-400">{info}</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {showConfirmModal && (
        // Pruefansicht vor dem Aendern der Signer und Schwellen (Regel 10): Fokus auf Abbrechen, das jetzt unten rechts
        // steht statt oben; die zwei Wege (Direkt, Job) bleiben als Karten im Inhalt, der Job nur bei Bedarf (ADR 0007).
        <DialogShell
          title={t('common:option.confirm.action.title', 'Confirm action')}
          onClose={cancelConfirmModal}
          closeDisabled={jobBusy}
          size="xl"
          initialFocusRef={confirmCancelRef}
          testId="multisig-edit-confirm"
          actions={(
            <DialogCloseButton buttonRef={confirmCancelRef}>
              {t('common:option.cancel', 'Abbrechen')}
            </DialogCloseButton>
          )}
        >
            <div className="text-sm space-y-1 mb-4">
              <div className="flex items-center gap-2">
                <span className="text-gray-700 dark:text-gray-300">{t('multisigConfig:masterWeight')}</span>
                <span className="font-mono">{masterWeight}</span>
              </div>
              <div className="flex flex-wrap gap-3">
                <span className="text-gray-700 dark:text-gray-300">{t('multisigConfig:thresholdLow')}:</span>
                <span className="font-mono">{lowT}</span>
                <span className="text-gray-700 dark:text-gray-300">{t('multisigConfig:thresholdMed')}:</span>
                <span className="font-mono">{medT}</span>
                <span className="text-gray-700 dark:text-gray-300">{t('multisigConfig:thresholdHigh')}:</span>
                <span className="font-mono">{highT}</span>
              </div>
            </div>
            {safetyCheck.errors.length > 0 && (
              <div className="mb-4 border border-red-400 bg-red-50 dark:border-red-700 dark:bg-red-900/30 rounded-sm p-2">
                <div className="text-xs font-semibold text-red-900 dark:text-red-100">
                  {t('multisigConfig:safety.errorTitle')}
                </div>
                <ul className="list-disc ml-4 text-xs text-red-800 dark:text-red-200 mt-1 space-y-1">
                  {safetyCheck.errors.map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
              </div>
            )}
            {safetyCheck.warnings.length > 0 && (
              <div className="mb-4 border border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/30 rounded-sm p-2">
                <div className="text-xs font-semibold text-amber-900 dark:text-amber-100">
                  {t('multisigConfig:safety.warningTitle')}
                </div>
                <ul className="list-disc ml-4 text-xs text-amber-800 dark:text-amber-200 mt-1 space-y-1">
                  {safetyCheck.warnings.map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
              </div>
            )}
            {hasLockoutRisks && (
              <div className="mb-4 border-2 border-red-500 bg-red-50 dark:border-red-600 dark:bg-red-900/30 rounded-sm p-3">
                <div className="text-sm font-semibold text-red-900 dark:text-red-100">
                  ⚠️ {t('common:multisigEdit.risk.title')}
                </div>
                <ul className="list-disc ml-4 text-xs text-red-800 dark:text-red-200 mt-1 space-y-1">
                  {safetyCheck.risks.map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                </ul>
                <label className="mt-2 flex items-start gap-2 text-sm text-red-900 dark:text-red-100">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={riskAcknowledged}
                    onChange={(e) => setRiskAcknowledged(e.target.checked)}
                  />
                  <span>{t('common:multisigEdit.risk.acknowledge')}</span>
                </label>
              </div>
            )}
            {offerJob ? (
            <>
            <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">{t('common:multisigEdit.saveIntro')}</p>
              <div className="grid gap-3">
              <div className="border rounded-sm p-3">
                <div className="font-semibold mb-1">{t('multisig:confirm.testModeTitle')}</div>
                <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">{t('multisig:confirm.testModeDescription')}</p>
                <button
                  type="button"
                  onClick={handleConfirmTestMode}
                  className={`w-full ${btnClass('primary')}`}
                  disabled={hasSafetyErrors || saveBlockedByRisk || jobBusy || reserveBlocked}
                >
                  {t('multisig:confirm.testModeButton')}
                </button>
              </div>
              <div className="border rounded-sm p-3">
                <div className="font-semibold mb-1">{t('multisig:actions.createMultisigJob')}</div>
                <p className="text-sm text-gray-700 dark:text-gray-300 mb-2">{t('multisig:confirm.options.job.short')}</p>
                <button
                  type="button"
                  onClick={handlePrepareMultisig}
                  className={`w-full ${btnClass('secondary')}`}
                  disabled={hasSafetyErrors || saveBlockedByRisk || jobBusy || reserveBlocked}
                >
                  {t('multisig:actions.createMultisigJob')}
                </button>
              </div>
            </div>
            </>
            ) : (
              // Ein Signer reicht: direkt signieren, ohne Auswahl und ohne Job (ADR 0007).
              <button
                type="button"
                onClick={handleConfirmTestMode}
                className={`w-full ${btnClass('primary')}`}
                disabled={hasSafetyErrors || saveBlockedByRisk || jobBusy || reserveBlocked}
              >
                {t('multisig:confirm.testModeButton')}
              </button>
            )}
        </DialogShell>
      )}

      {showSecretModal && (
        <SecretKeyModal
          onConfirm={(collected, remember)=>{ if (pendingAction==='save') submitChanges(collected, remember); }}
          onCancel={()=>{ setShowSecretModal(false); setPendingAction(null); }}
          thresholds={currentAccount?.thresholds || thresholdsForModal}
          signers={currentAccount?.signers || signersForModal}
          operationType="setOptions"
          requiredThreshold={requiredThreshold}
          account={currentAccount || { signers: signersForModal, thresholds: thresholdsForModal }}
          accountId={defaultPublicKey}
          network={network}
        />
      )}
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
      <MultiSigHelpDialog isOpen={isHelpOpen} onClose={()=>setIsHelpOpen(false)} />
    </div>
  );
}
