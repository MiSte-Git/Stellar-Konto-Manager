import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { normalizeNetworkId, passphraseFor, readStoredNetworkId } from '../config/networks.js';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../utils/amountFormat.js';
import { INVALID_RESPONSE, getPendingMultisigJob, mergeSignedXdr, getMultisigJobChallenge, signMultisigJobChallenge, getMultisigJobAccessToken, declineMultisigJob } from '../utils/multisigApi.js';
import MultisigJobStatusBadge from '../components/MultisigJobStatusBadge.jsx';
import { Keypair, extractBaseAddress } from '@stellar/stellar-sdk';
import { SESSION_LOCKED_EVENT, getLockEpoch, getSessionSecret, rememberAfterSuccess } from '../utils/sessionSecrets.js';
import { submitReasonText } from '../utils/multisig/submitReason.js';
import { takeMultisigJobToken } from '../components/multisig/multisigNavigation.js';
import { startFlow, useActionFlow } from '../utils/flow/actionFlow.js';
import { KNOWN_JOB_STATUSES, hasLedgerClarification, isTxHash, jobEvidenceRank, parseAccessToken, parseJob, readCheckFlag } from '../utils/multisig/jobResponse.js';
import { clarifiesOpenOutcome, classifyMergeError, isSubmitUnclearError, readNewSigners, signerOutcome } from '../utils/multisig/mergeOutcome.js';
import { ADDRESS_COMPARE_CHARS, shortenAddress } from '../utils/stellar/walletSummary.js';
import { describeOperations, findOperationWarnings, formatAsset } from '../utils/multisig/describeOperations.js';
import OperationBlocks from '../components/multisig/OperationBlocks.jsx';
import TransactionFacts from '../components/multisig/TransactionFacts.jsx';
import { describeTransaction } from '../utils/multisig/describeTransaction.js';
import SecretKeyModal from '../components/SecretKeyModal.jsx';
import { getHorizonServerForNetwork } from '../utils/stellar/stellarUtils.js';
import { resolveFeePerOp } from '../utils/stellar/fees.js';
import { submitTransactionSafely, AmbiguousSubmitResultError } from '../utils/stellar/submitTransactionSafely.js';
import { getRequiredThreshold } from '../utils/getRequiredThreshold.js';
import { formatErrorForUi } from '../utils/formatErrorForUi.js';
import { accountSequenceOf, assertHorizonNetwork, buildJobRevocationTx, checkRevocationSequence, collectEffectiveSigners, getJobSequenceInfo, parseJobNetwork } from '../utils/multisig/jobRevocation.js';
import { decodeJobTransaction, jobTxXdr, verifyJobTransaction } from '../utils/multisig/verifyJobTransaction.js';
import { txHashHex } from '../utils/stellar/txHash.js';
import { evaluateLiquidityOperation, exactDepositPrices, hasLiquidityPoolOps, resolveLiquidityPoolInfo } from '../utils/multisig/liquidityPoolInfo.js';
import { jobSubmitResultCodes, liquidityErrorKeyFromResultCodes, lowReserveFailureIndex } from '../utils/stellar/liquidityErrors.js';
import { formatPoolAmount, formatPrice } from '../components/liquidity/formatPoolAmount.js';
import { keypairFromSecret } from '../utils/signers/keyMaterial.js';
import { attachSignatures, toCollectedSigner } from '../utils/signers/signTransaction.js';
import DialogShell, { DialogActions, DialogCloseButton } from '../components/ui/DialogShell.jsx';
import { btnClass } from '../components/ui/buttonStyles.js';
import { DECLINE_REASON_MAX, declineReasonState, formatDeclineTime, normalizeDeclineReason } from '../utils/multisig/declineReason.js';
import { normalizeCreatedBy } from '../utils/multisig/createdBy.js';

const FAILED_PREFIX = 'submitTransaction.failed:';

// Zeitlimit fuer Challenge, Token und Ablehnen: ein haengender Server soll die Ansicht
// nicht dauerhaft blockieren.
function withTimeout(promise, ms = 20000) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);
}

// Sperren den Widerruf. account_mismatch fehlt bewusst: Der Widerruf wirkt immer auf die Quelle
// laut XDR, also auf das Konto, gegen das die Transaktion wirklich laeuft.
const REVOKE_BLOCKING_ISSUES = {
  undecodable: 'multisig:detail.revoke.noTxData',
  network_unknown: 'multisig:detail.revoke.networkUnknown',
  missing_job_data: 'multisig:detail.revoke.missingJobData',
  hash_mismatch: 'multisig:detail.revoke.hashMismatch',
};

const INTEGRITY_ISSUE_TEXTS = {
  undecodable: 'multisig:detail.integrity.undecodable',
  network_unknown: 'multisig:detail.integrity.networkUnknown',
  missing_job_data: 'multisig:detail.integrity.missingJobData',
  hash_mismatch: 'multisig:detail.integrity.hashMismatch',
  account_mismatch: 'multisig:detail.integrity.accountMismatch',
  fee_bump: 'multisig:detail.integrity.feeBump',
};

// Review SFX-6: Netzwechsel waehrend eines Ablaufs. Die Ansicht hat Eingaben schon verworfen, keine Meldung.
function networkChangedError() {
  return Object.assign(new Error('network_changed'), { code: 'network_changed' });
}
function isNetworkChangedError(e) {
  return e?.code === 'network_changed';
}

// Review SGB-8, SGC-5: Fehler eines Merge, nach dem die Signatur beim Server angekommen sein kann. Gleiche Einordnung
// wie in Zahlung senden (classifyMergeError): nur eindeutige Ablehnungen vor der Annahme (400, 401, 403, 404, 422)
// zaehlen nicht, also auch 408 und 429 als offen.
function mergeOutcomeUnknown(e) {
  return classifyMergeError(e) === 'unknown';
}

const DEAD_STATUSES = ['expired', 'obsolete_seq'];
// Review SGD-1 (ADR 0014): abgelaufen oder Sequence verbraucht ohne belegte Klaerung. Die Klaerung macht das Backend
// beim naechsten Lesen (ledgerCheckPending, danach ledgerCheckedAt). Review SGE-2: derselbe Pruefer wie fuer die
// Anzeige (Serverform, nicht vor createdAt, keine ausstehende oder unvollstaendige Pruefung).
function needsLedgerClarification(job) {
  return DEAD_STATUSES.includes(String(job?.status || '')) && !hasLedgerClarification(job);
}

// Review SGE-1, SGE-3: Stand aus der Liste nur fuer genau diesen Job (id oder jobId gleich, nicht widerspruechlich).
function listEntryFor(listJob, jobId) {
  if (!listJob || typeof listJob !== 'object' || !jobId) return null;
  if (listJob.id != null && listJob.jobId != null && listJob.id !== listJob.jobId) return null;
  return (listJob.id ?? listJob.jobId) === jobId ? listJob : null;
}

// Review SGC-11, SGD-6, SGF-3: Von zwei Staenden desselben Jobs mit demselben Hash gilt der mit hoeherer Beweiskraft
// (jobEvidenceRank); bei gleichem Rang der neuere, ausser gesendet gegen fehlgeschlagen (wie in der Liste). Sonst next.
function preferStrongerJob(prev, next) {
  if (!prev || !next || (prev.id ?? prev.jobId) !== (next.id ?? next.jobId) || prev.txHash !== next.txHash) return next;
  if (jobEvidenceRank(next) < jobEvidenceRank(prev)) return prev;
  if (prev.status === 'submitted_success' && next.status === 'submitted_failed') return prev;
  return next;
}

// Review SGF-7: newSigners gehoert nur zur Merge-Antwort, nicht zum Stand des Jobs.
function jobStateOf(job) {
  const { newSigners: _newSigners, ...state } = job;
  return state;
}

