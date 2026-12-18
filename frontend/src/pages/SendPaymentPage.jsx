import React, { useEffect, useId, useMemo, useState, useRef, useCallback } from 'react';
import { getNetworkConfig, passphraseFor, readStoredNetworkId } from '../config/networks.js';
import { useTranslation } from 'react-i18next';
import AmountInput from '../components/AmountInput.jsx';
import { canonicalAmount } from '../utils/amountInput.js';
import { amountFormatter, numberLocale, numberSeparators } from '../utils/amountFormat.js';
import DialogShell, { DialogCloseButton } from '../components/ui/DialogShell.jsx';
import { btnClass } from '../components/ui/buttonStyles.js';
import { useStallRelease } from '../components/ui/useStallRelease.js';
import { getHorizonServerForNetwork, resolveOrValidateAccount, isValidAccountId, extractBasePublicKeyFromMuxed, reverseFederationLookup } from '../utils/stellar/stellarUtils';
import { Asset, Operation, TransactionBuilder, Memo, StrKey } from '@stellar/stellar-sdk';
import { buildMemo, federationMemoToLocal, formatMemoValue, isBlankTextMemo, memoHasInvisibleChars, memoInputValue, memoMatches, hasLoneSurrogate } from '../utils/paymentMemo.js';
import SecretKeyModal from '../components/SecretKeyModal';
import MultisigSigningOptions from '../components/multisig/MultisigSigningOptions.jsx';
import MultisigResultDialog from '../components/multisig/MultisigResultDialog.jsx';
import { openMultisigJob } from '../components/multisig/multisigNavigation.js';
import ClearInputButton from '../components/ClearInputButton.jsx';
import { computeJobSigningState } from '../utils/multisig/jobSigningState.js';
import { parseJobId, readCreatedJobId } from '../utils/multisig/jobId.js';
import { bindJobToken, usableJobToken, withoutJobToken } from '../utils/multisig/jobTokenBinding.js';
import { needsMultipleSignatures } from '../utils/stellar/isMultisigAccount.js';
import { apiUrl } from '../utils/apiBase.js';
import { backendErrorMessage } from '../utils/multisigErrors.js';
import { jobTxXdr } from '../utils/multisig/verifyJobTransaction.js';
import { BIDI_ISOLATE } from '../utils/bidiIsolate.js';
import { JOB_ACCESS_ERROR, JOB_INTEGRITY_ERROR, signAndMergeResultJob } from '../utils/multisig/signResultJob.js';
import { getPendingMultisigJob } from '../utils/multisigApi.js';
import { parseAccessToken, parseJob } from '../utils/multisig/jobResponse.js';
import { acceptMergeResponse, clarifiesOpenOutcome, classifyMergeError, interruptMergeOutcome, isSubmitUnclearError, jobIsSignable, signerOutcome, startMergeOutcome } from '../utils/multisig/mergeOutcome.js';
import { startFlow } from '../utils/flow/actionFlow.js';
import { isRejectedSendAttempt, submitReasonText } from '../utils/multisig/submitReason.js';
import { getRequiredThreshold } from '../utils/getRequiredThreshold.js';
import { useSettings } from '../utils/useSettings';
import { buildExplorerUrl } from '../utils/stellar/accountUtils.js';
import { isTestnetAccount } from '../utils/stellar/accountUtils.js';
import AddressDropdown from '../components/AddressDropdown.jsx';
import { useTrustedWallets } from '../utils/useTrustedWallets.js';
import { createWalletInfoMap, findWalletInfo } from '../utils/walletInfo.js';
import { toStroops, fromStroops } from '../utils/stellar/liquidityPools.js';
import { SESSION_LOCKED_EVENT, getLockEpoch, getSessionSecret, rememberAfterSuccess } from '../utils/sessionSecrets.js';
import {
  INPUT_HISTORY_CHANGED_EVENT,
  PAYMENT_AMOUNT_HISTORY_KEY,
  PAYMENT_MEMO_HISTORY_KEY,
  PAYMENT_RECIPIENT_HISTORY_KEY,
  clearHistoryKey,
  readHistoryArray,
  removeHistoryValue,
  writeHistoryArray,
} from '../utils/inputHistory.js';
import { containsSecretKey } from '../utils/secretKeyDetection.js';
import { AmbiguousSubmitResultError, PreSubmitCheckError, verifyMemoRequired } from '../utils/stellar/submitTransactionSafely.js';
import { formatValidUntil } from '../utils/multisig/formatValidUntil.js';
import { accountRequiresMemo, isAccountRequiresMemoError, isNotFoundError, memoRequirement } from '../utils/stellar/memoRequired.js';
import { isAccountNotFoundError } from '../utils/stellar/activationOutcome.js';
import { isTransientLoadError, loadWithBackoff } from '../utils/stellar/retryLoad.js';
import { resolveFeePerOp } from '../utils/stellar/fees.js';
import QrScanDialog from '../components/wallet/QrScanDialog.jsx';
import { networkMismatch, parsePaymentInput } from '../utils/stellar/sep7.js';
import { CONTRACT_ADDRESS_ERROR, isContractAddress } from '../utils/stellar/addressType.js';
import { txHashHex } from '../utils/stellar/txHash.js';
import {
  draftGeneration, findSentPayment, originalInitial, forgetSentPayment, readSendPaymentDraft, recordSentPayment, settleSentPaymentsByHash,
  writeSendPaymentDraft,
} from '../utils/sendPaymentDraft.js';
import { guardedSubmit, guardedUnsignedBuild, SendBlockedError } from '../utils/submitGuard/guardedSubmit.js';
import { LOAD_IN_LOCK_TIMEOUT_MS } from '../utils/submitGuard/loadTimeout.js';
import { JOB_CREATE_TIMEOUT_MS } from '../utils/multisig/jobCreateTimeout.js';
import { PENDING_TX_PREFIX, findAccountSendBlock, readAccountEntry } from '../utils/submitGuard/accountSendGuard.js';
import { useAccountSendBlock } from '../utils/submitGuard/useAccountSendBlock.js';
import SendAmbiguousPanel, { SendResolvedNotice } from '../components/wallet/SendAmbiguousPanel.jsx';
import { requestHeaderBalanceRefresh } from '../utils/balanceRefresh.js';
import { keypairFromSecret } from '../utils/signers/keyMaterial.js';
import { attachSignatures, toCollectedSigner } from '../utils/signers/signTransaction.js';
import useOperationGuard from '../utils/useOperationGuard.js';
import { isNativeLookalike, lookalikeOptionText, nativeXlmText } from '../utils/stellar/nativeLookalike.js';
import { shortenKey } from '../components/trading/assetSearchUtils.js';
import { NativeLookalikeNotice } from '../components/ui/AssetName.jsx';
import { FakeNativeBadge } from '../components/wallet/ActivityWarnings.jsx';

// Name des gewaehlten Assets fuer Pruefdialog und Ergebnis: Ein Token mit einem Code wie XLM traegt den Herausgeber,
// damit es nicht wie natives XLM aussieht (Bestandsaufnahme XLM-Lookalikes 05.12.).
function sendAssetLabel(assetKey) {
  if (assetKey === 'XLM') return 'XLM';
  const [code, issuer] = String(assetKey || '').split(':');
  // Schluessel ohne Code ist kein natives XLM (das hat den Schluessel XLM), sondern unlesbar (Review NL-11)
  if (!code) return '–';
  return isNativeLookalike({ code, issuer }) ? `${code}:${shortenKey(issuer)}` : code;
}

// Immediate local submits (single-sig send, or a multisig job collected and
// submitted right away) expect a near-term Horizon confirmation, unlike a
// multisig job's XDR which may sit unsigned for up to a day - so they get a
// short-lived timeout instead of the long job timeout below.
const LOCAL_SUBMIT_TIMEOUT_SECONDS = 180;

// createAccount can only target a base G-account, never a muxed destination. When the
// activation path fires for a muxed recipient, this minimal follow-up payment (1 stroop,
// the smallest indivisible XLM unit) captures the muxed ID on-chain so it isn't silently lost.
const MUXED_ACTIVATION_STROOP = '0.0000001';

function HistoryInput({
  value,
  onChange,
  onFocus,
  onBlur,
  onSelect,
  onRemoveSuggestion,
  onClearSuggestions,
  suggestions = [],
  className = '',
  inputProps = {},
  rightAdornment = null,
  // amount: Betragsfeld mit Tausendertrennern (AmountInput), onChange bekommt dann den rohen Wert.
  amount = false,
  formatSuggestion = (s) => s,
  // exact: Vorschlaege mit Leerraum am Rand nicht kuerzen (Memo-Verlauf, Review SFR-5).
  exact = false,
}) {
  const { t, i18n } = useTranslation(['common']);
  const amountDecimal = numberSeparators(numberLocale(i18n)).decimal;
  const [open, setOpen] = useState(false);
  const [amountError, setAmountError] = useState('');
  const amountHintId = useId();
  const wrapperRef = useRef(null);

  const filteredSuggestions = useMemo(() => {
    const query = String(value || '').trim().toLowerCase();
    const unique = [];
    const seen = new Set();
    for (const suggestion of suggestions) {
      const raw = String(suggestion || '');
      const item = exact ? raw : raw.trim();
      if (!item.trim() || seen.has(item)) continue;
      if (!query || item.toLowerCase().includes(query)) {
        seen.add(item);
        unique.push(item);
      }
    }
    return unique;
  }, [exact, suggestions, value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [open]);

  const canClearSuggestions = typeof onClearSuggestions === 'function' && suggestions.length > 0;
  const showDropdown = open && (filteredSuggestions.length > 0 || canClearSuggestions);

  return (
    <div>
    <div className="relative" ref={wrapperRef}>
      {amount ? (
        <AmountInput
          {...inputProps}
          className={className}
          value={value}
          showHint={false}
          hintId={amountHintId}
          onErrorChange={setAmountError}
          onFocus={(event) => { onFocus?.(event); setOpen(true); }}
          onBlur={(event) => {
            onBlur?.(event);
            window.setTimeout(() => {
              if (wrapperRef.current && !wrapperRef.current.contains(document.activeElement)) setOpen(false);
            }, 0);
          }}
          onChange={(raw) => { onChange?.(raw); setOpen(true); }}
        />
      ) : (
      <input
        className={className}
        value={value}
        onFocus={(event) => {
          onFocus?.(event);
          setOpen(true);
        }}
        onBlur={(event) => {
          onBlur?.(event);
          window.setTimeout(() => {
            if (wrapperRef.current && !wrapperRef.current.contains(document.activeElement)) {
              setOpen(false);
            }
          }, 0);
        }}
        onChange={(event) => {
          onChange?.(event);
          setOpen(true);
        }}
        autoComplete="off"
        {...inputProps}
      />
      )}
      {rightAdornment}
      {showDropdown && (
        <div className="absolute z-20 mt-1 w-full max-h-48 overflow-y-auto rounded-sm border bg-white dark:bg-gray-900 shadow-lg">
          {filteredSuggestions.map((suggestion, index) => (
            <div
              key={`${suggestion}-${index}`}
              className="flex items-stretch text-sm hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left px-3 py-1.5"
                onMouseDown={(event) => {
                  event.preventDefault();
                  onSelect?.(suggestion);
                  setOpen(false);
                }}
                onTouchStart={(event) => {
                  event.preventDefault();
                  onSelect?.(suggestion);
                  setOpen(false);
                }}
              >
                <span className="break-all">{formatSuggestion(suggestion)}</span>
              </button>
              {typeof onRemoveSuggestion === 'function' && (
                <button
                  type="button"
                  className="shrink-0 px-3 text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-300"
                  title={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                  aria-label={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onRemoveSuggestion(suggestion);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {canClearSuggestions && (
            <button
              type="button"
              className="w-full border-t px-3 py-2 text-left text-xs text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/30"
              onMouseDown={(event) => {
                event.preventDefault();
                onClearSuggestions();
                setOpen(false);
              }}
            >
              {t('common:inputHistory.clearField', 'Verlauf dieses Feldes löschen')}
            </button>
          )}
        </div>
      )}
    </div>
    {amount && (
      // Live-Region immer im DOM, mit dem Feld ueber aria-describedby verknuepft (Review AI-11)
      <span id={amountHintId} role="status" className={amountError ? 'mt-1 block text-xs text-red-700 dark:text-red-300' : 'sr-only'} data-testid={amountError ? 'amount-input-error' : undefined}>
        {amountError ? t(`common:amountInput.${amountError}`, { decimal: amountDecimal }) : ''}
      </span>
    )}
    </div>
  );
}

const FEDERATION_RESOLVE_DEBOUNCE_MS = 400;

// Die Vorschau und der Builder verwenden dieselbe Operationsfolge. Der Vergleich
// vor der Signatur prüft die tatsächlich gebauten XDR-Felder.
function paymentOperations({ destination, baseDestination, activate, amount, asset, minReserve }) {
  if (!activate) return [Operation.payment({ destination, amount, asset })];
  const requested = toStroops(amount);
  const reserve = toStroops(String(minReserve));
  const startingBalance = fromStroops(requested < reserve ? reserve : requested);
  const operations = [Operation.createAccount({ destination: baseDestination, startingBalance })];
  if (destination !== baseDestination) {
    operations.push(Operation.payment({ destination, amount: MUXED_ACTIVATION_STROOP, asset: Asset.native() }));
  }
  return operations;
}

// Auch nach dem Warten auf die Sendesperre gilt die zuletzt geprüfte
// Federation-Vorgabe. Eine ausdrückliche Ausnahme gilt nur für diese Vorgabe.
function sameFederationRequirement(before, after) {
  if (before?.memoType !== after?.memoType) return false;
  if (before?.memo === after?.memo) return true;
  const previous = federationMemoToLocal(before?.memoType, before?.memo);
  const current = federationMemoToLocal(after?.memoType, after?.memo);
  return !!previous && memoMatches(buildMemo(previous.memoType, previous.memoVal), current);
}

function normalizeRecipientHistoryValue(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const pkMatch = trimmed.match(/G[A-Z0-9]{55}/);
  if (pkMatch) return pkMatch[0];
  const withoutTestnet = trimmed.replace(/\s*\(Testnet\)\s*/i, '').trim();
  const base = withoutTestnet.split(' - ')[0].trim();
  return base;
}

// Gibt es das Zielkonto? Nur ein 404 (NotFoundError) heisst "nicht aktiviert". Jeder andere Ladefehler
// (Netz, Timeout, 5xx) sagt nichts darueber: dann wird nichts gebaut, sonst entstuende ein createAccount
// fuer ein bestehendes Konto oder eine falsche Meldung "nicht aktiv".
async function destinationExists(server, accountId, unreachableMessage) {
  try {
    await server.loadAccount(accountId);
    return true;
  } catch (e) {
    if (isNotFoundError(e) || isAccountNotFoundError(e)) return false;
    console.warn('[SKM] destination account could not be loaded', e);
    throw new Error(unreachableMessage);
  }
}

// Zeitlimit je Vorpruefung vor dem Senden (Trustline, Memo-Pflicht, Federation-Memo; Review DC-4). Waehrend sie laufen,
// ist der Pruefdialog gesperrt; ohne Limit saesse man bei einem haengenden Horizon fest. Abgelaufen heisst: nicht
// senden (fail-closed), Hinweis, erneut versuchen. Die Abfrage selbst laeuft im Hintergrund zu Ende und aendert nichts.
export const PRECHECK_TIMEOUT_MS = 20000;
const PRECHECK_TIMED_OUT = Symbol('precheckTimedOut');
// onTimeout: meldet den Ablauf an die laufende Pruefung, damit sie keine weitere Anfrage startet (Review SGA-11).
async function withPrecheckTimeout(promise, onTimeout = null) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((resolve) => {
      timer = setTimeout(() => { onTimeout?.(); resolve(PRECHECK_TIMED_OUT); }, PRECHECK_TIMEOUT_MS);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export default function SendPaymentPage({ publicKey, onBack: _onBack, initial }) {
  const { t, i18n } = useTranslation(['common', 'errors', 'publicKey', 'secretKey', 'investedTokens', 'wallet', 'multisig', 'network', 'batchPayment']);
  const numLocale = numberLocale(i18n);
  // Betraege, die gesendet oder bestaetigt werden, nie nach decimalsMode runden: Signer sehen den vollen
  // Betrag (AGENTS.md Regel 3, Review AI-5). decimalsMode nur fuer Salden und Reserven.
  const sendAmountFmt = useMemo(() => amountFormatter(numLocale, { maximumFractionDigits: 7 }), [numLocale]);
  void _onBack;
  const { wallets } = useTrustedWallets();
  const { decimalsMode, multisigTimeoutSeconds, explorers } = useSettings();

  // Entwurf vom letzten Einhaengen (z.B. vor einem Kontowechsel) uebernehmen. Ein neues
  // `initial` (Spende, Prefill) hat Vorrang; dasselbe `initial` wie im Entwurf nicht,
  // sonst wuerde es die seither gemachten Eingaben ueberschreiben.
  // Der Entwurf gilt nur im Netz, in dem er entstanden ist. Nach dem Sperren schreibt
  // diese Instanz nicht mehr (Generation beim Einhaengen).
  const [mountNetwork] = useState(() => {
    try { return readStoredNetworkId(); } catch { return 'PUBLIC'; }
  });
  const [draftGen] = useState(() => draftGeneration());
  const [restoredDraft] = useState(() => {
    const d = readSendPaymentDraft(mountNetwork);
    return d && (!initial || originalInitial(d.initial) === initial) ? d : null;
  });
  const [dest, setDest] = useState(restoredDraft ? restoredDraft.dest : (initial?.recipient || ''));
  const [amount, setAmount] = useState(restoredDraft?.amount ?? '');
  const [assetKey, setAssetKey] = useState(restoredDraft?.assetKey ?? 'XLM'); // 'XLM' or 'CODE:ISSUER'
  const [memoType, setMemoType] = useState(restoredDraft?.memoType ?? 'text'); // 'none' | 'text' | 'id' | 'hash' | 'return'
  const [memoVal, setMemoVal] = useState(restoredDraft?.memoVal ?? '');
  const memoValRef = useRef(memoVal);
  useEffect(() => { memoValRef.current = memoVal; }, [memoVal]);
  // Tracks the memo value WE last auto-filled from a federation lookup, so a later lookup
  // (e.g. after the user changes the recipient) can tell "field still holds what we put
  // there" (safe to overwrite/clear) apart from "user has since edited it" (never touch
  // again). `null` means the user has taken manual control; a string means that value is
  // still ours. Initialized to '' to match the pristine (never-touched) memoVal state.
  // Beim Wiederherstellen den Zustand aus dem Entwurf uebernehmen, damit ein manuell
  // geaendertes Memo manuell bleibt und ein Federation-Memo weiter gepflegt wird.
  const autoFilledMemoRef = useRef(restoredDraft ? restoredDraft.autoFilledMemo : '');
  // Merkt sich, welches `initial` schon angewendet wurde (siehe Effekt weiter unten).
  const appliedInitialRef = useRef(restoredDraft ? originalInitial(restoredDraft.initial) : undefined);

  // Netz, zu dem die aktuellen Eingaben gehoeren (siehe Reset beim Netzwechsel).
  const fieldsNetworkRef = useRef(mountNetwork);
  // Zaehlt Netzwechsel. Asynchrone Ablaeufe (Klick auf Senden, Key-Abfrage, Preflight,
  // Export) merken ihn beim Start und verwerfen ihr Ergebnis, wenn er sich geaendert hat:
  // sonst oeffnet z. B. eine vor dem Wechsel begonnene Key-Abfrage danach noch den
  // Pruefdialog mit Keypairs und Daten des alten Netzes.
  const networkEpochRef = useRef(0);
  const isCurrentEpoch = useCallback((epoch) => epoch === networkEpochRef.current, []);
  // Aktuelles Konto fuer laufende Ablaeufe (Review SGA-7: kein Merken nach Kontowechsel).
  const publicKeyRef = useRef(publicKey);
  publicKeyRef.current = publicKey;
  // Review SGA-2, SGB-7 bis SGB-10: laufender Merge-Vorgang von "Jetzt signieren" (utils/multisig/mergeOutcome.js).
  const mergeOpRef = useRef(null);

  // Formular-Entwurf bei jeder Aenderung festhalten, damit er ein Aus- und Einhaengen
  // der Seite (Kontowechsel) uebersteht.
  useEffect(() => {
    writeSendPaymentDraft({
      dest, amount, assetKey, memoType, memoVal,
      autoFilledMemo: autoFilledMemoRef.current,
      initial: appliedInitialRef.current,
      network: fieldsNetworkRef.current,
    }, draftGen);
  });
  const [showSecretModal, setShowSecretModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [confirmChoice, setConfirmChoice] = useState('job');
  const [resultDialog, setResultDialog] = useState(null);
  const [pendingLocalPreflight, setPendingLocalPreflight] = useState(null);
  const [reviewDialog, setReviewDialog] = useState({ open: false, signers: [], preflight: null, snapshot: null });
  const [reviewError, setReviewError] = useState('');
  const [reviewProcessing, setReviewProcessing] = useState(false);
  // Laufendes Senden aus dem Pruefdialog: Schliessen nach der Freigabe oder beim Warten am
  // Lock setzt cancelled. Dann wird nach dem Senden nichts mehr gemerkt.
  const reviewFlowRef = useRef(null);
  const pendingMemoActionRef = useRef(null);
  const closeConfirmDialogs = useCallback(() => {
    setShowConfirmModal(false);
  }, []);
  const [secretError, setSecretError] = useState('');
  const [forceLocalFlow, setForceLocalFlow] = useState(false);
  const [forceSignerCount, setForceSignerCount] = useState(null);
  const [secretReturnTo, setSecretReturnTo] = useState(''); // where to go back after secret modal
  const [secretContext, setSecretContext] = useState(''); // 'job' | 'local' | 'send' | ''
  const [lastResultDialog, setLastResultDialog] = useState(null);
  // Review SGC-10: aktueller Ergebnisdialog fuer die Abschlussfunktion (dismissed ausserhalb eines State-Updaters).
  const resultDialogRef = useRef(null);
  resultDialogRef.current = resultDialog;
  // Job, fuer den die Key-Abfrage ausdruecklich aus dem Ergebnisdialog ("Jetzt signieren")
  // geoeffnet wurde. Nur dann signiert die Abfrage einen bestehenden Job; secretContext
  // 'job' allein (neuer Job ueber handlePrepareMultisig) reicht nicht.
  const [secretJobId, setSecretJobId] = useState('');

  const openSecretModal = useCallback((forceLocal = false, context = 'local', forceCount = null, returnTo = '', jobId = '') => {
    setForceLocalFlow(!!forceLocal);
    setForceSignerCount(forceCount);
    setSecretContext(context || '');
    setSecretError('');
    setSecretReturnTo(returnTo || '');
    setSecretJobId(jobId || '');
    setShowSecretModal(true);
  }, []);

  // Schliesst die Key-Abfrage und vergisst den Job, fuer den sie geoeffnet war. Wer zum
  // Ergebnisdialog zurueckkehrt (onBackToSelection), stellt ihn vorher aus seiner Closure
  // wieder her. So kann ein spaeterer neuer Job nie den alten Ergebnisdialog uebernehmen.
  const closeSecretModal = useCallback(() => {
    setShowSecretModal(false);
    setSecretError('');
    setSecretContext('');
    setForceLocalFlow(false);
    setForceSignerCount(null);
    setSecretReturnTo('');
    setSecretJobId('');
    setLastResultDialog(null);
  }, []);


  const [status, setStatus] = useState('');
  const [sentInfo, setSentInfo] = useState(null);
  // Wartet das Senden auf einen anderen Sendevorgang (anderer Tab, gleicher Lock wie die Sammelzahlung)?
  const [lockWaiting, setLockWaiting] = useState(false);
  const sendAbortRef = useRef(null);
  // Laufender Ablauf der Key-Abfrage (onConfirm): Abbrechen oder Zurueck setzt cancelled und
  // bricht das Warten am Lock ab. Nach jedem await wird cancelled geprueft: kein Pruefdialog,
  // nichts gemerkt. Was schon beim Backend angekommen ist (Job, Signatur), wird noch angezeigt.
  const secretFlowRef = useRef(null);
  const cancelSecretFlow = useCallback(() => {
    const flow = secretFlowRef.current;
    if (!flow) return;
    flow.cancelled = true;
    flow.controller.abort();
    secretFlowRef.current = null;
  }, []);
  const [isProcessing, setIsProcessing] = useState(false); // Zeigt einen globalen Processing-Indikator während des Payment-Flows an.
  // Review AB-1: Job ohne Key oder XDR-Export aus der Auswahl laeuft
  const [unsignedBusy, setUnsignedBusy] = useState(false);
  const unsignedFlowRef = useRef(null);
  // Abbrechen, X und Escape der Auswahl, Netzwechsel: laufenden Job- oder Export-Ablauf abbrechen, nicht nur den
  // Dialog schliessen (Review SFX-2). Ein schon gestarteter POST laeuft weiter, sein Job wird noch angezeigt.
  const cancelUnsignedFlow = useCallback(() => {
    const flow = unsignedFlowRef.current;
    if (!flow) return;
    flow.cancelled = true;
    flow.controller.abort();
  }, []);
  // Trotzdem senden nach dem Memo-Dialog: derselbe Ablauf, wieder mit Ablaufsperre und Navigationswaechter. Nichts,
  // wenn er inzwischen abgebrochen wurde oder schon ein anderer laeuft (Review SFX-2).
  const resumeUnsignedFlow = useCallback(async (flow, run) => {
    if (flow.cancelled || unsignedFlowRef.current) return;
    unsignedFlowRef.current = flow;
    setUnsignedBusy(true);
    try {
      await run();
    } finally {
      if (unsignedFlowRef.current === flow) unsignedFlowRef.current = null;
      setUnsignedBusy(false);
    }
  }, []);
  const [error, setError] = useState('');
  const [preflight, setPreflight] = useState({
    loading: false,
    err: '',
    destExists: true,
    activationRequired: false,
    minReserve: 0,
    desired: 0,
    adjusted: 0,
    willBump: false,
    resolvedDest: ''
  });

  const walletInfoMap = useMemo(() => createWalletInfoMap(wallets), [wallets]);

  const clearSuccess = useCallback(() => {
    setSentInfo(null);
    setStatus('');
  }, []);

  const [balances, setBalances] = useState(null); // array from account.balances
  const [accountInfo, setAccountInfo] = useState(null); // horizon account
  const [offersCount, setOffersCount] = useState(0);
  const [baseReserveStroops, setBaseReserveStroops] = useState(5000000n);
  const minReserve = fromStroops(2n * baseReserveStroops);
  const baseReserve = Number(fromStroops(baseReserveStroops)); // Nur für die Saldenübersicht.
  const [showReserveInfo, setShowReserveInfo] = useState(false);

  const [netLabel, setNetLabel] = useState(() => {
    try { return readStoredNetworkId(); } catch { return 'PUBLIC'; }
  });
  // Server immer mit dem Netz der Seite (netLabel), Konto und Passphrase aus demselben Netz.
  const server = useMemo(() => getHorizonServerForNetwork(netLabel), [netLabel]);
  // Aktuelles Netz der Seite fuer Ablaeufe, die ueber einen Netzwechsel hinaus laufen
  // (ein Senden, das vor dem Wechsel begonnen hat).
  const currentNetworkRef = useRef(netLabel);
  currentNetworkRef.current = netLabel;
  // Hinweis nach einem Netzwechsel (Formular geleert, siehe Effekt weiter unten).
  const [networkNotice, setNetworkNotice] = useState('');

  // Gleiche Zahlung (gleiche Eingaben) von diesem Konto in diesem Netz schon gesendet?
  // Nur Hinweis, der Entwurf bleibt fuer das naechste Konto stehen.
  const [, setSentVersion] = useState(0);
  // Aufgeloestes Empfaengerkonto (Federation oder Basis einer M-Adresse), gesetzt im Effekt weiter unten.
  const [resolvedAccount, setResolvedAccount] = useState('');
  const [inputWasFederation, setInputWasFederation] = useState(false);
  // federationAccount: Konto einer Federation-Eingabe, damit Name und G-Adresse als dieselbe Zahlung gelten (F5).
  const sentPaymentKey = {
    network: netLabel, account: publicKey, dest, amount, assetKey, memoType, memoVal,
    federationAccount: inputWasFederation ? resolvedAccount : '',
  };
  const sentBefore = findSentPayment(sentPaymentKey);
  // Eingaben des letzten Renders: Beim Klick auf Bestaetigen sind das genau die Werte, aus
  // denen submitPayment (gleicher Render) die Transaktion baut.
  const sentPaymentKeyRef = useRef(sentPaymentKey);
  sentPaymentKeyRef.current = sentPaymentKey;
  const markSent = useCallback((key, info) => {
    if (!key) return;
    recordSentPayment(key, info);
    setSentVersion((v) => v + 1);
  }, []);
  // Unklarer Sendestatus pro Konto und Netz (gespeichert, gilt auch fuer die Sammelzahlung
  // und andere Tabs). Freigabe nur ueber Horizon, siehe utils/submitGuard/.
  const appliedRef = useRef(null);
  const notAppliedRef = useRef(null);
  const sendGuard = useAccountSendBlock({
    network: netLabel,
    account: publicKey,
    onApplied: (info) => appliedRef.current?.(info),
    onNotApplied: (info) => notAppliedRef.current?.(info),
  });
  const sendBlocked = !!sendGuard.block;
  const bumpSendGuard = sendGuard.bump;
  const bumpSendGuardRef = useRef(null);
  bumpSendGuardRef.current = bumpSendGuard;
  // Vermerk "gesendet" und gespeicherter Eintrag duerfen sich nicht widersprechen: Wurde der
  // Eintrag (auch in einem anderen Tab) ueber Horizon geklaert, den unklaren Vermerk
  // derselben Zahlung angleichen.
  useEffect(() => {
    const own = readAccountEntry(netLabel, publicKey);
    if (!own?.payment || own.status === 'ambiguous') return;
    const key = { network: netLabel, account: publicKey, ...own.payment };
    const cur = findSentPayment(key);
    if (cur?.status !== 'ambiguous') return;
    if (own.status === 'success') markSent(key, { hash: own.hash, status: 'success', at: cur.at });
    else { forgetSentPayment(key, own.hash); setSentVersion((v) => v + 1); }
  }, [sendGuard.block, netLabel, publicKey, markSent]);
  // Klaerung in einem anderen Tab (storage-Event): unklare Vermerke im Arbeitsspeicher dieses
  // Tabs fuer dasselbe Konto und denselben Hash angleichen, auch wenn der Eintrag danach schon
  // von einer neuen Zahlung ueberschrieben wurde.
  useEffect(() => {
    const onStorage = (e) => {
      if (!String(e?.key || '').startsWith(PENDING_TX_PREFIX)) return;
      let next = null;
      let prev = null;
      try { next = JSON.parse(e.newValue || 'null'); } catch { /* unlesbar */ }
      try { prev = JSON.parse(e.oldValue || 'null'); } catch { /* unlesbar */ }
      if (!next || (next.status !== 'success' && next.status !== 'notApplied')) return;
      const hashes = [next.hash, prev?.status === 'ambiguous' ? prev.hash : ''];
      const changed = settleSentPaymentsByHash({
        network: next.network, account: next.source, hashes, status: next.status, successHash: next.hash,
      });
      if (changed) setSentVersion((v) => v + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // Aushaengen bricht alle Ablaeufe ab: nichts mehr bauen, anlegen, senden oder merken (AGENTS Regel 10, Review AB-5)
  useEffect(() => () => {
    sendAbortRef.current?.abort();
    cancelSecretFlow();
    if (reviewFlowRef.current) reviewFlowRef.current.cancelled = true;
    const unsignedFlow = unsignedFlowRef.current;
    if (unsignedFlow) { unsignedFlow.cancelled = true; unsignedFlow.controller.abort(); }
  }, [cancelSecretFlow]);
  const renderSentBefore = (spacing) => {
    if (!sentBefore) return null;
    // Unklar und gesperrt: Der Kasten oben zeigt Status und Ausweg.
    if (sentBefore.status === 'ambiguous' && sendBlocked) return null;
    const time = new Date(sentBefore.at).toLocaleString(i18n.language || undefined);
    const ambiguous = sentBefore.status === 'ambiguous';
    if (sentBefore.status === 'job' || sentBefore.status === 'xdr') {
      return (
        <div role="alert" data-testid="send-sent-before" className={`text-xs ${spacing} text-amber-700 dark:text-amber-400`}>
          {sentBefore.status === 'job' && !parseJobId(sentBefore.jobId)
            // Review SGF-10: Vermerk ohne gueltige Job-ID (Anlage ohne eindeutige ID): moeglicherweise angelegt.
            ? t('common:payment.send.sentBeforeJobMaybe', { time })
            : sentBefore.status === 'job'
            ? t('common:payment.send.sentBeforeJob', { time, defaultValue: 'For this payment with the same data you already created a multisig job from this account ({{time}}). It may still be open or already sent: check it in the job list before sending again or creating a new job.' })
            : t('common:payment.send.sentBeforeXdr', { time, defaultValue: 'You already exported this payment with the same data from this account as XDR ({{time}}). If it was signed and submitted elsewhere, a new one sends the amount twice.' })}
        </div>
      );
    }
    return (
      <div role="alert" data-testid="send-sent-before" className={`text-xs ${spacing} ${ambiguous ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}`}>
        {ambiguous
          ? t('common:payment.send.sentBeforeAmbiguous', { time, defaultValue: 'A payment with the same data from this account has an unclear status ({{time}}). Please check the explorer first.' })
          : t('common:payment.send.sentBefore', { time, defaultValue: 'This payment with the same data was already sent from this account ({{time}}). Only send again on purpose.' })}
      </div>
    );
  };
  const popupRef = useRef(null);

  const normalizeAmountValue = useCallback(() => {
    let raw = (amount || '').trim();
    if (raw.endsWith('.')) raw = raw.slice(0, -1);
    if (!raw) throw new Error(t('common:payment.send.amountMissing'));
    if (!/^\d+(\.\d{1,7})?$/.test(raw)) throw new Error(t('common:payment.send.amountInvalid'));
    const [intPartRaw, fracPartRaw = ''] = raw.split('.');
    const intPart = intPartRaw.replace(/^0+(?=\d)/, '') || '0';
    const fracPart = fracPartRaw.replace(/0+$/, '');
    const normalized = fracPart ? `${intPart}.${fracPart}` : intPart;
    if (toStroops(normalized) === 0n) throw new Error(t('common:payment.send.amountPositive'));
    return normalized;
  }, [amount, t]);

  const buildMemoObject = useCallback(() => {
    try {
      const memo = buildMemo(memoType, memoVal);
      return { memo, display: memo ? formatMemoValue(memoType, memoVal) : '' };
    } catch (e) {
      if (e?.message === 'memoBlank') throw new Error(t('common:payment.send.memoBlank'));
      throw new Error(t('errors:query.invalidMemo'));
    }
  }, [memoType, memoVal, t]);

  const describeHorizonError = useCallback((err) => {
    // Rueckfallnetz: verifyMemoRequired prueft SEP-29 an der gebauten Transaktion vor dem Senden.
    if (isAccountRequiresMemoError(err)) return t('common:payment.send.memoRequired.error');
    // Pruefung vor dem Senden gescheitert (Horizon nicht erreichbar): nichts gesendet.
    if (err instanceof PreSubmitCheckError) {
      return t(err.reason === 'unknown' ? 'errors:submitTransaction.failed.memoCheck.unknown' : 'errors:submitTransaction.failed.memoCheck.unreachable');
    }
    const extras = err?.response?.data?.extras;
    if (extras?.result_codes) {
      const tx = extras.result_codes.transaction;
      const ops = extras.result_codes.operations;
      let codes = '';
      if (tx) codes = tx;
      if (ops) {
        const opText = Array.isArray(ops) ? ops.join(', ') : ops;
        codes = codes ? `${codes} / ${opText}` : opText;
      }
      let hint = '';
      if (tx === 'tx_too_late') hint = ` ${t('common:payment.send.txTooLateHint')}`;
      else if (tx === 'tx_insufficient_fee') hint = ` ${t('common:payment.send.insufficientFeeHint')}`;
      return codes
        ? `${t('common:payment.send.horizonError')} (${codes})${hint}`
        : `${t('common:payment.send.horizonError')}${hint}`;
    }
    const status = err?.response?.status;
    if (status === 504) return t('common:payment.send.timeout');
    if (typeof status === 'number') {
      return t('common:payment.send.httpError', { status });
    }
    return err?.message || 'unknown';
  }, [t]);

  const handlePaymentError = useCallback((err) => {
    if (err instanceof SendBlockedError) {
      // Job oder XDR-Export nicht gebaut (Sperre oder Pin, siehe guardedUnsignedBuild).
      const msg = t(`common:payment.send.ambiguousResult.unsignedBlockedReason.${err.reason}`);
      setError(msg);
      bumpSendGuardRef.current?.();
      return msg;
    }
    console.error('Payment submission failed', err);
    const detail = describeHorizonError(err);
    setError(t('common:payment.send.error', { detail }));
    return detail;
  }, [describeHorizonError, t]);

  const applySendResult = useCallback((payload) => {
    setStatus(payload.hash);
    setSentInfo({
      account: publicKey,
      network: payload.network || '',
      sourceFederation: payload.sourceFederation || '',
      sourceLabel: payload.sourceLabel || '',
      recipient: payload.recipient,
      recipientFederation: payload.recipientFederation || '',
      recipientLabel: payload.recipientLabel || '',
      amountDisplay: payload.amountDisplay,
      asset: payload.asset,
      memo: payload.memo,
      activated: !!payload.activated,
      muxedActivationCapture: !!payload.muxedActivationCapture,
      feeBumpHash: payload.feeBumpHash || '',
    });
  }, [publicKey]);

  const runPreflight = useCallback(async () => {
    // Ergebnis nach einem Netzwechsel nicht mehr in den State schreiben (gehoert zum alten Netz).
    const epoch = networkEpochRef.current;
    const setPreflightIfCurrent = (state) => { if (isCurrentEpoch(epoch)) setPreflight(state); };
    let nextState = {
      loading: true,
      err: '',
      destExists: true,
      activationRequired: false,
      minReserve: 0,
      desired: 0,
      adjusted: 0,
      willBump: false,
      resolvedDest: ''
    };
    try {
      setPreflightIfCurrent(nextState);
      const v = (dest || '').trim();
      if (!v) {
        nextState = { ...nextState, loading: false, err: t('publicKey:destination.error') };
        setPreflightIfCurrent(nextState);
        return nextState;
      }
      let resolvedDest;
      let resolvedAccountId;
      try {
        const resolved = await resolveOrValidateAccount(v);
        resolvedAccountId = resolved.accountId;
        resolvedDest = resolved.muxedAddress || resolved.accountId;
      } catch (resolveError) {
        const err = resolveError?.message === CONTRACT_ADDRESS_ERROR ? t(CONTRACT_ADDRESS_ERROR) : t('publicKey:destination.error');
        nextState = { ...nextState, loading: false, err };
        setPreflightIfCurrent(nextState);
        return nextState;
      }
      let desired;
      try {
        desired = normalizeAmountValue();
      } catch (e) {
        nextState = { ...nextState, loading: false, err: e?.message || t('common:payment.send.amountInvalid') };
        setPreflightIfCurrent(nextState);
        return nextState;
      }
      let destExists;
      try {
        destExists = await destinationExists(server, resolvedAccountId, t('errors:submitTransaction.failed.destinationUnreachable'));
      } catch (e) {
        nextState = { ...nextState, loading: false, err: e?.message || t('errors:unknown', 'Unbekannter Fehler') };
        setPreflightIfCurrent(nextState);
        return nextState;
      }
      if (!destExists) {
        if (assetKey !== 'XLM') {
          nextState = {
            loading: false,
            err: t('common:payment.send.destUnfundedNonNative', 'Destination account is not active. Please send XLM to activate it first or switch the asset to XLM.'),
            destExists,
            activationRequired: true,
            minReserve,
            desired,
            adjusted: desired,
            willBump: false,
            resolvedDest
          };
          setPreflightIfCurrent(nextState);
          return nextState;
        }
        const willBump = toStroops(desired) < toStroops(minReserve);
        const adjusted = willBump ? minReserve : desired;
        nextState = {
          loading: false,
          err: '',
          destExists,
          activationRequired: true,
          minReserve,
          desired,
          adjusted,
          willBump,
          resolvedDest
        };
        setPreflightIfCurrent(nextState);
        return nextState;
      }
      nextState = {
        loading: false,
        err: '',
        destExists,
        activationRequired: false,
        minReserve,
        desired,
        adjusted: desired,
        willBump: false,
        resolvedDest
      };
      setPreflightIfCurrent(nextState);
      return nextState;
    } catch (e) {
      nextState = { ...nextState, loading: false, err: e?.message || 'unknown' };
      setPreflightIfCurrent(nextState);
      return nextState;
    }
  }, [assetKey, minReserve, dest, isCurrentEpoch, normalizeAmountValue, server, t]);

  const formatNetworkLabel = useCallback((net) => {
    const v = String(net || '').toUpperCase();
    if (v === 'TESTNET') return t('network:testnet', 'Testnet');
    if (v === 'PUBLIC') return t('network:mainnet', 'Mainnet');
    return net || '';
  }, [t]);

  const buildSummaryItems = useCallback((summary, { includeValidUntil = true } = {}) => {
    if (!summary) return [];
    const items = [
      { label: t('publicKey:source', 'Quelle'), value: summary.source },
    ];
    if (summary.sourceFederation) {
      items.push({ label: t('wallet:federationDisplay.label', 'Föderationsadresse'), value: summary.sourceFederation });
    }
    if (summary.sourceLabel) {
      items.push({ label: t('wallet:federationDisplay.accountLabel', 'Label'), value: summary.sourceLabel });
    }
    items.push({ label: t('common:payment.send.recipient'), value: summary.recipient });
    if (summary.recipientFederation) {
      items.push({ label: t('wallet:federationDisplay.label', 'Föderationsadresse'), value: summary.recipientFederation });
    }
    if (summary.recipientLabel) {
      items.push({ label: t('wallet:federationDisplay.accountLabel', 'Label'), value: summary.recipientLabel });
    }
    items.push(
      { label: t('common:payment.send.amount'), value: summary.amount },
      { label: t('common:payment.send.memo'), value: summary.memo || '-' },
    );
    if (summary.network) {
      items.push({ label: t('common:networkLabel', 'Netzwerk'), value: formatNetworkLabel(summary.network) });
    }
    // G5 stage 2: only present for the async job/xdr-export flows (set at
    // creation time below) - the immediate-submit 'sent' summary never
    // carries this, since by the time that dialog shows, the transaction has
    // already executed and a validity window is no longer meaningful.
    if (includeValidUntil && summary.validUntil !== undefined) {
      items.push({ label: t('multisig:detail.validUntil.label', 'Gültig bis'), value: formatValidUntil(summary.validUntil, i18n.language, t) });
    }
    return items;
  }, [formatNetworkLabel, i18n.language, t]);

  const reopenSelection = useCallback((choice) => {
    setResultDialog(null);
    if (choice) setConfirmChoice(choice);
    setShowConfirmModal(true);
    void runPreflight();
  }, [runPreflight]);

  // Text fuer "Details kopieren" im Ergebnis einer gesendeten Transaktion.
  const sentDetailsText = useCallback((dialog) => {
    if (!dialog) return '';
    const lines = buildSummaryItems(dialog.summary).map((item) => `${item.label}: ${item.value}`);
    if (dialog.hash) {
      const hashLabel = dialog.type === 'sent'
        ? t('multisig:confirm.result.sent.hashLabel', 'Transaktions-Hash')
        : t('multisig:confirm.result.job.hashLabel', 'Transaktions-Hash');
      lines.push(`${hashLabel}: ${dialog.hash}`);
    }
    if (dialog.feeBumpHash) lines.push(t('common:payment.send.feeBumpHash', { hash: dialog.feeBumpHash }));
    return lines.filter(Boolean).join('\n');
  }, [buildSummaryItems, t]);

  const showErrorMessage = useCallback((msg) => {
    setError(msg || '');
    try {
      if (msg && typeof window !== 'undefined') {
        window.alert(msg);
      }
    } catch { /* ignore alert errors */ }
  }, []);

  // Review SGB-10, SGC-10: Verlaesst der Nutzer den Dialog eines laufenden oder offenen Vorgangs (Schliessen, X,
  // Escape, Zurueck, Zum Job), oeffnet ihn keine spaete Antwort wieder. Gemeinsam fuer alle Ausgaenge des Dialogs.
  const dismissResultDialog = useCallback(() => {
    const op = mergeOpRef.current;
    if (op && resultDialogRef.current?.mergeOpId === op.id) op.dismissed = true;
    setResultDialog(null);
  }, []);

  const closeResultDialog = useCallback(() => {
    dismissResultDialog();
    setLastResultDialog(null);
    setSecretReturnTo('');
  }, [dismissResultDialog]);

  // Ein Job darf nur im Netz signiert werden, in dem er angelegt wurde (expectedJob,
  // lokal bekannt). Faellt ein Ergebnis nach einem Netzwechsel noch an, bleibt es
  // sichtbar, "Jetzt signieren" aber gesperrt.
  const jobMatchesCurrentNetwork = useCallback((dialog) => {
    const jobNetwork = dialog?.expectedJob?.network;
    const current = currentNetworkRef.current;
    return !!jobNetwork
      && jobNetwork === getNetworkConfig(current).backendId
      && readStoredNetworkId() === current;
  }, []);

  // Dialog mit offenem Ausgang fuer diesen Vorgang. Ein vom Nutzer geschlossener Dialog kommt nicht wieder, ein fremder
  // Dialog (anderer Job) wird nicht ersetzt (SGB-10).
  const showOpenOutcome = useCallback((op) => {
    if (op.dismissed) return;
    setResultDialog((prev) => (prev && prev.mergeOpId !== op.id && prev.jobId !== op.jobId
      ? prev
      : { ...op.job, outcomeOpen: true, outcomeKind: 'sign', noNewSignature: false, mergeOpId: op.id }));
  }, []);
  // Offenen Ausgang zeigen und den Stand des Jobs nachladen. Uebernommen wird er nur mit passender Job-ID und lokalem
  // Hash und nur, wenn er den Ausgang wirklich klaert (clarifiesOpenOutcome); sonst bleibt er offen (SGB-7).
  // Review SGC-2: Nach ausdruecklichem submit_unclear klaert ein Endzustand nur als belastbare Klaerung (submitUnclear).
  const showJobOutcome = useCallback(async (op, { submitUnclear = false } = {}) => {
    showOpenOutcome(op);
    if (op.dismissed) return;
    // Review SGG-3: nachladen nur mit einem noch gueltigen Token (keine Sperre, kein Kontowechsel), sonst bleibt der
    // Ausgang offen und der Stand wird im Detail nach der Anmeldung sichtbar.
    const token = usableJobToken(op.job, publicKeyRef.current);
    if (!token) return;
    let data;
    try {
      data = await getPendingMultisigJob(op.jobId, token);
    } catch {
      return;
    }
    const parsed = parseJob(data, { expectedId: op.jobId, expectedHash: op.hash });
    if (!parsed.ok || !clarifiesOpenOutcome(parsed.job, op.signerKeys, { submitUnclear })) return;
    const job = parsed.job;
    const signed = signerOutcome(op.job.collectedSigners, job.collectedSigners, op.signerKeys);
    setResultDialog((cur) => (cur?.mergeOpId === op.id && cur.outcomeOpen ? {
      ...cur,
      status: job.status,
      ledgerCheckPending: job.ledgerCheckPending,
      liveCheckIncomplete: job.liveCheckIncomplete,
      collectedSigners: Array.isArray(job.collectedSigners) ? job.collectedSigners : cur.collectedSigners,
      submitReason: submitReasonText(job.submittedResult),
      submitAttempted: isRejectedSendAttempt(job.status, job.submittedResult),
      // Ein offener Stand mit schon vorher vorhandener eigener Signatur belegt keine neue Annahme (SGC-2, SGC-7).
      noNewSignature: signed.accepted && !signed.newSignature,
      outcomeOpen: false,
    } : cur));
  }, [showOpenOutcome]);
  // Review SGB-9, SGB-10: Unterbrechung waehrend der Merge unterwegs ist (Zurueck, X, Escape, Sperre, Netzwechsel):
  // Key-Abfrage schliessen und den offenen Ausgang zeigen, nie den alten Stand. true heisst: unterbrochen.
  const interruptRunningMerge = useCallback(() => {
    const op = mergeOpRef.current;
    if (!interruptMergeOutcome(op)) return false;
    setShowSecretModal(false);
    setSecretError('');
    setSecretContext('');
    setSecretReturnTo('');
    setSecretJobId('');
    setLastResultDialog(null);
    showOpenOutcome(op);
    return true;
  }, [showOpenOutcome]);

  // Review M-6: Keys aus dem Key-Dialog werden erst nach Erfolg gemerkt (gesendet, Job angelegt oder Signatur
  // angenommen), nicht schon beim Bestaetigen. Bis dahin liegt hier, was gemerkt werden soll; Abbrechen verwirft es.
  const pendingRememberRef = useRef(null);
  // isStale: Waechter des Aufrufers bis in den Schreibvorgang (Abbruch, Wechsel, Verlassen; Review SGA-7).
  const rememberPendingKeys = useCallback(async (isStale = () => false) => {
    const pending = pendingRememberRef.current;
    pendingRememberRef.current = null;
    if (!pending) return;
    const stale = () => isStale() || pending.lockEpoch !== getLockEpoch() || publicKeyRef.current !== pending.account;
    if (stale()) return;
    const res = await rememberAfterSuccess(pending.account, pending.collected, pending.remember, pending.network, pending.lockEpoch, { isStale: stale });
    if (res === 'insecure') setError(t('secretKey:remember.insecureContextError'));
  }, [t]);

  const reviewCancelRef = useRef(null);
  const memoMismatchCancelRef = useRef(null);
  const closeReviewDialog = useCallback(() => {
    pendingRememberRef.current = null;
    setReviewDialog({ open: false, signers: [], preflight: null, snapshot: null });
    setReviewError('');
    setReviewProcessing(false);
  }, []);

  // Schliessen durch den Nutzer (X, Escape, Abbrechen): laufendes Senden als abgebrochen
  // markieren und das Warten am Lock beenden. Ein Submit, der schon unterwegs ist, laeuft zu
  // Ende; sein Ergebnis erscheint auf der Seite.
  const reviewStalled = useStallRelease(reviewProcessing && !lockWaiting);
  const reviewLocked = reviewProcessing && !lockWaiting && !reviewStalled;
  // Buendel 5 Teil A (Review N4): Senden, Signieren oder Job/XDR bauen laeuft: vor dem Verlassen nachfragen
  useOperationGuard(reviewProcessing || isProcessing || unsignedBusy);
  const cancelReview = useCallback(() => {
    if (reviewFlowRef.current) reviewFlowRef.current.cancelled = true;
    sendAbortRef.current?.abort();
    closeReviewDialog();
  }, [closeReviewDialog]);

  useEffect(() => {
    const onLocked = () => {
      cancelReview();
      pendingMemoActionRef.current = null;
      setMemoMismatchDialog(null);
      cancelUnsignedFlow();
      closeConfirmDialogs();
      // Review SGB-9: Laeuft der Merge schon, bleibt seine Antwort auswertbar (offener Ausgang), gemerkt wird nichts.
      if (!interruptRunningMerge()) cancelSecretFlow();
      closeSecretModal();
      // Review SGG-3: Kopien des Zugriffstokens in Ergebnisdialog und gemerktem Dialog verwerfen, Fakten bleiben.
      setResultDialog(withoutJobToken);
      setLastResultDialog(withoutJobToken);
    };
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, [cancelReview, cancelSecretFlow, cancelUnsignedFlow, closeConfirmDialogs, closeSecretModal, interruptRunningMerge]);
  // Review SGG-3: Kontowechsel entwertet die Token-Kopien der Ergebnisdialoge wie eine Sperre (erster Render zaehlt nicht).
  const tokenAccountRef = useRef(publicKey);
  useEffect(() => {
    if (tokenAccountRef.current === publicKey) return;
    tokenAccountRef.current = publicKey;
    setResultDialog(withoutJobToken);
    setLastResultDialog(withoutJobToken);
  }, [publicKey]);

  const txExplorers = useMemo(() => {
    const list = explorers || [];
    return {
      stellarchain: list.find((exp) => (exp.key || exp.id) === 'stellarchain') || null,
      stellarExpert: list.find((exp) => (exp.key || exp.id) === 'stellar_expert') || null,
    };
  }, [explorers]);

  const thresholdsForModal = useMemo(() => {
    if (!accountInfo?.thresholds) return null;
    return {
      low_threshold: Number(accountInfo.thresholds.low_threshold ?? 0),
      med_threshold: Number(accountInfo.thresholds.med_threshold ?? 0),
      high_threshold: Number(accountInfo.thresholds.high_threshold ?? 0),
    };
  }, [accountInfo]);
  const signersForModal = useMemo(
    () => (accountInfo?.signers || []).map((s) => ({
      public_key: s.key || s.public_key || s.ed25519PublicKey || '',
      weight: Number(s.weight || 0),
    })).filter((s) => !!s.public_key),
    [accountInfo]
  );
  const requiredThreshold = useMemo(
    () => getRequiredThreshold('payment', thresholdsForModal),
    [thresholdsForModal]
  );
  const masterWeight = useMemo(() => {
    const master = signersForModal.find((s) => s.public_key === publicKey);
    return Number(master?.weight || 0);
  }, [signersForModal, publicKey]);

  // Formular, Konto (server) und Passphrase muessen zum selben Netz gehoeren: zum Netz,
  // mit dem das Formular geladen wurde (netLabel/fieldsNetworkRef), zum gespeicherten
  // globalen Netz (anderer Tab, Event noch nicht da) und, falls bestaetigt, zum Netz der
  // Pruefung. Sonst nichts bauen oder signieren.
  const assertFormNetwork = useCallback((formNetwork, expectedNetwork) => {
    if (
      readStoredNetworkId() !== formNetwork
      || fieldsNetworkRef.current !== formNetwork
      || currentNetworkRef.current !== formNetwork
      || (expectedNetwork && expectedNetwork !== formNetwork)
    ) {
      throw new Error(t('common:payment.send.networkChanged.aborted'));
    }
  }, [t]);

  // adjustAccount (nur Direktversand): Konto vor dem Bauen anpassen (Pin der Sequence einer
  // frueheren, laut Horizon nicht ausgefuehrten Transaktion, siehe guardedSubmit).
  const confirmedPayment = useCallback((preflightResult) => {
    const destination = preflightResult?.resolvedDest;
    if (!destination || typeof preflightResult.activationRequired !== 'boolean') {
      throw new Error(t('common:payment.send.reviewChanged'));
    }
    const [code, issuer] = assetKey.split(':');
    const asset = assetKey === 'XLM' ? Asset.native() : new Asset(code, issuer);
    const amount = normalizeAmountValue();
    const { memo } = buildMemoObject();
    return {
      source: publicKey,
      passphrase: passphraseFor(netLabel),
      destination,
      operations: paymentOperations({
        destination,
        baseDestination: StrKey.isValidMed25519PublicKey(destination) ? extractBasePublicKeyFromMuxed(destination) : destination,
        activate: preflightResult.activationRequired,
        amount,
        asset,
        minReserve: preflightResult.minReserve,
      }),
      memo: (memo || Memo.none()).toXDRObject().toXDR('base64'),
    };
  }, [assetKey, buildMemoObject, netLabel, normalizeAmountValue, publicKey, t]);

  const buildPaymentTx = useCallback(async ({ signers, signTx = false, requireSigners = false, immediateSubmit = false, expectedNetwork = '', adjustAccount = null, checkedRecipient, approval, lockEpoch, isAborted } = {}) => {
    const signerList = Array.isArray(signers) ? signers.filter(Boolean) : [];
    const primary = signerList[0];
    if (requireSigners && !primary) throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
    if (primary) {
      const sec = primary.secret?.();
      if (sec) keypairFromSecret(sec); // validate
    }
    // Passphrase aus dem Netz der Seite (wie server), nicht neu aus localStorage: sonst
    // koennten Konto und Transaktion nach einem Wechsel in einem anderen Tab aus
    // verschiedenen Netzen stammen.
    const formNetwork = netLabel;
    assertFormNetwork(formNetwork, expectedNetwork);
    const net = passphraseFor(formNetwork);
    // Review SFY-7: abgebrochener Ablauf nach jedem Warten pruefen, nicht erst vor der Signatur: sonst laufen weitere
    // Anfragen (Gebuehr, Aufloesung, Ziel, Memo-Pflicht) und halten den Sende-Lock.
    const checkAborted = () => {
      if (typeof isAborted === 'function' && isAborted()) throw Object.assign(new Error('flow_cancelled'), { code: 'flow_cancelled' });
    };
    const loadedAccount = await server.loadAccount(publicKey);
    checkAborted();
    const account = adjustAccount ? adjustAccount(loadedAccount) : loadedAccount;
    const fee = await resolveFeePerOp(server, { deferred: !immediateSubmit });
    checkAborted();
    const { memo, display: memoDisplay } = buildMemoObject();
    let resolvedDest;
    let resolvedAccountId;
    let isMuxedDestination;
    let resolved;
    try {
      resolved = await resolveOrValidateAccount(dest);
      resolvedAccountId = resolved.accountId;
      resolvedDest = resolved.muxedAddress || resolved.accountId;
      isMuxedDestination = !!resolved.muxedAddress;
    } catch (resolveError) {
      throw new Error(t(resolveError?.message || 'resolveOrValidatePublicKey.invalid'));
    }
    checkAborted();
    if (!sameFederationRequirement(checkedRecipient, resolved)) {
      throw Object.assign(new Error(t('common:payment.send.reviewChanged')), { code: 'payment_review_changed' });
    }
    const paymentAmount = normalizeAmountValue();
    let asset;
    let assetLabel = 'XLM';
    if (assetKey === 'XLM') {
      asset = Asset.native();
    } else {
      const [code, issuer] = assetKey.split(':');
      asset = new Asset(code, issuer);
      assetLabel = sendAssetLabel(assetKey);
    }

    const destExists = await destinationExists(server, resolvedAccountId, t('errors:submitTransaction.failed.destinationUnreachable'));
    checkAborted();

    const txTimeout = immediateSubmit
      ? LOCAL_SUBMIT_TIMEOUT_SECONDS
      : Math.max(60, Number(multisigTimeoutSeconds || 0) || 86400);
    const activated = !destExists;
    const muxedActivationCapture = activated && isMuxedDestination;
    if (activated && assetKey !== 'XLM') {
      throw new Error(t('common:payment.send.destUnfundedNonNative'));
    }
    const builder = new TransactionBuilder(account, { fee, networkPassphrase: net, memo });
    for (const op of paymentOperations({
      destination: resolvedDest, baseDestination: resolvedAccountId, activate: activated,
      amount: paymentAmount, asset, minReserve,
    })) {
      builder.addOperation(op);
    }
    const tx = builder.setTimeout(txTimeout).build();

    // Memo-Pflicht (SEP-29) an der FERTIGEN Transaktion, auf allen Wegen (Direktversand, lokale
    // Multisig-Signatur, Job, XDR-Export) und vor dem Signieren (Review SFR-1). Vorher pruefte nur der
    // Direktversand, und erst nach dem Signieren; Job und Export verliessen sich auf die Vorpruefung.
    // Fail-closed: Ziel nicht ladbar heisst PreSubmitCheckError, nichts signiert, gesendet oder exportiert.
    await verifyMemoRequired(server, tx, { isAborted });

    // Nach allen Horizon-Aufrufen und unmittelbar vor dem Signieren erneut: zwischen
    // Bestaetigen und hier kann das Netz gewechselt haben. Gilt auch ohne Signatur
    // (Export, Job ohne lokalen Key), damit kein Ergebnis des alten Netzes herauskommt.
    assertFormNetwork(formNetwork, expectedNetwork);
    if (signTx && signerList.length && lockEpoch !== getLockEpoch()) throw new SendBlockedError('lockCancelled');
    // Ablauf abgebrochen (Abbrechen, X, Escape), Netz gewechselt (auch hin und zurueck) oder gesperrt, waehrend
    // gebaut wurde: nichts signieren und nichts zurueckgeben (Review SFX-2).
    checkAborted();
    // Freigabe (SKM-07): Pflicht beim Signieren; liegt eine vor, gilt sie auch fuer unsignierte Ergebnisse
    // (Job ohne lokalen Key, XDR-Export), damit kein anderes Ziel als das gepruefte herauskommt (Review SFR-1).
    if (approval || (signTx && signerList.length)) {
      if (!approval || approval.source !== tx.source || approval.passphrase !== tx.networkPassphrase
        || approval.destination !== resolvedDest
        || approval.memo !== tx.memo.toXDRObject().toXDR('base64')
        || approval.operations.length !== tx.tx.operations.length
        || approval.operations.some((op, index) => op.toXDR('base64') !== tx.tx.operations[index].toXDR('base64'))) {
        throw Object.assign(new Error(t('common:payment.send.reviewChanged')), { code: 'payment_review_changed' });
      }
    }
    if (signTx && signerList.length) {
      try {
        attachSignatures(tx, signerList.map((kp) => toCollectedSigner(kp)));
      } catch (err) {
        // Anzeige wie bisher: uebersetzte Meldung statt des Schluessels.
        console.error('[SKM] Payment signing failed for one or more keys', err);
        throw new Error(t('errors:submitTransaction.failed.signingFailed', 'One or more signatures could not be created. Please try again.'));
      }
      if (import.meta.env.MODE !== 'production') {
        const required = requiredThreshold || 0;
        const signerMeta = signerList.map((s) => ({ publicKey: s.publicKey(), weight: (signersForModal.find((si)=>si.public_key===s.publicKey())?.weight)||0 }));
        const current = signerMeta.reduce((acc, s) => acc + Number(s.weight || 0), 0);
        console.debug('multisig payment signing', { required, current, signers: signerMeta });
      }
    }

    const amountDisplayOut = activated ? tx.operations[0].startingBalance : paymentAmount;

    return {
      tx,
      meta: {
        recipient: resolvedDest,
        amountDisplay: amountDisplayOut,
        asset: assetLabel,
        memo: memoDisplay,
        activated,
        muxedActivationCapture,
      },
    };
  }, [assertFormNetwork, assetKey, minReserve, buildMemoObject, dest, multisigTimeoutSeconds, netLabel, normalizeAmountValue, publicKey, requiredThreshold, server, signersForModal, t]);

  // Send-time guard against sending without a memo a federation server expects (SEP-2).
  // Re-resolves `dest` fresh (same call buildPaymentTx itself makes) rather than trusting
  // the resolve-effect's state, so a debounced/stale effect can't let a mismatch slip
  // through. Pass the checked requirement to the builder, including on an explicit override.
  const [memoMismatchDialog, setMemoMismatchDialog] = useState(null);

  const checkFederationMemoMismatch = useCallback(async (cancelled) => {
    const v = (dest || '').trim();
    let resolved;
    try {
      resolved = await resolveOrValidateAccount(v);
    } catch {
      // Der Builder löst erneut auf. Eine dann auftauchende Memo-Vorgabe verlangt eine neue Prüfung.
      return { resolved: null, matches: true };
    }
    if (cancelled() || (resolved.memo == null && resolved.memoType == null)) return { resolved, matches: true };
    const mapped = federationMemoToLocal(resolved.memoType, resolved.memo);
    let currentMemo;
    let currentMemoDisplay;
    try {
      ({ memo: currentMemo, display: currentMemoDisplay } = buildMemoObject());
    } catch {
      return { resolved, matches: true }; // Der Builder meldet das ungültige Formular-Memo vor der Signatur.
    }
    if (memoMatches(currentMemo, mapped)) return { resolved, matches: true };
    setMemoMismatchDialog({
      mappable: !!mapped,
      expectedMemo: mapped ? mapped.memoVal : '',
      expectedMemoType: mapped ? mapped.memoType : null,
      currentMemo: currentMemoDisplay,
      currentMemoType: currentMemo?.type,
    });
    return { resolved, matches: false };
  }, [dest, buildMemoObject]);

  const closeMemoMismatchDialog = useCallback(() => {
    setMemoMismatchDialog(null);
    pendingMemoActionRef.current = null;
  }, []);

  // Applies the federation-expected memo to the form. Deliberately does NOT auto-resume the
  // send afterwards - re-reading component state synchronously after a setState call would
  // still observe the pre-update value, so silently resubmitting here risks sending with the
  // very state the user just changed on screen. Requiring an explicit second click on Send
  // is safer for a money-movement action, and now the mismatch check will pass.
  // Review DC-1: Auch der Pruefdialog schliesst. Er zeigte sonst noch das alte Memo, und der Fokus kaeme auf seinen
  // Bestaetigen-Knopf zurueck. Gesendet wird erst nach einem neuen Senden mit neuer Pruefansicht (AGENTS.md Regel 3).
  const acceptExpectedFederationMemo = useCallback(() => {
    closeReviewDialog();
    setMemoMismatchDialog((dlg) => {
      if (dlg?.mappable) {
        setMemoType(dlg.expectedMemoType);
        setMemoVal(dlg.expectedMemo);
        autoFilledMemoRef.current = dlg.expectedMemo;
        setFederationMemoApplied(true);
      }
      return null;
    });
    pendingMemoActionRef.current = null;
  }, [closeReviewDialog]);

  // "Send anyway": safe to resume the exact action that was paused, even though it was
  // captured in an earlier render's closure - nothing relevant (dest/memo state) has changed
  // between the check and this click, since the user only interacted with the dialog itself.
  const sendAnywayDespiteMemoMismatch = useCallback(async () => {
    const action = pendingMemoActionRef.current;
    closeMemoMismatchDialog();
    if (action) await action();
  }, [closeMemoMismatchDialog]);

  // Send-time guard against a payment that's protocol-guaranteed to fail: the recipient has
  // no trustline for the asset, or has one the issuer hasn't authorized. Unlike the memo
  // mismatch check above, this hard-blocks - there is no legitimate "send anyway", the
  // transaction cannot succeed either way. A destination that doesn't exist yet is left
  // alone (no trustline can exist on an unfunded account; the existing activation path
  // already covers that case), and a genuine Horizon failure (network/timeout) never blocks
  // - only a definitive "no trustline"/"not authorized" answer does, same as before this
  // check existed, just with a console warning for debugging.
  const checkRecipientTrustlineStatus = useCallback(async () => {
    if (assetKey === 'XLM') return { status: 'ok' };
    const v = (dest || '').trim();
    if (!v) return { status: 'ok' };
    const [assetCode, assetIssuer] = assetKey.split(':');

    let resolvedAccountId;
    try {
      const resolved = await resolveOrValidateAccount(v);
      resolvedAccountId = resolved.accountId;
    } catch {
      return { status: 'ok' }; // resolution failure is reported by buildPaymentTx's own error handling
    }

    // The issuer never holds a trustline on its own asset - sending back to it (redemption/
    // burn) is protocol-valid without one, so it must never be treated as "no trustline".
    if (resolvedAccountId === assetIssuer) return { status: 'ok' };

    let account;
    try {
      account = await server.loadAccount(resolvedAccountId);
    } catch (e) {
      if (e?.response?.status === 404) return { status: 'ok' }; // unfunded - activation path handles this
      console.warn('[SKM] trustline preflight: could not load recipient account', e);
      return { status: 'ok' };
    }

    const balance = (account.balances || []).find(
      (b) => b.asset_code === assetCode && b.asset_issuer === assetIssuer
    );
    // Name mit Herausgeber bei einem Token wie XLM: sonst hiesse es keine Trustline fuer XLM (Review NL-8)
    if (!balance) return { status: 'no_trustline', assetLabel: sendAssetLabel(`${assetCode}:${assetIssuer}`) };

    // stellar-core checks only the trustline's own authorized flag at payment time - an
    // issuer that later drops AUTH_REQUIRED does not retroactively authorize existing
    // trustlines, so gating on the issuer's current flag would let a still-unauthorized
    // trustline through. is_authorized === false is sufficient on its own.
    if (balance.is_authorized === false) {
      return { status: 'not_authorized', assetLabel: sendAssetLabel(`${assetCode}:${assetIssuer}`) };
    }
    return { status: 'ok' };
  }, [assetKey, dest, server]);

  // SEP-29: Das Ziel verlangt ein Memo (config.memo_required = 1, typisch Boersen). Ohne Memo
  // kommt die Zahlung zwar an, kann beim Empfaenger aber keinem Kunden zugeordnet werden -
  // daher harte Sperre wie bei der Trustline, ohne "trotzdem senden". Eine M-Adresse traegt
  // die Zuordnung selbst und ist laut SEP-29 ausgenommen. Vorpruefung fuer fruehe Rueckmeldung:
  // Kann das Ziel nicht geladen werden (ausser 404), gilt "nicht pruefbar" und es wird nicht
  // gesendet (fail-closed). Massgeblich ist beim Direktversand verifyMemoRequired an der gebauten
  // Transaktion, siehe submitPayment (die Aufloesung einer Federation-Adresse kann sich zwischen
  // Vorpruefung und Bauen unterscheiden).
  // cancelled: Abbruch des Ablaufs (Escape, Netzwechsel, Sperre). Vor jedem Laden und jeder Wiederholung geprueft,
  // abgebrochen wird nichts mehr geladen (Review SFZ-9).
  const checkRecipientMemoRequired = useCallback(async (cancelled = () => false) => {
    const v = (dest || '').trim();
    if (!v) return { status: 'ok' };

    let resolved;
    try {
      resolved = await resolveOrValidateAccount(v);
    } catch {
      return { status: 'ok' }; // resolution failure is reported by buildPaymentTx's own error handling
    }
    if (resolved?.muxedAddress) return { status: 'ok' };

    let hasMemo;
    try {
      hasMemo = !!buildMemoObject().memo;
    } catch {
      return { status: 'ok' }; // an invalid memo is already reported by buildMemoObject's own caller
    }
    if (hasMemo) return { status: 'ok' };

    let account;
    try {
      // Nur das Laden (GET) wird bei kurzzeitigen Fehlern mit Wartezeit wiederholt.
      account = await loadWithBackoff(() => {
        if (cancelled()) throw Object.assign(new Error('flow_cancelled'), { code: 'flow_cancelled' });
        return server.loadAccount(resolved.accountId);
      }, { isRetryable: (err) => err?.code !== 'flow_cancelled' && !cancelled() && isTransientLoadError(err) });
    } catch (e) {
      if (e?.code === 'flow_cancelled' || cancelled()) return { status: 'cancelled' };
      // Unfunded (activation path): kein Konto, also keine Memo-Pflicht. Erkennung ueber die Klasse
      // des SDK, nicht ueber response.status (bei NotFoundError ist response der Body).
      if (isNotFoundError(e)) return { status: 'ok' };
      console.warn('[SKM] memo_required preflight: could not load recipient account', e);
      // Fail-closed: Ohne Pruefung nicht senden (das SDK-Nachladen vor dem POST entfaellt).
      return { status: 'unverifiable', error: e };
    }
    const requirement = memoRequirement(account);
    if (requirement === 'required') return { status: 'memo_required' };
    // Review SFR-8: fehlende oder unlesbare Kontodaten heissen nicht pruefbar, nicht keine Pflicht.
    if (requirement !== 'none') return { status: 'unverifiable', unknown: true, error: new Error('memo_requirement_unknown') };
    return { status: 'ok' };
  }, [buildMemoObject, dest, server]);

  // Runs all pre-submit guards - trustline and SEP-29 memo_required (hard blocks, no override),
  // then federation-memo (soft block via a confirmation dialog) - in the same order at every
  // entry point that can actually move funds, so none of them can skip a check.
  // `onHardBlock(message)` is invoked (and this resolves to false without calling `proceed`)
  // when the payment is protocol-guaranteed to fail or would not be attributable. Otherwise `proceed` either runs immediately (both checks
  // passed) or is captured in pendingMemoActionRef for the memo dialog's "send anyway" to
  // resume later - callers must give `proceed` its own try/catch/finally, since it may run
  // from that later, unguarded call instead of from here.
  // wrapResume: Huelle fuer Trotzdem senden nach dem Memo-Dialog. Job und Export uebernehmen damit ihre Ablaufsperre
  // erneut, denn der erste Durchlauf hat sie beim Oeffnen des Dialogs schon freigegeben (Review SFX-2).
  const runPreSubmitChecks = useCallback(async (proceed, onHardBlock, cancelled = () => false, wrapResume = null) => {
    const timedOut = () => { onHardBlock(t('common:payment.send.precheckTimeout')); return false; };
    const trustlineStatus = await withPrecheckTimeout(checkRecipientTrustlineStatus());
    if (cancelled()) return false;
    if (trustlineStatus === PRECHECK_TIMED_OUT) return timedOut();
    if (trustlineStatus.status === 'no_trustline') {
      onHardBlock(t('common:payment.send.trustlineError.noTrustline', { asset: trustlineStatus.assetLabel }));
      return false;
    }
    if (trustlineStatus.status === 'not_authorized') {
      onHardBlock(t('common:payment.send.trustlineError.notAuthorized', { asset: trustlineStatus.assetLabel }));
      return false;
    }

    // Review SGA-11: Nach dem Zeitlimit gilt die Pruefung als abgebrochen; eine Wiederholung startet keinen GET mehr.
    let memoCheckExpired = false;
    const memoRequiredStatus = await withPrecheckTimeout(
      checkRecipientMemoRequired(() => cancelled() || memoCheckExpired),
      () => { memoCheckExpired = true; },
    );
    if (cancelled() || memoRequiredStatus?.status === 'cancelled') return false;
    if (memoRequiredStatus === PRECHECK_TIMED_OUT) return timedOut();
    if (memoRequiredStatus.status === 'memo_required') {
      onHardBlock(t('common:payment.send.memoRequired.error'));
      return false;
    }
    if (memoRequiredStatus.status === 'unverifiable') {
      // Nicht erreichbar oder Kontodaten unvollstaendig bzw. beschaedigt: eigener Text, nicht "Horizon antwortete nicht" (Review SFX-3).
      onHardBlock(t(memoRequiredStatus.unknown ? 'errors:submitTransaction.failed.memoCheck.unknown' : 'errors:submitTransaction.failed.memoCheck.unreachable'));
      return false;
    }

    const memoCheck = await withPrecheckTimeout(checkFederationMemoMismatch(cancelled));
    if (cancelled()) return false;
    if (memoCheck === PRECHECK_TIMED_OUT) return timedOut();
    if (!memoCheck.matches) {
      const resume = () => proceed(memoCheck.resolved);
      pendingMemoActionRef.current = wrapResume ? () => wrapResume(resume) : resume;
      return false;
    }

    await proceed(memoCheck.resolved);
    return true;
  }, [checkRecipientTrustlineStatus, checkRecipientMemoRequired, checkFederationMemoMismatch, t]);

  // Direktversand und lokaler Multisig-Versand. Nach den Regeln der Sammelzahlung
  // (guardedSubmit): exklusiv pro Netz, gesperrt bei unklarem Eintrag des Kontos, Eintrag vor
  // dem Submit, Pin der Sequence nach "nicht ausgefuehrt". sentKey/snapshot: oeffentliche
  // Daten der Zahlung fuer Anzeige und Vermerk nach einer spaeteren Klaerung.
  const submitPayment = useCallback(async (signerKeypairs, expectedNetwork = '', { sentKey = null, snapshot = null, checkedRecipient, approval, lockEpoch } = {}) => {
    const signerList = Array.isArray(signerKeypairs) ? signerKeypairs : [signerKeypairs];
    const sendNetwork = netLabel;
    const controller = new AbortController();
    sendAbortRef.current = controller;
    try {
      const { res, built, hash: txHash } = await guardedSubmit({
        network: sendNetwork,
        account: publicKey,
        server,
        networkPassphrase: passphraseFor(sendNetwork),
        signal: controller.signal,
        onWaiting: () => setLockWaiting(true),
        // Laden im Lock mit Zeitlimit: ein haengender Horizon-Aufruf haelt den Lock nicht fest.
        buildTimeoutMs: LOAD_IN_LOCK_TIMEOUT_MS,
        // Die Memo-Pruefung (SEP-29) macht SKM selbst, an der FERTIG GEBAUTEN Transaktion (buildTx,
        // vor dem Eintrag): geprueft wird genau das Ziel, das gesendet wird, nicht ein separat
        // aufgeloester Empfaenger. Ein Fehler dabei heisst "nichts gesendet" (PreSubmitCheckError).
        // Der POST laedt das Empfaengerkonto danach nicht noch einmal (skipMemoRequiredCheck).
        skipMemoRequiredCheck: true,
        buildTx: async ({ adjustAccount, isExpired }) => {
          setLockWaiting(false);
          // verifyMemoRequired laeuft im Builder, vor dem Signieren (Review SFR-1). Zeitlimit abgelaufen: nicht mehr
          // signieren (Review SFZ-8).
          // Review SGA-12: Verlassen der Seite (controller) bricht vor der Signatur ebenso ab.
          return buildPaymentTx({ signers: signerList, signTx: true, requireSigners: true, immediateSubmit: true, expectedNetwork, adjustAccount, checkedRecipient, approval, lockEpoch, isAborted: () => isExpired() || controller.signal.aborted });
        },
        entryData: ({ meta }) => ({
          origin: 'payment',
          payment: sentKey ? {
            dest: sentKey.dest, amount: sentKey.amount, assetKey: sentKey.assetKey, memoType: sentKey.memoType, memoVal: sentKey.memoVal,
            resolvedDest: meta.recipient || '', federationAccount: sentKey.federationAccount || '',
          } : undefined,
          summary: {
            recipient: meta.recipient,
            amountDisplay: meta.amountDisplay,
            asset: meta.asset,
            memo: meta.memo,
            activated: !!meta.activated,
            muxedActivationCapture: !!meta.muxedActivationCapture,
            sourceFederation: snapshot?.sourceFederation || '',
            sourceLabel: snapshot?.sourceLabel || '',
            recipientFederation: snapshot?.recipientFederation || '',
            recipientLabel: snapshot?.recipientLabel || '',
          },
        }),
      });
      const { meta } = built;
      return {
        // Immer der Hash, den wir gesendet haben; ein Fee-Bump einer anderen Partei um unsere
        // Transaktion steht zusaetzlich in feeBumpHash (Details).
        hash: txHash,
        feeBumpHash: res?.feeBumpHash || '',
        recipient: meta.recipient,
        amountDisplay: meta.amountDisplay,
        asset: meta.asset,
        memo: meta.memo,
        activated: meta.activated,
        muxedActivationCapture: meta.muxedActivationCapture,
        network: sendNetwork,
      };
    } finally {
      if (sendAbortRef.current === controller) sendAbortRef.current = null;
      setLockWaiting(false);
      bumpSendGuard();
    }
  }, [buildPaymentTx, bumpSendGuard, netLabel, publicKey, server]);

  // Job und XDR-Export: bauen nur, wenn das Konto nicht gesperrt ist; offene Pins werden angewendet.
  // signal: Abbruch des Ablaufs (Warten am Lock endet mit 'lockCancelled'). Das Laden im Lock
  // hat ein Zeitlimit, damit ein haengender Horizon-Aufruf den Lock nicht festhaelt.
  const buildUnsignedGuarded = useCallback(async (args, { signal } = {}) => {
    try {
      return await guardedUnsignedBuild({
        network: netLabel,
        account: publicKey,
        signal,
        onWaiting: () => setLockWaiting(true),
        buildTimeoutMs: LOAD_IN_LOCK_TIMEOUT_MS,
        build: ({ adjustAccount, isExpired }) => {
          setLockWaiting(false);
          // Review SFZ-8: Nach dem Zeitlimit zaehlt der Ablauf als abgebrochen, auch im noch laufenden Builder.
          const isAborted = () => !!isExpired?.() || !!args.isAborted?.();
          return buildPaymentTx({ ...args, adjustAccount, isAborted });
        },
      });
    } finally {
      setLockWaiting(false);
    }
  }, [buildPaymentTx, netLabel, publicKey]);

  // Export produces an unsigned XDR that may be signed and submitted later - possibly by a
  // different person, offline, well after this click. Skipping the pre-submit guards here
  // would let a protocol-guaranteed-to-fail (no trustline) or federation-memo-mismatched XDR
  // out the door, only to surface as a raw error code at submit time, far removed from this
  // form's context. Routed through the same runPreSubmitChecks as the other send paths so
  // none of them can drift out of sync again; the trustline block hard-stops (no "export
  // anyway" - the tx cannot succeed either way), while a memo mismatch reuses the existing
  // confirmation dialog and resumes via "Send anyway" into export instead of submitPayment.
  // flow: Ablauf aus handleConfirmProceed (Review AB-1); abgebrochen (Seite ausgehaengt) heisst kein XDR mehr.
  const handleExportXdr = useCallback(async ({ flow = null } = {}) => {
    // Netz und Sperre beim Start: Wechsel (auch hin und zurueck) oder Sperre bricht ab wie Abbrechen (Review SFX-2).
    const epoch = networkEpochRef.current;
    const lockEpoch = getLockEpoch();
    const isCancelled = () => !!flow?.cancelled || !isCurrentEpoch(epoch) || lockEpoch !== getLockEpoch();
    // Eingaben beim Klick, fuer den Vermerk "schon als XDR exportiert" (F5).
    const sentKeyAtStart = sentPaymentKeyRef.current;
    try {
      if (preflight.loading || preflight.err) {
        setError(preflight.err || t('errors:unknown', 'Unbekannter Fehler'));
        return;
      }

      const proceed = async (checkedRecipient) => {
        if (isCancelled()) return;
        try {
          const { tx, meta } = await buildUnsignedGuarded({ checkedRecipient, signTx: false, requireSigners: false, approval: confirmedPayment(preflight), isAborted: isCancelled }, { signal: flow?.controller.signal });
          if (isCancelled()) return;
          const hashHex = txHashHex(tx);
          const xdr = tx.toXDR();
          setResultDialog({
            type: 'xdr',
            summary: {
              source: publicKey,
              recipient: meta.recipient,
              amount: `${sendAmountFmt.format(meta.amountDisplay)} ${meta.asset}`,
              memo: meta.memo || '-',
              network: netLabel,
              validUntil: tx?.timeBounds?.maxTime,
            },
            hash: hashHex,
            xdr,
            muxedActivationCapture: meta.muxedActivationCapture,
          });
          markSent({ ...sentKeyAtStart, resolvedDest: meta.recipient || '' }, { hash: hashHex, status: 'xdr' });
          closeConfirmDialogs();
        } catch (err) {
          if (isCancelled()) return;
          // Fehler am Formular, nicht hinter der offenen Auswahl (Review SFX-7).
          closeConfirmDialogs();
          handlePaymentError(err);
        }
      };

      // Sperre aus der Vorpruefung ebenfalls am Formular, Auswahl zu (Review SFX-7).
      await runPreSubmitChecks(proceed, (msg) => { closeConfirmDialogs(); showErrorMessage(msg); }, isCancelled, flow ? (run) => resumeUnsignedFlow(flow, run) : null);
    } catch (err) {
      if (isCancelled()) return;
      closeConfirmDialogs();
      handlePaymentError(err);
    }
  }, [buildUnsignedGuarded, closeConfirmDialogs, confirmedPayment, handlePaymentError, isCurrentEpoch, markSent, netLabel, preflight, publicKey, resumeUnsignedFlow, runPreSubmitChecks, showErrorMessage, t, sendAmountFmt]);

  useEffect(() => {
    clearSuccess();
  }, [publicKey, initial, clearSuccess]);

  useEffect(() => {
    const handler = () => {
      try {
        // Gespeichertes Netz, nicht das Detail des Events (Review SFX-10): ein abweichendes Detail darf das Netz
        // der Seite (Passphrase, Server) nicht vom gespeicherten trennen.
        const next = readStoredNetworkId();
        // Sofort beim Event, nicht erst im Reset-Effekt nach dem Render: Ablaeufe, die
        // dazwischen aus einem await zurueckkommen, sehen den Wechsel schon.
        if (next !== currentNetworkRef.current) networkEpochRef.current += 1;
        setNetLabel(next);
      } catch { /* noop */ }
    };
    window.addEventListener('stm-network-changed', handler);
    return () => window.removeEventListener('stm-network-changed', handler);
  }, []);


  // Loads the source account (balances, offers count, base reserve) from Horizon. Shared by
  // the initial load effect below and the post-send refresh in handleReviewConfirm.
  // `isCancelled` lets the caller drop a stale result (account/network switched mid-flight).
  const loadSourceAccount = useCallback(async (isCancelled = () => false) => {
    if (!publicKey) return;
    const acct = await server.loadAccount(publicKey);
    if (isCancelled()) return;
    setAccountInfo(acct);
    setBalances(acct.balances || []);
    // offers count
    try {
      const offers = await server.offers().forAccount(publicKey).limit(1).call();
      const total = (offers?.records?.length || 0) < 1 ? 0 : (offers?.records?._embedded?.records?.length || offers.records.length); // horizon may not provide total easily
      // naive: follow next pages not needed just for count; approximate via first page length
      if (!isCancelled()) setOffersCount(total);
    } catch { if (!isCancelled()) setOffersCount(0); }
    // latest ledger base reserve
    try {
      const ledgers = await server.ledgers().order('desc').limit(1).call();
      const br = String(ledgers?.records?.[0]?.base_reserve_in_stroops ?? '5000000');
      if (/^\d+$/.test(br) && BigInt(br) > 0n && !isCancelled()) setBaseReserveStroops(BigInt(br));
    } catch { /* keep default */ }
  }, [publicKey, server]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!publicKey) return;
      setError('');
      clearSuccess();
      setStatus('');
      try {
        await loadSourceAccount(() => cancelled);
      } catch (e) {
        if (!cancelled) setError(t('common:error.loadTrustlines') + ': ' + (e?.message || ''));
      }
    }
    load();
    return () => { cancelled = true; };
  }, [publicKey, t, clearSuccess, loadSourceAccount]);

  // Close popup when clicking outside
  useEffect(() => {
    if (!showReserveInfo) return;
    const onDocClick = (e) => {
      try {
        if (popupRef.current && !popupRef.current.contains(e.target)) {
          setShowReserveInfo(false);
        }
      } catch { /* noop */ }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [showReserveInfo]);

  const native = useMemo(() => (balances || []).find(b => b.asset_type === 'native') || { balance: '0', selling_liabilities: '0' }, [balances]);
  const trustlines = useMemo(() => (balances || []).filter(b => b.asset_type !== 'native' && b.asset_type !== 'liquidity_pool_shares'), [balances]);
  const lpTrusts = useMemo(() => (balances || []).filter(b => b.asset_type === 'liquidity_pool_shares'), [balances]);

  const handlePrepareMultisig = useCallback(async (initialSigners = [], opts = {}) => {
    const lockEpoch = opts.lockEpoch ?? getLockEpoch();
    const epoch = networkEpochRef.current;
    // Ablauf aus der Key-Abfrage (onConfirm): abgebrochen heisst nichts mehr bauen oder anlegen.
    const flow = opts.flow || null;
    // Netzwechsel auch mit Rueckkehr bricht ab wie Abbrechen und Sperre (Review SFX-2).
    const isCancelled = () => !!flow?.cancelled || lockEpoch !== getLockEpoch() || !isCurrentEpoch(epoch);
    // Eingaben beim Klick, fuer den Vermerk "schon als Job angelegt" (F5).
    const sentKeyAtStart = sentPaymentKeyRef.current;
    try {
      if (preflight.loading || preflight.err) {
        setError(preflight.err || t('errors:unknown', 'Unbekannter Fehler'));
        return;
      }
      const saved = await getSessionSecret(publicKey, publicKey);
      // Netz gewechselt, waehrend der Key gelesen wurde: nichts mehr oeffnen oder bauen.
      if (!isCurrentEpoch(epoch) || isCancelled()) return;
      let storedSigner = null;
      try {
        storedSigner = saved ? keypairFromSecret(saved) : null;
        if (storedSigner && storedSigner.publicKey() !== publicKey) {
          storedSigner = null; // Nur Secret des geladenen Kontos zulassen
        }
      } catch {
        storedSigner = null;
      }

      const providedSigners = Array.isArray(initialSigners) ? initialSigners.filter(Boolean) : [];
      const signers = providedSigners.length ? providedSigners : (storedSigner ? [storedSigner] : []);

      const allowUnsigned = opts.allowUnsigned === true;

      if (!signers.length && masterWeight > 0 && !allowUnsigned) {
        // Kein Secret im SessionStorage: Secret-Modal öffnen, nur Master-Key erlauben
        closeConfirmDialogs();
        openSecretModal(false, 'job');
        return;
      }

      if (!signers.length && masterWeight <= 0) {
        // master=0 -> Job ohne lokale Signatur erstellen
      }

      const proceed = async (checkedRecipient) => {
        if (isCancelled()) return;
        try {
          const { tx, meta } = await buildUnsignedGuarded(
            { checkedRecipient, signers, signTx: signers.length > 0, requireSigners: false,
              approval: confirmedPayment(preflight), lockEpoch, isAborted: isCancelled },
            { signal: flow?.controller.signal },
          );
          if (isCancelled()) return;
          const hashHex = txHashHex(tx);
          const xdr = tx.toXDR();
          const signerMeta = (accountInfo?.signers || []).map((s) => ({
            publicKey: s.key || s.publicKey || s.public_key || '',
            weight: Number(s.weight || 0),
          })).filter((s) => s.publicKey && s.weight > 0);
          const requiredWeight = (() => {
            if (requiredThreshold) return requiredThreshold;
            const thr = accountInfo?.thresholds || {};
            return Number(thr.med_threshold ?? thr.med ?? 0) || 0;
          })();
          const collectedForJob = Array.isArray(signers)
            ? signers.map((kp) => {
                const pk = kp?.publicKey?.() || '';
                const w = signerMeta.find((s) => s.publicKey === pk)?.weight ?? 0;
                return pk ? { publicKey: pk, weight: w } : null;
              }).filter(Boolean)
            : [];
          const payload = {
            network: getNetworkConfig(netLabel).backendId,
            accountId: publicKey,
            txXdr: xdr,
            signers: signerMeta,
            requiredWeight: requiredWeight || null,
            clientCollected: collectedForJob,
          };
          let job = null;
          // Der POST wird bei Abbrechen nicht abgebrochen (der Job koennte trotzdem angelegt
          // sein), nur nach JOB_CREATE_TIMEOUT_MS. Angelegt wird dann noch angezeigt.
          const jobController = new AbortController();
          const jobTimer = setTimeout(() => jobController.abort(), JOB_CREATE_TIMEOUT_MS);
          // Ab hier kann ein Job entstehen: ein spaeterer Abbruch meldet nicht mehr "nichts gesendet" (Review SFY-1).
          if (flow) flow.posted = true;
          try {
            let r;
            let data;
            try {
              r = await fetch(apiUrl('multisig/jobs'), {
                method: 'POST',
                signal: jobController.signal,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
              });
              data = await r.json().catch(() => ({}));
            } catch (fetchErr) {
              if (jobController.signal.aborted) throw new Error(t('multisig:errors.jobCreateTimeout'));
              throw fetchErr;
            }
            if (!r.ok) {
              if (data?.error === 'timebound_too_long') {
                throw new Error(t('multisig:errors.timeboundTooLong', {
                  maxDays: Math.round((data?.maxAllowedSeconds || 604800) / 86400),
                  defaultValue: 'Das Zeitfenster ist zu lang. Bitte die Multisig-Timeout-Einstellung auf maximal {{maxDays}} Tage reduzieren.',
                }));
              }
              const detail = data?.detail ? `: ${data.detail}` : '';
              throw new Error(backendErrorMessage(data?.error, 'multisig.jobs.create_failed') + detail);
            }
            job = data;
          } catch (e) {
            if (isCancelled()) return;
            const detail = e?.message || 'multisig.jobs.create_failed';
            showErrorMessage(detail);
            closeConfirmDialogs();
            return;
          } finally {
            clearTimeout(jobTimer);
          }
          // Review SGE-15: Eine eindeutige Job-ID gibt es nur aus einem Objekt mit lesbarer id bzw. jobId, die sich nicht
          // widersprechen. Ohne sie (204, leeres oder kaputtes JSON, widerspruechliche IDs) kann der Job trotzdem angelegt
          // sein: offener Anlageausgang mit lokalem Hash und XDR, Verweis auf die Jobliste, kein Zum Job, kein Jetzt
          // signieren, Vermerk als Job ohne ID, nichts gemerkt.
          // Review SGF-11, SGG-10: nur eine unveraendert verwendbare ID (gemeinsame Regel readCreatedJobId mit den uebrigen
          // Anlagewegen); sonst wie fehlend (offener Anlageausgang createNoId).
          const jobId = readCreatedJobId(job);
          const jobSummary = {
            source: publicKey,
            recipient: meta.recipient,
            amount: `${sendAmountFmt.format(meta.amountDisplay)} ${meta.asset}`,
            memo: meta.memo || '-',
            network: netLabel,
            validUntil: tx?.timeBounds?.maxTime,
          };
          const expectedJob = { network: getNetworkConfig(netLabel).backendId, accountId: publicKey, txHash: hashHex };
          if (!jobId) {
            setResultDialog({
              type: 'job',
              summary: jobSummary,
              jobId: '',
              hash: hashHex,
              xdr,
              muxedActivationCapture: meta.muxedActivationCapture,
              requiredWeight: null,
              collectedSigners: collectedForJob,
              accessToken: '',
              status: '',
              ledgerCheckPending: false,
              liveCheckIncomplete: false,
              outcomeOpen: true,
              outcomeKind: 'createNoId',
              submitAttempted: false,
              submitReason: '',
              expectedJob,
            });
            markSent({ ...sentKeyAtStart, resolvedDest: meta.recipient || '' }, { hash: hashHex, status: 'job' });
            closeConfirmDialogs();
            return;
          }
          // Review SGC-8, SGC-9: Antwort gegen den lokalen Hash, bekannten Status und gueltiges Token pruefen. Passt sie
          // nicht, ist der Job vielleicht angelegt, sein Stand aber offen: kein "noch nicht gesendet", kein Jetzt
          // signieren, nichts gemerkt.
          const parsedJob = parseJob(job, { expectedHash: hashHex });
          const createdJob = parsedJob.ok ? parsedJob.job : null;
          const jobToken = createdJob ? (parseAccessToken(createdJob.accessToken) || '') : '';
          // Review SGD-9: Hash und XDR aus der geprueften Antwort oder lokal, nie aus einer verworfenen Antwort.
          const jobHash = hashHex;
          const jobXdr = (createdJob && typeof createdJob.txXdrCurrent === 'string' && createdJob.txXdrCurrent) || xdr;
          setResultDialog({
            type: 'job',
            summary: jobSummary,
            jobId,
            hash: jobHash,
            xdr: jobXdr,
            muxedActivationCapture: meta.muxedActivationCapture,
            // Review SGE-15: Signaturstand und Gewicht nur aus der geprueften Antwort, sonst lokal bekannt.
            requiredWeight: Number(createdJob?.requiredWeight || 0) || null,
            collectedSigners: createdJob && Array.isArray(createdJob.collectedSigners) ? createdJob.collectedSigners : collectedForJob,
            // Review SGG-3: Token nur fuer Sperr-Epoche und Konto beim Start der Anlage (auch bei spaeter Antwort).
            ...bindJobToken(jobToken, { lockEpoch, account: publicKey, currentAccount: publicKeyRef.current }),
            // R-2: Erreicht schon die Signatur beim Anlegen die Schwelle, sendet das Backend sofort.
            status: createdJob ? createdJob.status : '',
            ledgerCheckPending: createdJob ? createdJob.ledgerCheckPending : false,
            liveCheckIncomplete: createdJob ? createdJob.liveCheckIncomplete : false,
            outcomeOpen: !createdJob,
            outcomeKind: 'create',
            submitAttempted: !!createdJob && isRejectedSendAttempt(createdJob.status, createdJob.submittedResult),
            submitReason: createdJob ? submitReasonText(createdJob.submittedResult) : '',
            // Lokal bekannte Werte, nicht aus der Backend-Antwort: Dagegen prueft "Jetzt signieren".
            expectedJob,
          });
          // Der Job existiert auch nach einem Abbruch (er wird angezeigt), also vermerken.
          // Reicht die Signatur beim Anlegen schon, sendet das Backend sofort (R-2): dann als gesendet vermerken (F5R-5).
          markSent({ ...sentKeyAtStart, resolvedDest: meta.recipient || '' }, {
            // Review SGD-9: gesendet nur aus der geprueften Antwort.
            hash: jobHash, status: createdJob?.status === 'submitted_success' ? 'success' : 'job', jobId,
          });
          // Abgebrochen, waehrend der Job angelegt wurde: Job anzeigen, aber keine Keys merken. Ungepruefte Antwort: auch
          // nicht (Review SGC-9).
          if (!isCancelled() && createdJob) await rememberPendingKeys(isCancelled);
          closeConfirmDialogs();
        } catch (err) {
          if (isCancelled()) return;
          // Sperre oder Pin (guardedUnsignedBuild): gleiche Behandlung wie im XDR-Weg, nie der Rohschluessel.
          // Memo-Pflicht und nicht pruefbares Ziel (SFR-1, Pruefung im Builder): uebersetzter Text statt SDK-Meldung.
          // Fehler am Formular, nicht hinter der offenen Auswahl (Review SFX-7).
          if (err instanceof SendBlockedError || err instanceof PreSubmitCheckError || isAccountRequiresMemoError(err)) {
            closeConfirmDialogs();
            handlePaymentError(err);
            return;
          }
          const detail = err?.message || handlePaymentError(err);
          showErrorMessage(detail || '');
          closeConfirmDialogs();
        }
      };

      // Sperre aus der Vorpruefung ebenfalls am Formular, Auswahl zu (Review SFX-7).
      await runPreSubmitChecks(proceed, (msg) => { closeConfirmDialogs(); showErrorMessage(msg); }, isCancelled, flow ? (run) => resumeUnsignedFlow(flow, run) : null);
    } catch (err) {
      if (isCancelled()) return;
      if (err instanceof SendBlockedError) { closeConfirmDialogs(); handlePaymentError(err); return; }
      const detail = err?.message || handlePaymentError(err);
      showErrorMessage(detail || '');
      closeConfirmDialogs();
    }
  }, [confirmedPayment, accountInfo, buildUnsignedGuarded, resumeUnsignedFlow, runPreSubmitChecks, closeConfirmDialogs, handlePaymentError, isCurrentEpoch, markSent, masterWeight, netLabel, openSecretModal, preflight, publicKey, rememberPendingKeys, requiredThreshold, showErrorMessage, t, sendAmountFmt]);

  // Review AB-1: Job ohne Key und XDR-Export aus der Auswahl laufen als eigener Ablauf: ein Start zur Zeit (kein
  // zweiter Job per Doppelklick), Navigationswaechter (unsignedBusy) und Abbruch beim Aushaengen (unsignedFlowRef).
  const handleConfirmProceed = useCallback(async () => {
    if (confirmChoice === 'local') {
      closeConfirmDialogs();
      openSecretModal(true, 'local');
      return;
    }
    if (unsignedFlowRef.current) return;
    const flow = { cancelled: false, controller: new AbortController() };
    unsignedFlowRef.current = flow;
    setUnsignedBusy(true);
    try {
      if (confirmChoice === 'xdr') {
        await handleExportXdr({ flow });
        return;
      }
      pendingRememberRef.current = null;
      await handlePrepareMultisig([], { allowUnsigned: true, flow });
    } finally {
      if (unsignedFlowRef.current === flow) unsignedFlowRef.current = null;
      setUnsignedBusy(false);
    }
  }, [closeConfirmDialogs, confirmChoice, handleExportXdr, handlePrepareMultisig, openSecretModal]);

  // Multisig-Ablauf (Auswahl Job/lokal/XDR) nur, wenn kein einzelner Signer die Payment-Schwelle
  // allein erreicht. Sonst wie bei einem Einzelkonto: ein Key, Pruefung, Senden.
  const isMultisig = useMemo(() => needsMultipleSignatures(accountInfo, requiredThreshold), [accountInfo, requiredThreshold]);

  // Resolve recipient helpers
  const [resolvedFederation, setResolvedFederation] = useState('');
  // Rueckwaertssuche (Konto -> Name): nur Angabe des Federation-Servers der
  // home_domain, nie als verifiziert behandelt - getrennt von resolvedFederation,
  // damit sie nicht in Review-Dialog oder Empfaenger-Historie einfliesst.
  const [reverseFederation, setReverseFederation] = useState(null); // { stellarAddress, domain } | null
  const [federationMemoApplied, setFederationMemoApplied] = useState(false);
  const [recipientRefreshKey, setRecipientRefreshKey] = useState(0);
  // Bumped after a successful send so only the recipient balance reloads - deliberately
  // separate from recipientRefreshKey, which would also re-run federation resolution and
  // the memo auto-fill logic.
  const [destBalanceRefreshKey, setDestBalanceRefreshKey] = useState(0);

  // Holds the memoType that belongs to the auto-fill the memoVal updater below just
  // decided to apply (or `null` for a clear), so the effect further down can sync
  // memoType/federationMemoApplied once that decision has actually landed in state.
  // `undefined` means "the updater declined to touch memoVal - nothing to sync".
  // React does not guarantee a functional setState updater runs synchronously (it may be
  // deferred to the render phase), so reading the outcome immediately after calling
  // setMemoVal is not reliable - this ref + effect pairing waits for the real commit instead.
  const pendingAutoFillMemoTypeRef = useRef(undefined);

  // Applies (or clears) the federation-sourced memo for the just-resolved destination. Only
  // touches the field if it still holds exactly what a PREVIOUS auto-fill put there
  // (autoFilledMemoRef) — a manual edit (see markMemoManuallyEdited) permanently opts the
  // field out until this runs again with a genuinely new lookup result. Passing `mapped =
  // null` clears a stale auto-filled memo when the new destination has none (e.g. the user
  // switched away from a federation address). Uses a functional update on memoVal so a
  // same-tick keystroke from the user can never be clobbered by a slow-returning lookup.
  const applyFederationMemo = useCallback((mapped) => {
    // Bei gleichem Text und neuem Typ löst setMemoVal keinen Effekt aus.
    if (mapped && autoFilledMemoRef.current === mapped.memoVal && memoValRef.current === mapped.memoVal) {
      pendingAutoFillMemoTypeRef.current = undefined;
      setMemoType(mapped.memoType);
      setFederationMemoApplied(true);
      return;
    }
    setMemoVal((prev) => {
      const safeToTouch = autoFilledMemoRef.current !== null && prev === autoFilledMemoRef.current;
      if (!safeToTouch) {
        pendingAutoFillMemoTypeRef.current = undefined;
        return prev;
      }
      const next = mapped ? mapped.memoVal : '';
      autoFilledMemoRef.current = next;
      pendingAutoFillMemoTypeRef.current = mapped ? mapped.memoType : null;
      return next;
    });
  }, []);

  useEffect(() => {
    const pendingType = pendingAutoFillMemoTypeRef.current;
    if (pendingType === undefined) return; // updater left memoVal untouched
    pendingAutoFillMemoTypeRef.current = undefined;
    if (pendingType) {
      setMemoType(pendingType);
      setFederationMemoApplied(true);
    } else {
      setFederationMemoApplied(false);
    }
  }, [memoVal]);

  // Any manual memo change (typing, clearing, picking a history suggestion, choosing a memo
  // type, or an external prefill) takes the field out of federation-autofill control until a fresh lookup applies
  // a genuinely new value — see applyFederationMemo's safeToTouch check above.
  const markMemoManuallyEdited = useCallback(() => {
    autoFilledMemoRef.current = null;
    // A sync effect still pending from an auto-fill must not run for this manual change.
    pendingAutoFillMemoTypeRef.current = undefined;
    setFederationMemoApplied(false);
  }, []);

  // Destination XLM balance state (resolved recipient account)
  const [destXlmBalance, setDestXlmBalance] = useState(undefined); // undefined = not resolved yet; null = unfunded/error; string = balance
  const [destXlmLoading, setDestXlmLoading] = useState(false);
  const [destMemoRequired, setDestMemoRequired] = useState(false); // SEP-29, nur fuer den Hinweis am Formular
  useEffect(() => {
    let active = true;
    setReverseFederation(null);
    async function resolve() {
      try {
        const v = (dest || '').trim();
        if (!v) { setResolvedAccount(''); setResolvedFederation(''); setInputWasFederation(false); applyFederationMemo(null); return; }
        if (v.includes('*')) {
          const acc = await resolveOrValidateAccount(v);
          if (!active) return;
          setResolvedAccount(acc.accountId);
          setResolvedFederation(v);
          setInputWasFederation(true);
          const mapped = federationMemoToLocal(acc.memoType, acc.memo);
          applyFederationMemo(mapped);
        } else if (isValidAccountId(v)) {
          const resolved = StrKey.isValidMed25519PublicKey(v)
            ? extractBasePublicKeyFromMuxed(v)
            : v;
          setResolvedAccount(resolved);
          setResolvedFederation('');
          setInputWasFederation(false);
          applyFederationMemo(null);
          // Rueckwaertssuche ueber das Backend (home_domain aus Horizon,
          // Domain-Abgleich, Gegenprobe). Scheitert sie, gibt es einfach keinen Namen.
          const reverse = await reverseFederationLookup(resolved, netLabel);
          if (active) setReverseFederation(reverse);
        } else {
          setResolvedAccount('');
          setResolvedFederation('');
          setInputWasFederation(false);
          applyFederationMemo(null);
        }
      } catch {
        if (!active) return;
        setResolvedAccount('');
        setResolvedFederation('');
        setInputWasFederation(false);
        applyFederationMemo(null);
      }
    }
    // Federation-Adressen erst nach einer Tipp-Pause aufloesen: jeder Zwischenstand
    // (z. B. user*example.co) waere sonst ein Backend-Aufruf an eine fremde Domain
    // und verbraucht das Rate-Limit von /api/federation.
    // Alles andere (G-/M-Adressen, leer) wie bisher sofort.
    const isFederationInput = (dest || '').includes('*');
    if (isFederationInput) {
      // Waehrend der Tipp-Pause nicht das Konto des vorigen Empfaengers zeigen.
      setResolvedAccount('');
      setResolvedFederation('');
      setInputWasFederation(false);
    }
    const timer = isFederationInput ? setTimeout(resolve, FEDERATION_RESOLVE_DEBOUNCE_MS) : null;
    if (!timer) resolve();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [dest, netLabel, recipientRefreshKey, applyFederationMemo]);

  // Load destination account XLM balance for the resolved recipient
  useEffect(() => {
    let cancelled = false;
    async function loadDestBalance() {
      try {
        if (!resolvedAccount) {
          setDestXlmLoading(false);
          setDestXlmBalance(undefined);
          setDestMemoRequired(false);
          return;
        }
        setDestXlmLoading(true);
        try {
          const acct = await server.loadAccount(resolvedAccount);
          if (cancelled) return;
          const native = (acct?.balances || []).find(b => b.asset_type === 'native');
          setDestXlmBalance(native ? native.balance : null);
          setDestMemoRequired(accountRequiresMemo(acct));
        } catch {
          if (!cancelled) {
            setDestXlmBalance(null);
            setDestMemoRequired(false);
          }
        } finally {
          if (!cancelled) setDestXlmLoading(false);
        }
      } catch {
        if (!cancelled) {
          setDestXlmLoading(false);
          setDestXlmBalance(null);
        }
      }
    }
    loadDestBalance();
    return () => { cancelled = true; };
  }, [resolvedAccount, server, recipientRefreshKey, destBalanceRefreshKey]);

  const trimmedRecipient = (dest || '').trim();
  const walletInfoFromInput = useMemo(() => findWalletInfo(walletInfoMap, trimmedRecipient), [walletInfoMap, trimmedRecipient]);
  const walletInfoFromAccount = useMemo(() => findWalletInfo(walletInfoMap, resolvedAccount), [walletInfoMap, resolvedAccount]);
  const effectiveRecipientInfo = walletInfoFromInput || walletInfoFromAccount;
  const recipientLabel = effectiveRecipientInfo?.label || '';
  const savedRecipientFederation = effectiveRecipientInfo?.federation || '';
  const recipientCompromised = !!effectiveRecipientInfo?.compromised;
  const recipientDeactivated = !!effectiveRecipientInfo?.deactivated;
  const recipientFederationDisplay = resolvedFederation || savedRecipientFederation || (trimmedRecipient && trimmedRecipient.includes('*') ? trimmedRecipient : '');
  const handleRecipientRefresh = useCallback(() => {
    setRecipientRefreshKey((prev) => prev + 1);
  }, []);

  // Zahlformat gemäß Settings
  const amountFmt = useMemo(() => {
    const isAuto = decimalsMode === 'auto';
    const n = isAuto ? undefined : Math.max(0, Math.min(7, Number(decimalsMode)));
    // exakt ohne Gleitkomma (Tausendertrenner, 26.11.)
    return amountFormatter(numLocale, {
      minimumFractionDigits: isAuto ? 0 : n,
      maximumFractionDigits: isAuto ? 7 : n,
    });
  }, [numLocale, decimalsMode]);

  // epoch: Stand von networkEpochRef beim Start des Ablaufs, der hier ankommt. Hat das
  // Netz inzwischen gewechselt, keinen Pruefdialog (und keine Keypairs im State) mehr.
  const openReviewDialog = useCallback((signers, preflightResult, epoch, lockEpoch) => {
    if (!isCurrentEpoch(epoch) || lockEpoch !== getLockEpoch()) return false;
    try {
      const { memo, display: memoDisplay } = buildMemoObject();
      const assetLabel = sendAssetLabel(assetKey);
      const [snapCode = '', snapIssuer = ''] = assetKey === 'XLM' ? [] : assetKey.split(':');
      const approval = confirmedPayment(preflightResult);
      const amountEnteredDisplay = sendAmountFmt.format(normalizeAmountValue());
      const activation = preflightResult.activationRequired;
      const amountToSendDisplay = activation
        ? sendAmountFmt.format(Operation.fromXDRObject(approval.operations[0]).startingBalance)
        : amountEnteredDisplay;
      const sourceInfo = findWalletInfo(walletInfoMap, publicKey) || {};
      setReviewDialog({
        open: true,
        signers: Array.isArray(signers) ? signers.filter(Boolean) : [],
        preflight: preflightResult || null,
        approval,
        lockEpoch,
        snapshot: {
          source: publicKey,
          sourceFederation: sourceInfo.federation || '',
          sourceLabel: sourceInfo.label || '',
          recipient: preflightResult?.resolvedDest || (dest || '').trim(),
          recipientFederation: recipientFederationDisplay || '',
          recipientLabel: recipientLabel || '',
          amountDisplay: amountEnteredDisplay,
          amountEntered: amountEnteredDisplay,
          amountToSend: amountToSendDisplay,
          adjustedAmount: activation ? amountToSendDisplay : null,
          memoKind: memo?.type,
          muxedActivation: approval.operations.length === 2,
          memo: memoDisplay || '-',
          assetLabel,
          // Natives XLM an der Identitaet, nie am Namen: ein Token namens XLM bekaeme sonst den Aktivierungshinweis
          assetNative: assetKey === 'XLM',
          assetCode: snapCode,
          assetIssuer: snapIssuer,
          network: netLabel,
          activationNotice: activation && amountEnteredDisplay !== amountToSendDisplay,
          compromised: recipientCompromised,
          deactivated: recipientDeactivated,
        },
      });
      setReviewError('');
      setReviewProcessing(false);
      return true;
    } catch (e) {
      setError(e?.message || t('errors:unknown', 'Unbekannter Fehler'));
      return false;
    }
  }, [confirmedPayment, sendAmountFmt, assetKey, buildMemoObject, dest, isCurrentEpoch, netLabel, normalizeAmountValue, publicKey, recipientCompromised, recipientDeactivated, recipientFederationDisplay, recipientLabel, t, walletInfoMap]);

  const openSentResultDialog = useCallback((result) => {
    if (!result) return;
    setResultDialog({
      type: 'sent',
      summary: {
        source: publicKey,
        sourceFederation: result.sourceFederation || '',
        sourceLabel: result.sourceLabel || '',
        recipient: result.recipient,
        recipientFederation: result.recipientFederation || '',
        recipientLabel: result.recipientLabel || '',
        amount: `${sendAmountFmt.format(result.amountDisplay)} ${result.asset}`,
        memo: result.memo || '-',
        network: result.network,
      },
      hash: result.hash,
      feeBumpHash: result.feeBumpHash || '',
      muxedActivationCapture: !!result.muxedActivationCapture,
    });
  }, [publicKey, sendAmountFmt]);

  // After a send, re-read both balances from Horizon so the page reflects the new state
  // without a manual reload. Fire-and-forget: a failed refresh is only logged and must never
  // replace the success/ambiguous result the user is looking at.
  const refreshBalancesAfterSend = useCallback(() => {
    loadSourceAccount().catch((e) => {
      console.warn('[SKM] post-send source balance refresh failed', e);
    });
    setDestBalanceRefreshKey((prev) => prev + 1);
    // Saldo oben in der Kopfzeile ebenfalls aktualisieren
    requestHeaderBalanceRefresh();
  }, [loadSourceAccount]);

  const handleReviewConfirm = useCallback(async () => {
    if (reviewDialog.lockEpoch !== getLockEpoch()) return;
    if (!Array.isArray(reviewDialog?.signers) || reviewDialog.signers.length < 1) {
      setReviewError(t('secretKey:errorMissing', 'Secret Key fehlt für den Versand.'));
      return;
    }
    // Vermerk "gesendet" mit den Werten, die submitPayment aus diesem Render verwendet,
    // nicht mit denen beim Oeffnen der Pruefung (ein spaetes Federation-Memo koennte abweichen).
    const sentKey = sentPaymentKeyRef.current;
    // Netz, in dem bestaetigt wurde. Ein Senden, das schon laeuft, wird bei einem
    // Netzwechsel nicht abgebrochen; Ergebnis und Saldo gehoeren aber zu diesem Netz.
    const sendNetwork = reviewDialog.snapshot?.network || netLabel;
    const refreshIfSameNetwork = () => {
      if (currentNetworkRef.current === sendNetwork) refreshBalancesAfterSend();
    };
    const flow = { cancelled: false };
    reviewFlowRef.current = flow;
    // Review SGB-11: Merken nach dem Senden nur ohne Netzwechsel (auch hin und zurueck), Sperre oder Kontowechsel seit
    // der Bestaetigung, bis in den Schreibvorgang.
    const confirmFlow = startFlow({ sources: { account: () => publicKeyRef.current } });
    const proceed = async (checkedRecipient) => {
      if (flow.cancelled) return;
      try {
        setReviewProcessing(true);
        setIsProcessing(true);
        const result = await submitPayment(reviewDialog.signers, sendNetwork, { checkedRecipient, sentKey, snapshot: reviewDialog.snapshot, approval: reviewDialog.approval, lockEpoch: reviewDialog.lockEpoch });
        const reviewSnapshot = reviewDialog.snapshot || {};
        const resultWithWalletInfo = {
          ...result,
          sourceFederation: reviewSnapshot.sourceFederation,
          sourceLabel: reviewSnapshot.sourceLabel,
          recipientFederation: reviewSnapshot.recipientFederation,
          recipientLabel: reviewSnapshot.recipientLabel,
        };
        markSent({ ...sentKey, resolvedDest: result.recipient || '' }, { hash: result.hash, status: 'success' });
        // Gesendet ist gesendet (Ergebnis zeigen); nach Abbrechen aber keine Keys merken.
        // Review SGA-7: auch nicht nach Netzwechsel, Sperre oder Kontowechsel seit der Bestaetigung.
        if (!flow.cancelled) await rememberPendingKeys(() => flow.cancelled || currentNetworkRef.current !== sendNetwork || confirmFlow.isStale());
        applySendResult(resultWithWalletInfo);
        openSentResultDialog(resultWithWalletInfo);
        closeReviewDialog();
        setSecretError('');
        refreshIfSameNetwork();
      } catch (err) {
        if (err instanceof AmbiguousSubmitResultError) {
          // Eintrag mit Ursache ist gespeichert (guardedSubmit); der Kasten oben zeigt ihn.
          const own = readAccountEntry(sendNetwork, sentKey.account);
          const resolvedDest = own?.hash && own.hash === err.hash ? own.payment?.resolvedDest || '' : '';
          markSent({ ...sentKey, resolvedDest }, { hash: err.hash || '', status: 'ambiguous' });
          closeReviewDialog();
          // Outcome unknown - current balances help the user judge whether it went through.
          refreshIfSameNetwork();
        } else if (err?.code === 'payment_review_changed') {
          closeReviewDialog();
          setError(err.message);
        } else if (err instanceof SendBlockedError) {
          // Warten abgebrochen, weil der Dialog geschlossen wurde: nichts gesendet, keine Meldung.
          if (flow.cancelled && err.reason === 'lockCancelled') return;
          const msg = t(`common:payment.send.ambiguousResult.blockedReason.${err.reason}`);
          if (err.reason === 'blocked' || err.reason === 'pinConsumed' || err.reason === 'badSeq') {
            // Gesperrt: Pruefdialog schliessen, der Kasten oben zeigt Status und Ausweg.
            closeReviewDialog();
            setError(msg);
          } else {
            setReviewError(msg);
          }
        } else {
          const detail = handlePaymentError(err);
          setReviewError(detail);
        }
      } finally {
        if (reviewFlowRef.current === flow) reviewFlowRef.current = null;
        setReviewProcessing(false);
        setIsProcessing(false);
      }
    };

    // Reuses the review dialog's existing busy indicator to cover the pre-submit checks
    // below too, so the extra Horizon round-trip doesn't look like the click did nothing.
    // try/finally guarantees the lock releases even if a future edit makes a check throw -
    // proceed() manages its own true/false around the actual submit, so this is a no-op
    // once proceed has already run; it only matters for the blocked/dialog-opened branches.
    setReviewProcessing(true);
    try {
      await runPreSubmitChecks(proceed, setReviewError, () => flow.cancelled);
    } finally {
      setReviewProcessing(false);
    }
  }, [applySendResult, runPreSubmitChecks, closeReviewDialog, handlePaymentError, markSent, netLabel, openSentResultDialog, refreshBalancesAfterSend, rememberPendingKeys, reviewDialog, setError, submitPayment, t]);

  // Klaerung ueber Horizon: angewendet -> wie nach einem normalen Erfolg (Vermerk, Ergebnis,
  // Saldo), nicht erneut senden. Nicht ausgefuehrt -> unklaren Vermerk entfernen.
  appliedRef.current = ({ network, account, block, hash }) => {
    if (block.kind !== 'single') return;
    const e = block.entry || {};
    if (e.payment) markSent({ network, account, ...e.payment }, { hash, status: 'success', at: e.at || Date.now() });
    if (network !== currentNetworkRef.current || account !== publicKey) return;
    if (e.summary?.recipient) {
      const result = { ...e.summary, hash, network };
      applySendResult(result);
      openSentResultDialog(result);
    }
    refreshBalancesAfterSend();
  };
  notAppliedRef.current = ({ network, account, block }) => {
    if (block.kind !== 'single' || !block.entry?.payment) return;
    forgetSentPayment({ network, account, ...block.entry.payment }, block.entry.hash);
    setSentVersion((v) => v + 1);
  };

  // Multisig-Auswahl (Review SFX-1): Sie zeigt das Ziel der Vorpruefung, fuer das gebaut und signiert wird. Weicht es
  // vom Ziel ab, das das Formular angezeigt hat (Federation liefert inzwischen ein anderes Konto), oder fehlt es, wird
  // nichts gebaut, signiert, exportiert oder angelegt: Auswahl zu, Hinweis am Formular, Empfaenger neu aufloesen
  // (Entscheidung Michael 14.12.2026, Variante a).
  const selectionMatchesForm = useCallback((pf) => {
    const target = pf?.resolvedDest || '';
    if (!target) return false;
    const input = (dest || '').trim();
    if (input.includes('*')) {
      const base = StrKey.isValidMed25519PublicKey(target) ? extractBasePublicKeyFromMuxed(target) : target;
      return inputWasFederation && resolvedFederation === input && resolvedAccount === base;
    }
    return target === input;
  }, [dest, inputWasFederation, resolvedFederation, resolvedAccount]);

  const handleSelectionProceed = useCallback(() => {
    if (preflight.loading || preflight.err) return;
    if (!selectionMatchesForm(preflight)) {
      closeConfirmDialogs();
      setError(t('common:payment.send.recipientChanged', 'The recipient has changed since it was shown in the form. Nothing was signed, exported or created. Please check the recipient in the form and send again.'));
      setRecipientRefreshKey((key) => key + 1);
      return;
    }
    void handleConfirmProceed();
  }, [closeConfirmDialogs, handleConfirmProceed, preflight, selectionMatchesForm, t]);

  // Abbrechen, X und Escape: laufenden Ablauf mit abbrechen, nicht nur den Dialog schliessen (Review SFX-2).
  const cancelSelection = useCallback(() => {
    cancelUnsignedFlow();
    closeConfirmDialogs();
  }, [cancelUnsignedFlow, closeConfirmDialogs]);

  const handleSendClick = useCallback(async () => {
    const lockEpoch = getLockEpoch();
    const epoch = networkEpochRef.current;
    // Unklarer Status von diesem Konto (auch aus einem anderen Tab oder der Sammelzahlung).
    if (findAccountSendBlock(netLabel, publicKey)) {
      bumpSendGuard();
      return;
    }
    clearSuccess();
    setError('');
    setNetworkNotice('');
    try {
      window.dispatchEvent(new Event('stm-transaction-start'));
    } catch (dispatchError) {
      console.debug('stm-transaction-start event failed', dispatchError);
    }

    if (isMultisig) {
      setConfirmChoice('job');
      setShowConfirmModal(true);
      await runPreflight();
      return;
    }

    const preflightResult = await runPreflight();
    if (!isCurrentEpoch(epoch) || lockEpoch !== getLockEpoch()) return;
    if (preflightResult?.err) {
      setError(preflightResult.err);
      return;
    }
    setPendingLocalPreflight(preflightResult);
    try {
      buildMemoObject(); // validate memo before showing review
    } catch (memoErr) {
      setError(memoErr?.message || t('errors:unknown', 'Unbekannter Fehler'));
      return;
    }
    const saved = await getSessionSecret(publicKey, publicKey);
    if (!isCurrentEpoch(epoch) || lockEpoch !== getLockEpoch()) return;
    if (saved) {
      // Gemerkter Key unlesbar: eigene Meldung statt der des SDK (Review-Punkt 5, c2).
      let savedKeypair;
      try {
        savedKeypair = keypairFromSecret(saved);
      } catch {
        setError(t('errors:submitTransaction.failed.multisig.invalidSecret'));
        return;
      }
      try {
        pendingRememberRef.current = null; // gemerkter Key, nichts neu zu merken
        openReviewDialog([savedKeypair], preflightResult, epoch, lockEpoch);
        return;
      } catch (err) {
        setError(err?.message || t('errors:unknown', 'Unbekannter Fehler'));
        return;
      }
    }
    openSecretModal(false, 'send');
  }, [buildMemoObject, bumpSendGuard, clearSuccess, isCurrentEpoch, isMultisig, netLabel, openReviewDialog, openSecretModal, publicKey, runPreflight, setError, setShowConfirmModal, t]);

  const trustCount = trustlines.length;
  const lpCount = lpTrusts.length;
  const signerCount = Math.max(0, (accountInfo?.signers?.length || 1) - 1);
  const dataCount = Object.keys(accountInfo?.data_attr || {}).length;
  const sponsoring = Number(accountInfo?.num_sponsoring || 0);
  const sponsored = Number(accountInfo?.num_sponsored || 0);

  const reservedBase = baseReserve * 2;
  const reservedTrust = baseReserve * trustCount;
  const reservedLp = baseReserve * lpCount;
  const reservedOffers = baseReserve * offersCount;
  const reservedSigners = baseReserve * signerCount;
  const reservedData = baseReserve * dataCount;
  const reservedSponsor = baseReserve * sponsoring;
  const reservedSponsored = baseReserve * sponsored;
  const reservedTotal = Math.max(0, reservedBase + reservedTrust + reservedLp + reservedOffers + reservedSigners + reservedData + reservedSponsor - reservedSponsored);
  const xlmInOffers = parseFloat(native?.selling_liabilities || '0') || 0;
  const nativeBalance = parseFloat(native?.balance || '0') || 0;
  const availableXLM = Math.max(0, nativeBalance - reservedTotal - xlmInOffers);

  // Histories for inputs
  const [historyRecipients, setHistoryRecipients] = useState(() => readHistoryArray(PAYMENT_RECIPIENT_HISTORY_KEY));
  const [historyAmounts, setHistoryAmounts] = useState(() => readHistoryArray(PAYMENT_AMOUNT_HISTORY_KEY));
  // Altbestand mit einzelnem Surrogat wird nicht mehr vorgeschlagen (kein gueltiges Memo, Review SFX-9) und beim Lesen
  // einmal still aus dem Speicher entfernt, damit ihn auch ein spaeteres Loeschen nicht zurueckbringt (Review SFY-9).
  const readMemoHistory = () => {
    const all = readHistoryArray(PAYMENT_MEMO_HISTORY_KEY);
    const clean = all.filter((entry) => !hasLoneSurrogate(entry));
    if (clean.length !== all.length) writeHistoryArray(PAYMENT_MEMO_HISTORY_KEY, clean, { silent: true });
    return clean;
  };
  const [historyMemos, setHistoryMemos] = useState(readMemoHistory);
  const [recipientTestnetMap, setRecipientTestnetMap] = useState({});
  useEffect(() => {
    let cancelled = false;
    async function annotateHistoryTestnet() {
      const normalized = historyRecipients.map((entry) => {
        const trimmed = String(entry || '').trim();
        const pkMatch = trimmed.match(/G[A-Z0-9]{55}/);
        return pkMatch ? pkMatch[0] : '';
      }).filter((pk) => pk && StrKey.isValidEd25519PublicKey(pk));
      const unique = Array.from(new Set(normalized));
      if (unique.length === 0) return;
      const updates = {};
      await Promise.all(unique.map(async (pk) => {
        if (recipientTestnetMap[pk] !== undefined) return;
        try {
          const isTestnet = await isTestnetAccount(pk);
          updates[pk] = isTestnet;
        } catch {
          updates[pk] = false;
        }
      }));
      if (!cancelled && Object.keys(updates).length > 0) {
        setRecipientTestnetMap((prev) => ({ ...prev, ...updates }));
      }
    }
    annotateHistoryTestnet();
    return () => { cancelled = true; };
  }, [historyRecipients, recipientTestnetMap]);
  const recipientSuggestions = useMemo(() => {
    const options = [];
    const seen = new Set();
    const testnetSuffix = t('common:account.testnetLabel', '(Testnet)');
    const add = (value, info = {}) => {
      const trimmed = normalizeRecipientHistoryValue(value);
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      const isTestnet = typeof info.isTestnet === 'boolean'
        ? info.isTestnet
        : !!recipientTestnetMap[trimmed];
      const displayValue = `${trimmed}${isTestnet ? ` ${testnetSuffix}` : ''}`;
      options.push({
        value: trimmed,
        displayValue,
        label: info.label || '',
        isTestnet,
        removable: info.removable !== false,
      });
    };
    historyRecipients.forEach((entry) => {
      const normalized = normalizeRecipientHistoryValue(entry);
      const info = findWalletInfo(walletInfoMap, normalized) || {};
      add(normalized, { ...info, removable: true });
    });
    // Nur der echte Verlauf: die Konten-Liste (samt Foederationsadressen) zeigt AddressDropdown als eigenen
    // Abschnitt mit Marken (Review AF-3).
    return options;
  }, [historyRecipients, walletInfoMap, t, recipientTestnetMap]);
  // exact: Wert ungekuerzt speichern (Text-Memo mit Leerraum am Rand, Review SFR-5); leer oder nur unsichtbare
  // Zeichen wird nie gespeichert.
  const pushHistory = (key, val, setter, limit=15, { exact = false } = {}) => {
    try {
      const raw = String(val||'');
      // Memo-Verlauf: kein Text nur aus Unsichtbarem und keiner mit einzelnem Surrogat (Review SFX-9).
      if (exact ? isBlankTextMemo(raw) || hasLoneSurrogate(raw) || !raw : !raw.trim()) return;
      const v = exact ? raw : raw.trim();
      // F-4: Ein eingefuegter Secret Key kommt weder in die Vorschlagsliste (State) noch ins localStorage.
      if (containsSecretKey(v)) return;
      setter(prev => {
        const next = [v, ...prev.filter(x => x !== v)].slice(0, limit);
        writeHistoryArray(key, next, { silent: true });
        return next;
      });
    } catch { /* noop */ }
  };
  const removeFromHistory = (key, value, setter, options) => {
    const next = removeHistoryValue(key, value, options);
    // Memo-Verlauf: dieselbe Auswahl wie beim Lesen (Review SFY-9).
    setter(key === PAYMENT_MEMO_HISTORY_KEY ? next.filter((entry) => !hasLoneSurrogate(entry)) : next);
  };
  const removeRecipientFromHistory = (value) => {
    const target = normalizeRecipientHistoryValue(value);
    const next = historyRecipients.filter((entry) => normalizeRecipientHistoryValue(entry) !== target);
    writeHistoryArray(PAYMENT_RECIPIENT_HISTORY_KEY, next);
    setHistoryRecipients(next);
  };
  const clearHistory = (key, setter) => {
    clearHistoryKey(key);
    setter([]);
  };
  useEffect(() => {
    const syncPaymentHistories = (event) => {
      const keys = event?.detail?.keys;
      if (Array.isArray(keys) && !keys.some((key) => [
        PAYMENT_RECIPIENT_HISTORY_KEY,
        PAYMENT_AMOUNT_HISTORY_KEY,
        PAYMENT_MEMO_HISTORY_KEY,
      ].includes(key))) {
        return;
      }
      setHistoryRecipients(readHistoryArray(PAYMENT_RECIPIENT_HISTORY_KEY));
      setHistoryAmounts(readHistoryArray(PAYMENT_AMOUNT_HISTORY_KEY));
      setHistoryMemos(readMemoHistory());
    };
    window.addEventListener(INPUT_HISTORY_CHANGED_EVENT, syncPaymentHistories);
    window.addEventListener('storage', syncPaymentHistories);
    return () => {
      window.removeEventListener(INPUT_HISTORY_CHANGED_EVENT, syncPaymentHistories);
      window.removeEventListener('storage', syncPaymentHistories);
    };
  }, []);
 
  const assetOptions = useMemo(() => {
    // Ein Token mit einem Code wie XLM steht mit Herausgeber und Abzeichen-Text in der Auswahl, natives XLM dann
    // ausdruecklich als nativ; sonst nur der Code (Bestandsaufnahme XLM-Lookalikes 05.12.).
    const anyLookalike = trustlines.some((b) => isNativeLookalike(b));
    const opts = [{ key: 'XLM', label: anyLookalike ? nativeXlmText(t) : 'XLM' }];
    for (const b of trustlines) {
      const key = `${b.asset_code}:${b.asset_issuer}`;
      const label = isNativeLookalike(b)
        ? lookalikeOptionText(t, `${b.asset_code}:${shortenKey(b.asset_issuer)}`)
        : `${b.asset_code}`;
      opts.push({ key, label, title: `${b.asset_code}:${b.asset_issuer}` });
    }
    return opts;
  }, [trustlines, t]);
  const lookalikeNoticeId = React.useId();
  const assetId = useId();
  const memoTypeId = useId();
  const memoValueId = useId();
  const selectedLookalike = useMemo(() => {
    if (assetKey === 'XLM') return null;
    const [code, issuer] = String(assetKey || '').split(':');
    return isNativeLookalike({ code, issuer }) ? { code, issuer } : null;
  }, [assetKey]);

  // QR-Scan / eingefuegter Link (SEP-7). Fuellt nur das Formular vor; alle Pruefungen beim
  // Senden laufen danach unveraendert. Gibt einen Fehlertext zurueck, wenn nichts uebernommen wurde.
  const [showQrScan, setShowQrScan] = useState(false);
  const [qrInfo, setQrInfo] = useState(null); // { msg, originDomain, hasCallback, assetMissing }

  // Netzwechsel bei eingehaengter Seite (eigener Tab oder anderer Tab, beides kommt als
  // stm-network-changed): Die Eingaben gehoeren zum alten Netz. Formular leeren, offene
  // Bestaetigungen schliessen, Hinweis zeigen. Ein Kontowechsel leert dagegen nicht
  // (gewollt, siehe utils/sendPaymentDraft.js). Ein bereits laufendes Senden wird nicht
  // abgebrochen; es meldet sein Ergebnis mit dem Netz, in dem es bestaetigt wurde.
  // Steht nach allen Dialog-States, damit der Effekt sie alle schliessen kann.
  useEffect(() => {
    if (netLabel === fieldsNetworkRef.current) return;
    fieldsNetworkRef.current = netLabel;
    autoFilledMemoRef.current = '';
    setDest('');
    setAmount('');
    setAssetKey('XLM');
    setMemoType('text');
    setMemoVal('');
    setFederationMemoApplied(false);
    setShowConfirmModal(false);
    // Laufender Job- oder Export-Ablauf gehoert zum alten Netz (Review SFX-2; die Epoche faengt ihn auch so ab).
    cancelUnsignedFlow();
    // Key-Abfrage samt Job-Marker und gemerktem Ergebnisdialog (closeSecretModal),
    // ein offener Job-Ergebnisdialog gehoert zum alten Netz.
    // Review SGB-10: Ein laufender oder offener Merge-Ausgang bleibt sichtbar; andere Job-Dialoge gehoeren zum alten Netz.
    interruptRunningMerge();
    closeSecretModal();
    setResultDialog((d) => (d?.type === 'job' && !d.outcomeOpen ? null : d));
    // Pruefdialog mit Snapshot und Keypairs verwerfen.
    closeReviewDialog();
    setMemoMismatchDialog(null);
    pendingMemoActionRef.current = null;
    setPendingLocalPreflight(null);
    setPreflight({
      loading: false, err: '', destExists: true, activationRequired: false,
      minReserve: 0, desired: 0, adjusted: 0, willBump: false, resolvedDest: '',
    });
    setShowQrScan(false);
    setQrInfo(null);
    setError('');
    clearSuccess();
    setNetworkNotice(t('common:payment.send.networkChanged.reset'));
    // Nur auf den Netzwechsel reagieren; die uebrigen Werte sind stabile Setter/Callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [netLabel]);

  // Review SFY-1: Ein Wechsel in einem anderen Tab hin und zurueck kommt hier oft als zwei storage-Ereignisse an, die
  // die Bruecke (installCrossTabNetworkSync) beide mit dem Endstand meldet; netLabel aendert sich dann nicht und die
  // Epoche stieg nicht. Wie im Job-Detail zaehlt deshalb jedes storage-Ereignis fuer SKM_NETWORK mit verschiedenem
  // alten und neuen Wert (oder geleerter Speicher) als Wechsel: Epoche hoch, Job- oder Export-Ablauf abbrechen,
  // offene Bestaetigungen schliessen. Ein laufendes Direktsenden wird nicht abgebrochen (wie beim Netzwechsel).
  const directSendBusyRef = useRef(false);
  directSendBusyRef.current = reviewProcessing || isProcessing;
  const confirmOpenRef = useRef(false);
  confirmOpenRef.current = showConfirmModal || !!reviewDialog.open || !!memoMismatchDialog;
  // Review SFZ-4: offene Key-Abfrage (auch "Jetzt signieren" fuer einen angelegten Job) mit ihrem Ruecksprung.
  const secretModalRef = useRef(null);
  secretModalRef.current = { open: showSecretModal, context: secretContext, jobId: secretJobId, returnTo: secretReturnTo, last: lastResultDialog };
  useEffect(() => {
    const onStorage = (e) => {
      if (e?.key != null && e.key !== 'SKM_NETWORK') return;
      if (e?.key != null && (e.oldValue ?? null) === (e.newValue ?? null)) return;
      networkEpochRef.current += 1;
      const flow = unsignedFlowRef.current;
      const secret = secretModalRef.current;
      // Review SFZ-4: Die Key-Abfrage gehoert zum alten Stand. "Jetzt signieren" fuer einen Job wird immer verworfen
      // (der Merge prueft die Epoche zusaetzlich), andere Key-Abfragen nur, solange kein Direktsenden laeuft. Der
      // Ergebnisdialog eines schon angelegten Jobs kommt zurueck, die Eingabe nicht.
      const dropSecret = !!secret?.open && ((secret.context === 'job' && !!secret.jobId) || !directSendBusyRef.current);
      const wasOpen = confirmOpenRef.current || dropSecret;
      // Review SGA-2: Laeuft der Merge fuer einen angelegten Job schon, ist sein Ausgang offen. Nicht abbrechen (die
      // Antwort wird noch ausgewertet), nicht den alten Dialog "noch nicht gesendet" zurueckholen, sondern diesen Job
      // mit offenem Ausgang zeigen. Merken findet danach nicht mehr statt (Netzepoche).
      if (interruptRunningMerge()) {
        // offener Ausgang wird gezeigt (SGB-10)
      } else if (dropSecret) {
        cancelSecretFlow();
        const back = secret.returnTo === 'result' ? secret.last : null;
        closeSecretModal();
        if (back) setResultDialog(back);
      }
      cancelUnsignedFlow();
      setShowConfirmModal(false);
      setMemoMismatchDialog(null);
      pendingMemoActionRef.current = null;
      if (!directSendBusyRef.current) closeReviewDialog();
      // Hinweis nur, wenn wirklich etwas vorbereitet war und nichts unterwegs ist (kein Direktsenden, kein Job-POST).
      if (flow ? !flow.posted : (wasOpen && !directSendBusyRef.current)) {
        setNetworkNotice(t('common:payment.send.networkChanged.aborted'));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [cancelUnsignedFlow, cancelSecretFlow, closeSecretModal, closeReviewDialog, interruptRunningMerge, t]);

  // Neue Eingaben nach dem Wechsel: Hinweis hat seinen Zweck erfuellt.
  useEffect(() => {
    if (dest || amount) setNetworkNotice('');
  }, [dest, amount]);
  const applyScannedPayment = useCallback((text) => {
    const parsed = parsePaymentInput(text);
    if (!parsed.ok) return t(`wallet:qrScan.errors.${parsed.error}`);
    if (parsed.kind === 'pay' && networkMismatch(parsed, netLabel)) return t('wallet:qrScan.errors.networkMismatch');
    clearSuccess();
    setDest(parsed.destination);
    let assetMissing = '';
    if (parsed.kind === 'pay') {
      if (parsed.amount) setAmount(parsed.amount);
      if (parsed.asset.isNative) {
        setAssetKey('XLM');
      } else {
        const key = `${parsed.asset.code}:${parsed.asset.issuer}`;
        if (assetOptions.some((o) => o.key === key)) setAssetKey(key);
        else assetMissing = sendAssetLabel(key);
      }
      if (parsed.memo) {
        markMemoManuallyEdited();
        setMemoType(parsed.memo.type);
        setMemoVal(parsed.memo.value);
      }
    }
    setQrInfo({
      msg: parsed.msg || '',
      originDomain: parsed.originDomain || '',
      hasCallback: !!parsed.hasCallback,
      assetMissing,
    });
    setShowQrScan(false);
    return null;
  }, [assetOptions, clearSuccess, markMemoManuallyEdited, netLabel, t]);

  // Update fields when donation is triggered again or initial changes
  useEffect(() => {
    try {
      // Jedes `initial` nur einmal anwenden: Nach einem Kontowechsel wird die Seite mit
      // demselben Objekt neu eingehaengt und darf die Eingaben dann nicht ueberschreiben.
      if (initial === appliedInitialRef.current) return;
      appliedInitialRef.current = initial;
      if (!initial) return;
      clearSuccess();
      if (initial.recipient) setDest(initial.recipient);
      if (initial.amount != null) setAmount(String(initial.amount));
      if (initial.memoText) { markMemoManuallyEdited(); setMemoType('text'); setMemoVal(initial.memoText); }
    } catch { /* noop */ }
  }, [initial, clearSuccess, markMemoManuallyEdited]);

  const sentAmountText = sentInfo
    ? (sentInfo.amountDisplay ? sendAmountFmt.format(sentInfo.amountDisplay) : (Number.isFinite(sentInfo.amount) ? sendAmountFmt.format(sentInfo.amount) : ''))
    : '';

  if (!publicKey) {
    return (
      <div className="my-8 text-center text-sm text-gray-700 dark:text-gray-200">
        {t('common:balance.noPublicKey')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 className="text-xl font-semibold">{t('common:payment.send.title')}</h2>
        {/* Sammelzahlung ist seit 03.12. ein eigener Menuepunkt (ohne geladenes Konto); hier nur ein Link. */}
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('stm:openMenu', { detail: 'batchPayment' }))}
          className="mt-1 text-xs text-blue-700 underline hover:no-underline dark:text-blue-300"
          data-testid="send-batch-link"
        >
          {t('batchPayment:page.linkFromSend')}
        </button>
      </div>

      {networkNotice && (
        <div role="status" data-testid="send-network-notice" className="text-sm bg-amber-50 dark:bg-amber-900/30 border border-amber-300/60 text-amber-800 dark:text-amber-200 rounded-sm p-3 max-w-4xl mx-auto">
          {networkNotice}
        </div>
      )}
      {error && <div role="alert" data-testid="send-error" className="text-red-600 text-sm text-center">{error}</div>}
      <SendAmbiguousPanel
        guard={sendGuard}
        t={t}
        language={i18n.language}
        networkLabel={formatNetworkLabel(netLabel)}
        explorerLinks={(hash) => [
          { href: buildExplorerUrl(txExplorers.stellarExpert, hash, netLabel, { type: 'tx' }), label: t('common:balance.explorer.expert', 'stellar.expert') },
          { href: buildExplorerUrl(txExplorers.stellarchain, hash, netLabel, { type: 'tx' }), label: t('common:balance.explorer.stellarchain', 'Stellarchain.io') },
        ].filter((l) => l.href)}
      />
      <SendResolvedNotice notice={sendGuard.notice} t={t} onDismiss={sendGuard.dismissNotice} />
      {sentInfo && sentInfo.account === publicKey && (
        <div className="text-sm bg-green-100 dark:bg-green-900/30 border border-green-300/60 text-green-800 dark:text-green-200 rounded-sm p-3 max-w-4xl mx-auto">
          <div className="font-semibold mb-1">{t('common:payment.send.successShort', 'Erfolgreich gesendet')}</div>
          <div className="space-y-0.5">
            <div><span className="text-gray-600 dark:text-gray-400">{t('publicKey:source', 'Quelle')}:</span> <span className="font-mono break-all">{sentInfo.account}</span></div>
            {sentInfo.sourceFederation && (
              <div><span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span> <span className="font-mono break-all">{sentInfo.sourceFederation}</span></div>
            )}
            {sentInfo.sourceLabel && (
              <div><span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span> {sentInfo.sourceLabel}</div>
            )}
            <div><span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.recipient')}:</span> <span {...BIDI_ISOLATE} className="font-mono break-all">{sentInfo.recipient}</span></div>
            {sentInfo.recipientFederation && (
              <div><span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span> <span {...BIDI_ISOLATE} className="font-mono break-all">{sentInfo.recipientFederation}</span></div>
            )}
            {sentInfo.recipientLabel && (
              <div><span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span> {sentInfo.recipientLabel}</div>
            )}
            <div><span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.amount')}:</span> {sentAmountText || '0'} {sentInfo.asset}</div>
            <div><span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.memo')}:</span> <span {...BIDI_ISOLATE} className="font-mono break-all">{sentInfo.memo || '-'}</span></div>
            {sentInfo.network && (
              <div data-testid="send-success-network"><span className="text-gray-600 dark:text-gray-400">{t('common:networkLabel', 'Netzwerk')}:</span> {formatNetworkLabel(sentInfo.network)}</div>
            )}
            {sentInfo.activated && (
              <div className="text-green-800 dark:text-green-200 font-medium">{t('common:payment.send.activated', 'The destination account was activated.')}</div>
            )}
            {sentInfo.muxedActivationCapture && (
              <div className="text-green-800 dark:text-green-200 font-medium">{t('common:payment.send.muxedActivationCapture', 'Account was activated; an additional minimal transaction fee applied to also record the muxed ID on-chain.')}</div>
            )}
            {status && (<div><span className="text-gray-600 dark:text-gray-400">TX:</span> <span className="font-mono break-all">{status}</span></div>)}
            {sentInfo.feeBumpHash && (
              <div className="text-xs" data-testid="send-success-feebump">{t('common:payment.send.feeBumpHash', { hash: sentInfo.feeBumpHash })}</div>
            )}
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-gray-800 rounded-sm border p-4 max-w-4xl mx-auto">
        <div className="grid grid-cols-1 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="block text-sm">{t('common:payment.send.recipient')}</label>
            <span className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowQrScan(true)}
              className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
            >
              {t('wallet:qrScan.button')}
            </button>
            <button
              type="button"
              onClick={handleRecipientRefresh}
              disabled={!trimmedRecipient}
              title={t('common:payment.send.recipientRefresh', 'Empfänger aktualisieren')}
              aria-label={t('common:payment.send.recipientRefresh', 'Empfänger aktualisieren')}
              className="ml-2 w-7 h-7 rounded-full border border-white/80 bg-green-600 hover:bg-green-700 text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
            >
              <span
                className="text-white text-base leading-none"
                style={{ transform: 'rotate(120deg)', display: 'inline-block' }}
                aria-hidden="true"
              >
                ↻
              </span>
            </button>
            </span>
          </div>
          {qrInfo && (
            <div className="rounded-sm border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900 dark:border-blue-800 dark:bg-blue-900/30 dark:text-blue-100" role="status" data-testid="qr-info">
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium">{t('wallet:qrScan.applied')}</span>
                <button type="button" onClick={() => setQrInfo(null)} aria-label={t('common:close', 'Schließen')} className="border-0 bg-transparent px-1 text-blue-900 dark:text-blue-100">×</button>
              </div>
              {qrInfo.msg && <div className="mt-1 wrap-break-word">{t('wallet:qrScan.message', { msg: qrInfo.msg })}</div>}
              {qrInfo.originDomain && <div className="mt-1">{t('wallet:qrScan.originDomain', { domain: qrInfo.originDomain })}</div>}
              {qrInfo.hasCallback && <div className="mt-1">{t('wallet:qrScan.callbackIgnored')}</div>}
              {qrInfo.assetMissing && <div className="mt-1 font-medium text-amber-900 dark:text-amber-200">{t('wallet:qrScan.assetMissing', { code: qrInfo.assetMissing })}</div>}
            </div>
          )}
          {showQrScan && <QrScanDialog onResult={applyScannedPayment} onClose={() => setShowQrScan(false)} />}
          <AddressDropdown
            value={dest}
            onChange={(next) => { clearSuccess(); setDest(next); }}
            onSelect={(next) => {
              clearSuccess();
              setDest(next);
              pushHistory(PAYMENT_RECIPIENT_HISTORY_KEY, next, setHistoryRecipients);
            }}
            onRemoveOption={(entry) => removeRecipientFromHistory(entry.value)}
            onClearOptions={historyRecipients.length > 0 ? () => clearHistory(PAYMENT_RECIPIENT_HISTORY_KEY, setHistoryRecipients) : undefined}
            onBlur={() => pushHistory(PAYMENT_RECIPIENT_HISTORY_KEY, dest, setHistoryRecipients)}
            placeholder={t('common:addressPlaceholder.accountOrFederation')}
            options={recipientSuggestions}
            includeAccountList
            inputClassName="border rounded-sm w-full pr-9 px-2 py-1 text-base md:text-sm font-mono"
            rightAdornment={dest ? (
              <ClearInputButton onClick={() => { clearSuccess(); setDest(''); }} />
            ) : null}
          />
          <div className="mt-1 text-xs text-gray-700 dark:text-gray-300">
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] items-start gap-x-4 gap-y-1">
              {/* Links: Empfänger-Infos linksbündig */}
              <div className="min-w-0 space-y-0.5 text-left">
                {(recipientFederationDisplay || !reverseFederation) && (
                <div>
                  <span className="font-semibold">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span>{' '}
                  {recipientFederationDisplay
                    ? <span className="font-mono break-all">{recipientFederationDisplay}</span>
                    : <span className="italic text-gray-500">{t('wallet:federationDisplay.none', 'Keine Föderationsadresse definiert')}</span>}
                </div>
                )}

                {reverseFederation && !inputWasFederation && (
                  <div data-testid="reverse-federation">
                    <span className="font-semibold">
                      {t('wallet:federationDisplay.reverseLabel', 'Name laut Federation-Server von {{domain}}', { domain: reverseFederation.domain })}:
                    </span>{' '}
                    {/* bdi: Fremdtext isoliert, kann die Leserichtung der Umgebung nicht drehen */}
                    <bdi className="font-mono break-all">{reverseFederation.stellarAddress}</bdi>
                  </div>
                )}

                {resolvedFederation && resolvedAccount && inputWasFederation && (
                  <div>
                    <span className="font-semibold">{t('wallet:federationDisplay.account', 'Konto')}:</span>{' '}
                    <span className="font-mono break-all">{resolvedAccount}</span>
                  </div>
                )}

                {recipientLabel && (
                  <div>
                    <span className="font-semibold">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span>{' '}
                    <span>{recipientLabel}</span>
                  </div>
                )}

                {recipientCompromised && (
                  <div className="text-red-600 dark:text-red-400 font-semibold">
                    {t('wallet:flag.compromised', 'Warning: This recipient is marked as compromised in your trusted list.')}
                  </div>
                )}
                {recipientDeactivated && (
                  <div className="text-amber-600 dark:text-amber-400 font-medium">
                    {t('wallet:flag.deactivated', 'Note: This recipient is marked as deactivated in your trusted list.')}
                  </div>
                )}
                {isContractAddress(trimmedRecipient) && (
                  <div role="alert" className="text-red-600 dark:text-red-400 font-medium">
                    {t(CONTRACT_ADDRESS_ERROR)}
                  </div>
                )}
              </div>

              {/* Rechts: Ziel-XLM-Kontostand als Label, ohne Überlagerung */}
              <div className="text-right">
                <span className="font-semibold">{t('wallet:xlmBalance', 'XLM')}:</span>{' '}
                <span className="font-mono">
                  {destXlmLoading
                    ? t('common:common.loading', 'Loading…')
                    : (resolvedAccount
                        ? (destXlmBalance != null ? sendAmountFmt.format(destXlmBalance) : t('wallet:unfunded', 'Unfunded'))
                        : '—')}
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[2fr_3fr] gap-3 mt-2">
          <div className="flex flex-col min-w-0">
          <label className="text-sm">{t('common:payment.send.amount')}</label>
          <HistoryInput
            amount
            value={amount}
            formatSuggestion={(s) => sendAmountFmt.format(s)}
            suggestions={historyAmounts}
            className="border rounded-sm pr-9 px-2 py-1 text-base md:text-sm w-full appearance-none [-moz-appearance:textfield]"
            inputProps={{ 'aria-label': t('common:payment.send.amount') }}
            // Nur gueltige Betraege in kanonischer Form in den Verlauf (Review AI-13)
            onBlur={() => {
              const canon = canonicalAmount(amount);
              if (canon && Number(canon) > 0) pushHistory(PAYMENT_AMOUNT_HISTORY_KEY, canon, setHistoryAmounts);
            }}
            onSelect={(next) => {
              clearSuccess();
              setAmount(String(next || ''));
              pushHistory(PAYMENT_AMOUNT_HISTORY_KEY, next, setHistoryAmounts);
            }}
            onRemoveSuggestion={(next) => removeFromHistory(PAYMENT_AMOUNT_HISTORY_KEY, next, setHistoryAmounts)}
            onClearSuggestions={() => clearHistory(PAYMENT_AMOUNT_HISTORY_KEY, setHistoryAmounts)}
            // Tausendertrenner live, roher Wert mit Punkt (AmountInput, 27.11.)
            onChange={(raw) => {
              clearSuccess();
              setAmount(raw);
            }}
            rightAdornment={amount ? (
              <ClearInputButton onClick={()=>{ clearSuccess(); setAmount(''); }} />
            ) : null}
          />
          </div>
          <div className="flex flex-col min-w-0">
          <label htmlFor={assetId} className="text-sm">{t('common:payment.send.asset')}</label>
          <select id={assetId} className="border rounded-sm w-full px-2 py-1 text-base md:text-sm" value={assetKey} onChange={(e)=>{ clearSuccess(); setAssetKey(e.target.value); }} aria-describedby={selectedLookalike ? lookalikeNoticeId : undefined}>
          {assetOptions.map(o => <option key={o.key} value={o.key} title={o.title || o.key}>{o.label}</option>)}
          </select>
          {selectedLookalike && <NativeLookalikeNotice assets={[selectedLookalike]} className="mt-1" id={lookalikeNoticeId} />}
          </div>
          </div>
          <div className="mt-1 flex items-center justify-between">
          <div className="relative">
          <button
          type="button"
          onClick={() => setShowReserveInfo(v => !v)}
          className="w-5 h-5 inline-flex items-center justify-center rounded-full bg-green-600 text-white text-xs hover:bg-green-700"
          title={t('common:payment.send.reserved')}
          aria-label={t('common:payment.send.reserved')}
          >
          !
          </button>
          <span className="ml-2 text-xs text-gray-700 dark:text-gray-300 align-middle">{t('common:payment.send.reservedInline', { amount: amountFmt.format(reservedTotal) })}</span>
          {showReserveInfo && (
          <div ref={popupRef} className="absolute left-0 mt-2 w-80 z-40 bg-white dark:bg-gray-800 border rounded-sm shadow-lg p-3 text-left">
          <div className="flex items-start justify-between">
          <div className="font-semibold mr-4">{t('common:payment.send.reserved')}</div>
          <button type="button" aria-label={t('common:close', 'Schließen')} title={t('common:close', 'Schließen')} className="text-xs px-2 py-0.5 rounded-sm hover:bg-gray-100 dark:hover:bg-gray-700" onClick={()=>setShowReserveInfo(false)} data-testid="reserve-info-close"><span aria-hidden="true">×</span></button>
          </div>
          <div className="text-lg font-bold mt-1">{amountFmt.format(reservedTotal)} XLM</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs mt-2">
            <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.baseReserve')}</div><div>{amountFmt.format(baseReserve)} XLM</div>
              <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.extra')}</div><div>{amountFmt.format(reservedTotal - baseReserve*2)} XLM</div>
                <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.xlmInOffers')}</div><div>{amountFmt.format(xlmInOffers)} XLM</div>
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.trustlines', { n: trustCount })}</div><div>{amountFmt.format(reservedTrust)} XLM</div>
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.lpTrustlines')}</div><div>{amountFmt.format(reservedLp)} XLM</div>
                    <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.offers')}</div><div>{amountFmt.format(reservedOffers)} XLM</div>
                             <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.signers')}</div><div>{amountFmt.format(reservedSigners)} XLM</div>
                    <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.accountData')}</div><div>{amountFmt.format(reservedData)} XLM</div>
                    <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.sponsoring')}</div><div>{amountFmt.format(reservedSponsor)} XLM</div>
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.sponsored')}</div><div>{amountFmt.format(reservedSponsored)} XLM</div>
                  </div>
                </div>
              )}
            </div>
            <div className="text-xs text-gray-600 dark:text-gray-400 ml-2 text-right">{t('common:payment.send.available')}: {amountFmt.format(availableXLM)} XLM</div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
            <div>
              <label htmlFor={memoTypeId} className="block text-sm">{t('common:payment.send.memoType')}</label>
              <select id={memoTypeId} className="border rounded-sm w-full px-2 py-1 text-base md:text-sm" value={memoType} onChange={(e)=>{ clearSuccess(); markMemoManuallyEdited(); setMemoType(e.target.value); }}>
                <option value="none">{t('common:payment.send.memoTypes.none')}</option>
                <option value="text">{t('common:payment.send.memoTypes.text')}</option>
                <option value="id">{t('common:payment.send.memoTypes.id')}</option>
                <option value="hash">{t('common:payment.send.memoTypes.hash')}</option>
                <option value="return">{t('common:payment.send.memoTypes.return')}</option>
              </select>
              <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t(`payment.send.memoTypes.info.${memoType}`)}</div>
            </div>
            <div>
              <label htmlFor={memoValueId} className="block text-sm">{t('common:payment.send.memo')}</label>
              <HistoryInput
                inputProps={{ id: memoValueId }}
                value={memoVal}
                suggestions={historyMemos}
                exact
                formatSuggestion={(s) => formatMemoValue('text', s)}
                className="border rounded-sm w-full pr-9 px-2 py-1 text-base md:text-sm"
                onChange={(e)=>{ clearSuccess(); markMemoManuallyEdited(); setMemoVal(e.target.value); }}
                onBlur={()=>pushHistory(PAYMENT_MEMO_HISTORY_KEY, memoVal, setHistoryMemos, 15, { exact: true })}
                onSelect={(next) => {
                  clearSuccess();
                  markMemoManuallyEdited();
                  setMemoVal(next);
                  pushHistory(PAYMENT_MEMO_HISTORY_KEY, next, setHistoryMemos, 15, { exact: true });
                }}
                onRemoveSuggestion={(next) => removeFromHistory(PAYMENT_MEMO_HISTORY_KEY, next, setHistoryMemos, { exact: true })}
                onClearSuggestions={() => clearHistory(PAYMENT_MEMO_HISTORY_KEY, setHistoryMemos)}
                rightAdornment={memoVal ? (
                  <ClearInputButton onClick={()=>{ clearSuccess(); markMemoManuallyEdited(); setMemoVal(''); }} />
                ) : null}
              />
              {inputWasFederation && federationMemoApplied && (
                <div className="text-xs text-amber-700 dark:text-amber-400 mt-1">{t('common:payment.send.memoFederationHint')}</div>
              )}
              {destMemoRequired && !StrKey.isValidMed25519PublicKey(trimmedRecipient) && (memoType === 'none' || !memoInputValue(memoType, memoVal).trim() || (memoType === 'text' && isBlankTextMemo(memoVal))) && (
                <div role="alert" className="text-xs text-red-700 dark:text-red-400 mt-1">{t('common:payment.send.memoRequired.hint')}</div>
              )}
              {memoHasInvisibleChars(memoType, memoVal) && (
                <div className="text-xs text-amber-700 dark:text-amber-400 mt-1">{t('common:payment.send.memoInvisibleChars')}</div>
              )}
            </div>
          </div>

          {renderSentBefore('mt-2')}
          <button
            className="mt-3 px-4 py-2 rounded-sm bg-blue-600 text-white disabled:opacity-50"
            disabled={!dest || !amount || !/[1-9]/.test(canonicalAmount(amount)) || sendBlocked}
            onClick={handleSendClick}
          >
            {t('common:payment.send.sendButton')}
          </button>
          {isProcessing && (
            <p className="text-blue-600 text-sm mt-2 text-center">{t('common:main.processing')}</p>
          )}
        </div>

      </div>
           </div>
      
      <MultisigSigningOptions
        open={showConfirmModal && isMultisig}
        choice={confirmChoice}
        onChoiceChange={setConfirmChoice}
        onProceed={handleSelectionProceed}
        onCancel={cancelSelection}
        proceedDisabled={preflight.loading || !!preflight.err || unsignedBusy}
      >
        <div className="text-sm space-y-1 mb-4">
          {/* Ziel der Vorpruefung, fuer das gebaut und signiert wird (Review SFX-1), wie im Pruefdialog: G- oder
              M-Adresse (mit ID) und der Federation-Name. Waehrend der Pruefung noch kein Ziel. */}
          <div className="flex items-start justify-between gap-2">
            <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.recipient')}:</span>
            <span {...BIDI_ISOLATE} data-testid="multisig-selection-recipient" className="font-mono break-all text-right">
              {!preflight.loading && !preflight.err && preflight.resolvedDest ? preflight.resolvedDest : '-'}
            </span>
          </div>
          {inputWasFederation && resolvedFederation && (
            <div className="flex items-start justify-between gap-2">
              <span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span>
              <span {...BIDI_ISOLATE} className="font-mono break-all text-right">{resolvedFederation}</span>
            </div>
          )}
          <div className="flex items-start justify-between gap-2">
            <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.amount')}:</span>
            <span className="text-right">
              {/* Letzte Bestaetigung vor Job und XDR: Name mit Herausgeber und Abzeichen wie im Pruefdialog (Review NL-1) */}
              {sendAmountFmt.format(amount)} {sendAssetLabel(assetKey)}
              {selectedLookalike && <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>}
              {preflight.activationRequired && assetKey==='XLM' && preflight.willBump && !preflight.loading && !preflight.err && (
                <span className="ml-2 text-amber-600 dark:text-amber-400">→ {sendAmountFmt.format(preflight.adjusted)} XLM</span>
              )}
            </span>
          </div>
          <div className="flex items-start justify-between gap-2">
            <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.memo')}:</span>
            <span {...BIDI_ISOLATE} className="font-mono text-right break-all whitespace-pre-wrap">{memoType === 'none' || !memoVal ? '-' : `${t(`common:payment.send.memoTypes.${memoType}`)} ${formatMemoValue(memoType, memoVal)}`}</span>
          </div>
          {netLabel && (
            <div className="flex items-start justify-between gap-2">
              <span className="text-gray-600 dark:text-gray-400">{t('common:networkLabel', 'Netzwerk')}:</span>
              <span className="font-mono text-right">{formatNetworkLabel(netLabel)}</span>
            </div>
          )}
          {recipientCompromised && (
            <div className="text-red-600 dark:text-red-400">
              {t('wallet:flag.compromised', 'Warning: This recipient is marked as compromised in your trusted list.')}
            </div>
          )}
          {recipientDeactivated && (
            <div className="text-amber-600 dark:text-amber-400">
              {t('wallet:flag.deactivated', 'Note: This recipient is marked as deactivated in your trusted list.')}
            </div>
          )}
        </div>
        {selectedLookalike && <NativeLookalikeNotice assets={[selectedLookalike]} className="mb-2" />}

        {preflight.loading && (
          <div className="text-xs text-gray-600 dark:text-gray-400 mb-2">{t('common:common.loading')}</div>
        )}
        {!!preflight.err && !preflight.loading && (
          <div className="text-xs text-red-600 mb-2">{preflight.err}</div>
        )}
        {preflight.activationRequired && assetKey==='XLM' && !preflight.loading && !preflight.err && (
          <div className="border rounded-sm p-2 mb-2 text-xs">
            <div className="font-semibold mb-1">{t('common:payment.send.activateConfirm.title', 'Account activation required')}</div>
            <div className="mb-1">{t('common:payment.send.activateConfirm.info', 'The destination account is not active yet. A minimum amount is required to activate it.')}</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.minReserve', 'Minimum (2 × base reserve)')}</div>
              <div>{sendAmountFmt.format(preflight.minReserve)} XLM</div>
              <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.yourAmount', 'Entered amount')}</div>
              <div>{sendAmountFmt.format(preflight.desired)} XLM</div>
              {preflight.willBump && (
                <>
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.adjustedAmount', 'Proposed amount (to activate)')}</div>
                  <div className="text-amber-600 dark:text-amber-400 font-medium">{sendAmountFmt.format(preflight.adjusted)} XLM</div>
                </>
              )}
            </div>
            {preflight.willBump && (
              <div className="mt-1 text-amber-600 dark:text-amber-400">{t('common:payment.send.activateConfirm.noteAdjust', 'Your amount is not sufficient for activation. If you continue, the minimum amount will be sent automatically.')}</div>
            )}
          </div>
        )}
      </MultisigSigningOptions>

      {reviewDialog.open && (
        // Pruefansicht vor dem Senden (AGENTS.md Regel 10): Fokus auf Abbrechen; waehrend des Sendens schliessen X, Escape
        // und Abbrechen nicht, sondern zeigen den Hinweis des Rahmens (reviewLocked). Beim Warten
        // am Lock und nach der Freigabe (useStallRelease) bricht Schliessen ab (cancelReview).
        <DialogShell
          title={t('common:payment.send.reviewTitle', 'Transaktion bestätigen')}
          onClose={cancelReview}
          closeDisabled={reviewLocked}
          size="2xl"
          zClass="z-54"
          initialFocusRef={reviewCancelRef}
          testId="send-review-dialog"
          actions={(
            <>
              <DialogCloseButton buttonRef={reviewCancelRef}>
                {t('common:option.cancel', 'Abbrechen')}
              </DialogCloseButton>
              <button
                type="button"
                className={btnClass('primary')}
                onClick={handleReviewConfirm}
                disabled={reviewProcessing || sendBlocked}
              >
                {reviewProcessing ? t('common:main.processing') : t('common:payment.send.reviewConfirm')}
              </button>
            </>
          )}
        >

            <div className="space-y-2 text-sm mb-3">
              <div className="flex items-start justify-between gap-2">
                <span className="text-gray-600 dark:text-gray-400">{t('publicKey:source', 'Quelle')}:</span>
                <span className="font-mono break-all text-right">{reviewDialog.snapshot?.source}</span>
              </div>
              {reviewDialog.snapshot?.sourceFederation && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span>
                  <span className="font-mono break-all text-right">{reviewDialog.snapshot.sourceFederation}</span>
                </div>
              )}
              {reviewDialog.snapshot?.sourceLabel && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span>
                  <span className="text-right">{reviewDialog.snapshot.sourceLabel}</span>
                </div>
              )}
              <div className="flex items-start justify-between gap-2">
                <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.recipient')}:</span>
                <span {...BIDI_ISOLATE} className="font-mono break-all text-right">{reviewDialog.snapshot?.recipient}</span>
              </div>
              {reviewDialog.snapshot?.recipientFederation && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.label', 'Föderationsadresse')}:</span>
                  <span {...BIDI_ISOLATE} className="font-mono break-all text-right">{reviewDialog.snapshot.recipientFederation}</span>
                </div>
              )}
              {reviewDialog.snapshot?.recipientLabel && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-gray-600 dark:text-gray-400">{t('wallet:federationDisplay.accountLabel', 'Label')}:</span>
                  <span className="text-right">{reviewDialog.snapshot.recipientLabel}</span>
                </div>
              )}
              <div className="flex items-start justify-between gap-2">
                <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.amount')}:</span>
                <span className="text-right">
                  {reviewDialog.snapshot?.amountDisplay} {reviewDialog.snapshot?.assetLabel}
                  {!reviewDialog.snapshot?.assetNative && isNativeLookalike({ code: reviewDialog.snapshot?.assetCode, issuer: reviewDialog.snapshot?.assetIssuer }) && (
                    <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>
                  )}
                  {reviewDialog.snapshot?.activationNotice && reviewDialog.snapshot?.amountToSend && (
                    <span className="ml-2 text-amber-600 dark:text-amber-400">→ {reviewDialog.snapshot?.amountToSend} XLM</span>
                  )}
                </span>
              </div>
              <div className="flex items-start justify-between gap-2">
                <span className="text-gray-600 dark:text-gray-400">{t('common:payment.send.memo')}:</span>
                <span {...BIDI_ISOLATE} className="font-mono text-right break-all whitespace-pre-wrap">{reviewDialog.snapshot?.memoKind && t(`common:payment.send.memoTypes.${reviewDialog.snapshot.memoKind}`)} {reviewDialog.snapshot?.memo || '-'}</span>
              </div>
              {reviewDialog.snapshot?.assetIssuer && <p className="font-mono break-all">{reviewDialog.snapshot.assetIssuer}</p>}
              {reviewDialog.snapshot?.muxedActivation && (
                <p>{t('common:payment.send.reviewMuxedActivation', { amount: sendAmountFmt.format(MUXED_ACTIVATION_STROOP) })}</p>
              )}
              {reviewDialog.snapshot?.network && (
                <div className="flex items-start justify-between gap-2">
                  <span className="text-gray-600 dark:text-gray-400">{t('common:networkLabel', 'Netzwerk')}:</span>
                  <span className="font-mono text-right">{formatNetworkLabel(reviewDialog.snapshot.network)}</span>
                </div>
              )}
              {reviewDialog.snapshot?.compromised && (
                <div className="text-red-600 dark:text-red-400">
                  {t('wallet:flag.compromised', 'Warning: This recipient is marked as compromised in your trusted list.')}
                </div>
              )}
              {reviewDialog.snapshot?.deactivated && (
                <div className="text-amber-600 dark:text-amber-400">
                  {t('wallet:flag.deactivated', 'Note: This recipient is marked as deactivated in your trusted list.')}
                </div>
              )}
              {renderSentBefore('mt-1')}
            </div>

            {!reviewDialog.snapshot?.assetNative && (
              <NativeLookalikeNotice
                assets={[{ code: reviewDialog.snapshot?.assetCode, issuer: reviewDialog.snapshot?.assetIssuer }]}
                className="mb-3"
              />
            )}
            {reviewDialog.preflight?.activationRequired && reviewDialog.snapshot?.assetNative && reviewDialog.preflight?.desired != null && (
              <div className="border rounded-sm p-2 mb-3 text-xs">
                <div className="font-semibold mb-1">{t('common:payment.send.activateConfirm.title', 'Account activation required')}</div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.minReserve', 'Minimum (2 × base reserve)')}</div>
                  <div>{sendAmountFmt.format(reviewDialog.preflight.minReserve)} XLM</div>
                  <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.yourAmount', 'Entered amount')}</div>
                  <div>{reviewDialog.snapshot.amountEntered} XLM</div>
                  {reviewDialog.preflight.willBump && (
                    <>
                      <div className="text-gray-600 dark:text-gray-400">{t('common:payment.send.activateConfirm.adjustedAmount', 'Proposed amount (to activate)')}</div>
                      <div className="text-amber-600 dark:text-amber-400 font-medium">{reviewDialog.snapshot.amountToSend} XLM</div>
                    </>
                  )}
                </div>
                {reviewDialog.preflight.willBump && (
                  <div className="mt-1 text-amber-600 dark:text-amber-400">{t('common:payment.send.activateConfirm.noteAdjust', 'Your amount is not sufficient for activation. If you continue, the minimum amount will be sent automatically.')}</div>
                )}
              </div>
            )}

            {lockWaiting && (
              <div className="text-xs text-amber-700 dark:text-amber-300 mb-2" role="status" data-testid="send-lock-waiting">
                {t('common:payment.send.ambiguousResult.waitingForLock')}
                <button type="button" className="ml-2 underline" onClick={() => sendAbortRef.current?.abort()}>
                  {t('batchPayment:actions.cancelWaiting')}
                </button>
              </div>
            )}
            {reviewError && (
              <div className="text-xs text-red-600 mb-2">{reviewError}</div>
            )}
            {reviewStalled && !lockWaiting && (
              <div className="text-xs text-amber-700 dark:text-amber-300 mb-2" role="status" data-testid="send-review-stalled">
                {t('common:option.confirm.stalled')}
              </div>
            )}
        </DialogShell>
      )}

      {memoMismatchDialog && (
        // Memo weicht von der Federation ab: Fokus auf Abbrechen, Trotzdem senden als Warn-Knopf (Regel 10).
        <DialogShell
          title={t('common:payment.send.memoMismatch.title', 'Check federation memo')}
          onClose={closeMemoMismatchDialog}
          size="lg"
          zClass="z-57"
          initialFocusRef={memoMismatchCancelRef}
          testId="send-memo-mismatch-dialog"
          actions={(
            <>
              <button
                type="button"
                ref={memoMismatchCancelRef}
                className={btnClass('secondary')}
                onClick={closeMemoMismatchDialog}
              >
                {t('common:option.cancel', 'Abbrechen')}
              </button>
              <button
                type="button"
                className={btnClass('warning')}
                onClick={sendAnywayDespiteMemoMismatch}
              >
                {t('common:payment.send.memoMismatch.sendAnyway', 'Send anyway')}
              </button>
              {memoMismatchDialog.mappable && (
                <button
                  type="button"
                  className={btnClass('primary')}
                  onClick={acceptExpectedFederationMemo}
                >
                  {t('common:payment.send.memoMismatch.applyExpected', 'Apply federation memo')}
                </button>
              )}
            </>
          )}
        >

            <p className="text-sm text-gray-700 dark:text-gray-300 mb-3 whitespace-pre-wrap">
              {memoMismatchDialog.mappable
                ? t('common:payment.send.memoMismatch.textMappable', 'The federation server expects the memo "{{expected}}", but your current memo is "{{current}}".', {
                    expected: `${t(`common:payment.send.memoTypes.${memoMismatchDialog.expectedMemoType}`)}: ${formatMemoValue(memoMismatchDialog.expectedMemoType, memoMismatchDialog.expectedMemo)}`,
                    current: memoMismatchDialog.currentMemoType ? `${t(`common:payment.send.memoTypes.${memoMismatchDialog.currentMemoType}`)}: ${memoMismatchDialog.currentMemo}` : t('common:payment.send.memoMismatch.empty', '(empty)'),
                  })
                : t('common:payment.send.memoMismatch.textUnmappable', 'The federation server expects a memo that could not be applied automatically. Your current memo is "{{current}}".', {
                    current: memoMismatchDialog.currentMemoType ? `${t(`common:payment.send.memoTypes.${memoMismatchDialog.currentMemoType}`)}: ${memoMismatchDialog.currentMemo}` : t('common:payment.send.memoMismatch.empty', '(empty)'),
                  })}
            </p>

        </DialogShell>
      )}

      {resultDialog && (
        <MultisigResultDialog
          type={resultDialog.type}
          jobId={resultDialog.jobId}
          hash={resultDialog.hash}
          xdr={resultDialog.xdr}
          validUntil={resultDialog.summary?.validUntil}
          signing={resultDialog.type === 'job' ? computeJobSigningState({
            accountSigners: accountInfo?.signers || [],
            requiredWeight: resultDialog.requiredWeight || requiredThreshold,
            collectedSigners: resultDialog.collectedSigners || [],
          }) : null}
          summaryItems={buildSummaryItems(resultDialog.summary, { includeValidUntil: false })}
          notice={(
            <>
              {resultDialog.type === 'sent' && resultDialog.feeBumpHash && (
                <div className="text-xs text-gray-600 dark:text-gray-300 mb-3 break-all" data-testid="sent-result-feebump">
                  {t('common:payment.send.feeBumpHash', { hash: resultDialog.feeBumpHash })}
                </div>
              )}
              {resultDialog.type === 'sent' && resultDialog.muxedActivationCapture && (
                <div className="text-sm text-green-800 dark:text-green-200 font-medium mb-3">
                  {t('common:payment.send.muxedActivationCapture', 'Account was activated; an additional minimal transaction fee applied to also record the muxed ID on-chain.')}
                </div>
              )}
              {resultDialog.type === 'job' && resultDialog.muxedActivationCapture && (
                <div className="text-sm text-blue-700 dark:text-blue-200 font-medium mb-3">
                  {t('common:payment.send.muxedActivationCaptureJob', 'This job contains two operations (account activation + muxed-ID capture), so it costs two operation fees.')}
                </div>
              )}
              {resultDialog.type === 'xdr' && resultDialog.muxedActivationCapture && (
                <div className="text-sm text-amber-800 dark:text-amber-200 font-medium mb-3">
                  {t('common:payment.send.muxedActivationCaptureXdr', 'This transaction contains two operations (account activation + muxed-ID capture), so it costs two operation fees.')}
                </div>
              )}
            </>
          )}
          explorerLinks={resultDialog.type === 'sent' && resultDialog.hash ? [
            { href: buildExplorerUrl(txExplorers.stellarchain, resultDialog.hash, netLabel, { type: 'tx' }), label: t('common:balance.explorer.stellarchain', 'Stellarchain.io') },
            { href: buildExplorerUrl(txExplorers.stellarExpert, resultDialog.hash, netLabel, { type: 'tx' }), label: t('common:balance.explorer.expert', 'stellar.expert') },
          ].filter((link) => link.href) : []}
          copyDetailsText={resultDialog.type === 'sent' ? sentDetailsText(resultDialog) : undefined}
          onClose={closeResultDialog}
          onBack={isMultisig === true ? () => {
            // Review SGC-10: Zurueck beendet den Dialog wie Schliessen, eine spaete Antwort holt ihn nicht zurueck.
            const choice = resultDialog.type === 'sent' ? 'local' : resultDialog.type;
            dismissResultDialog();
            reopenSelection(choice);
          } : undefined}
          signNotice={resultDialog.type === 'job' && !jobMatchesCurrentNetwork(resultDialog)
            ? t('common:payment.send.networkChanged.jobOtherNetwork')
            : (resultDialog.type === 'job' && resultDialog.noNewSignature ? t('multisig:confirm.result.job.noNewSignature') : null)}
          activeSignerId={publicKey}
          jobStatus={resultDialog.type === 'job' ? resultDialog.status : undefined}
          submitReason={resultDialog.type === 'job' ? resultDialog.submitReason : undefined}
          outcomeOpen={resultDialog.type === 'job' && !!resultDialog.outcomeOpen}
          outcomeKind={resultDialog.type === 'job' && ['create', 'createNoId'].includes(resultDialog.outcomeKind) && resultDialog.outcomeOpen ? resultDialog.outcomeKind : 'sign'}
          submitAttempted={resultDialog.type === 'job' && !!resultDialog.submitAttempted}
          checkPending={resultDialog.type === 'job' && (resultDialog.ledgerCheckPending === true || resultDialog.liveCheckIncomplete === true)}
          signatureNotAccepted={resultDialog.type === 'job' && !!resultDialog.signatureNotAccepted}
          accessMissing={resultDialog.type === 'job' && !usableJobToken(resultDialog, publicKey)}
          onSignNow={resultDialog.type === 'job' && resultDialog.jobId && jobIsSignable({ ...resultDialog, accessToken: usableJobToken(resultDialog, publicKey) }) && jobMatchesCurrentNetwork(resultDialog) ? () => {
            setLastResultDialog(resultDialog);
            setResultDialog(null);
            openSecretModal(false, 'job', 1, 'result', resultDialog.jobId);
          } : undefined}
          onOpenJob={resultDialog.type === 'job' && resultDialog.jobId ? () => {
            closeResultDialog();
            // Review SGG-3: nur ein noch gueltiges Token, sonst Anmeldung im Detail.
            openMultisigJob(resultDialog.jobId, usableJobToken(resultDialog, publicKeyRef.current));
          } : undefined}
        />
      )}

      {showSecretModal && (
        <SecretKeyModal
          errorMessage={secretError}
          onCancel={() => { if (interruptRunningMerge()) return; cancelSecretFlow(); closeSecretModal(); }}
          thresholds={thresholdsForModal}
          signers={signersForModal}
          operationType="payment"
          requiredThreshold={requiredThreshold}
          forceSignerCount={forceSignerCount}
          network={netLabel}
          allowedSigners={signersForModal}
          isProcessing={isProcessing}
          waitingForLock={lockWaiting}
          account={accountInfo}
          initialCollectAllSignaturesLocally={forceLocalFlow}
          secretContext={secretContext}
          onBackToSelection={isMultisig ? (() => {
            // Review SGB-9: nach dem Start des Merge (auch nach der Zeitfreigabe) nie zurueck zum alten Stand.
            if (interruptRunningMerge()) return;
            cancelSecretFlow();
            closeSecretModal();
            if (secretReturnTo === 'result' && lastResultDialog) {
              setResultDialog(lastResultDialog);
              setLastResultDialog(null);
              setSecretReturnTo('');
              return;
            }
            setShowConfirmModal(true);
          }) : null}
          onConfirm={async (collected, remember, options = {}) => {
            // Netzwechsel waehrend der Awaits unten: Ergebnis verwerfen (siehe networkEpochRef).
            const epoch = networkEpochRef.current;
            const lockEpoch = getLockEpoch();
            // Abbrechen/Zurueck waehrend dieses Ablaufs: siehe secretFlowRef.
            secretFlowRef.current?.controller.abort();
            const flow = { cancelled: false, controller: new AbortController() };
            secretFlowRef.current = flow;
            try {
              setError('');
              setStatus('');
              setIsProcessing(true);
              const primarySecret = collected?.[0]?.keypair?.secret?.();
              if (!primarySecret) {
                throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
              }
              const required = requiredThreshold || 0;
              const current = Array.isArray(collected)
                ? collected.reduce((acc, s) => acc + Number(s?.weight || 0), 0)
                : 0;
              const allFromSource = Array.isArray(collected)
                ? collected.every((s) => {
                    try { return s?.keypair?.publicKey() === publicKey; } catch { return false; }
                  })
                : false;
              if (secretContext === 'job') {
                if (masterWeight > 0) {
                  if (!allFromSource) {
                    throw new Error('submitTransaction.failed:' + 'multisig.notASigner');
                  }
                } else {
                  const activeKeys = new Set(
                    Array.isArray(signersForModal)
                      ? signersForModal
                          .filter((s) => (Number(s.weight || 0) > 0) && (s.public_key || s.publicKey || s.key))
                          .map((s) => s.public_key || s.publicKey || s.key)
                      : []
                  );
                  const allActive = Array.isArray(collected)
                    ? collected.every((s) => activeKeys.has(s?.keypair?.publicKey?.()))
                    : false;
                  if (!allActive || activeKeys.size === 0) {
                    throw new Error('submitTransaction.failed:' + 'multisig.notASigner');
                  }
                }
                if (current <= 0) {
                  throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
                }
              } else {
                if (current < required) {
                  throw Object.assign(new Error('submitTransaction.failed:multisig.insufficientWeight'), { required, current });
                }
                if (current <= 0) {
                  throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
                }
              }

              // Einen bestehenden Job nur signieren, wenn die Abfrage ausdruecklich fuer genau
              // diesen Job geoeffnet wurde (secretJobId aus "Jetzt signieren"). Ein neuer Job
              // (handlePrepareMultisig) uebernimmt nie einen gemerkten Ergebnisdialog.
              if (secretContext === 'job' && secretJobId) {
                const jobToSign = [resultDialog, lastResultDialog]
                  .find((d) => d?.jobId === secretJobId && d?.xdr) || null;
                if (!jobToSign || !jobMatchesCurrentNetwork(jobToSign) || !isCurrentEpoch(epoch)) {
                  closeSecretModal();
                  showErrorMessage(t('common:payment.send.networkChanged.jobOtherNetwork'));
                  return;
                }
                // Review SGG-3: Token seit der Anlage durch Sperre oder Kontowechsel entwertet: kein Merge, Anmeldung im Detail.
                if (!usableJobToken(jobToSign, publicKeyRef.current)) {
                  closeSecretModal();
                  showErrorMessage(t('multisig:confirm.result.job.accessMissing'));
                  return;
                }
                // Review SGC-21: gemeinsamer Ablauf vom Bestaetigen bis zum Schreibvorgang (gemeinsame Netzepoche,
                // gespeichertes Netz, Sperre, Konto). Der lokale Zaehler bleibt fuer die Reaktionen der Seite.
                const jobFlow = startFlow({ sources: { account: () => publicKeyRef.current } });
                try {
                  const clientCollected = collected.map((s) => {
                    const pk = s?.keypair?.publicKey?.() || '';
                    if (!pk) return null;
                    const meta = (signersForModal || []).find((x) => (x.public_key || x.publicKey || x.key) === pk);
                    const weight = Number(meta?.weight || 0);
                    return { publicKey: pk, weight };
                  }).filter(Boolean);
                  const signerMeta = (signersForModal || []).map((s) => ({
                    publicKey: s.public_key || s.publicKey || s.key || '',
                    weight: Number(s.weight || 0),
                  })).filter((s) => s.publicKey && s.weight > 0);
                  // Review SFZ-4: auch ein Netzwechsel hin und zurueck seit dem Bestaetigen (storage-Ereignis).
                  if (flow.cancelled || lockEpoch !== getLockEpoch() || !isCurrentEpoch(epoch)) return;
                  // Review SGA-2, SGB-7 bis SGB-10: ab hier kann die Signatur beim Backend ankommen. Der Vorgang gehoert
                  // zu diesem Job und seinem lokalen Hash; Unterbrechungen fuehren zum offenen Ausgang.
                  const op = startMergeOutcome(jobToSign, collected.map((s) => s?.keypair?.publicKey?.() || ''));
                  mergeOpRef.current = op;
                  let merged = null;
                  let mergeErr = null;
                  try {
                    merged = await signAndMergeResultJob({
                      jobToSign,
                      keypairs: collected.map((s) => s.keypair),
                      clientCollected,
                      signers: signerMeta,
                    });
                  } catch (e) {
                    mergeErr = e;
                  }
                  // Der POST ist beendet: spaetere Wechsel aendern den Ausgang nicht mehr (SGB-10).
                  op.phase = 'ended';
                  // Ausgehaengt oder vor dem Start abgebrochen: nichts mehr anzeigen.
                  if (flow.cancelled && !op.interrupted) return;
                  const accepted = mergeErr ? null : acceptMergeResponse(op, merged);
                  if (accepted) {
                    const status = accepted.status;
                    const afterSigners = Array.isArray(accepted.collectedSigners) ? accepted.collectedSigners : [];
                    // Review SGC-7: Der 200 belegt die Jobidentitaet, die Uebernahme der eigenen Signatur nur, wenn jeder
                    // eigene Key danach in collectedSigners steht. Der Versandstatus bleibt davon unberuehrt.
                    const signed = signerOutcome(jobToSign.collectedSigners, afterSigners, op.signerKeys);
                    const known = {
                      type: 'job',
                      jobId: jobToSign.jobId,
                      hash: accepted.txHash,
                      xdr: jobTxXdr(accepted) || jobToSign.xdr,
                      summary: accepted.summary || jobToSign.summary || null,
                      status,
                      ledgerCheckPending: accepted.ledgerCheckPending,
                      liveCheckIncomplete: accepted.liveCheckIncomplete,
                      requiredWeight: Number(accepted.requiredWeight || jobToSign.requiredWeight || 0) || null,
                      collectedSigners: afterSigners,
                      accessToken: jobToSign.accessToken || '',
                      // Review SGG-3: Bindung des Tokens bleibt die der Anlage.
                      tokenLockEpoch: jobToSign.tokenLockEpoch,
                      tokenAccount: jobToSign.tokenAccount,
                      expectedJob: jobToSign.expectedJob,
                      noNewSignature: signed.accepted && !signed.newSignature,
                      signatureNotAccepted: !signed.accepted,
                      // R-2: Grund aus der Merge-Antwort (Ablehnung oder unklares Senden). Review SGC-2: Endzustand nach
                      // einem Sendeversuch (submittedResult vorhanden) heisst "Sendeversuch abgelehnt".
                      submitReason: submitReasonText(accepted.submittedResult),
                      submitAttempted: isRejectedSendAttempt(status, accepted.submittedResult),
                      mergeOpId: op.id,
                    };
                    // Ein vom Nutzer geschlossener Dialog kommt nicht wieder, ein fremder wird nicht ersetzt (SGB-10).
                    if (!op.dismissed) {
                      setResultDialog((prev) => (op.interrupted && prev && prev.mergeOpId !== op.id ? prev : known));
                    }
                    if (!op.interrupted) {
                      setSecretError('');
                      closeSecretModal();
                      setLastResultDialog(null);
                    }
                    // Signatur angenommen (gepruefte Antwort): merken, wenn der Haken gesetzt war. Nicht nach Abbrechen,
                    // Unterbrechung, Verlassen, Netz- oder Kontowechsel oder Sperre, bis in den Schreibvorgang (SGA-7).
                    // Review SGC-7, SGC-9, SGC-21: nur bei belegter Uebernahme, abgeschlossener Pruefung und gueltigem
                    // gemeinsamem Ablauf.
                    const rememberStale = () => flow.cancelled || op.interrupted || lockEpoch !== getLockEpoch()
                      || !isCurrentEpoch(epoch) || publicKeyRef.current !== publicKey || jobFlow.isStale();
                    if (!signed.accepted || accepted.ledgerCheckPending || accepted.liveCheckIncomplete) return;
                    if (!rememberStale()
                      && await rememberAfterSuccess(publicKey, collected, remember, netLabel, lockEpoch, { isStale: rememberStale }) === 'insecure') {
                      setError(t('secretKey:remember.insecureContextError'));
                    }
                    return;
                  }
                  let detail = mergeErr?.message || 'multisig.jobs.merge_failed';
                  if (mergeErr?.code === JOB_INTEGRITY_ERROR) detail = t('multisig:detail.integrity.title');
                  else if (mergeErr?.code === JOB_ACCESS_ERROR) detail = t('multisig:confirm.result.job.accessMissing');
                  else if (detail === 'account_mismatch') detail = t('multisig:errors.accountMismatch');
                  // R-2: Job mit unklarem Sendeergebnis nimmt keine Signatur an (409), Hinweis statt Code.
                  else if (detail === 'submit_unclear') detail = t('multisig:detail.access.submitUnclear');
                  // Review SGH-6: Kontodaten bei Horizon gerade nicht verwertbar (502, auch unbekannte Sequence); Ausgang bleibt offen.
                  else if (detail === 'signers_unavailable') detail = t('multisig:errors.signersUnavailable');
                  // Eindeutige Ablehnung vor der Annahme: nichts gesendet. Ohne Unterbrechung bleibt die Key-Abfrage mit
                  // Fehler; nach einer Unterbrechung zeigt der offene Dialog wieder den bekannten Stand des Jobs.
                  // Review SGD-10: Meldungen gehoeren zu diesem Vorgang. Hat der Nutzer ihn verlassen (Zurueck, Schliessen) oder
                  // laeuft schon ein neuer, keine Seitenmeldung und kein Alert mehr.
                  const opCurrent = () => !op.dismissed && mergeOpRef.current === op;
                  if (mergeErr && classifyMergeError(mergeErr, [JOB_INTEGRITY_ERROR, JOB_ACCESS_ERROR]) === 'rejected') {
                    if (op.interrupted && !op.dismissed) {
                      setResultDialog((prev) => (prev?.mergeOpId === op.id ? { ...jobToSign } : prev));
                    }
                    if (opCurrent()) showErrorMessage(detail);
                    return;
                  }
                  // Ausgang offen (unlesbare oder unpassende Antwort, 409, Serverfehler, keine Antwort): nie "noch nicht
                  // gesendet", kein Jetzt signieren, Stand des Jobs nachladen (SGB-7, SGB-8).
                  if (!op.interrupted) closeSecretModal();
                  if (opCurrent()) showErrorMessage(mergeErr ? detail : t('multisig:confirm.result.job.outcomeOpen'));
                  await showJobOutcome(op, { submitUnclear: isSubmitUnclearError(mergeErr) });
                } catch (mergeErr) {
                  if (flow.cancelled) return;
                  showErrorMessage(mergeErr?.message || 'multisig.jobs.merge_failed');
                } finally {
                  jobFlow.dispose();
                  setIsProcessing(false);
                }
                return;
              }

              // Gemerkt wird erst nach Erfolg (rememberPendingKeys: gesendet oder Job angelegt). Vorgemerkt erst direkt
              // vor dem jeweiligen Schritt, damit ein abgebrochener Weg nichts liegen laesst.
              pendingRememberRef.current = null;
              const pendingRemember = { account: publicKey, collected, remember, network: netLabel, lockEpoch };
              const collectLocally = !!options.collectAllSignaturesLocally;
              if (!isCurrentEpoch(epoch)) return;
              if (!isMultisig) {
                const preflightResult = pendingLocalPreflight || await runPreflight();
                if (!isCurrentEpoch(epoch) || flow.cancelled) return;
                if (preflightResult?.err) {
                  setSecretError(preflightResult.err);
                  return;
                }
                setPendingLocalPreflight(preflightResult);
                pendingRememberRef.current = pendingRemember;
                openReviewDialog(collected.map((s) => s.keypair), preflightResult, epoch, lockEpoch);
                setSecretError('');
                closeSecretModal();
                return;
              }
              if (isMultisig && !collectLocally) {
                pendingRememberRef.current = pendingRemember;
                await handlePrepareMultisig(collected.map((s) => s.keypair), { flow, lockEpoch });
                // Gemerkt wurde nur bei angelegtem Job; danach nichts fuer einen spaeteren Ablauf liegen lassen.
                pendingRememberRef.current = null;
                if (flow.cancelled) return;
                setSecretError('');
                closeSecretModal();
                return;
              }
              // Collect-locally now takes the exact same path as the single-sig case: open
              // the review dialog instead of submitting immediately. handleReviewConfirm
              // already runs runPreSubmitChecks (trustline + memo-mismatch) on every send, so
              // this branch no longer needs its own separate call - a prior version of this
              // handler skipped the review step (and, transitively, ever saw those checks
              // applied) entirely for this branch, which was never intentional.
              // Reuses the already-computed `preflight` state (same guard handleExportXdr and
              // handlePrepareMultisig use) instead of re-running runPreflight, since it was
              // already kicked off when the confirm modal opened.
              if (preflight.loading || preflight.err) {
                setSecretError(preflight.err || t('errors:unknown', 'Unbekannter Fehler'));
                return;
              }
              pendingRememberRef.current = pendingRemember;
              openReviewDialog(collected.map((s) => s.keypair), preflight, epoch, lockEpoch);
              setSecretError('');
              closeSecretModal();
              return;
            } catch (e) {
              pendingRememberRef.current = null;
              if (flow.cancelled && !(e instanceof AmbiguousSubmitResultError)) return;
              if (e instanceof AmbiguousSubmitResultError) {
                // Eintrag ist gespeichert; der Kasten oben zeigt ihn.
                bumpSendGuard();
                closeSecretModal();
              } else {
                const detail = handlePaymentError(e);
                setSecretError(detail);
                if (detail) showErrorMessage(detail);
              }
            } finally {
              if (secretFlowRef.current === flow) secretFlowRef.current = null;
              setIsProcessing(false);
            }
          }}
        />
      )}
    </div>
  );
}