function MultisigJobDetail({ jobId, accessToken, onBack, currentPublicKey, listJob = null, onBusyChange }) {
  const { t, i18n } = useTranslation(['multisig', 'common']);
  const numLocale = numberLocale(i18n);
  const [job, setJob] = useState(null);
  // Review SGF-3: zuletzt gerenderter Job und Listenstand fuer laufende Abrufe (die Closure haelt den Stand vom Start).
  const jobRef = useRef(null);
  jobRef.current = job;
  const listJobRef = useRef(listJob);
  listJobRef.current = listJob;
  // Review SGC-5: offener Ausgang eines Merge (Signieren oder Import) bis zur Klaerung durch einen geprueften Stand.
  // { signerKeys: string[] | null, submitUnclear: boolean, hash, evidence? }. Sperrt Signieren und Import, uebersteht
  // Nachladen. evidence (Review SGF-4): gepruefte Merge-Antwort, die im fremden Netz eintraf.
  const [outcome, setOutcome] = useState(null);
  const outcomeRef = useRef(null);
  const openOutcome = useCallback((next) => { outcomeRef.current = next; setOutcome(next); }, []);
  // Review SGC-11: nur der zuletzt gestartete Abruf zaehlt, und ein Stand mit hoeherer Beweiskraft desselben Jobs wird
  // nie durch einen schwaecheren ersetzt (etwa gesendet durch eine spaete offene Antwort).
  const fetchSeqRef = useRef(0);
  // Review SGE-4: Hash der Transaktion ab dem ersten Merge (Signieren oder Import) in diesem Kontext. Ein Abruf mit
  // anderem Hash ersetzt den Stand nicht und klaert nichts, auch ohne offenen Ausgang. { scope, hash } | null.
  const expectHashRef = useRef(null);
  // Review SGG-6: Hash des ersten angenommenen Abrufs in diesem Kontext (Job und Konto). Jeder weitere Abruf muss ihn
  // tragen, auch vor einem Merge; sonst ersetzt er nichts und raet nicht zur Neuanlage. { scope, hash } | null.
  const boundHashRef = useRef(null);
  // Review SGG-4: Der erste Abruf widersprach dem Listenstand. Gilt bis zu einem passenden Abruf in diesem Kontext;
  // solange zeigt das Detail den Listenstand ausdruecklich als solchen und raet nicht zur Neuanlage.
  const [listMismatch, setListMismatch] = useState(false);
  // Review SGH-8: abgewiesener Hashwechsel im Kontext; sperrt Signieren und Import bis zu einem passenden Abruf.
  const [hashConflict, setHashConflict] = useState(false);
  // Review SGE-8: Antwort eines Merge kam an, waehrend ein anderes Netz aktiv war. Bei Rueckkehr ins Netz des Jobs wird
  // der Stand nachgeladen. Wert: Scope des Ablaufs | null.
  const pendingReturnRef = useRef(null);
  // Review SGG-7: Scope, in dem ein Merge im fremden Netz das selbst geholte Token abwies (403). Die Anmeldung erscheint
  // erst bei Rueckkehr ins Netz des Jobs (Effekt unten); Token und Key sind schon verworfen.
  const pendingUnlockReturnRef = useRef(null);
  // Review SGD-6: Widersprechen sich bei gleichem Hash zwei Ledger-Ergebnisse, bleibt gesendet sichtbar (wie in der Liste).
  const applyJob = useCallback((next) => {
    setJob((prev) => preferStrongerJob(prev, next));
  }, []);
  const [loading, setLoading] = useState(false);
  // Steht die Ansicht noch? Ausgehaengt wird nach dem Senden nichts gemerkt (AGENTS.md Regel 10, Review AB-5).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  // Schreibender Vorgang laeuft (Signieren, Zusammenfuehren, Widerruf, Entsperren, Ablehnen): der umgebende Dialog
  // sperrt sein Schliessen (B2c, AGENTS.md Regel 10). Laden der Anzeige zaehlt nicht.
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState('');
  // Review SGE-5: Sendefehler eines eigenen Versuchs { hash, status, text }. Gilt nur, solange der angezeigte Stand
  // derselben Transaktion nicht staerker ist (Ledger-Ergebnis oder belegte Klaerung).
  const [attemptError, setAttemptError] = useState(null);
  const [info, setInfo] = useState('');
  const [importXdr, setImportXdr] = useState('');
  const [importing, setImporting] = useState(false);
  const [showSecretPrompt, setShowSecretPrompt] = useState(false);
  const [secretInput, setSecretInput] = useState('');
  // P2.3 Widerruf: revokePrep haelt die bestaetigten Eckdaten (Konto, Job-Sequence, Threshold)
  const [revokePrep, setRevokePrep] = useState(null);
  const [showRevokeSecretModal, setShowRevokeSecretModal] = useState(false);
  const [revokeError, setRevokeError] = useState('');
  const [revoking, setRevoking] = useState(false);
  const [revokedHash, setRevokedHash] = useState('');
  const revokeInFlightRef = useRef(false);
  // Review SGC-3: Abbrechen der Key-Abfrage des Widerrufs (auch nach der Zeitfreigabe) entwertet den laufenden Ablauf.
  const revokeCancelRevRef = useRef(0);

  // A job's access token may arrive as a prop (main.jsx) or from in-app navigation
  // (takeMultisigJobToken, memory only; shared ?token= links are not supported, #10). The job list no longer hands out tokens at all (anyone who knew the public accountId could otherwise
  // read every pending job's token straight from the list) - if neither is
  // present, resolveToken() fetches it on demand, verified server-side against
  // currentPublicKey being an active signer of the job's account. Cached in a
  // ref (not state) since it never affects what's rendered by itself.
  const fetchedTokenRef = useRef(null); // { key: 'jobId:konto', token }
  // Laufende Token-Abfrage je Job und Konto: Parallele Aufrufe (z. B. doppelter Effekt im
  // StrictMode) holen nur eine Challenge, sonst verbraucht die eine die andere
  // (challenge_missing_or_expired).
  const tokenPromiseRef = useRef(null); // { key, promise }
  // Erhoeht bei Job- oder Kontowechsel: Antworten aelterer Aufrufe werden verworfen.
  const scopeRef = useRef(0);
  const tokenKey = `${jobId}:${currentPublicKey || ''}`;
  // Review SGF-2: Sperr-Epoche und Konto beim Eintreffen des Prop-Tokens. Ein anderes Konto oder eine Sperre seitdem
  // entwertet es (der Navigationsweg aus Zum Job), bis ein neues Token ankommt.
  const propTokenCtxRef = useRef({ token: accessToken, epoch: getLockEpoch(), account: currentPublicKey });
  if (propTokenCtxRef.current.token !== accessToken) {
    propTokenCtxRef.current = { token: accessToken, epoch: getLockEpoch(), account: currentPublicKey };
  }
  // Aktueller tokenKey fuer den geteilten Token-Abruf (Review SFZ-3): im Render gesetzt, damit ein Kontowechsel ihn
  // schon vor den Effekten verwirft.
  const tokenKeyRef = useRef(tokenKey);
  tokenKeyRef.current = tokenKey;
  // Review SGA-9: Generation von Job und Konto. Steigt nur bei echtem Wechsel des tokenKey (im Render verglichen, ein
  // StrictMode-Doppelrender oder eine Effektwiederholung erhoeht sie nicht). So erkennt der Token-Abruf auch A -> B -> A.
  const tokenGenRef = useRef(0);
  const lastTokenKeyRef = useRef(tokenKey);
  if (lastTokenKeyRef.current !== tokenKey) {
    lastTokenKeyRef.current = tokenKey;
    tokenGenRef.current += 1;
  }
  // Ohne Token und ohne gemerktes Secret gibt der Signer hier seinen Secret Key ein (Job oeffnen).
  // Ohne "merken" bleibt der Keypair nur in diesem Ref, damit "Jetzt signieren" danach nicht
  // erneut fragt. Verworfen nach jedem Signierversuch, bei Sperre (Integritaet, eigenes Konto),
  // beim Sperren der Session, bei Job- oder Kontowechsel und beim Aushaengen.
  const [needsUnlock, setNeedsUnlock] = useState(false);
  // Toter Job laut Liste: Secret-Key-Abfrage erst auf ausdruecklichen Wunsch zeigen.
  const [showUnlockAnyway, setShowUnlockAnyway] = useState(false);
  const [unlockInput, setUnlockInput] = useState('');
  // Merken ist in allen Key-Eingaben standardmaessig an (SECURITY.md, Entscheidung 14.11.); gemerkt wird erst
  // nach Erfolg. Gilt fuer Oeffnen, Signieren und Ablehnen; der Widerruf nutzt den Haken im SecretKeyModal.
  const [unlockRemember, setUnlockRemember] = useState(true);
  const [signRemember, setSignRemember] = useState(true);
  const [declineRemember, setDeclineRemember] = useState(true);
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [hasUnlockedKey, setHasUnlockedKey] = useState(false);
  const unlockedKeypairRef = useRef(null);
  const pendingUnlockRememberRef = useRef(null);
  // Siehe unten bei networkGenRef; als Ref, damit Ablaeufe, die weiter oben stehen, ihn ohne Abhaengigkeit nutzen.
  const startFlowGuardRef = useRef(() => () => false);
  const startFlowGuard = (opts) => startFlowGuardRef.current(opts);
  const forgetUnlockedKey = useCallback(() => {
    unlockedKeypairRef.current = null;
    setHasUnlockedKey(false);
  }, []);
  // Review SGE-11, SGF-8: Der Server weist ein selbst geholtes Token ab (403). Gemeinsam fuer Laden, Import und
  // Signieren: Token und nur im Speicher gehaltenen Key verwerfen, Anmeldung zeigen; kein automatischer Neuversuch.
  const rejectFetchedToken = useCallback(() => {
    fetchedTokenRef.current = null;
    forgetUnlockedKey();
    setUnlockError(t('multisig:detail.access.tokenRejected', 'Der Zugriff wurde abgelehnt. Bitte den Secret Key erneut eingeben.'));
    setNeedsUnlock(true);
  }, [forgetUnlockedKey, t]);
  // Review SGG-7: dieselbe Ablehnung, aber die Antwort kam in einem anderen Netz an. Verworfen wird nur genau das
  // verwendete Token (ein inzwischen neu geholtes bleibt), die Anmeldung folgt bei Rueckkehr ins Jobnetz. Kein Neuversuch.
  const rejectFetchedTokenOffNetwork = useCallback((usedToken) => {
    if (!usedToken || fetchedTokenRef.current?.token !== usedToken) return false;
    fetchedTokenRef.current = null;
    forgetUnlockedKey();
    pendingUnlockReturnRef.current = scopeRef.current;
    return true;
  }, [forgetUnlockedKey]);
  useEffect(() => {
    scopeRef.current += 1;
    unlockedKeypairRef.current = null;
    setHasUnlockedKey(false);
    fetchedTokenRef.current = null;
    setJob(null);
    setNeedsUnlock(false);
    setUnlockInput('');
    setUnlockError('');
    setUnlocking(false);
    // Review SGC-11: Optionen gelten fuer Job und Konto, ein offener Ausgang gehoert zum alten Kontext.
    setUnlockRemember(true);
    setDeclineRemember(true);
    setShowUnlockAnyway(false);
    outcomeRef.current = null;
    setOutcome(null);
    // Review SGE-4, SGE-7, SGE-8: Meldungen, erwarteter Hash und Nachladen bei Netzrueckkehr gehoeren zum alten Kontext.
    expectHashRef.current = null;
    boundHashRef.current = null;
    setListMismatch(false);
    setHashConflict(false);
    pendingReturnRef.current = null;
    pendingUnlockReturnRef.current = null;
    setError('');
    setInfo('');
    setAttemptError(null);
    return () => { unlockedKeypairRef.current = null; };
  }, [jobId, currentPublicKey]);
  useEffect(() => {
    // Review SFY-6: Sperren verwirft auch ausstehendes Merken und das mit einem Key geholte Token. Laufende Ablaeufe
    // pruefen die Sperr-Epoche selbst (startFlowGuard) und schalten danach nichts mehr frei.
    const onLocked = () => {
      forgetUnlockedKey();
      pendingUnlockRememberRef.current = null;
      fetchedTokenRef.current = null;
    };
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, [forgetUnlockedKey]);

  // Fehler beim Zugriff auf den Job (Challenge, Token, Abruf) als lesbarer Text.
  const accessErrorText = useCallback((e) => {
    const code = String(e?.message || '');
    // Horizon war nicht erreichbar: sagt nichts darueber, ob das Konto Signer ist (R2).
    if (e?.status === 503 || code === 'horizon_unavailable') return t('multisig:detail.access.horizonUnavailable', 'Das Stellar-Netz (Horizon) ist gerade nicht erreichbar. Ob dieses Konto Signer ist, lässt sich im Moment nicht prüfen. Bitte später erneut versuchen.');
    if (e?.status === 403 || code === 'forbidden') return t('multisig:detail.notASigner', 'Dieses Konto ist kein aktiver Signer dieses Auftrags.');
    if (e?.status === 429 || code === 'too_many_requests') {
      return e?.retryAfter > 0
        ? t('multisig:detail.access.tooManyRequestsWait', { seconds: e.retryAfter, defaultValue: 'Der Server meldet zu viele Anfragen. Bitte in {{seconds}} Sekunden erneut versuchen.' })
        : t('multisig:detail.access.tooManyRequests', 'Der Server meldet zu viele Anfragen. Bitte etwas warten und erneut versuchen.');
    }
    if (e?.status === 404 || code === 'not_found') return t('multisig:detail.access.notFound', 'Diesen Job gibt es nicht mehr. Abgeschlossene Jobs werden nach 30 Tagen gelöscht.');
    if (code === 'challenge_missing_or_expired') return t('multisig:detail.access.challengeExpired', 'Die Anmeldung am Job ist abgelaufen oder wurde schon verwendet. Bitte erneut versuchen.');
    if (code === 'invalid_signature') return t('multisig:detail.access.invalidSignature', 'Die Signatur der Anmeldung wurde abgelehnt. Bitte erneut versuchen.');
    if (code === 'already_signed') return t('multisig:detail.decline.alreadySigned', 'Du hast bereits signiert und kannst nicht mehr ablehnen.');
    if (code === 'invalid_reason') return t('multisig:detail.decline.invalidReason');
    if (code === 'submit_unclear') return t('multisig:detail.access.submitUnclear');
    // Review SGB-2: Job ohne gueltiges Token auf dem Server (409 token_unavailable).
    if (code === 'token_unavailable') return t('multisig:detail.access.tokenUnavailable');
    if (['rejected', 'submitted_success', 'submitted_failed', 'expired', 'obsolete_seq'].includes(code)) {
      return t('multisig:detail.access.finalState', { status: t(`multisig:list.status.${code}`, code), defaultValue: 'Der Job ist bereits abgeschlossen ({{status}}).' });
    }
    // F-6: Challenge des Servers nicht genau 32 Byte strikte base64, es wurde nichts signiert.
    if (code === 'multisig.jobs.invalid_challenge') return t('multisig:detail.access.invalidChallenge');
    if (code === 'timeout') return t('multisig:detail.access.timeout', 'Der Server antwortet nicht. Bitte später erneut versuchen.');
    return t('multisig:detail.access.failed', { code: code || '-', defaultValue: 'Der Job konnte nicht geladen werden ({{code}}). Bitte Verbindung prüfen und erneut versuchen.' });
  }, [t]);

  // Challenge holen, lokal signieren, gegen das Token tauschen. Mit Zeitlimit, damit ein
  // haengender Server die Ansicht nicht dauerhaft blockiert.
  // Challenge holen und lokal signieren: Besitznachweis fuer Token und Ablehnen. Die Nonce geht
  // mit der Signatur zurueck, das Backend verbraucht nur genau diese.
  // isStale: Netzwechsel (auch hin und zurueck) seit dem Start des Ablaufs. Dann wird die Challenge nicht lokal
  // signiert und kein Folgerequest gesendet (Review SFX-6). Der Fehler hat den Code network_changed; die Aufrufer
  // zeigen ihn nicht an, die Ansicht hat Eingaben und Bestaetigungen beim Wechsel schon verworfen.
  const signFreshChallenge = useCallback(async (secret, purpose, isStale = () => false) => {
    const { challenge } = await withTimeout(getMultisigJobChallenge(jobId, currentPublicKey));
    if (isStale()) throw networkChangedError();
    return { challenge, signature: signMultisigJobChallenge(secret, challenge, purpose) };
  }, [jobId, currentPublicKey]);
  const requestToken = useCallback(async (secret, isStale = () => false) => {
    const { challenge, signature } = await signFreshChallenge(secret, 'token', isStale);
    return withTimeout(getMultisigJobAccessToken(jobId, currentPublicKey, signature, challenge));
  }, [jobId, currentPublicKey, signFreshChallenge]);

  // Token aus Prop, URL/Speicher, schon geholt oder per Challenge mit gemerktem Secret.
  const resolveToken = useCallback(async () => {
    // Review SGB-2: Ein Token zaehlt aus jeder Quelle (Prop, Navigation, Cache) nur, wenn es gueltig geformt ist.
    const known = parseAccessToken(takeMultisigJobToken(jobId));
    // Review SGF-2: das Prop-Token nur in Sperr-Epoche und Konto, in denen es ankam (main.jsx leert es ausserdem).
    const propCtx = propTokenCtxRef.current;
    const fromProp = propCtx.epoch === getLockEpoch() && propCtx.account === currentPublicKey ? parseAccessToken(accessToken) : null;
    if (fromProp) return fromProp;
    if (known) return known;
    if (fetchedTokenRef.current?.key === tokenKey && parseAccessToken(fetchedTokenRef.current.token)) return fetchedTokenRef.current.token;
    if (!currentPublicKey) {
      throw Object.assign(new Error('multisig:detail.noAccessToken'), { code: 'no_public_key' });
    }
    // Review SGA-9: der geteilte Abruf gilt nur fuer dieselbe Generation von Job und Konto.
    const flightKey = `${tokenKey}#${tokenGenRef.current}`;
    if (tokenPromiseRef.current?.key === flightKey) return tokenPromiseRef.current.promise;
    const promise = (async () => {
      // Review SFX-6, SFY-3, SFY-6: Wechsel (auch noch ohne Ereignis) oder Sperre waehrend Key-Lesen, Challenge oder
      // Token-Abruf: nichts signieren, nichts cachen. Statt des Scopes gilt der tokenKey (Job und Konto), denn der
      // Promise wird geteilt und ein zweiter Mount unter StrictMode erhoeht den Scope bei gleichem Job und Konto.
      // Wechsel von Job oder Konto und Aushaengen brechen ab (Review SFZ-3).
      const stale = startFlowGuard({ withScope: false });
      const secret = await getSessionSecret(currentPublicKey, currentPublicKey);
      if (stale()) throw networkChangedError();
      if (!secret) {
        throw Object.assign(new Error('multisig:detail.noLocalSecretForToken'), { code: 'no_local_secret' });
      }
      const token = await requestToken(secret, stale);
      if (stale()) throw networkChangedError();
      fetchedTokenRef.current = { key: tokenKey, token };
      return token;
    })();
    tokenPromiseRef.current = { key: flightKey, promise };
    try {
      return await promise;
    } finally {
      if (tokenPromiseRef.current?.promise === promise) tokenPromiseRef.current = null;
    }
  }, [accessToken, jobId, currentPublicKey, tokenKey, requestToken]);

  // forScope: Aufrufer aus einem Ablauf geben ihren Scope mit; hat er sich geaendert, wird nichts geladen (SGC-11).
  const fetchJob = useCallback(async (forScope) => {
    if (!jobId) return;
    const scope = scopeRef.current;
    if (forScope !== undefined && forScope !== scope) return;
    const seq = ++fetchSeqRef.current;
    // Review SFZ-3: auch nach dem Aushaengen nichts mehr abrufen oder anzeigen. Review SGC-11: nur der letzte Abruf.
    const stale = () => scope !== scopeRef.current || !mountedRef.current || seq !== fetchSeqRef.current;
    setLoading(true);
    setError('');
    let token = null;
    try {
      token = await resolveToken();
      if (stale()) return;
      const data = await getPendingMultisigJob(jobId, token);
      if (stale()) return;
      // Review SGC-6: nur ein geprueftes Objekt mit dieser ID, bekanntem Status und gueltigen Feldtypen gilt als Job.
      // Sonst bleibt der letzte gepruefte Stand samt offenem Ausgang. Ein anderes XDR prueft die Integritaetsanzeige.
      const parsed = parseJob(data, { expectedId: jobId });
      if (!parsed.ok) {
        setError(t('multisig:detail.invalidResponse'));
        return;
      }
      const open = outcomeRef.current;
      // Review SGD-6: Bei offenem Ausgang gehoert der Stand nur mit dem lokalen Hash zu diesem Ausgang; ein anderer Hash
      // ersetzt den bisherigen Stand nicht und klaert nichts. Review SGE-4: ebenso nach jedem Merge in diesem Kontext,
      // auch ohne offenen Ausgang (Klaerung nach tx_bad_seq, manuelles Nachladen, erneute Anmeldung).
      const expected = open?.hash || (expectHashRef.current?.scope === scope ? expectHashRef.current.hash : null)
        || (boundHashRef.current?.scope === scope ? boundHashRef.current.hash : null);
      if (expected && parsed.job.txHash !== expected) {
        setError(t('multisig:detail.invalidResponse'));
        setHashConflict(true);
        return;
      }
      // Review SGF-3: Der erste angenommene Stand muss zum Listenstand dieses Jobs passen (gleicher Hash, nicht
      // schwaecher). Sonst Warnung, der Listenstand bleibt nur Anzeige (nie signierbar), Neu laden bleibt.
      if (!jobRef.current) {
        const entry = listEntryFor(listJobRef.current, jobId);
        if (entry && isTxHash(entry.txHash)
          && (parsed.job.txHash !== entry.txHash || preferStrongerJob(entry, parsed.job) !== parsed.job)) {
          // Review SGG-4: festgehalten bis zu einem passenden Abruf (eigener Hinweis, nicht der fluechtige Fehler).
          setListMismatch(true);
          return;
        }
      }
      // Review SGG-6: erster angenommener Hash bindet alle weiteren Abrufe dieses Kontexts.
      if (!boundHashRef.current || boundHashRef.current.scope !== scope) boundHashRef.current = { scope, hash: parsed.job.txHash };
      setListMismatch(false);
      setHashConflict(false);
      // Review SGF-4: Eine im fremden Netz eingetroffene, gepruefte Merge-Antwort behaelt ihre Beweiskraft: angezeigt und
      // geklaert wird der staerkere Stand aus ihr und dem Abruf (ein veralteter offener Stand verdraengt keinen Erfolg).
      let shown = parsed.job;
      if (open?.evidence && open.evidence.txHash === parsed.job.txHash) {
        applyJob(open.evidence);
        shown = preferStrongerJob(open.evidence, parsed.job);
      }
      applyJob(parsed.job);
      if (open && clarifiesOpenOutcome(shown, open.signerKeys, { submitUnclear: open.submitUnclear })) {
        outcomeRef.current = null;
        setOutcome(null);
      }
      setInfo('');
      setNeedsUnlock(false);
    } catch (e) {
      if (stale()) return;
      if (isNetworkChangedError(e)) return;
      const fetchedTokenFailed = !!token && fetchedTokenRef.current?.token === token;
      if (e?.code === 'no_public_key') {
        setError(t('multisig:detail.noAccessToken', 'Kein Zugriffstoken verfügbar. Bitte zuerst das Konto laden, das Signer dieses Auftrags ist.'));
      } else if (e?.code === 'no_local_secret') {
        // Kein Fehler, sondern der normale Weg fuer einen weiteren Signer: Secret abfragen.
        setNeedsUnlock(true);
      } else if (fetchedTokenFailed && e?.status === 403) {
        // Geholtes Token abgelehnt: verwerfen und erneut anmelden lassen, statt bei jedem
        // Neuladen am selben Token zu scheitern.
        rejectFetchedToken();
      } else {
        setError(accessErrorText(e));
      }
    } finally {
      if (!stale()) setLoading(false);
    }
  }, [jobId, resolveToken, t, accessErrorText, rejectFetchedToken, applyJob]);

  useEffect(() => {
    void fetchJob();
  }, [fetchJob]);

  // Job mit eingegebenem Secret oeffnen: Challenge lokal signieren, Token holen, Job laden.
  // Der Key muss zum geladenen Konto gehoeren; ob es Signer des Jobs ist, prueft der Server.
  const unlockWithSecret = useCallback(async () => {
    if (unlocking) return;
    setUnlockError('');
    let kp;
    try {
      kp = keypairFromSecret(unlockInput.trim());
    } catch {
      setUnlockError(t('multisig:detail.unlock.invalid', 'Ungültiger Secret Key.'));
      return;
    }
    if (kp.publicKey() !== currentPublicKey) {
      setUnlockError(t('multisig:detail.unlock.wrongKey', { account: currentPublicKey, defaultValue: 'Dieser Secret Key gehört nicht zum geladenen Konto {{account}}.' }));
      return;
    }
    const scope = scopeRef.current;
    const key = tokenKey;
    const lockEpoch = getLockEpoch();
    const stale = startFlowGuard();
    setUnlocking(true);
    try {
      const token = await requestToken(kp.secret(), stale);
      if (scope !== scopeRef.current) return;
      // Netzwechsel waehrend des Token-Abrufs, auch mit Rueckkehr oder noch ohne Ereignis, oder Sperre: Key nicht
      // freischalten, Token nicht uebernehmen (Review SFR-3, SFY-3, SFY-6).
      if (stale()) return;
      fetchedTokenRef.current = { key, token };
      // Der Key bleibt zuerst nur im Speicher dieser Ansicht. Gemerkt wird erst, wenn der Job geladen ist, und nur
      // im Netz des Jobs (Review M-4: ein Testnet-Job, auf Mainnet geoeffnet, darf keinen Mainnet-Eintrag erzeugen).
      unlockedKeypairRef.current = kp;
      setHasUnlockedKey(true);
      pendingUnlockRememberRef.current = unlockRemember ? { kp, scope, lockEpoch, isStale: stale } : null;
      setUnlockInput('');
      setNeedsUnlock(false);
      await fetchJob();
    } catch (e) {
      if (scope === scopeRef.current && !isNetworkChangedError(e)) setUnlockError(accessErrorText(e));
    } finally {
      if (scope === scopeRef.current) setUnlocking(false);
    }
  }, [unlocking, unlockInput, unlockRemember, currentPublicKey, tokenKey, requestToken, fetchJob, accessErrorText, t]);

  // Merken nach dem Oeffnen (Haken beim Oeffnen), sobald der Job mit seinem Netz geladen ist. Unbekanntes Netz,
  // Sperre seit dem Oeffnen oder anderer Job: nichts gemerkt, der Key bleibt nur in dieser Ansicht.
  useEffect(() => {
    const pending = pendingUnlockRememberRef.current;
    if (!pending || !job) return;
    pendingUnlockRememberRef.current = null;
    if (pending.scope !== scopeRef.current) return;
    // Review SFY-2: Wechsel oder Sperre seit dem Oeffnen, auch waehrend des Verschluesselns: nichts merken.
    if (pending.isStale?.()) return;
    let cancelled = false;
    // Review SFZ-2: Aushaengen oder neuer Effektlauf waehrend des Verschluesselns zaehlt wie ein Wechsel.
    const isStale = () => cancelled || !!pending.isStale?.();
    (async () => {
      const res = await rememberAfterSuccess(currentPublicKey, [{ keypair: pending.kp }], true, parseJobNetwork(job.network), pending.lockEpoch, { isStale });
      if (cancelled || pending.scope !== scopeRef.current) return;
      if (res === true) {
        if (unlockedKeypairRef.current === pending.kp) forgetUnlockedKey();
      } else if (res === 'insecure') {
        setInfo(t('secretKey:remember.insecureContextError'));
      } else {
        setInfo(t('multisig:detail.unlock.rememberFailed', 'Der Key konnte nicht in der Session gemerkt werden. Er bleibt nur in dieser Ansicht.'));
      }
    })();
    return () => { cancelled = true; };
  }, [job, currentPublicKey, forgetUnlockedKey, t]);

  const collectedSet = useMemo(() => new Set((job?.collectedSigners || []).map((s) => s.publicKey)), [job]);
  const shortPk = useCallback((pk) => {
    const val = pk || '';
    if (val.length <= 16) return val || t('multisig:list.signer.unknown', 'Signer');
    return `${val.slice(0, 8)}…${val.slice(-8)}`;
  }, [t]);

  const canCurrentSign = useMemo(() => {
    if (!currentPublicKey) return false;
    return !!(job?.signers || []).find((s) => (s.publicKey || '') === currentPublicKey && Number(s.weight || 0) > 0);
  }, [job, currentPublicKey]);
  const signingComplete = useMemo(() => {
    const req = Number(job?.requiredWeight || 0);
    const have = Number(job?.collectedWeight || 0);
    return req > 0 && have >= req;
  }, [job]);
  const submitError = submitReasonText(job?.submittedResult);
  const submitResultCodes = jobSubmitResultCodes(job?.submittedResult);
  const isFinalState = useMemo(() => {
    const s = String(job?.status || '').toLowerCase();
    return ['submitted_success', 'submitted_failed', 'expired', 'obsolete_seq', 'rejected'].includes(s);
  }, [job]);
  // F-2: Beim Senden kam keine eindeutige Antwort. Nicht final (das Backend klaert beim Lesen), aber
  // wie ein Endzustand gesperrt: kein Signieren, kein Import, kein Ablehnen. Der Widerruf bleibt.
  const isSubmitUnclear = String(job?.status || '').toLowerCase() === 'submit_unclear';
  // ADR 0014: Das Backend hat die Transaktion im Ledger gefunden, gesendet wurde sie nicht ueber diesen Job (ES-10:
  // ausserhalb von SKM oder ueber einen anderen Job mit derselben Transaktion). Sagt nichts darueber, wer gesendet hat.
  const submittedExternally = job?.submittedExternally === true
    && ['submitted_success', 'submitted_failed'].includes(String(job?.status || '').toLowerCase());
  const signingClosed = isFinalState || isSubmitUnclear;
  const declinedSet = useMemo(() => new Set((job?.declinedSigners || []).map((d) => d?.publicKey).filter(Boolean)), [job]);
  const declinedByMe = !!currentPublicKey && declinedSet.has(currentPublicKey);
  // J2: Ablehnungen mit Grund fuer alle Rollen. reason: undefined = Altdaten ohne Grund, null = Grund besteht die
  // Pruefung nicht (das Backend verwirft solche; Abwehr in der Tiefe), sonst der gepruefte Text. Nur Text, keine Links.
  const declineEntries = useMemo(() => (job?.declinedSigners || [])
    .filter((d) => d && typeof d.publicKey === 'string' && d.publicKey)
    .map((d) => {
      const has = Object.prototype.hasOwnProperty.call(d, 'reason') && d.reason !== null && d.reason !== '';
      const checked = has ? normalizeDeclineReason(d.reason) : undefined;
      return { publicKey: d.publicKey, at: d.at, reason: has ? (checked === d.reason ? checked : null) : undefined };
    }), [job]);
  // Ablehnen ist immer gefahrlos (es signiert nichts) und deshalb auch bei Warnungen und
  // Sperren moeglich, nur nicht nach der eigenen Signatur oder im Endzustand.
  const canDecline = canCurrentSign && !signingClosed && !collectedSet.has(currentPublicKey) && !declinedByMe;

  // G5 stage 2: decoded client-side purely for display, so a signer can see
  // what they're actually being asked to sign (operations, validity window)
  // before doing so - the job list previously showed only hash/account/
  // network. Decoding failures (malformed/missing XDR) degrade to an empty
  // operations list and an unbounded validity display rather than breaking
  // the page.
  const decodedTx = useMemo(() => (job ? decodeJobTransaction(job) : null), [job]);

  const jobCheck = useMemo(() => verifyJobTransaction(job, decodedTx), [job, decodedTx]);
  // Buendel 2, Punkt 4: createdBy ist ungepruefter Fremdtext; gezeigt wird nur ein Wert, der dieselbe Pruefung besteht wie im Backend.
  const createdByChecked = useMemo(() => normalizeCreatedBy(job?.createdBy), [job]);
  const txSourceAccountId = jobCheck.sourceAccountId;
  const decodedOps = useMemo(() => (decodedTx ? (decodedTx.innerTransaction || decodedTx).operations : []), [decodedTx]);
  const hasPoolOps = useMemo(() => hasLiquidityPoolOps(decodedOps), [decodedOps]);
  // Pool-Assets und aktueller Pool-Stand fuer LP-Operationen (nur Anzeige):
  // undefined = noch nicht geladen, {} = nichts bekannt.
  const [poolInfo, setPoolInfo] = useState(undefined);
  const operationBlocks = useMemo(
    () => (decodedTx ? describeOperations(decodedOps, t, txSourceAccountId, { poolInfo, locale: numLocale }) : []),
    [decodedTx, decodedOps, t, txSourceAccountId, poolInfo, numLocale]
  );
  const operationWarnings = useMemo(
    () => (decodedTx ? findOperationWarnings((decodedTx.innerTransaction || decodedTx).operations, txSourceAccountId) : { unknownTypes: [], pathPaymentToOther: false, foreignOpSources: [], accountMerge: false }),
    [decodedTx, txSourceAccountId]
  );
  // ADR 0013: fremde op.source-Konten. Massgeblich ist das XDR (Signer sehen, was sie signieren);
  // die Liste des Backends nur, solange das XDR nicht dekodiert ist (FS-2). Ist das Gewicht des
  // Job-Kontos erreicht, sendet das Backend einen solchen Job nicht automatisch.
  const foreignSources = decodedTx
    ? operationWarnings.foreignOpSources
    : (Array.isArray(job?.foreignOpSources) ? job.foreignOpSources : []);
  const foreignWaiting = job?.status === 'ready_to_submit' && foreignSources.length > 0;
  // Memo, Fee, Zeitfenster und weitere Preconditions (H1), nur Anzeige plus Bestaetigungspflicht
  // fuer Preconditions, die SKM selbst nie setzt.
  const txDetails = useMemo(
    () => (decodedTx ? describeTransaction(decodedTx, t, { locale: numLocale }) : null),
    [decodedTx, t, numLocale]
  );
  const unusualPreconditions = txDetails?.unusualPreconditions || [];
  // Unbekannte Operationen und fremde Quellkonten: Signieren erst nach ausdruecklicher
  // Bestaetigung. Bewusst zwei getrennte Bestaetigungen: Sie gelten verschiedenen Risiken
  // (nicht lesbare Wirkung gegen Autorisierung fuer ein anderes Konto), keine deckt die andere ab.
  // Eine Bestaetigung gilt nur fuer den Job und den aus dem XDR berechneten Hash, fuer die sie
  // gegeben wurde: Job-ID, weil zwei Jobs dasselbe XDR haben koennen. Signaturen aendern den Hash
  // nicht, Neuladen und Merge lassen sie also stehen. Ohne Hash ist nichts bestaetigt.
  const confirmationKey = useMemo(() => {
    if (!decodedTx) return null;
    try {
      return `${jobId}:${txHashHex(decodedTx)}`;
    } catch {
      return null;
    }
  }, [decodedTx, jobId]);
  const [confirmedFor, setConfirmedFor] = useState({});
  // Review SGA-6: Jede zurueckgenommene Bestaetigung erhoeht den Zaehler. Ein laufender Signierablauf haelt ihn beim
  // Klick fest und bricht vor Signatur und Merge ab, auch wenn der Haken inzwischen wieder gesetzt ist.
  const confirmRevRef = useRef(0);
  // Review SGA-10, SGB-3, SGB-6: Signieren und Import als ein Ablauf zur Zeit (useActionFlow statt eigener Sperre).
  // Waehrenddessen sind Key-Feld, Merken, Bestaetigungen und Import-Feld gesperrt.
  const signFlow = useActionFlow();
  const cancelSignFlow = signFlow.cancel;
  const setConfirmed = (kind, checked) => {
    if (!checked) confirmRevRef.current += 1;
    setConfirmedFor((prev) => ({ ...prev, [kind]: checked ? confirmationKey : null }));
  };
  const unknownOpsConfirmed = !!confirmationKey && confirmedFor.unknownOps === confirmationKey;
  const foreignSourcesConfirmed = !!confirmationKey && confirmedFor.foreignSources === confirmationKey;
  const preconditionsConfirmed = !!confirmationKey && confirmedFor.preconditions === confirmationKey;
  const accountMergeConfirmed = !!confirmationKey && confirmedFor.accountMerge === confirmationKey;
  // Passt die Transaktion nicht zum Job, gibt es bewusst keine Bestaetigung: Das ist kein
  // abwaegbares Risiko, sondern die Aussage des Servers ist falsch.
  const integrityBlocked = !!job && !isFinalState && !jobCheck.ok;
  const revokeAccountMismatch = jobCheck.issues.find((i) => i.code === 'account_mismatch');
  const visibleIssues = isFinalState ? jobCheck.issues.filter((i) => i.code !== 'undecodable') : jobCheck.issues;
  // F2: Fuehrt eine Operation das aktuelle Konto aus, wuerde die Signatur genau diese Operation
  // fuer das eigene Konto autorisieren (K1 ueber op.source). SKM baut solche Jobs nie, darum
  // hart gesperrt, ohne Bestaetigung.
  const ownAccountAsOpSource = useMemo(() => {
    if (!currentPublicKey) return '';
    let base = currentPublicKey;
    try { base = extractBaseAddress(currentPublicKey); } catch { /* bleibt wie angegeben */ }
    return operationWarnings.foreignOpSources.includes(base) ? base : '';
  }, [currentPublicKey, operationWarnings]);
  const ownAccountBlocked = !!job && !isFinalState && !!ownAccountAsOpSource;
  // FS-1: Den Exporthinweis nur zeigen, wenn weder ADR 0005 (eigenes Konto als op.source) noch die
  // Integritaetspruefung sperrt. Sonst wuerde SKM selbst dazu auffordern, die gesperrte Operation
  // anderswo zu signieren.
  // Review SGE-20: Bei offenem Ausgang keine Aufforderung zum externen Senden; erst ein geklaerter Stand zaehlt.
  // Review SGF-9: ebenso bei ausstehender oder unvollstaendiger Pruefung; ob die Transaktion schon ausgefuehrt wurde, ist
  // dann offen. Fakten zu fremden Quellen und das XDR bleiben sichtbar.
  const notAutoSubmitted = foreignWaiting && !ownAccountBlocked && !integrityBlocked && !outcome
    && job?.ledgerCheckPending !== true && job?.liveCheckIncomplete !== true;
  // Kein automatisches Senden ist bei fremder Quelle der Normalfall fuer offene Jobs (nicht bei
  // submit_unclear: der wurde vor ADR 0013 schon gesendet).
  const foreignNoAutoSubmit = foreignSources.length > 0 && !isFinalState && job?.status !== 'submit_unclear';
  const [activeNetwork, setActiveNetwork] = useState(readStoredNetworkId);
  const activeNetworkRef = useRef(activeNetwork);
  // Zaehler fuer Netzwechsel (Review SFR-2, SFR-3): steigt bei jedem Wechsel, auch bei Hin und zurueck. Signieren,
  // Oeffnen, Ablehnen und XDR-Import halten ihn beim Start fest und brechen nach jedem await ab, wenn er gestiegen
  // ist. Ein Vergleich nur der aktuellen Netz-ID uebersieht einen Wechsel mit Rueckkehr.
  const networkGenRef = useRef(0);
  const [networkGen, setNetworkGen] = useState(0);
  // Review SFY-1/2/3/6: ein Waechter je Ablauf. Haelt beim Start Generation (zugestellte Wechsel), das gespeicherte
  // Netz (Wechsel in einem anderen Tab, bevor das Ereignis ankommt), die Sperr-Epoche und den Scope (Job, Konto)
  // fest. Wahr heisst: seither veraendert, nichts mehr signieren, senden, cachen, freischalten oder merken.
  // Review SFZ-2, SFZ-3: auch das Aushaengen der Ansicht; withScope false bindet statt an den Scope an den tokenKey.
  // Review SGB (Baustein 1): auf dem gemeinsamen Ablauf-Objekt. Es haelt zusaetzlich die gemeinsame Netzepoche fest.
  startFlowGuardRef.current = ({ withScope = true, extra = {} } = {}) => startFlow({
    sources: {
      mounted: () => mountedRef.current,
      localNetworkGen: () => networkGenRef.current,
      ...(withScope
        ? { scope: () => scopeRef.current }
        : { tokenKey: () => tokenKeyRef.current, tokenGen: () => tokenGenRef.current }),
      ...extra,
    },
  }).isStale;
  useEffect(() => {
    // Nur ein echter Netzwechsel verwirft Key, Eingaben und Bestaetigungen (SKM-01). storage-Ereignisse anderer
    // Schluessel (Kurs-Cache, Sende-Lock, andere Tabs) und Ereignisse ohne Wechsel lassen sie stehen (Review SF-2).
    // Ein Wechsel ist: neue gespeicherte Netz-ID, ein storage-Ereignis fuer SKM_NETWORK mit altem und neuem Wert
    // verschieden (auch wenn der Endstand gleich ist, Review SFR-2), localStorage geleert (key null), oder eine
    // Meldung fuer ein anderes Netz als das gespeicherte (Review SFR-7, fail-closed).
    const update = (e) => {
      let changed = false;
      if (e?.type === 'storage') {
        if (e.key != null && e.key !== 'SKM_NETWORK') return;
        if (e.key == null || (e.oldValue ?? null) !== (e.newValue ?? null)) changed = true;
      } else if (typeof e?.detail === 'string' && e.detail && normalizeNetworkId(e.detail) !== readStoredNetworkId()) {
        changed = true;
      }
      const next = readStoredNetworkId();
      if (next !== activeNetworkRef.current) changed = true;
      if (!changed) return;
      networkGenRef.current += 1;
      setNetworkGen(networkGenRef.current);
      activeNetworkRef.current = next;
      setActiveNetwork(next);
      forgetUnlockedKey();
      pendingUnlockRememberRef.current = null;
      setSecretInput('');
      setShowSecretPrompt(false);
      setUnlockInput('');
      setImportXdr('');
      confirmRevRef.current += 1;
      setConfirmedFor({});
      // Review SGA-8: auch ein vorbereiteter Widerruf samt Key-Abfrage gehoert zum alten Stand.
      setRevokePrep(null);
      setShowRevokeSecretModal(false);
    };
    window.addEventListener('stm-network-changed', update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener('stm-network-changed', update);
      window.removeEventListener('storage', update);
    };
  }, [forgetUnlockedKey]);
  const jobNetworkMismatch = !!jobCheck.network && normalizeNetworkId(jobCheck.network) !== activeNetwork;
  const signingBlocked = integrityBlocked
    || ownAccountBlocked
    || (operationWarnings.unknownTypes.length > 0 && !unknownOpsConfirmed)
    || (operationWarnings.foreignOpSources.length > 0 && !foreignSourcesConfirmed)
    || (unusualPreconditions.length > 0 && !preconditionsConfirmed)
    || (operationWarnings.accountMerge && !accountMergeConfirmed)
    // Review SGC-5: offener Ausgang eines Merge, bis ein gepruefter Stand ihn klaert.
    || !!outcome
    // Review SGD-7: ausstehende Ledger-Pruefung oder unvollstaendige Live-Pruefung (wie im Zahlungsdialog).
    || job?.ledgerCheckPending === true || job?.liveCheckIncomplete === true
    // Review SGH-8: der Server meldet fuer diesen Job einen anderen Hash; der angezeigte Stand ist nicht mehr belegt.
    || hashConflict;
  // Review SGA-6: aktueller Stand fuer laufende Ablaeufe (die Closure haelt den Stand vom Klick).
  // Review SGE-9: Laufende Ablaeufe pruefen zusaetzlich den Endzustand (auch submit_unclear) eines inzwischen geladenen
  // Stands und den Hash; ein neuer Endstatus stoppt Signieren und Import vor Key-Lesen, Token und Merge.
  const signingBlockedRef = useRef(signingBlocked || signingClosed);
  signingBlockedRef.current = signingBlocked || signingClosed;
  const jobHashRef = useRef(job?.txHash);
  jobHashRef.current = job?.txHash;
  // Review SGE-8: Merge-Antwort in einem anderen Netz: offener Ausgang (Signieren und Import gesperrt, Warnung), bei
  // Rueckkehr ins Netz des Jobs nachladen (Effekt unten). Merken bleibt entwertet.
  const holdForNetworkReturn = useCallback((next) => {
    openOutcome(next);
    pendingReturnRef.current = scopeRef.current;
  }, [openOutcome]);
  // Importierte Signaturen zaehlen wie eigene: der Merge kann den Job einreichen. Review SGE-9: bei Endzustaenden
  // gesperrt (der Importbereich ist dort ohnehin ausgeblendet, ein laufender Import endet).
  const importBlocked = signingBlocked || signingClosed;
  const importBlockedRef = useRef(importBlocked);
  importBlockedRef.current = importBlocked;
  // Harte Sperren: einen nur im Speicher gehaltenen Key nicht laenger aufheben.
  useEffect(() => {
    if (integrityBlocked || ownAccountBlocked) forgetUnlockedKey();
  }, [integrityBlocked, ownAccountBlocked, forgetUnlockedKey]);

  // Deliberately NOT a new lifecycle computation (G5 stage 1's
  // computeMultisigLifecycleStatus() already runs server-side on every GET -
  // see summarizeJob()/annotateJobsLifecycleStatus()) - this only interprets
  // the already-recomputed job.status the backend just sent.
  // Review SGE-13: Bei ausstehender oder unvollstaendiger Pruefung ist offen, ob die Sequence verbraucht ist (beide
  // Server setzen ledgerCheckPending auch bei unbekannter Sequence): weder gruen gueltig noch rot verbraucht.
  const sequenceUnclear = job?.ledgerCheckPending === true || job?.liveCheckIncomplete === true;
  const sequenceLooksAlive = useMemo(() => {
    const s = String(job?.status || '').toLowerCase();
    return s !== 'expired' && s !== 'obsolete_seq';
  }, [job]);
  // Abgelehnt ist ein Endzustand nur in SKM: der Job nimmt keine Signaturen mehr an, die Transaktion bleibt im
  // Netz aber gueltig, bis ihre Sequence verbraucht ist (Text job.statusHelp.rejected). Deshalb bleibt der
  // Widerruf hier moeglich; ob die Sequence noch frei ist, prueft startRevoke vor dem Signieren. Meldet das
  // Backend ledgerCheckPending (ADR 0014), ist die Sequence schon verbraucht: dann kein Widerruf.
  // Review M-3: bei rejected nur, solange die Transaktion noch ausfuehrbar sein kann. Ist maxTime vorbei oder hat das
  // Backend den Job schon geklaert (ledgerCheckedAt), wuerde ein Widerruf nur die naechste Sequence verbrauchen und
  // damit z. B. einen neu angelegten Ersatz-Job ungueltig machen.
  const rejectedTxExpired = useMemo(() => {
    const tb = decodedTx ? (decodedTx.innerTransaction || decodedTx).timeBounds : null;
    const maxTime = Number(tb?.maxTime || 0);
    return maxTime > 0 && Date.now() / 1000 >= maxTime;
  }, [decodedTx]);
  const isRejected = String(job?.status || '').toLowerCase() === 'rejected';
  const rejectedRevocable = isRejected && job?.ledgerCheckPending !== true && !job?.ledgerCheckedAt && !rejectedTxExpired;
  const revokeAvailable = !isFinalState || rejectedRevocable;

  const jobNetwork = parseJobNetwork(job?.network);
  // Review SGE-8: zurueck im Netz des Jobs nach einer dort nicht angezeigten Merge-Antwort: Stand nachladen.
  useEffect(() => {
    if (pendingReturnRef.current === null || pendingReturnRef.current !== scopeRef.current) return;
    if (!jobNetwork || normalizeNetworkId(jobNetwork) !== activeNetwork) return;
    pendingReturnRef.current = null;
    void fetchJob(scopeRef.current);
  }, [activeNetwork, jobNetwork, fetchJob]);
  // Review SGG-7: zurueck im Netz des Jobs nach einer dort abgewiesenen Anmeldung: Anmeldung zeigen, nichts nachladen
  // mit dem verworfenen Token.
  useEffect(() => {
    if (pendingUnlockReturnRef.current === null || pendingUnlockReturnRef.current !== scopeRef.current) return;
    if (!jobNetwork || normalizeNetworkId(jobNetwork) !== activeNetwork) return;
    pendingUnlockReturnRef.current = null;
    setUnlockError(t('multisig:detail.access.tokenRejected', 'Der Zugriff wurde abgelehnt. Bitte den Secret Key erneut eingeben.'));
    setNeedsUnlock(true);
  }, [activeNetwork, jobNetwork, t]);

  // Pool-Daten nur neu laden, wenn sich die Transaktion selbst aendert: der Hash
  // haengt nicht an den Signaturen, ein Signatur-Update laedt Horizon also nicht neu.
  const poolOpsKey = useMemo(() => {
    if (!hasPoolOps || !decodedTx) return '';
    try {
      return txHashHex(decodedTx);
    } catch {
      return '';
    }
  }, [decodedTx, hasPoolOps]);
  const decodedOpsRef = useRef(decodedOps);
  decodedOpsRef.current = decodedOps;

  useEffect(() => {
    setPoolInfo(undefined);
    if (!poolOpsKey) return undefined;
    // Unbekanntes Job-Netz: nichts laden, Fallback (Asset A/B mit Hinweis) zeigen.
    if (!jobNetwork) {
      setPoolInfo({});
      return undefined;
    }
    let cancelled = false;
    resolveLiquidityPoolInfo({ operations: decodedOpsRef.current, server: getHorizonServerForNetwork(jobNetwork) })
      .then((info) => { if (!cancelled) setPoolInfo(info); })
      .catch(() => { if (!cancelled) setPoolInfo({}); });
    return () => { cancelled = true; };
  }, [poolOpsKey, jobNetwork]);

  // Aktueller Stand je LP-Operation gegen den Pool laut Horizon, neutral formuliert.
  const poolStateLines = useMemo(() => {
    if (!hasPoolOps || !poolInfo) return [];
    const prices = exactDepositPrices(decodedTx);
    // Gleiche Beschriftung wie in describeOperations: Tokens immer mit Issuer, auch ein Token "XLM".
    const label = formatAsset;
    return decodedOps.flatMap((op, index) => {
      if (op?.type !== 'liquidityPoolDeposit' && op?.type !== 'liquidityPoolWithdraw') return [];
      const info = poolInfo[op.liquidityPoolId];
      const state = info?.pool ? evaluateLiquidityOperation(op, info.pool, prices[index]) : null;
      if (!state) {
        const pool = String(op.liquidityPoolId || '');
        return [t('multisig:detail.liquidityState.unavailable', { pool: pool.length > 16 ? `${pool.slice(0, 8)}…${pool.slice(-8)}` : pool })];
      }
      const pair = `${label(info.assetA)}/${label(info.assetB)}`;
      if (state.kind === 'deposit') {
        return [t(state.withinBounds ? 'multisig:detail.liquidityState.depositInside' : 'multisig:detail.liquidityState.depositOutside', {
          pair,
          price: formatPrice(state.currentPrice, numLocale),
        })];
      }
      return [t(state.meetsMinimum ? 'multisig:detail.liquidityState.withdrawOk' : 'multisig:detail.liquidityState.withdrawBelow', {
        pair,
        assetA: label(info.assetA),
        assetB: label(info.assetB),
        amountA: formatPoolAmount(state.amountA, numLocale),
        amountB: formatPoolAmount(state.amountB, numLocale),
      })];
    });
  }, [decodedOps, decodedTx, hasPoolOps, numLocale, poolInfo, t]);

  // LP-Op-Codes beim Absenden wie im direkten Weg uebersetzen (liquidityErrors.js).
  const liquiditySubmitText = useCallback((submittedResult) => {
    if (!hasPoolOps) return '';
    const key = liquidityErrorKeyFromResultCodes(jobSubmitResultCodes(submittedResult), decodedOps);
    if (!key) return '';
    const detail = key.slice(FAILED_PREFIX.length);
    return t(`errors:submitTransaction.failed.${detail}`, detail);
  }, [decodedOps, hasPoolOps, t]);

  // D5-13: Erklaerung zum Fehlschlag beim spaeteren Einreichen. LP-Text hat Vorrang, sonst op_low_reserve fuer
  // jede Op-Art (die Reserve zaehlt beim Einreichen, nicht beim Anlegen).
  // Bei createAccount heisst op_low_reserve: Startguthaben unter der Mindestreserve (Review B1-4).
  const lowReserveText = useCallback((submittedResult) => {
    const index = lowReserveFailureIndex(jobSubmitResultCodes(submittedResult));
    if (index < 0) return '';
    return decodedOps[index]?.type === 'createAccount'
      ? t('multisig:detail.submitLowReserveCreateAccount')
      : t('multisig:detail.submitLowReserve');
  }, [decodedOps, t]);
  const submitFailureHint = useCallback((submittedResult) => (
    liquiditySubmitText(submittedResult) || lowReserveText(submittedResult)
  ), [liquiditySubmitText, lowReserveText]);

  // Wechselt der Job (Neuladen, Signatur), gilt eine offene Bestaetigung nicht mehr.
  useEffect(() => {
    if (!revokePrep) return;
    const sameJob = revokePrep.jobHash === (job?.txHash || null) && revokePrep.network === parseJobNetwork(job?.network);
    if (sameJob) return;
    setRevokePrep(null);
    setShowRevokeSecretModal(false);
  }, [job, revokePrep]);

  const describeRevokeError = useCallback((e) => {
    if (e instanceof AmbiguousSubmitResultError) {
      return t('multisig:detail.revoke.ambiguous', { hash: e.hash });
    }
    const codes = e?.response?.data?.extras?.result_codes;
    if (e?.code === 'network_mismatch') return t('multisig:detail.revoke.networkMismatch');
    if (codes) return t('multisig:detail.revoke.failed', { reason: JSON.stringify(codes) });
    return t('multisig:detail.revoke.failed', { reason: formatErrorForUi(t, e) });
  }, [t]);

  // R-4: Sequence verbraucht. Bei submit_unclear wurde dann vermutlich gerade dieser Job ausgefuehrt: nicht
  // "bereits ungueltig" melden (die Signer legten ihn sonst neu an), sondern den Job neu laden, das klaert
  // den Status ueber Horizon, und danach den eigenen Hinweis zeigen.
  const reportConsumed = useCallback(async () => {
    if (!isSubmitUnclear) {
      setInfo(t('multisig:detail.revoke.alreadyDead'));
      return;
    }
    await fetchJob();
    setInfo(t('multisig:detail.revoke.unclearConsumed'));
  }, [fetchJob, isSubmitUnclear, t]);

  // Schritt 1: Konto laden, pruefen ob der Job noch lebt, Bestaetigung anzeigen.
  const startRevoke = useCallback(async () => {
    setRevokeError('');
    setError('');
    // Server-Daten nicht blind vertrauen: Netzwerk muss bekannt sein, das XDR muss zum
    // gespeicherten Hash passen (der Hash haengt am Netzwerk).
    const blocking = jobCheck.issues.find((i) => REVOKE_BLOCKING_ISSUES[i.code]);
    if (blocking) {
      setRevokeError(t(REVOKE_BLOCKING_ISSUES[blocking.code]));
      return;
    }
    if (isFinalState && !rejectedRevocable) {
      setRevokeError(t('multisig:detail.revoke.rejectedExpired'));
      return;
    }
    const seqInfo = getJobSequenceInfo(decodedTx);
    // Alles aus dem Netz des Jobs, nie aus dem globalen Netz (Server per getHorizonServerForNetwork).
    const networkPassphrase = passphraseFor(jobNetwork);
    // Review SGA-8: Wechsel, Sperre, anderer Job oder Konto oder verlassene Ansicht waehrend des Kontoladens: keine
    // Bestaetigung zeigen. Ein Start bei schon abweichendem globalen Netz bleibt moeglich (Netz des Jobs).
    const stale = startFlowGuard();
    try {
      setRevoking(true);
      const account = await getHorizonServerForNetwork(jobNetwork).loadAccount(seqInfo.sourceAccountId);
      if (stale()) return;
      // Review SGB-5: der Waechter vom Start gilt bis zum Senden (in revokePrep mitgefuehrt).
      const seqCheck = checkRevocationSequence(accountSequenceOf(account), seqInfo.sequence);
      if (seqCheck === 'consumed') {
        await reportConsumed();
        return;
      }
      if (seqCheck !== 'ok') {
        setRevokeError(t(seqCheck === 'too_far' ? 'multisig:detail.revoke.sequenceTooFar' : 'multisig:detail.revoke.sequenceInvalid'));
        return;
      }
      const thresholds = account?.thresholds;
      if (!thresholds || !Number.isFinite(Number(thresholds.low_threshold))) {
        setRevokeError(t('multisig:detail.revoke.noThresholds'));
        return;
      }
      // Alles, was signiert wird, ist ab hier eingefroren und genau so in der Bestaetigung sichtbar.
      setRevokePrep({
        ...seqInfo,
        account,
        network: jobNetwork,
        networkPassphrase,
        jobHash: job?.txHash || null,
        requiredThreshold: getRequiredThreshold('bumpSequence', thresholds),
        isStale: stale,
      });
    } catch (e) {
      setRevokeError(describeRevokeError(e));
    } finally {
      setRevoking(false);
    }
  }, [decodedTx, describeRevokeError, isFinalState, job, jobCheck, jobNetwork, rejectedRevocable, reportConsumed, t]);

  // Schritt 2: mit den im SecretKeyModal gesammelten Signern signieren und senden.
  // Die Secrets bleiben im Speicher dieses Aufrufs, sie werden weder gespeichert noch
  // an das Backend geschickt - nur die signierte Transaktion geht an Horizon.
  const executeRevoke = useCallback(async (collected, remember = false) => {
    if (!revokePrep || revokeInFlightRef.current) return;
    const lockEpoch = getLockEpoch();
    // Review SFY-2: Merken nach dem Widerruf nur ohne Wechsel und Sperre seit dem Start, bis in den Schreibvorgang.
    // Review SGB-5: seit dem Start des Widerrufs (Vorbereitung), nicht erst seit dem Bestaetigen.
    const execStale = startFlowGuard({ extra: { revokeCancel: () => revokeCancelRevRef.current } });
    const prepStale = typeof revokePrep.isStale === 'function' ? revokePrep.isStale : () => true;
    const stale = () => prepStale() || execStale();
    if (stale()) {
      setShowRevokeSecretModal(false);
      setRevokePrep(null);
      return;
    }
    revokeInFlightRef.current = true;
    try {
      setRevoking(true);
      setRevokeError('');
      const server = getHorizonServerForNetwork(revokePrep.network);
      await assertHorizonNetwork(server, revokePrep.networkPassphrase);
      // Frisch laden: Sequence und Signer koennen sich seit der Bestaetigung geaendert haben.
      const account = await server.loadAccount(revokePrep.sourceAccountId);
      // Review SFZ-1: Sperre, Netzwechsel (auch in einem anderen Tab), anderer Job oder Konto oder verlassene Ansicht
      // seit der Bestaetigung: nicht signieren, nicht senden.
      const abortRevoke = () => {
        if (!stale()) return false;
        if (mountedRef.current) {
          setShowRevokeSecretModal(false);
          setRevokePrep(null);
        }
        return true;
      };
      if (abortRevoke()) return;
      const seqCheck = checkRevocationSequence(accountSequenceOf(account), revokePrep.sequence);
      if (seqCheck !== 'ok') {
        setShowRevokeSecretModal(false);
        setRevokePrep(null);
        if (seqCheck === 'consumed') await reportConsumed();
        else setRevokeError(t(seqCheck === 'too_far' ? 'multisig:detail.revoke.sequenceTooFar' : 'multisig:detail.revoke.sequenceInvalid'));
        return;
      }
      const required = getRequiredThreshold('bumpSequence', account?.thresholds);
      const { signers, weight } = collectEffectiveSigners(collected, account?.signers);
      if (!signers.length || weight < required) {
        setRevokeError(t('multisig:detail.revoke.insufficientWeight', { required }));
        return;
      }
      const fee = await resolveFeePerOp(server);
      if (abortRevoke()) return;
      const tx = buildJobRevocationTx({
        account,
        jobSequence: revokePrep.sequence,
        fee,
        networkPassphrase: revokePrep.networkPassphrase,
      });
      attachSignatures(tx, signers);
      if (abortRevoke()) return;
      const res = await submitTransactionSafely(server, tx);
      const hash = res?.hash || res?.id || txHashHex(tx);
      setRevokedHash(hash);
      setShowRevokeSecretModal(false);
      setRevokePrep(null);
      // Widerruf gesendet: Keys merken, wenn der Haken gesetzt war (nur im Netz des Jobs).
      if (!mountedRef.current) return;
      const rememberResult = stale() ? false
        : await rememberAfterSuccess(revokePrep.sourceAccountId, collected, remember, revokePrep.network, lockEpoch, { isStale: stale });
      await fetchJob();
      setInfo(t('multisig:detail.revoke.success', { hash }));
      if (rememberResult === 'insecure') setError(t('secretKey:remember.insecureContextError'));
    } catch (e) {
      console.error('[SKM] multisig job revocation failed', e);
      setRevokeError(describeRevokeError(e));
    } finally {
      revokeInFlightRef.current = false;
      setRevoking(false);
    }
  }, [describeRevokeError, fetchJob, reportConsumed, revokePrep, t]);

  const handleMerge = useCallback(async () => {
    // Review SFR-15: Import nur im Netz des Jobs, wie das Signieren (SKM-01).
    if (!jobId || !importXdr.trim() || importBlocked || jobNetworkMismatch || loading || outcomeRef.current) return;
    // Review SFX-5: das gespeicherte Netz lesen, nicht nur den letzten Render; ein anderer Tab kann es schon
    // gewechselt haben, bevor das storage-Ereignis ankommt. Unbekanntes Jobnetz: kein Import.
    const inJobNetwork = () => !!jobNetwork && normalizeNetworkId(jobNetwork) === readStoredNetworkId();
    if (!inJobNetwork()) return;
    // Review SGB-6: Import als Ablauf wie das Signieren: Netz, Sperre, Job, Konto und Bestaetigungen ab dem Klick;
    // Import-Feld und Bestaetigungen sind bis zum Ende gesperrt.
    const expectedHash = job?.txHash;
    const flow = signFlow.begin({
      localNetworkGen: () => networkGenRef.current,
      scope: () => scopeRef.current,
      confirmRev: () => confirmRevRef.current,
      importBlocked: () => importBlockedRef.current || jobHashRef.current !== expectedHash,
    });
    if (!flow) return;
    const signedXdr = importXdr.trim();
    const scope = scopeRef.current;
    // Review SGE-7, SGE-8: wie beim Signieren. Wechsel von Job, Konto oder Ansicht verwirft Antwort und Fehler; nur ein
    // anderes Netz haelt einen moeglichen Eingang als offenen Ausgang bis zur Rueckkehr.
    const scopeGone = () => scope !== scopeRef.current || !mountedRef.current;
    setImporting(true);
    setError('');
    // Review SGG-8: die Meldung eines frueheren Imports gehoert nicht zu diesem Versuch (nie Fehler und alter Erfolg).
    setInfo('');
    let mergeStarted = false;
    let token = null;
    try {
      token = await resolveToken();
      if (!flow.valid() || !inJobNetwork()) return;
      mergeStarted = true;
      expectHashRef.current = { scope, hash: expectedHash };
      const data = await mergeSignedXdr({ jobId, signedXdr, accessToken: token });
      // Review SGC-11, SGD-2: Antwort nur in der Ansicht des Klicks anzeigen; eine Sperre verwirft sie nicht.
      if (scopeGone()) return;
      if (!inJobNetwork()) {
        // Review SGF-4: Antwort schon hier gegen ID und Hash pruefen und ihre Beweiskraft festhalten (nicht anzeigen, nicht
        // merken); ausdruecklich unklar gesendet gilt dann wie bei 409 mit der strengeren Klaerung.
        const off = parseJob(data, { expectedId: jobId, expectedHash });
        const evidence = off.ok ? jobStateOf(off.job) : null;
        holdForNetworkReturn({ signerKeys: null, submitUnclear: evidence?.status === 'submit_unclear', hash: expectedHash, evidence });
        return;
      }
      // Review SGC-6: nur eine gepruefte Antwort (ID, lokaler Hash, Status) gilt als Erfolg, sonst offener Ausgang.
      const parsed = parseJob(data, { expectedId: jobId, expectedHash });
      if (!parsed.ok) {
        openOutcome({ signerKeys: null, submitUnclear: false, hash: expectedHash });
        void fetchJob(scope);
        return;
      }
      const mergedJob = jobStateOf(parsed.job);
      applyJob(mergedJob);
      if (needsLedgerClarification(mergedJob)) void fetchJob(scope);
      setImportXdr('');
      // Review SGE-10, SGF-7: Erfolg nur, wenn der Server unter dem Lock neu uebernommene Signer nennt (newSigners), mit
      // der Kurzform ihrer Keys. Leere Liste: nichts uebernommen (fremde, ungueltige oder schon vorhandene Signaturen
      // filtern beide Server still heraus). Fehlt das Feld oder ist es nicht stimmig: neutral, ohne Aussage zur Herkunft.
      const statusLabel = t(`multisig:list.status.${mergedJob.status}`, mergedJob.status);
      const added = readNewSigners(parsed.job);
      if (added === null) {
        setInfo(t('multisig:detail.signedXdr.importNeutral', { status: statusLabel }));
      } else if (added.length > 0) {
        const signers = added.map((k) => shortenAddress(k, ADDRESS_COMPARE_CHARS, ADDRESS_COMPARE_CHARS)).join(', ');
        setInfo(t('multisig:detail.signedXdr.success.bodyWithSigners', { status: statusLabel, signers }));
      } else {
        setInfo(t('multisig:detail.signedXdr.noNewSignature', { status: statusLabel }));
      }
    } catch (e) {
      if (isNetworkChangedError(e)) return;
      // Review SGE-7: kein Fehler eines verlassenen Kontexts beim naechsten Konto oder Job.
      if (scopeGone()) return;
      if (!inJobNetwork()) {
        if (mergeStarted && mergeOutcomeUnknown(e)) {
          holdForNetworkReturn({ signerKeys: null, submitUnclear: isSubmitUnclearError(e), hash: expectedHash });
        } else if (e?.status === 403) {
          // Review SGG-7: abgewiesenes selbst geholtes Token auch hier verwerfen (wie im Jobnetz, Anmeldung bei Rueckkehr).
          rejectFetchedTokenOffNetwork(token);
        }
        return;
      }
      const raw = e?.message || 'merge_failed';
      if (e?.code === 'no_public_key') {
        setError(t('multisig:detail.noAccessToken', 'Kein Zugriffstoken verfügbar. Bitte zuerst das Konto laden, das Signer dieses Auftrags ist.'));
      } else if (e?.code === 'no_local_secret') {
        // Review SGE-11: kein Zugriff in diesem Browser (etwa nach einer Sperre): dieselbe sichtbare Anmeldung wie beim
        // Laden, keine Empfehlung zum Merken. Der Import laeuft danach erst mit einem neuen Klick.
        setNeedsUnlock(true);
      } else if (e?.status === 403 && token && fetchedTokenRef.current?.token === token) {
        // Review SGE-11: geholtes Token abgelehnt: verwerfen und neu anmelden lassen, nicht Kein Signer melden.
        rejectFetchedToken();
      } else if (e?.status === 403) {
        setError(t('multisig:detail.notASigner', 'Dieses Konto ist kein aktiver Signer dieses Auftrags.'));
      } else if (raw === 'mismatched_hash') {
        setError(t('multisig:errors.mismatchedHash'));
      } else if (raw === 'account_mismatch') {
        setError(t('multisig:errors.accountMismatch'));
      // fee_bump_not_supported: backendErrorMessage (multisigErrors.js) liefert schon den uebersetzten Text.
      } else if (raw === 'signers_unavailable') {
        setError(t('multisig:errors.signersUnavailable'));
      } else if (raw === 'submit_unclear') {
        setError(t('multisig:detail.access.submitUnclear'));
      } else if (raw === 'token_unavailable') {
        setError(t('multisig:detail.access.tokenUnavailable'));
      } else {
        setError(raw);
      }
      // Review SGB-8, SGC-5: Antwort ohne verlaesslichen Ausgang (kaputtes 2xx, 409, Serverfehler, keine Antwort):
      // offener Ausgang bis zur Klaerung, Stand des Jobs neu laden. Fehler vor dem POST (etwa beim Token) nicht.
      if (mergeStarted && mergeOutcomeUnknown(e)) {
        openOutcome({ signerKeys: null, submitUnclear: isSubmitUnclearError(e), hash: expectedHash });
        void fetchJob(scope);
      }
    } finally {
      flow.end();
      if (mountedRef.current) setImporting(false);
    }
  }, [importXdr, importBlocked, jobNetwork, jobNetworkMismatch, jobId, job?.txHash, loading, resolveToken, rejectFetchedToken, rejectFetchedTokenOffNetwork, t, signFlow, fetchJob, applyJob, openOutcome, holdForNetworkReturn]);

  // flowStale: Waechter vom Klick (Review SFR-2, SFZ-6); ohne Angabe ab jetzt. Er umfasst Netzgeneration,
  // gespeichertes Netz, Sperre, Job mit Konto und das Aushaengen.
  // Verwirft einen Signierversuch samt Key-Eingabe, Merken-Auswahl und nur im Speicher gehaltenem Key (Review SGA-1).
  const discardSignAttempt = useCallback(() => {
    setSecretInput('');
    setShowSecretPrompt(false);
    setSignRemember(true);
    forgetUnlockedKey();
  }, [forgetUnlockedKey]);
  const signWithSecret = useCallback(async (secret, remember = false, flowStale = null) => {
    const confirmRev = confirmRevRef.current;
    const flowGuard = flowStale || startFlowGuard();
    // Wechsel von Netz, Sperre, Job, Konto oder Ansicht seit dem Klick.
    const flowChanged = () => flowGuard() || normalizeNetworkId(jobNetwork) !== readStoredNetworkId();
    // Review SGA-6: zusaetzlich eine zurueckgenommene Bestaetigung (auch wieder gesetzt) oder eine neue Sperre.
    // Review SGE-9: auch ein inzwischen geladener Endzustand oder ein anderer Hash beendet den Ablauf.
    const startHash = job?.txHash;
    // Review SGF-5: Der verwendete Key muss im zuletzt gerenderten Stand weiter signieren duerfen (aktiver Signer mit
    // Gewicht, Schwelle noch nicht erreicht), wie der Knopf. Geprueft nach dem Key-Lesen, vor Signatur und vor dem Merge.
    let ownKey = '';
    const mayStillSign = (key) => {
      const now = jobRef.current;
      if (!now || now.txHash !== startHash) return false;
      const active = (now.signers || []).some((sg) => sg.publicKey === key && Number(sg.weight || 0) > 0);
      const required = Number(now.requiredWeight || 0);
      return active && !(required > 0 && Number(now.collectedWeight || 0) >= required);
    };
    const offNetwork = () => flowChanged() || confirmRevRef.current !== confirmRev || signingBlockedRef.current
      || jobHashRef.current !== startHash || (!!ownKey && !mayStillSign(ownKey));
    if (!job || signingBlocked || signingClosed || outcomeRef.current || offNetwork()) return;
    const lockEpoch = getLockEpoch();
    const scope = scopeRef.current;
    const localHash = job.txHash;
    // Review SGD-2, SGD-3: Nach dem POST zaehlt fuer die Anzeige nur, ob die Ansicht noch denselben Job im selben Netz
    // zeigt. Eine Sperre beendet die Key-Nutzung (Merken, genStale unten), nicht die Anzeige des Ergebnisses.
    // Review SGE-8: Ist nur ein anderes Netz aktiv, bleibt das Ergebnis als offener Ausgang und wird bei Rueckkehr
    // nachgeladen; ein Wechsel von Job, Konto oder Ansicht verwirft es.
    const scopeGone = () => scope !== scopeRef.current || !mountedRef.current;
    const offJobNetwork = () => normalizeNetworkId(jobNetwork) !== readStoredNetworkId();
    if (!canCurrentSign) {
      setError(t('multisig:detail.signatures.missing', 'fehlt'));
      return;
    }
    let mergeStarted = false;
    let usedToken = null;
    try {
      setLoading(true);
      setSigning(true);
      // Frisch dekodiert: tx.sign() veraendert das Objekt, decodedTx dient der Anzeige.
      const tx = decodeJobTransaction(job);
      if (!verifyJobTransaction(job, tx).ok) {
        setError(t('multisig:detail.integrity.title'));
        return;
      }
      const kp = keypairFromSecret(secret);
      ownKey = kp.publicKey();
      // Review SGC-7: nur Keys der angezeigten aktiven Signer signieren; ein fremder Key wuerde vom Server still
      // herausgefiltert. Review SGF-5: am zuletzt gerenderten Stand, nicht am Stand vom Klick.
      if (!mayStillSign(ownKey)) {
        setError(t('multisig:detail.signatures.keyNotSigner'));
        return;
      }
      // F2 auch fuer jeden anderen eingegebenen Key: Gehoert er zu einem Konto, das eine
      // Operation ausfuehrt, wuerde die Signatur diese Operation autorisieren.
      const txSource = verifyJobTransaction(job, tx).sourceAccountId;
      const opSources = findOperationWarnings((tx.innerTransaction || tx).operations, txSource).foreignOpSources;
      if (opSources.includes(kp.publicKey())) {
        setError(t('multisig:detail.operations.keyIsOpSource', {
          account: kp.publicKey(),
          defaultValue: 'Nicht signiert: Der eingegebene Key gehört zum Konto {{account}}, das in diesem Job selbst eine Operation ausführt. Deine Signatur würde diese Operation für dieses Konto autorisieren.',
        }));
        return;
      }
      // Review SGA-1: Zugriff vor der Transaktionssignatur klaeren. Ohne Token wird nichts signiert.
      let token;
      try {
        token = await resolveToken();
      } catch (e) {
        // Review SFZ-7: Nach einer Sperre ist das Token verworfen und kein Key gemerkt. Gehoert der eingegebene Key
        // zum geladenen Konto, holt er selbst ein neues Token (Challenge, zweckgebunden). Sonst die Freischaltung
        // fuer das geladene Konto zeigen; der eingegebene Key und seine Abfrage gehen dabei verloren (Review SGA-1),
        // damit danach kein verdeckter zweiter Key im Hintergrund signiert.
        if (e?.code !== 'no_local_secret') throw e;
        if (kp.publicKey() !== currentPublicKey) {
          if (!offNetwork()) {
            discardSignAttempt();
            setJob(null);
            setNeedsUnlock(true);
          }
          return;
        }
        token = await requestToken(secret, offNetwork);
        if (offNetwork()) return;
        fetchedTokenRef.current = { key: tokenKey, token };
      }
      // Wechsel, Sperre, anderer Job oder Konto, verlassene Ansicht oder zurueckgenommene Bestaetigung waehrend des
      // Token-Abrufs: nicht signieren (Review SFR-2, SFZ-6, SGA-6).
      if (offNetwork()) return;
      attachSignatures(tx, [toCollectedSigner(kp)]);
      const signerMeta = (jobRef.current?.signers || []).map((s) => ({
        publicKey: s.publicKey,
        weight: Number(s.weight || 0),
      })).filter((s) => s.publicKey && s.weight > 0);
      const clientCollected = [{
        publicKey: kp.publicKey(),
        weight: signerMeta.find((s) => s.publicKey === kp.publicKey())?.weight ?? 0,
      }];
      // Unmittelbar vor dem Merge noch einmal (Review SGA-6).
      if (offNetwork()) return;
      mergeStarted = true;
      usedToken = token;
      expectHashRef.current = { scope, hash: localHash };
      setAttemptError(null);
      const merged = await mergeSignedXdr({
        jobId,
        signedXdr: tx.toXDR(),
        clientCollected,
        signers: signerMeta,
        accessToken: token,
      });
      // Review SGC-11, SGD-2: Die Antwort gehoert zur Ansicht des Klicks; nach einem Wechsel nichts anzeigen oder merken.
      if (scopeGone()) return;
      if (offJobNetwork()) {
        setShowSecretPrompt(false);
        setSecretInput('');
        forgetUnlockedKey();
        // Review SGF-4: wie beim Import; ein offener Stand klaert hier nur mit dem eigenen Eintrag (signerKeys).
        const off = parseJob(merged, { expectedId: jobId, expectedHash: localHash });
        const evidence = off.ok ? jobStateOf(off.job) : null;
        holdForNetworkReturn({ signerKeys: [ownKey], submitUnclear: evidence?.status === 'submit_unclear', hash: localHash, evidence });
        return;
      }
      setShowSecretPrompt(false);
      setSecretInput('');
      forgetUnlockedKey();
      // Review SGC-6: nur eine gepruefte Antwort (ID, lokaler Hash, Status, Signerlisten) gilt; sonst offener Ausgang,
      // keine Erfolgsmeldung, kein Merken.
      const parsed = parseJob(merged, { expectedId: jobId, expectedHash: job.txHash });
      if (!parsed.ok) {
        openOutcome({ signerKeys: [ownKey], submitUnclear: false, hash: localHash });
        setError('');
        void fetchJob(scope);
        return;
      }
      const mergedJob = parsed.job;
      applyJob(mergedJob);
      const st = mergedJob.status;
      // Review SGC-7: als gespeichert gilt die Signatur erst, wenn der eigene Key danach in collectedSigners steht.
      const signed = signerOutcome(job.collectedSigners, mergedJob.collectedSigners, [ownKey]);
      setInfo(signed.accepted ? t('multisig:detail.signatures.signedLocalStatus', { status: t(`multisig:list.status.${st}`, st) }) : '');
      const submitErr = submitReasonText(mergedJob.submittedResult);
      // F-2: unklar ist kein Fehler; der Hinweiskasten im Job erklaert es.
      if (!signed.accepted) {
        setError(t('multisig:confirm.result.job.signatureNotAccepted'));
      } else if (submitErr && st !== 'submit_unclear') {
        // Review SGE-5: an diesen Versuch gebunden; ein spaeter geladener staerkerer Stand blendet ihn aus.
        const hint = submitFailureHint(mergedJob.submittedResult);
        setError('');
        setAttemptError({ hash: localHash, status: st, text: `${t('multisig:detail.submitFailed', { reason: submitErr })}${hint ? ` ${hint}` : ''}` });
      } else {
        setError('');
      }
      // Review SGD-1: Endzustand ohne belegte Klaerung (etwa tx_bad_seq): Stand neu laden, das Backend klaert beim Lesen.
      // Review SGE-5: erst nach der Meldung, damit der Abruf ihren Stand vorfindet.
      if (needsLedgerClarification(mergedJob)) void fetchJob(scope);
      // Signatur angenommen: eingegebenen Key merken, wenn der Haken gesetzt war, nur im Netz des Jobs (unbekannt:
      // nichts), nur fuer Signer des Jobs mit Gewicht (Review M-13, vor der Signatur geprueft) und nur bei belegter
      // Uebernahme ohne offene Pruefung (Review SGC-7, SGC-9). Erfolg heisst hier: Signatur angenommen, auch wenn das
      // danach ausgeloeste Senden scheitert oder unklar ist.
      if (!signed.accepted || mergedJob.ledgerCheckPending || mergedJob.liveCheckIncomplete) return;
      // Review SFX-6, SFZ-2: Wechsel, Sperre, anderer Job oder Konto oder verlassene Ansicht nach dem Merge: Signatur
      // steht, Key wird nicht gemerkt.
      const genStale = () => flowChanged() || getLockEpoch() !== lockEpoch;
      if (mountedRef.current && !genStale()
        && await rememberAfterSuccess(currentPublicKey, [{ keypair: kp }], remember, jobNetwork, lockEpoch, { isStale: genStale }) === 'insecure') {
        setError(t('secretKey:remember.insecureContextError'));
      }
    } catch (e) {
      if (isNetworkChangedError(e)) return;
      // Review SGD-3: Fehler eines verlassenen Kontexts nicht beim naechsten Konto oder Job zeigen.
      if (scopeGone()) return;
      // Review SGE-8: anderes Netz aktiv: keine Meldung; ein moeglicher Eingang beim Server bleibt offener Ausgang.
      if (offJobNetwork()) {
        if (mergeStarted && mergeOutcomeUnknown(e)) {
          holdForNetworkReturn({ signerKeys: ownKey ? [ownKey] : null, submitUnclear: isSubmitUnclearError(e), hash: localHash });
        } else if (mergeStarted && e?.status === 403 && rejectFetchedTokenOffNetwork(usedToken)) {
          // Review SGG-7: wie SGF-8 im Jobnetz: Versuch verwerfen, Anmeldung erst bei Rueckkehr.
          discardSignAttempt();
        }
        return;
      }
      if (e?.code === 'no_public_key') {
        setError(t('multisig:detail.noAccessToken', 'Kein Zugriffstoken verfügbar. Bitte zuerst das Konto laden, das Signer dieses Auftrags ist.'));
      } else if (e?.code === 'no_local_secret') {
        setError(t('multisig:detail.noLocalSecretForToken', 'Kein Zugriffstoken verfügbar: Es bleibt nur bis zum Neuladen der Seite erhalten, und für dieses Konto ist in diesem Browser kein Secret gespeichert. Bitte den Job-Link mit Zugriffstoken erneut öffnen oder das Konto einmal mit "Secret merken" laden.'));
      } else if (mergeStarted && e?.status === 403 && !!usedToken && fetchedTokenRef.current?.token === usedToken) {
        // Review SGF-8: Der Merge weist das selbst geholte Token ab. Das belegt keine fehlende Signerrolle: wie bei Laden
        // und Import Token verwerfen und neu anmelden lassen, dazu den Key dieses Versuchs verwerfen. Eine 403 beim
        // Einloesen der Challenge (vor dem Merge) meldet weiter Kein Signer.
        discardSignAttempt();
        rejectFetchedToken();
      } else if (e?.status === 403) {
        setError(t('multisig:detail.notASigner', 'Dieses Konto ist kein aktiver Signer dieses Auftrags.'));
      } else if (String(e?.message || '') === 'signers_unavailable') {
        setError(t('multisig:errors.signersUnavailable'));
      } else if (String(e?.message || '') === 'account_mismatch') {
        setError(t('multisig:errors.accountMismatch'));
      } else if (String(e?.message || '') === 'submit_unclear') {
        setError(t('multisig:detail.access.submitUnclear'));
      } else if (String(e?.message || '') === 'token_unavailable') {
        setError(t('multisig:detail.access.tokenUnavailable'));
      } else {
        // Schluessel (z. B. signingFailed aus attachSignatures) uebersetzt anzeigen, nicht roh.
        setError(formatErrorForUi(t, e?.message ? e : new Error('multisig.jobs.merge_failed')));
      }
      // Review SGB-8, SGC-5: Merge ohne verlaesslichen Ausgang: offener Ausgang bis zur Klaerung (Signieren und Import
      // gesperrt, Warnung bleibt beim Nachladen), Stand des Jobs neu laden.
      if (mergeStarted && mergeOutcomeUnknown(e)) {
        openOutcome({ signerKeys: ownKey ? [ownKey] : null, submitUnclear: isSubmitUnclearError(e), hash: localHash });
        void fetchJob(scope);
      }
    } finally {
      setLoading(false);
      setSigning(false);
    }
  }, [job, jobId, canCurrentSign, signingBlocked, signingClosed, t, resolveToken, requestToken, tokenKey, submitFailureHint, forgetUnlockedKey, discardSignAttempt, rejectFetchedToken, rejectFetchedTokenOffNetwork, currentPublicKey, jobNetwork, fetchJob, applyJob, openOutcome, holdForNetworkReturn]);

  const handleSignWithSession = useCallback(async () => {
    if (!job || signingBlocked || signingClosed) return;
    const startHash = job.txHash;
    if (!canCurrentSign) {
      setError(t('multisig:detail.signatures.missing', 'fehlt'));
      return;
    }
    // Review SGA-10, SGB: ein Ablauf zur Zeit, ab dem Klick, freigegeben nur von diesem Ablauf.
    // Review SFZ-6: Der Waechter gilt ab dem Klick, und der Vorgang laeuft schon beim Lesen des Keys (der Dialog
    // sperrt sein Schliessen). Auch ein Wechsel mit Rueckkehr waehrend des Lesens bricht ab (Review SFR-2).
    // Review SGA-6: ebenso eine seit dem Klick zurueckgenommene Bestaetigung.
    const flow = signFlow.begin({
      localNetworkGen: () => networkGenRef.current,
      scope: () => scopeRef.current,
      confirmRev: () => confirmRevRef.current,
    });
    if (!flow) return;
    const stale = flow.isStale;
    setSigning(true);
    let stored = null;
    try {
      stored = await getSessionSecret(job?.accountId || '', currentPublicKey, jobNetwork);
      // Review SGE-9: signingBlockedRef enthaelt auch Endzustand und submit_unclear eines inzwischen geladenen Stands.
      if (stale() || signingBlockedRef.current || jobHashRef.current !== startHash
        || normalizeNetworkId(jobNetwork) !== readStoredNetworkId()) return;
      const secret = stored || unlockedKeypairRef.current?.secret() || '';
      if (!secret) {
        setError(t('multisig:detail.signatures.noSessionSecret', 'Kein Secret Key im Browser gespeichert. Bitte Secret eingeben oder signiertes XDR importieren.'));
        setShowSecretPrompt(true);
        return;
      }
      await signWithSecret(secret, false, stale);
    } finally {
      // Der eingegebene Key gilt fuer genau einen Signierversuch, ob erfolgreich oder nicht.
      if (!stored) forgetUnlockedKey();
      flow.end();
      if (mountedRef.current) setSigning(false);
    }
  }, [job, jobNetwork, canCurrentSign, currentPublicKey, signingBlocked, signingClosed, t, signWithSecret, forgetUnlockedKey, signFlow]);

  // Signieren aus der Key-Abfrage: derselbe Ablauf wie oben (Review SGA-10). Key und Merken gelten so, wie sie beim
  // Klick waren; beide Felder sind bis zum Ende gesperrt (Review SGB-3).
  const handlePromptSign = useCallback(async () => {
    const flow = signFlow.begin({
      localNetworkGen: () => networkGenRef.current,
      scope: () => scopeRef.current,
      confirmRev: () => confirmRevRef.current,
    });
    if (!flow) return;
    try {
      await signWithSecret(secretInput.trim(), signRemember, flow.isStale);
    } finally {
      flow.end();
    }
  }, [signWithSecret, secretInput, signRemember, signFlow]);

  // Ablehnen: Besitznachweis per signierter Challenge, Key aus der Session, aus dem Oeffnen
  // (nur im Speicher) oder hier eingegeben. Signiert keine Transaktion.
  const [showDecline, setShowDecline] = useState(false);
  const [declineInput, setDeclineInput] = useState('');
  // J2: Pflichtgrund, gleiche Pruefung wie im Backend (utils/multisig/declineReason.js).
  const [declineReasonInput, setDeclineReasonInput] = useState('');
  const declineCancelRef = useRef(null);
  const [declineNeedsKey, setDeclineNeedsKey] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineError, setDeclineError] = useState('');
  // Busy-Stand an den umgebenden Dialog melden (B2c).
  const writeBusy = signing || importing || revoking || unlocking || declining;
  const onBusyChangeRef = useRef(onBusyChange);
  useEffect(() => { onBusyChangeRef.current = onBusyChange; });
  useEffect(() => { onBusyChangeRef.current?.(writeBusy); }, [writeBusy]);
  useEffect(() => () => { onBusyChangeRef.current?.(false); }, []);
  // Sofortige Sperre gegen Doppelklick: der State greift erst nach dem naechsten Render.
  const declineInFlightRef = useRef(false);
  // Review SGC-1, SGC-4: Ablehnen als Ablauf ab dem Klick. Schliessen entwertet ihn; Key, Grund und Merken sind bis
  // zum Ende gesperrt und gelten so, wie sie beim Klick waren.
  const declineFlow = useActionFlow();
  const cancelDeclineFlow = declineFlow.cancel;
  // Sperren leert auch eingetippte Keys in den Eingabefeldern dieser Ansicht (wie im Key-Dialog, Review M-2).
  useEffect(() => {
    const onLocked = () => {
      setSecretInput('');
      setDeclineInput('');
      setUnlockInput('');
      // Review SGE-12: Nach einer Sperre gibt es keinen gemerkten oder freigeschalteten Key mehr: der Ablehnungsdialog
      // verlangt ihn wieder (Feld sichtbar). Ein noch nicht abgeschickter Ablauf endet ueber die Sperr-Epoche (isStale),
      // ein abgeschickter wird weiter ausgewertet.
      setDeclineNeedsKey(true);
    };
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, []);
  useEffect(() => {
    setShowDecline(false);
    setDeclineInput('');
    setDeclineReasonInput('');
    setDeclineError('');
    setDeclining(false);
    cancelDeclineFlow();
    // Review SGB-4: Job- oder Kontowechsel verwirft auch Signiereingabe, Key-Abfrage, Merken-Auswahl, Import,
    // Vormerkungen, Bestaetigungen, einen vorbereiteten Widerruf und einen laufenden Ablauf.
    cancelSignFlow();
    setSecretInput('');
    setShowSecretPrompt(false);
    setSignRemember(true);
    setImportXdr('');
    pendingUnlockRememberRef.current = null;
    confirmRevRef.current += 1;
    setConfirmedFor({});
    setRevokePrep(null);
    setShowRevokeSecretModal(false);
  }, [jobId, currentPublicKey, cancelSignFlow, cancelDeclineFlow]);
  // Netzwechsel: eingetippten Key im Ablehnen-Feld verwerfen (Review SFR-3).
  useEffect(() => {
    if (networkGen) setDeclineInput('');
  }, [networkGen]);

  const openDecline = useCallback(async () => {
    setDeclineError('');
    setDeclineInput('');
    setDeclineReasonInput('');
    const stale = startFlowGuard();
    const stored = await getSessionSecret(job?.accountId || '', currentPublicKey, jobNetwork);
    // Review SFX-6, SFY-3: Wechsel (auch noch ohne Ereignis) oder Sperre waehrend des Lesens: Dialog nicht oeffnen.
    if (stale()) return;
    setDeclineNeedsKey(!stored && !unlockedKeypairRef.current);
    setShowDecline(true);
  }, [job, jobNetwork, currentPublicKey]);

  const declineReasonCheck = declineReasonState(declineReasonInput);
  const declineReady = !declining && declineReasonCheck.reason !== null && !(declineNeedsKey && !declineInput.trim());
  const closeDecline = () => {
    cancelDeclineFlow();
    setShowDecline(false);
    setDeclineInput('');
    setDeclineReasonInput('');
    setDeclineError('');
  };

  // Bewusst ohne useCallback: liest bei jedem Klick den aktuellen Stand (Key-Eingabe, Job).
  const handleDecline = async () => {
    if (declineInFlightRef.current || declining || !canDecline) return;
    const flow = declineFlow.begin({
      localNetworkGen: () => networkGenRef.current,
      scope: () => scopeRef.current,
    });
    if (!flow) return;
    declineInFlightRef.current = true;
    try {
      await runDecline(flow, { reasonText: declineReasonInput, typedKey: declineInput.trim(), remember: declineRemember });
    } finally {
      declineInFlightRef.current = false;
      flow.end();
    }
  };

  const runDecline = async (flow, { reasonText, typedKey, remember }) => {
    setDeclineError('');
    // Der Knopf ist ohne gueltigen Grund gesperrt; diese Pruefung faengt Enter im Formular ab.
    const reason = normalizeDeclineReason(reasonText);
    if (reason === null) {
      setDeclineError(t('multisig:detail.decline.invalidReason'));
      return;
    }
    // Review SFX-6, SFY-3, SFY-6: ein Waechter fuer den ganzen Ablauf (zugestellte und noch nicht zugestellte
    // Netzwechsel, Sperre, Scope).
    // Review SGC-4: Schliessen des Dialogs entwertet den Ablauf (declineFlow) schon waehrend des Key-Lesens.
    const genStale = flow.isStale;
    const stored = await getSessionSecret(job?.accountId || '', currentPublicKey, jobNetwork);
    if (genStale()) return;
    const secret = stored || unlockedKeypairRef.current?.secret() || typedKey;
    // Review SGE-12: kein Key vorhanden (etwa nach einer Sperre): Feld zeigen statt Ungueltiger Secret Key.
    if (!secret) {
      setDeclineNeedsKey(true);
      return;
    }
    let kp;
    try {
      kp = keypairFromSecret(secret);
    } catch {
      setDeclineError(t('multisig:detail.unlock.invalid', 'Ungültiger Secret Key.'));
      return;
    }
    if (kp.publicKey() !== currentPublicKey) {
      setDeclineError(t('multisig:detail.unlock.wrongKey', { account: currentPublicKey, defaultValue: 'Dieser Secret Key gehört nicht zum geladenen Konto {{account}}.' }));
      return;
    }
    const scope = scopeRef.current;
    const lockEpoch = getLockEpoch();
    // Wechsel bis zur lokalen Challenge-Signatur: nicht ablehnen. Nach einer schon gesendeten Ablehnung wird ihr
    // Ergebnis gezeigt, der Key aber nicht mehr gemerkt.
    // Nur ein hier eingetippter Key wird gemerkt (gemerkte und beim Oeffnen eingegebene sind schon behandelt).
    const typed = !stored && !!typedKey;
    setDeclining(true);
    try {
      const { challenge, signature } = await signFreshChallenge(kp.secret(), 'decline', genStale);
      if (genStale()) return;
      const result = await withTimeout(declineMultisigJob(jobId, currentPublicKey, signature, challenge, reason));
      if (scope !== scopeRef.current) return;
      if (!stored) forgetUnlockedKey();
      if (typed && mountedRef.current && !genStale()
        && await rememberAfterSuccess(currentPublicKey, [{ keypair: kp }], remember, jobNetwork, lockEpoch, { isStale: genStale }) === 'insecure') {
        setDeclineError(t('secretKey:remember.insecureContextError'));
      }
      // Review SGD-3: nach dem Warten auf Merken erneut pruefen; Formular und Nachladen gehoeren zum Kontext des Klicks.
      if (scope !== scopeRef.current) return;
      setShowDecline(false);
      setDeclineInput('');
      setDeclineReasonInput('');
      await fetchJob(scope);
      if (scope === scopeRef.current) {
        setInfo(result?.status === 'rejected'
          ? t('multisig:detail.decline.doneRejected', 'Abgelehnt. Ohne dich reicht das Gewicht nicht mehr, der Job ist damit abgelehnt und nimmt keine Signaturen mehr an.')
          : t('multisig:detail.decline.done', 'Abgelehnt. Die anderen Signer sehen deine Ablehnung.'));
      }
    } catch (e) {
      // Review SGC-16: 2xx ohne ok:true und vereinbarte Felder: Ausgang offen, kein Erfolg, kein Merken, Stand neu laden.
      if (e?.code === INVALID_RESPONSE && scope === scopeRef.current) {
        setDeclineError(t('multisig:detail.decline.unclear'));
        void fetchJob(scope);
        return;
      }
      if (scope === scopeRef.current && !isNetworkChangedError(e)) setDeclineError(accessErrorText(e));
    } finally {
      if (scope === scopeRef.current) setDeclining(false);
    }
  };

  if (!jobId) return null;

  // Review SGE-1, SGE-3: Ohne geladenen Job (kein gemerkter Key) gilt der Stand aus der Liste, aber nur fuer diesen Job.
  // Das Detail braucht ein Token, die Liste klaert ohne. Ohne passenden Listenstand (Direktlink, Browser-Zurueck) kein
  // Endzustandstext, bis der Job selbst geladen ist.
  const listEntry = job ? null : listEntryFor(listJob, jobId);
  const shownState = job || listEntry;
  const deadStatus = DEAD_STATUSES.includes(String(shownState?.status || '')) ? String(shownState.status) : '';
  const hideUnlockForDeadJob = !!deadStatus && !job && !showUnlockAnyway;
  // ES-8 (ADR 0014): Sequence verbraucht, aber noch nicht geklaert, ob genau diese Transaktion im Ledger steht. Dann nie
  // zum Neuanlegen auffordern.
  const ledgerCheckPending = !!shownState && readCheckFlag(shownState, 'ledgerCheckPending');
  // Review SGD-1, SGD-5, SGE-1, SGE-2 (ADR 0014): Ein Endzustand ohne Ledger-Ergebnis (abgelaufen, Sequence verbraucht)
  // ist erst nach einer belegten Klaerung (ledgerCheckedAt in Serverform, nicht vor der Anlage, ohne ausstehende oder
  // unvollstaendige Pruefung) ein Grund, den Auftrag neu anzulegen. Das gilt fuer den geladenen Job und fuer den Stand
  // aus der Liste. Vorher, etwa direkt nach einem Merge mit tx_bad_seq, und solange ein Ausgang offen ist: Hinweis
  // statt Neuanlage, Neu laden bleibt.
  // Review SGG-4: Bei Widerspruch zum Listenstand raet das Detail nie zur Neuanlage, auch mit Beleg in der Liste.
  const listMismatchShown = listMismatch && !job && !!listEntry;
  const endUnclarified = !!deadStatus && (!!outcome || listMismatchShown || !hasLedgerClarification(shownState));
  // Review SGG-4: Ohne geladenen Job zeigt das Badge jeden bekannten Status aus der Liste, gekennzeichnet als Listenstand.
  const listBadgeStatus = !job && listEntry && KNOWN_JOB_STATUSES.has(String(listEntry.status || '')) ? String(listEntry.status) : '';
  // Review SGF-6: Der Kasten unten zeigt den Sendefehler des Jobs samt F-3-Details. Nach belegter Klaerung eines
  // Endzustands ohne Ledger-Ergebnis heisst er Frueherer Sendeversuch statt Fehler.
  const jobShowsSubmitError = !!job && !!submitError && !isSubmitUnclear && !submittedExternally;
  const submitErrorEarlier = jobShowsSubmitError && DEAD_STATUSES.includes(String(job.status)) && hasLedgerClarification(job);
  // Review SGE-5: Sendefehler des eigenen Versuchs nur, solange der Stand derselben Transaktion nicht staerker ist.
  // Review SGF-6: und nur, wenn der Kasten unten ihn nicht schon zeigt (gleicher Status), damit er einmal erscheint.
  const attemptErrorShown = !!attemptError && !!job && job.txHash === attemptError.hash
    && !(job.status !== attemptError.status
      && (['submitted_success', 'submitted_failed'].includes(String(job.status)) || hasLedgerClarification(job)))
    && !(jobShowsSubmitError && job.status === attemptError.status);
  const deadHintKey = ledgerCheckPending || (endUnclarified && deadStatus === 'obsolete_seq')
    ? 'multisig:detail.dead.ledgerCheckPending'
    : (endUnclarified ? 'multisig:detail.dead.expiredUnclarified' : '');

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold">{t('multisig:detail.title', 'Pending Multisig Job')}</h1>
          {(job?.status || listBadgeStatus || deadStatus) && <MultisigJobStatusBadge status={job?.status || listBadgeStatus || deadStatus} />}
          {listBadgeStatus && (
            <span className="text-xs text-gray-600 dark:text-gray-300" data-testid="job-list-state">{t('multisig:detail.listStateHint')}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              className="text-sm px-3 py-1 rounded-sm border hover:bg-gray-100 dark:hover:bg-gray-800"
              onClick={() => {
                try { onBack(); } catch { /* noop */ }
              }}
            >
              {t('common:option.back', 'Zurück')}
            </button>
          )}
          {/* Neu laden, solange sich am Job noch etwas aendern kann (andere Signer) oder eine Klaerung aussteht (SGD-5). */}
          {(!isFinalState || ledgerCheckPending || endUnclarified || !!outcome) && (
            <button
              type="button"
              className="text-sm px-3 py-1 rounded-sm border hover:bg-gray-100 dark:hover:bg-gray-800"
              onClick={() => { void fetchJob(); }}
              disabled={loading}
            >
              {t('common:refresh', 'Refresh')}
            </button>
          )}
        </div>
      </div>

      {listMismatchShown && (
        <div role="alert" className="rounded-sm border border-amber-500 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100" data-testid="job-list-mismatch">
          {t('multisig:detail.listMismatch')}
        </div>
      )}
      {error && <div className="text-sm text-red-600">{error}</div>}
      {attemptErrorShown && <div className="text-sm text-red-600" data-testid="job-attempt-error">{attemptError.text}</div>}
      {outcome && (
        <div role="alert" className="rounded-sm border border-orange-400 bg-orange-50 p-3 text-sm text-orange-900 dark:border-orange-700 dark:bg-orange-900/30 dark:text-orange-100" data-testid="job-outcome-open">
          {t('multisig:detail.outcomeOpen')}
        </div>
      )}
      {deadStatus && (
        <div role="alert" className="rounded-sm border border-red-400 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100 space-y-2" data-testid="job-dead">
          {deadHintKey
            ? <p data-testid="job-ledger-check-pending">{t(deadHintKey)}</p>
            : <p>{t(`multisig:detail.dead.${deadStatus}`)}</p>}
          {needsUnlock && !job && (
            <p className="text-xs">{t('multisig:detail.dead.skipUnlock')}</p>
          )}
          {needsUnlock && !job && !showUnlockAnyway && (
            <button
              type="button"
              className="rounded-sm border border-red-300 bg-white px-3 py-1 text-xs text-red-800 hover:bg-red-100 dark:border-red-800 dark:bg-gray-900 dark:text-red-200"
              onClick={() => setShowUnlockAnyway(true)}
            >
              {t('multisig:detail.dead.showAnyway')}
            </button>
          )}
        </div>
      )}
      {needsUnlock && !hideUnlockForDeadJob && (
        <div className="border border-amber-500 rounded-sm p-3 space-y-3 bg-amber-50 dark:bg-amber-900/40 shadow-xs" data-testid="job-unlock">
          {/* Review SGD-13: auch bei geladenem Job erreichbar (abgelehntes Token, Sperre ohne gemerkten Key). */}
          {job && (
            <div role="alert" className="text-xs text-amber-900 dark:text-amber-100" data-testid="job-unlock-stale">
              {t('multisig:detail.unlock.staleHint')}
            </div>
          )}
          <div className="text-sm font-semibold text-amber-900 dark:text-amber-100">
            {t('multisig:detail.unlock.title', 'Secret Key eingeben, um den Job zu öffnen')}
          </div>
          <div className="text-xs text-gray-700 dark:text-gray-300 break-words">
            {t('multisig:detail.unlock.hint', {
              account: currentPublicKey,
              defaultValue: 'Der Zugriff auf diesen Job ist in diesem Browser nicht gespeichert (z. B. nach dem Neuladen oder auf einem anderen Gerät). Gib den Secret Key von {{account}} ein. SKM signiert damit lokal eine einmalige Anfrage, der Server prüft, ob das Konto Signer des Jobs ist. Der Key verlässt den Browser nicht. Danach siehst du die Transaktion und signierst sie mit einem Klick, der Key wird nicht erneut abgefragt.',
            })}
          </div>
          <form
            className="space-y-2"
            onSubmit={(e) => { e.preventDefault(); void unlockWithSecret(); }}
          >
            <input
              type="password"
              value={unlockInput}
              disabled={unlocking}
              onChange={(e) => setUnlockInput(e.target.value)}
              aria-label={t('multisig:detail.unlock.label', 'Secret Key')}
              className="w-full border-2 border-amber-500 rounded-sm px-3 py-2 text-sm bg-white dark:bg-gray-800 focus:outline-hidden focus:ring-2 focus:ring-amber-400"
              placeholder={t('secretKey:placeholder', 'Secret Key eingeben')}
              autoComplete="off"
              spellCheck="false"
            />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={unlockRemember} disabled={unlocking} onChange={(e) => setUnlockRemember(e.target.checked)} />
              {t('multisig:detail.unlock.remember', 'In dieser Session merken (verschlüsselt, gelöscht nach Sperren, Inaktivität oder Neuladen)')}
            </label>
            {unlockError && <div className="text-xs text-red-600" role="alert">{unlockError}</div>}
            <div className="flex justify-end">
              <button
                type="submit"
                className="px-3 py-1 rounded-sm bg-blue-600 text-white hover:bg-blue-700 text-sm disabled:opacity-50"
                disabled={unlocking || !unlockInput.trim()}
              >
                {unlocking ? t('common:common.loading') : t('multisig:detail.unlock.submit', 'Job öffnen und prüfen')}
              </button>
            </div>
          </form>
        </div>
      )}
      {info && <div className="text-sm text-green-700 dark:text-green-400">{info}</div>}
      {loading && <div className="text-sm text-gray-600">{t('common:common.loading')}</div>}

      {job && (
        <div className="space-y-3">
          {visibleIssues.length > 0 && (
            <div role="alert" className="space-y-2 rounded-sm border border-red-400 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100" data-testid="job-integrity-block">
              <p className="font-semibold">{t('multisig:detail.integrity.title')}</p>
              {visibleIssues.map((issue) => (
                <div key={issue.code} className="space-y-1 text-xs">
                  <p>{t(INTEGRITY_ISSUE_TEXTS[issue.code], { network: issue.actual })}</p>
                  {issue.code === 'account_mismatch' && (
                    <dl className="font-mono break-all">
                      <dt className="font-sans font-medium">{t('multisig:detail.integrity.jobAccount')}</dt>
                      <dd>{issue.expected}</dd>
                      <dt className="font-sans font-medium">{t('multisig:detail.integrity.txSource')}</dt>
                      <dd>{issue.actual}</dd>
                    </dl>
                  )}
                  {issue.code === 'hash_mismatch' && (
                    <dl className="font-mono break-all">
                      <dt className="font-sans font-medium">{t('multisig:detail.integrity.jobHash')}</dt>
                      <dd>{issue.expected}</dd>
                      <dt className="font-sans font-medium">{t('multisig:detail.integrity.txHash')}</dt>
                      <dd>{issue.actual}</dd>
                    </dl>
                  )}
                </div>
              ))}
              {!isFinalState && visibleIssues.every((i) => !REVOKE_BLOCKING_ISSUES[i.code]) && (
                <p className="text-xs">{t('multisig:detail.integrity.revokeHint')}</p>
              )}
            </div>
          )}
          <div className="border rounded-sm p-3 text-sm">
            <div className="font-mono break-all text-xs text-gray-600 dark:text-gray-300">ID: {job.id}</div>
            <div className="flex flex-wrap gap-3 mt-2">
              <span className="text-gray-700 dark:text-gray-200">{t('multisig:detail.network', 'Netzwerk')}: {job.network}</span>
              <span className="text-gray-700 dark:text-gray-200">{t('publicKey:source', 'Quelle')}: <span className="font-mono break-all" data-testid="job-source">{jobCheck.sourceAccountId || t('multisig:detail.sourceUnknown')}</span></span>
              {jobCheck.muxedSource && (
                <span className="text-gray-700 dark:text-gray-200">{t('multisig:detail.sourceMuxed')}: <span className="font-mono break-all" data-testid="job-source-muxed">{jobCheck.muxedSource}</span></span>
              )}
              <span className="text-gray-700 dark:text-gray-200">{t('multisig:prepare.hashLabel')}: <span className="font-mono break-all">{job.txHash}</span></span>
              <span className="text-gray-700 dark:text-gray-200">{t('multisig:detail.statusLabel', 'Status')}: {t(`multisig:list.status.${job.status}`, job.status)}</span>
              <span className="text-gray-700 dark:text-gray-200">{t('common:createdAt', 'Angelegt')}: {job.createdAt}</span>
              <span className="text-gray-700 dark:text-gray-200">{t('multisig:detail.updatedAt', 'Aktualisiert am')}: {job.updatedAt || '-'}</span>
            </div>
            <div className="mt-2 text-sm text-gray-700 dark:text-gray-200 space-y-1">
              <div className="font-semibold">{t('multisig:detail.signatures.title', 'Signaturen')}</div>
              <div className="text-xs text-gray-600 dark:text-gray-300">
                {t('multisig:detail.signatures.progress', {
                  collected: job.collectedWeight ?? 0,
                  required: job.requiredWeight ?? 0,
                })}
              </div>
              <div className="flex flex-wrap gap-1">
                {(job?.signers || []).map((s) => {
                  const pk = s.publicKey || '';
                  const signed = collectedSet.has(pk);
                  const declined = !signed && declinedSet.has(pk);
                  const tone = signed
                    ? 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-200'
                    : declined
                      ? 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-100';
                  return (
                    <span
                      key={pk || Math.random()}
                      className={`px-2 py-0.5 rounded-sm text-xs ${tone}`}
                      title={pk}
                      data-testid={declined ? 'job-signer-declined' : undefined}
                    >
                      {shortPk(pk)}
                      {' '}
                      {signed
                        ? t('multisig:detail.signatures.signed', 'unterzeichnet')
                        : declined
                          ? t('multisig:detail.signatures.declined', 'abgelehnt')
                          : t('multisig:detail.signatures.missing', 'fehlt')}
                    </span>
                  );
                })}
              </div>
              {declineEntries.length > 0 && (
                <ul className="mt-2 space-y-2" data-testid="job-declines">
                  {declineEntries.map((d, i) => (
                    <li key={`${d.publicKey}-${i}`} className="rounded-sm border border-red-200 dark:border-red-800 p-2 text-xs" data-testid="job-decline-entry">
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        <span className="font-mono" title={d.publicKey}>{shortPk(d.publicKey)}</span>
                        <span>{t('multisig:detail.declines.at', { time: formatDeclineTime(d.at, i18n.language) })}</span>
                      </div>
                      {d.reason === undefined ? (
                        <p className="mt-1 italic text-gray-600 dark:text-gray-300" data-testid="job-decline-noreason">{t('multisig:detail.declines.noReason')}</p>
                      ) : d.reason === null ? (
                        <p className="mt-1 italic text-gray-600 dark:text-gray-300" data-testid="job-decline-hidden">{t('multisig:detail.declines.reasonHidden')}</p>
                      ) : (
                        <div className="mt-1 overflow-hidden rounded-sm border border-gray-300 bg-gray-50 p-2 dark:border-gray-600 dark:bg-gray-900" data-testid="job-decline-reason-box">
                          <div className="font-medium text-gray-700 dark:text-gray-200">{t('multisig:detail.declines.reasonHeading')}</div>
                          {/* Review J-3: Text und Kasten mit overflow-hidden, gestapelte Zeichen ragen nicht ueber die Ueberschrift. */}
                          <p className="mt-1 overflow-hidden py-1 break-words text-gray-900 dark:text-gray-100" dir="auto" data-testid="job-decline-reason-line"><bdi data-testid="job-decline-reason-text">{d.reason}</bdi></p>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {submittedExternally && (
              <div role="status" className="mt-2 space-y-1 rounded-sm border border-gray-300 bg-gray-50 p-2 text-xs text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100" data-testid="job-submitted-externally">
                <p className="font-medium">
                  {String(job.status).toLowerCase() === 'submitted_failed'
                    ? t('multisig:detail.submittedExternally.failed')
                    : t('multisig:detail.submittedExternally.success')}
                </p>
                {(Number.isInteger(job.submittedResult?.ledger) || job.submittedAt) && (
                  <p>{t('multisig:detail.submittedExternally.ledger', { ledger: Number.isInteger(job.submittedResult?.ledger) ? job.submittedResult.ledger : '-', time: job.submittedAt || '-' })}</p>
                )}
              </div>
            )}
            {job.status && !submittedExternally && (
              <div className="mt-2 text-xs text-gray-600 dark:text-gray-300">
                {foreignWaiting
                  ? t('multisig:job.statusHelp.ready_to_submit_foreign')
                  : t(`multisig:job.statusHelp.${job.status}`, t('multisig:job.statusHelp.unknown'))}
              </div>
            )}
            {ledgerCheckPending && !deadStatus && (
              <div role="status" className="mt-2 rounded-sm border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100" data-testid="job-ledger-check-pending">
                {t('multisig:detail.dead.ledgerCheckPending')}
              </div>
            )}
            {job?.liveCheckIncomplete === true && !deadStatus && (
              <div role="status" className="mt-2 rounded-sm border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100" data-testid="job-live-check-incomplete">
                {t('multisig:detail.liveCheckIncomplete')}
              </div>
            )}
            {notAutoSubmitted && (
              <div role="status" className="mt-2 space-y-1 rounded-sm border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100" data-testid="job-foreign-not-auto-submitted">
                <p className="font-medium">{t('multisig:detail.foreignSources.notAutoSubmitted', { accounts: foreignSources.join(', ') })}</p>
                <p>{t('multisig:detail.foreignSources.exportHint')}</p>
              </div>
            )}
            {foreignWaiting && ownAccountBlocked && (
              <div role="alert" className="mt-2 rounded-sm border border-red-300 bg-red-50 p-2 text-xs font-medium text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100" data-testid="job-foreign-own-account-warning">
                {t('multisig:detail.foreignSources.ownAccountWarning')}
              </div>
            )}
          </div>

          <div className="border rounded-sm p-3 space-y-2 text-sm">
            <div className="font-semibold">{t('multisig:detail.transparency.title', 'Transaktionsdetails')}</div>
            {txDetails && (
              <div>
                <div className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                  {t('multisig:detail.tx.title', 'Transaktion')}
                </div>
                <TransactionFacts details={txDetails} title={t('multisig:detail.tx.title', 'Transaktion')} />
                <p className="mt-1 text-xs text-gray-600 dark:text-gray-300">
                  {t('multisig:detail.tx.feeHint', 'Die Fee ist ein Höchstgebot. Ohne Netzlast wird nur die Basisgebühr berechnet, bei Netzlast bis zu diesem Betrag.')}
                </p>
                {txDetails.warnings.length > 0 && (
                  <ul role="alert" className="mt-2 list-disc space-y-0.5 rounded-sm bg-amber-50 p-2 pl-6 text-xs font-medium text-amber-900 dark:bg-amber-900/30 dark:text-amber-100" data-testid="job-tx-warnings">
                    {txDetails.warnings.map((w) => <li key={w}>{w}</li>)}
                  </ul>
                )}
                {unusualPreconditions.length > 0 && (
                  <div role="alert" className="mt-2 space-y-1 rounded-sm border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100" data-testid="job-tx-preconditions">
                    <p className="font-medium">
                      {t('multisig:detail.tx.warnPreconditions', {
                        list: unusualPreconditions.map((key) => t(`multisig:detail.tx.preconditionNames.${key}`, { defaultValue: key })).join(', '),
                        defaultValue: 'Diese Transaktion hat Bedingungen, die SKM selbst nie setzt: {{list}}. Sie bestimmen, ab wann oder unter welchen Umständen die Transaktion gültig ist; ein Extra Signer verlangt zusätzlich die Signatur eines weiteren Schlüssels. Prüfe die gelb markierten Zeilen, bevor du signierst.',
                      })}
                    </p>
                    {!signingClosed && !integrityBlocked && (
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={preconditionsConfirmed} disabled={signing || signFlow.busy} onChange={(e) => setConfirmed('preconditions', e.target.checked)} />
                        {t('multisig:detail.tx.confirmPreconditions', 'Ich habe die zusätzlichen Bedingungen geprüft und möchte trotzdem signieren.')}
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
            <div>
              <div className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1">
                {t('multisig:detail.operations.title', 'Transaktionsoperationen')}
              </div>
              {operationBlocks.length > 0 ? (
                <OperationBlocks blocks={operationBlocks} />
              ) : (
                <div className="text-gray-600 dark:text-gray-300">
                  {t('multisig:detail.operations.none', 'Keine Operationen erkennbar (XDR konnte nicht dekodiert werden).')}
                </div>
              )}
              {hasPoolOps && (
                <div className="mt-2 rounded-sm bg-gray-50 p-2 text-xs text-gray-700 dark:bg-gray-900/50 dark:text-gray-200" data-testid="job-pool-state">
                  <div className="font-semibold">{t('multisig:detail.liquidityState.title')}</div>
                  {poolInfo === undefined ? (
                    <div>{t('multisig:detail.liquidityState.loading')}</div>
                  ) : (
                    <ul className="list-disc list-inside space-y-0.5">
                      {poolStateLines.map((line, idx) => <li key={idx}>{line}</li>)}
                    </ul>
                  )}
                </div>
              )}
              {operationWarnings.pathPaymentToOther && (
                <p role="alert" className="mt-2 rounded-sm bg-amber-50 p-2 text-xs font-medium text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
                  {t('multisig:detail.operations.warnPathPaymentToOther')}
                </p>
              )}
              {operationWarnings.foreignOpSources.length > 0 && (
                <div role="alert" className="mt-2 space-y-1 rounded-sm border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100" data-testid="job-foreign-sources">
                  {/* ES-5: im Endzustand nur der Fakt, keine Aufforderung zum Pruefen vor dem Signieren. */}
                  {isFinalState ? (
                    <p className="font-medium" data-testid="job-foreign-sources-final">{t('multisig:detail.foreignSources.finalInfo')}</p>
                  ) : (
                  <p className="font-medium">{t('multisig:detail.operations.warnForeignSources', 'Achtung: Mindestens eine Operation hat ein anderes Quellkonto als die Transaktion. Für sie zählen die Signer und Thresholds des jeweiligen Kontos, nicht nur die des Job-Kontos; die angezeigte Signaturanzahl berücksichtigt das nicht. Gehört einer deiner Keys zu diesem Konto, autorisiert deine Signatur auch diese Operation. Prüfe die Adressen, bevor du signierst:')}</p>
                  )}
                  {foreignNoAutoSubmit && (
                    <p data-testid="job-foreign-no-auto-submit">{t('multisig:detail.foreignSources.noAutoSubmit')}</p>
                  )}
                  {!isFinalState && <p>{t('multisig:detail.foreignSources.weightNotChecked')}</p>}
                  <ul className="list-disc pl-4 font-mono">
                    {operationWarnings.foreignOpSources.map((account) => (
                      <li key={account} className="break-all">
                        {account}
                        {account === ownAccountAsOpSource && <span className="font-sans font-semibold"> ({t('multisig:detail.operations.ownAccountMarker', 'dein aktuelles Konto')})</span>}
                      </li>
                    ))}
                  </ul>
                  {ownAccountAsOpSource && !isFinalState && (
                    <p className="font-semibold" data-testid="job-own-account-source">
                      {t('multisig:detail.operations.ownAccountAsSource', {
                        account: ownAccountAsOpSource,
                        defaultValue: 'Gesperrt: Eine Operation wird von deinem aktuellen Konto {{account}} ausgeführt, nicht vom Job-Konto. Deine Signatur würde sie für dein Konto autorisieren, zum Beispiel eine Zahlung aus deinem Guthaben. SKM baut solche Jobs nie selbst, darum sind Signieren und Import hier gesperrt.',
                      })}
                    </p>
                  )}
                  {!signingClosed && !integrityBlocked && !ownAccountAsOpSource && (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={foreignSourcesConfirmed} disabled={signing || signFlow.busy} onChange={(e) => setConfirmed('foreignSources', e.target.checked)} />
                      {t('multisig:detail.operations.confirmForeignSources', 'Ich habe die fremden Quellkonten geprüft und möchte trotzdem signieren.')}
                    </label>
                  )}
                </div>
              )}
              {operationWarnings.accountMerge && (
                <div role="alert" className="mt-2 space-y-1 rounded-sm border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100" data-testid="job-account-merge">
                  <p className="font-medium">{t('multisig:detail.operations.warnAccountMergeJob', 'Achtung: Dieser Job führt das Konto zusammen. Das gesamte XLM-Guthaben geht an das Zielkonto, danach ist das Konto gelöscht. Das lässt sich nicht rückgängig machen.')}</p>
                  {!signingClosed && !integrityBlocked && (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={accountMergeConfirmed} disabled={signing || signFlow.busy} onChange={(e) => setConfirmed('accountMerge', e.target.checked)} />
                      {t('multisig:detail.operations.confirmAccountMerge', 'Ich habe das Zielkonto geprüft und weiß, dass das Konto danach gelöscht ist.')}
                    </label>
                  )}
                </div>
              )}
              {operationWarnings.unknownTypes.length > 0 && (
                <div role="alert" className="mt-2 space-y-1 rounded-sm border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-700 dark:bg-red-900/30 dark:text-red-100">
                  <p className="font-medium">{t('multisig:detail.operations.warnUnknown', { types: operationWarnings.unknownTypes.join(', ') })}</p>
                  {!signingClosed && !integrityBlocked && (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={unknownOpsConfirmed} disabled={signing || signFlow.busy} onChange={(e) => setConfirmed('unknownOps', e.target.checked)} />
                      {t('multisig:detail.operations.confirmUnknown')}
                    </label>
                  )}
                </div>
              )}
            </div>
            {createdByChecked !== null && (
              // Buendel 2, Punkt 4; Review N2-1: Fremdtext, den jeder beim Anlegen setzen kann (auch ein Angreifer, der den
              // Job fuer ein fremdes Konto anlegt). Gekennzeichnet wie der Ablehnungsgrund: Die Ueberschrift sagt selbst,
              // dass SKM die Angabe nicht prueft, der Hinweis steht vor dem Text, der Text ist nicht staerker hervorgehoben
              // als die Ueberschrift. Unter Transaktion und Operationen, damit der Signer zuerst liest, was er signiert.
              // Nur Text (kein Link, kein HTML), mit overflow begrenzt; ohne gueltigen Wert kein Kasten und kein Ersatzwert.
              <div className="overflow-hidden rounded-sm border border-gray-300 bg-gray-50 p-2 text-xs dark:border-gray-600 dark:bg-gray-900" data-testid="job-created-by-box">
                <div className="font-medium text-gray-700 dark:text-gray-200" data-testid="job-created-by-heading">{t('multisig:detail.createdBy.heading')}</div>
                <p className="mt-1 text-gray-600 dark:text-gray-300" data-testid="job-created-by-note">{t('multisig:detail.createdBy.note')}</p>
                <p className="mt-1 overflow-hidden py-1 break-words text-gray-700 dark:text-gray-200" dir="auto" data-testid="job-created-by-line"><bdi data-testid="job-created-by-text">{createdByChecked}</bdi></p>
              </div>
            )}
            {/* Nach dem Einreichen ist die Sequence verbraucht, der Status oben sagt dann alles. Bei
                unklarem Sendeergebnis (F-2) ist offen, ob sie verbraucht ist. */}
            {!String(job.status || '').startsWith('submitted_') && !isSubmitUnclear && (
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <div>
                <span className="text-gray-600 dark:text-gray-300">{t('multisig:detail.sequenceStatus.label', 'Sequenz-Status')}: </span>
                <span data-testid="job-sequence-status" className={`font-medium ${sequenceUnclear ? 'text-amber-700 dark:text-amber-300' : (sequenceLooksAlive ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400')}`}>
                  {sequenceUnclear
                    ? t('multisig:detail.sequenceStatus.unclear')
                    : sequenceLooksAlive
                    ? t('multisig:detail.sequenceStatus.valid', 'aktuell gültig')
                    : t('multisig:detail.sequenceStatus.dead', 'nicht mehr einlösbar')}
                </span>
              </div>
            </div>
            )}
          </div>

          {Array.isArray(job.changes) && job.changes.length > 0 && (
            <div className="border rounded-sm p-3">
              <div className="font-semibold mb-2">{t('multisig:detail.changes.title')}</div>
              <ul className="list-disc list-inside space-y-1 text-sm text-gray-800 dark:text-gray-200">
                {job.changes.map((c, idx) => {
                  if (c.type === 'set_signer') return <li key={idx}>{t('multisig:detail.changes.addSigner', { account: c.accountId || c.account || '', weight: c.weight ?? c.value ?? 0 })}</li>;
                  if (c.type === 'remove_signer') return <li key={idx}>{t('multisig:detail.changes.removeSigner', { account: c.accountId || c.account || '' })}</li>;
                  if (c.type === 'set_threshold' || c.type === 'set_thresholds') return <li key={idx}>{t('multisig:detail.changes.setThresholds', { low: c.low ?? c.lowThreshold ?? c.thresholds?.low ?? '-', med: c.med ?? c.medThreshold ?? c.thresholds?.med ?? '-', high: c.high ?? c.highThreshold ?? c.thresholds?.high ?? '-' })}</li>;
                  return <li key={idx}>{c.type}</li>;
                })}
              </ul>
            </div>
          )}

          {canCurrentSign && !signingClosed && jobNetworkMismatch && (
            <p role="status">{t('multisig:detail.signingNetworkMismatch')}</p>
          )}
          {canCurrentSign && !signingClosed && !jobNetworkMismatch && (
            <div className="flex items-center justify-between gap-3 border rounded-sm p-3">
              <div className="text-sm font-semibold">
                {t('multisig:detail.secretPrompt.signNow', 'Jetzt signieren')}
                {hasUnlockedKey && (
                  <div className="text-xs font-normal text-gray-600 dark:text-gray-300" data-testid="job-key-ready">
                    {t('multisig:detail.unlock.keyReady', 'Der eingegebene Key wird verwendet, keine weitere Abfrage.')}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="text-xs px-3 py-1 rounded-sm border border-green-200 text-green-700 dark:text-green-200 dark:border-green-700 hover:bg-green-50 dark:hover:bg-green-900"
                onClick={handleSignWithSession}
                disabled={loading || signing || signFlow.busy || signingComplete || signingBlocked}
              >
                {t('multisig:detail.secretPrompt.signNow', 'Jetzt signieren')}
              </button>
            </div>
          )}

          {showSecretPrompt && canCurrentSign && !signingClosed && !jobNetworkMismatch && (
            <div className="border border-amber-500 rounded-sm p-3 space-y-3 bg-amber-50 dark:bg-amber-900/40 shadow-xs">
              <div className="text-sm font-semibold text-amber-900 dark:text-amber-100">
                {t('multisig:detail.secretPrompt.title', 'Secret eingeben, um zu signieren')}
              </div>
              <div className="text-xs text-gray-700 dark:text-gray-300">
                {t('multisig:detail.secretPrompt.hint', { account: currentPublicKey })}
              </div>
              <input
                type="password"
                value={secretInput}
                disabled={signFlow.busy}
                onChange={(e) => setSecretInput(e.target.value)}
                className="w-full border-2 border-amber-500 rounded-sm px-3 py-2 text-sm bg-white dark:bg-gray-800 focus:outline-hidden focus:ring-2 focus:ring-amber-400"
                placeholder={t('secretKey:placeholder', 'Secret Key eingeben')}
                autoComplete="off"
                spellCheck="false"
              />
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={signRemember} disabled={signFlow.busy} onChange={(e) => setSignRemember(e.target.checked)} />
                {t('multisig:detail.unlock.remember', 'In dieser Session merken (verschlüsselt, gelöscht nach Sperren, Inaktivität oder Neuladen)')}
              </label>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  className="px-3 py-1 rounded-sm border hover:bg-gray-100 dark:hover:bg-gray-800 text-sm"
                  onClick={() => { setShowSecretPrompt(false); setSecretInput(''); }}
                  disabled={loading}
                >
                  {t('common:option.cancel', 'Abbrechen')}
                </button>
                <button
                  type="button"
                  className="px-3 py-1 rounded-sm bg-green-600 text-white hover:bg-green-700 text-sm disabled:opacity-50"
                  onClick={() => { void handlePromptSign(); }}
                  disabled={loading || signing || signFlow.busy || !secretInput.trim() || signingBlocked}
                >
                  {t('multisig:detail.secretPrompt.signNow', 'Jetzt signieren')}
                </button>
              </div>
            </div>
          )}
          {canCurrentSign && !signingClosed && declinedByMe && (
            <div className="border border-red-300 dark:border-red-700 rounded-sm p-3 text-sm text-red-800 dark:text-red-200" data-testid="job-declined-by-me">
              {t('multisig:detail.decline.declinedByMe', 'Du hast diesen Job abgelehnt. Signierst du doch noch, wird die Ablehnung entfernt.')}
            </div>
          )}
          {canDecline && (
            <div className="flex items-center justify-between gap-3 border rounded-sm p-3">
              <div className="text-sm">{t('multisig:detail.decline.prompt', 'Diesen Job nicht signieren?')}</div>
              <button
                type="button"
                className="text-xs px-3 py-1 rounded-sm border border-red-300 text-red-700 dark:text-red-200 dark:border-red-700 hover:bg-red-50 dark:hover:bg-red-900"
                onClick={() => { void openDecline(); }}
                disabled={loading}
              >
                {t('multisig:detail.decline.button', 'Ablehnen')}
              </button>
            </div>
          )}
          {canDecline && showDecline && (
            <DialogShell
              title={t('multisig:detail.decline.title', 'Job ablehnen')}
              onClose={closeDecline}
              closeDisabled={declining}
              zClass="z-55"
              initialFocusRef={declineCancelRef}
              testId="job-decline-dialog"
            >
              <form
                className="space-y-3"
                data-testid="job-decline"
                onSubmit={(e) => { e.preventDefault(); if (declineReady) void handleDecline(); }}
              >
                <p className="text-sm text-gray-700 dark:text-gray-300">
                  {t('multisig:detail.decline.hint', 'Die anderen Signer sehen deine Ablehnung. Reicht das Gewicht ohne dich nicht mehr, wird der Job abgelehnt und nimmt keine Signaturen mehr an. Auf dem Netz wird die Transaktion dadurch nicht ungültig: Wer sie bereits woanders signiert hat, könnte sie mit genug Signaturen trotzdem einreichen. Endgültig stoppt sie nur ein Widerruf (unten).')}
                </p>
                {foreignSources.length > 0 && (
                  <p className="text-sm text-gray-700 dark:text-gray-300" data-testid="job-decline-foreign-hint">
                    {foreignWaiting
                      ? t('multisig:detail.foreignSources.declineNoEffect')
                      : t('multisig:detail.foreignSources.declineHint')}
                  </p>
                )}
                <div className="space-y-1">
                  <label htmlFor="job-decline-reason" className="block text-sm font-medium">
                    {t('multisig:detail.decline.reasonLabel')}
                  </label>
                  <input
                    id="job-decline-reason"
                    type="text"
                    value={declineReasonInput}
                    disabled={declineFlow.busy}
                    onChange={(e) => setDeclineReasonInput(e.target.value)}
                    className="w-full border rounded-sm px-3 py-2 text-sm bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-600"
                    aria-describedby="job-decline-reason-help"
                    aria-invalid={declineReasonInput !== '' && declineReasonCheck.problem !== null ? 'true' : undefined}
                    autoComplete="off"
                    maxLength={DECLINE_REASON_MAX * 2}
                    data-testid="job-decline-reason"
                  />
                  <div id="job-decline-reason-help" className="flex justify-between gap-3 text-xs text-gray-600 dark:text-gray-300">
                    <span data-testid="job-decline-reason-hint">
                      {declineReasonInput !== '' && declineReasonCheck.problem
                        ? t(`multisig:detail.decline.reasonProblem.${declineReasonCheck.problem}`)
                        : t('multisig:detail.decline.reasonHelp')}
                    </span>
                    <span
                      className={declineReasonCheck.length > DECLINE_REASON_MAX ? 'text-red-700 dark:text-red-300' : undefined}
                      data-testid="job-decline-reason-count"
                    >
                      {declineReasonCheck.length}/{DECLINE_REASON_MAX}
                    </span>
                  </div>
                </div>
                {declineNeedsKey && (
                  <input
                    type="password"
                    value={declineInput}
                    disabled={declineFlow.busy}
                    onChange={(e) => setDeclineInput(e.target.value)}
                    aria-label={t('multisig:detail.decline.keyLabel', 'Secret Key zum Ablehnen')}
                    className="w-full border-2 border-red-400 rounded-sm px-3 py-2 text-sm bg-white dark:bg-gray-800"
                    placeholder={t('secretKey:placeholder', 'Secret Key eingeben')}
                    autoComplete="off"
                    spellCheck="false"
                  />
                )}
                {declineNeedsKey && (
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={declineRemember} disabled={declineFlow.busy} onChange={(e) => setDeclineRemember(e.target.checked)} />
                    {t('multisig:detail.unlock.remember', 'In dieser Session merken (verschlüsselt, gelöscht nach Sperren, Inaktivität oder Neuladen)')}
                  </label>
                )}
                {declineError && <div className="text-sm text-red-700 dark:text-red-300" role="alert">{declineError}</div>}
                <DialogActions>
                  <DialogCloseButton buttonRef={declineCancelRef}>
                    {t('common:option.cancel', 'Abbrechen')}
                  </DialogCloseButton>
                  <button
                    type="submit"
                    className={btnClass('danger')}
                    disabled={!declineReady}
                    data-testid="job-decline-confirm"
                  >
                    {declining ? t('common:common.loading') : t('multisig:detail.decline.confirm', 'Job ablehnen')}
                  </button>
                </DialogActions>
              </form>
            </DialogShell>
          )}
          {canCurrentSign && isRejected && !rejectedRevocable && job?.ledgerCheckPending !== true && (
            <p className="text-xs text-gray-700 dark:text-gray-300" data-testid="revoke-not-needed">{t('multisig:detail.revoke.rejectedExpired')}</p>
          )}
          {canCurrentSign && revokeAvailable && sequenceLooksAlive && !revokedHash && decodedTx && (
            <div className="border border-red-300 dark:border-red-700 rounded-sm p-3 space-y-2">
              <div className="text-sm font-semibold">{t('multisig:detail.revoke.title')}</div>
              <p className="text-xs text-gray-700 dark:text-gray-300">{t('multisig:detail.revoke.description')}</p>
              {!revokePrep ? (
                <button
                  type="button"
                  className="text-xs px-3 py-1 rounded-sm border border-red-300 text-red-700 dark:text-red-200 dark:border-red-700 hover:bg-red-50 dark:hover:bg-red-900 disabled:opacity-50"
                  onClick={startRevoke}
                  disabled={revoking || loading}
                >
                  {revoking ? t('common:common.loading') : t('multisig:detail.revoke.button')}
                </button>
              ) : (
                <div role="alertdialog" aria-label={t('multisig:detail.revoke.confirmTitle')} className="space-y-2 bg-red-50 dark:bg-red-900/30 rounded-sm p-2">
                  <div className="text-sm font-semibold text-red-900 dark:text-red-100">{t('multisig:detail.revoke.confirmTitle')}</div>
                  <p className="text-xs text-gray-800 dark:text-gray-200 break-all">
                    {t('multisig:detail.revoke.confirmText', {
                      account: revokePrep.sourceAccountId,
                      network: revokePrep.network === 'testnet' ? 'Testnet' : 'Mainnet',
                      sequence: revokePrep.sequence,
                    })}
                  </p>
                  {revokeAccountMismatch && (
                    <p className="text-xs font-medium text-red-800 dark:text-red-200 break-all" data-testid="revoke-account-mismatch">
                      {t('multisig:detail.revoke.differentAccount', { jobAccount: revokeAccountMismatch.expected, account: revokePrep.sourceAccountId })}
                    </p>
                  )}
                  <p className="text-xs font-medium text-red-800 dark:text-red-200">{t('multisig:detail.revoke.sideEffect')}</p>
                  <p className="text-xs text-gray-700 dark:text-gray-300">
                    {t('multisig:detail.revoke.thresholdInfo', { required: revokePrep.requiredThreshold })}
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      className="px-3 py-1 rounded-sm border hover:bg-gray-100 dark:hover:bg-gray-800 text-sm"
                      onClick={() => { setRevokePrep(null); setRevokeError(''); }}
                      disabled={revoking}
                    >
                      {t('common:option.cancel', 'Abbrechen')}
                    </button>
                    <button
                      type="button"
                      className="px-3 py-1 rounded-sm bg-red-600 text-white hover:bg-red-700 text-sm disabled:opacity-50"
                      onClick={() => {
                        setRevokeError('');
                        // Review SGB-5: seit der Vorbereitung gewechselt oder gesperrt: keine Key-Abfrage.
                        if (typeof revokePrep?.isStale !== 'function' || revokePrep.isStale()) {
                          setRevokePrep(null);
                          return;
                        }
                        setShowRevokeSecretModal(true);
                      }}
                      disabled={revoking}
                    >
                      {t('multisig:detail.revoke.continue')}
                    </button>
                  </div>
                </div>
              )}
              {revokeError && !showRevokeSecretModal && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">{revokeError}</p>
              )}
            </div>
          )}
          {showRevokeSecretModal && revokePrep && (
            <SecretKeyModal
              onConfirm={(collected, remember) => { void executeRevoke(collected, remember); }}
              onCancel={() => { revokeCancelRevRef.current += 1; setShowRevokeSecretModal(false); setRevokeError(''); }}
              errorMessage={revokeError}
              thresholds={revokePrep.account?.thresholds}
              signers={revokePrep.account?.signers || []}
              operationType="bumpSequence"
              requiredThreshold={revokePrep.requiredThreshold}
              isProcessing={revoking}
              account={revokePrep.account}
              accountId={revokePrep.sourceAccountId}
              network={revokePrep.network}
            />
          )}
          {isSubmitUnclear && (
            <div role="alert" className="border border-orange-400 bg-orange-50 dark:border-orange-700 dark:bg-orange-900/30 text-sm text-orange-900 dark:text-orange-100 rounded-sm p-3 space-y-1" data-testid="job-submit-unclear">
              <div className="font-semibold">{t('multisig:detail.submitUnclear.title')}</div>
              <p className="text-xs">{t('multisig:detail.submitUnclear.body')}</p>
              {submitError && (
                <p className="text-xs opacity-80 break-all">{t('multisig:detail.submitUnclear.reason', { reason: submitError })}</p>
              )}
            </div>
          )}
          {jobShowsSubmitError && (
            <div className="border border-red-400 bg-red-50 dark:bg-red-900/30 text-xs text-red-800 dark:text-red-200 rounded-sm p-2 space-y-1" data-testid="job-submit-error">
              <div>{submitErrorEarlier
                ? t('multisig:detail.submitFailedEarlier', { reason: submitError })
                : t('multisig:detail.submitFailed', { reason: submitError })}</div>
              {liquiditySubmitText(job.submittedResult) && (
                <div data-testid="job-submit-liquidity-error">{liquiditySubmitText(job.submittedResult)}</div>
              )}
              {!liquiditySubmitText(job.submittedResult) && lowReserveText(job.submittedResult) && (
                <div data-testid="job-submit-low-reserve">{lowReserveText(job.submittedResult)}</div>
              )}
              {submitResultCodes && (
                <div className="font-mono break-all">
                  {JSON.stringify(submitResultCodes)}
                </div>
              )}
              {!submitResultCodes && (
                <div className="text-gray-700 dark:text-gray-300">
                  {t('multisig:detail.submitNoExtras', 'Keine weiteren Fehlerdetails verfügbar.')}
                </div>
              )}
            </div>
          )}

          <div className="border rounded-sm p-3">
            <div className="flex items-center justify-between mb-1">
              <h2 className="font-semibold text-sm">{t('multisig:detail.xdr.title')}</h2>
              <button
                type="button"
                className="text-xs px-2 py-1 rounded-sm border border-blue-200 text-blue-700 dark:text-blue-200 dark:border-blue-700 hover:bg-blue-50 dark:hover:bg-blue-900"
                onClick={() => {
                  try {
                    navigator.clipboard.writeText(jobTxXdr(job));
                    setInfo(t('multisig:detail.xdr.copy.success'));
                  } catch {
                    setError(t('multisig:detail.xdr.copy.error'));
                  }
                }}
              >
                {t('multisig:detail.xdr.copy')}
              </button>
            </div>
            <p className="text-xs text-gray-700 dark:text-gray-300 mb-2">{t('multisig:detail.xdr.hint')}</p>
            <textarea className="w-full h-32 text-xs font-mono bg-gray-50 dark:bg-gray-900 border rounded-sm px-2 py-1" readOnly value={jobTxXdr(job)} />
          </div>

          {/* Abgeschlossene Jobs (auch veraltete/abgelaufene) und Jobs mit unklarem Sendeergebnis
              (F-2) nehmen keine Signaturen mehr an. */}
          {!signingClosed && (
            <div className="border rounded-sm p-3 space-y-2">
              <div>
                <h3 className="font-semibold text-sm">{t('multisig:detail.signedXdr.title')}</h3>
                <p className="text-xs text-gray-700 dark:text-gray-300">{t('multisig:detail.signedXdr.hint')}</p>
              </div>
              <textarea
                className="w-full h-24 text-xs font-mono bg-gray-50 dark:bg-gray-900 border rounded-sm px-2 py-1"
                placeholder={t('multisig:detail.signedXdr.label')}
                value={importXdr}
                disabled={signFlow.busy}
                onChange={(e) => setImportXdr(e.target.value)}
              />
              <button
                type="button"
                className="px-4 py-2 rounded-sm bg-blue-600 text-white disabled:opacity-50"
                onClick={handleMerge}
                disabled={importing || loading || signFlow.busy || !importXdr.trim() || importBlocked || jobNetworkMismatch}
              >
                {importing ? t('common:common.loading') : t('multisig:detail.signedXdr.submit')}
              </button>
              {importBlocked && (
                <p className="text-xs text-red-800 dark:text-red-200" data-testid="job-import-blocked">
                  {outcome
                    ? t('multisig:detail.outcomeOpen')
                    : (job?.ledgerCheckPending === true || job?.liveCheckIncomplete === true)
                    ? t('multisig:detail.signedXdr.blockedCheckHint')
                    : integrityBlocked
                    ? t('multisig:detail.signedXdr.blockedIntegrityHint')
                    : ownAccountBlocked
                    ? t('multisig:detail.signedXdr.blockedOwnAccountHint', 'Import gesperrt, weil eine Operation von deinem aktuellen Konto ausgeführt wird.')
                    : t('multisig:detail.signedXdr.blockedHint', 'Zuerst die Warnungen bei den Transaktionsoperationen oben bestätigen.')}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default MultisigJobDetail;
