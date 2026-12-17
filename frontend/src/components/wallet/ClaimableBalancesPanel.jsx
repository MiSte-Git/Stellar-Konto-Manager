import React from 'react';
import { getNetworkConfig, passphraseFor } from '../../config/networks.js';
import { useTranslation } from 'react-i18next';

import SecretKeyModal from '../SecretKeyModal.jsx';
import MultisigPrepareDialog from '../MultisigPrepareDialog.jsx';
import BatchConvertDialog from './BatchConvertDialog.jsx';
import { createMultisigJobFromXdr } from '../../utils/multisigApi.js';
import { assetLabel } from '../../utils/stellar/batchConvert.js';
import { needsMultipleSignatures } from '../../utils/stellar/isMultisigAccount.js';
import { useSettings } from '../../utils/useSettings.js';
import { getHorizonServerForNetwork } from '../../utils/stellar/stellarUtils.js';
import { assertFlowNetwork, NETWORK_CHANGED_CODE } from '../../utils/globalNetwork.js';
import { shortenAddress } from '../../utils/stellar/walletSummary.js';
import { isDustAmount, looksLikeNativeCode } from '../../utils/stellar/activity.js';
import { DustBadge, FakeNativeBadge } from './ActivityWarnings.jsx';
import { resolveFeePerOp } from '../../utils/stellar/fees.js';
import { AmbiguousSubmitResultError } from '../../utils/stellar/submitTransactionSafely.js';
import { adjustedAccount, guardedSubmit, guardedUnsignedBuild, SendBlockedError } from '../../utils/submitGuard/guardedSubmit.js';
import { useAccountSendBlock } from '../../utils/submitGuard/useAccountSendBlock.js';
import AccountSendGuardNotice from './AccountSendGuardNotice.jsx';
import SendLockWaiting from './SendLockWaiting.jsx';
import { blockIfIdentityMode } from '../../utils/identityWriteGuard.js';
import { LOAD_IN_LOCK_TIMEOUT_MS } from '../../utils/submitGuard/loadTimeout.js';
import { getRequiredThreshold } from '../../utils/getRequiredThreshold.js';
import { formatErrorForUi } from '../../utils/formatErrorForUi.js';
import { getLockEpoch, rememberAfterSuccess } from '../../utils/sessionSecrets.js';
import { assertHorizonNetwork, collectEffectiveSigners } from '../../utils/multisig/jobRevocation.js';
import {
  buildClaimTx,
  claimableBalanceExists,
  claimJobTimeoutSeconds,
  classifyClaimableBalances,
  fetchClaimableBalances,
  getHiddenClaimableIds,
  setHiddenClaimableIds,
} from '../../utils/stellar/claimableBalances.js';
import { txHashHex } from '../../utils/stellar/txHash.js';
import { attachSignatures } from '../../utils/signers/signTransaction.js';
import useOperationGuard from '../../utils/useOperationGuard.js';

const TRUSTLINE_RESERVE_XLM = 0.5;

// Abbruch im Lock mit fertigem Text (nicht einloesbar, Gewicht reicht nicht): nichts gesendet.
class ClaimAbort extends Error {}
// Gruende, bei denen der Statuskasten den Ausweg zeigt: Signatur-Dialog schliessen.
const CLOSE_ON = ['blocked', 'pinConsumed', 'badSeq', 'lockCancelled'];

const cardCls = 'rounded-2xl border border-gray-200 bg-white shadow-xs dark:border-gray-700 dark:bg-gray-800/70';
const linkBtnCls =
  'rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:text-blue-800 ' +
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-blue-300 dark:hover:bg-gray-700 dark:hover:text-blue-200';

function needsTrustline(item) {
  return !item.asset.isNative && !item.hasTrustline && !item.isIssuer;
}

/**
 * Claimable Balances des geladenen Kontos: anzeigen, ausblenden, einloesen.
 * @param {{ publicKey: string, account: object, network: 'PUBLIC'|'TESTNET', available: number, fmt: Function, locale?: string, reloadToken?: number, onClaimed?: () => void }} props
 */
export default function ClaimableBalancesPanel({ publicKey, account, network, available, fmt, locale, reloadToken = 0, onClaimed }) {
  // Betraege als Text an fmt, damit sie exakt bleiben (Tausendertrenner, 26.11.)
  const amt = (v) => (fmt ? fmt(v, { min: 0, max: 7 }) : String(v ?? ''));
  const { t } = useTranslation(['wallet', 'common', 'secretKey']);
  const isTestnet = network === 'TESTNET';
  const networkPassphrase = passphraseFor(network);

  const [records, setRecords] = React.useState([]);
  const [truncated, setTruncated] = React.useState(false);
  const [loadError, setLoadError] = React.useState('');
  const [hiddenIds, setHiddenIds] = React.useState(() => getHiddenClaimableIds(network, publicKey));
  const [showHidden, setShowHidden] = React.useState(false);
  const [showNoTrust, setShowNoTrust] = React.useState(false);
  const [claimItem, setClaimItem] = React.useState(null);
  const [claiming, setClaiming] = React.useState(false);
  // Buendel 5 Teil A: Einloesen oder Job bauen laeuft: vor dem Verlassen nachfragen
  useOperationGuard(claiming);
  const [claimError, setClaimError] = React.useState('');
  const [info, setInfo] = React.useState('');
  const inFlightRef = React.useRef(false);
  // Warten am Sende-Lock (anderer Tab sendet): Anzeige und Abbruch. Ein Controller je Vorgang.
  const [lockWaiting, setLockWaiting] = React.useState(false);
  const lockAbortRef = React.useRef(null);
  const cancelWaiting = () => { lockAbortRef.current?.abort(); };
  // Steht das Panel noch? Ausgehaengt wird kein Job mehr angelegt und nichts gemerkt (AGENTS.md Regel 10, Review AB-5/AB-6).
  const mountedRef = React.useRef(true);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; lockAbortRef.current?.abort(); };
  }, []);
  const [preparedJob, setPreparedJob] = React.useState(null);
  const [showBatch, setShowBatch] = React.useState(false);
  const { multisigTimeoutSeconds } = useSettings();
  // Sammel-Tausch (Einloesen, Trustline, Path Payment): Medium-Schwelle. Job-Weg, Fee fuer spaeteres
  // Einreichen und Job-Hinweise nur, wenn kein einzelner Signer sie erreicht (ADR 0007).
  const batchMultisig = needsMultipleSignatures(account, Math.max(
    getRequiredThreshold('claimClaimableBalance', account?.thresholds),
    getRequiredThreshold('changeTrust', account?.thresholds),
  ));
  // Unklarer Sendestatus des Kontos (aus jedem Sendeweg, auch nach Neuladen): sperrt das Einloesen
  // und den Sammel-Tausch; Freigabe nur ueber Horizon. Der Sammel-Tausch teilt diese Instanz.
  const sendGuard = useAccountSendBlock({
    network,
    account: publicKey,
    onApplied: () => onClaimed?.(),
    onNotApplied: () => onClaimed?.(),
  });
  const sendBlocked = !!sendGuard.block;

  React.useEffect(() => {
    setHiddenIds(getHiddenClaimableIds(network, publicKey));
  }, [network, publicKey]);

  React.useEffect(() => {
    if (!publicKey) return undefined;
    let cancelled = false;
    setLoadError('');
    fetchClaimableBalances(getHorizonServerForNetwork(network), publicKey)
      .then(({ records: recs, truncated: trunc }) => {
        if (cancelled) return;
        setRecords(recs);
        setTruncated(trunc);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[SKM] claimable balances could not be loaded', err);
        setRecords([]);
        setLoadError(t('wallet:claimable.loadError'));
      });
    return () => { cancelled = true; };
  }, [publicKey, network, reloadToken, t]);


  const items = React.useMemo(() => classifyClaimableBalances(records, account), [records, account]);
  const visible = items.filter((it) => showHidden || !hiddenIds.includes(it.id));
  const known = visible.filter((it) => !needsTrustline(it));
  const noTrust = visible.filter((it) => needsTrustline(it));
  const hiddenCount = items.filter((it) => hiddenIds.includes(it.id)).length;
  // Batch-Convert lohnt sich erst ab mehreren Eintraegen; ausgeblendete zaehlen mit,
  // gerade unerwuenschte Token sollen sich so in ein gewaehltes Asset umwandeln lassen.
  const batchItems = items
    .filter((it) => it.claimableNow && !it.isIssuer)
    .map((it) => ({ ...it, hidden: hiddenIds.includes(it.id) }));

  const toggleHidden = (id) => {
    const next = hiddenIds.includes(id) ? hiddenIds.filter((v) => v !== id) : [...hiddenIds, id];
    setHiddenIds(next);
    setHiddenClaimableIds(network, publicKey, next);
  };

  const formatDate = (sec) => {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(sec * 1000));
    } catch {
      return new Date(sec * 1000).toISOString();
    }
  };

  const reserveOk = (item) => {
    if (!needsTrustline(item) || Number(available || 0) >= TRUSTLINE_RESERVE_XLM) return true;
    setClaimError(t('wallet:claimable.insufficientReserve', {
      reserve: TRUSTLINE_RESERVE_XLM,
      available: fmt ? fmt(Number(available || 0), { min: 2, max: 7 }) : String(available || 0),
    }));
    return false;
  };

  // Im Identitaetsmodus signiert das Basiskonto: erst der Hinweis zum Wechsel (Buendel 3).
  const startClaim = (item) => {
    if (blockIfIdentityMode()) return;
    setInfo('');
    setClaimError('');
    if (sendGuard.block) {
      setClaimError(t('common:payment.send.ambiguousResult.blockedReason.blocked'));
      return;
    }
    if (!item.claimableNow || item.blockedReason || !reserveOk(item)) return;
    setClaimItem(item);
  };

  // Multisig: unsignierte Transaktion als Job anlegen, die anderen Signer signieren auf der Webseite.
  const prepareJob = async (item) => {
    if (inFlightRef.current || blockIfIdentityMode()) return;
    setInfo('');
    setClaimError('');
    if (!item.claimableNow || item.blockedReason || !reserveOk(item)) return;
    const timeoutSeconds = claimJobTimeoutSeconds(item, multisigTimeoutSeconds);
    if (timeoutSeconds == null) {
      setClaimError(t('wallet:claimable.tooLittleTime'));
      return;
    }
    inFlightRef.current = true;
    const controller = new AbortController();
    lockAbortRef.current = controller;
    try {
      setClaiming(true);
      // Explizites Netz wie die Passphrase (Default-Pfad wuerde localStorage lesen).
      const server = getHorizonServerForNetwork(network);
      await assertHorizonNetwork(server, networkPassphrase);
      // Wird erst spaeter eingereicht, konkurriert aber mit unklaren oder gepinnten Transaktionen
      // des Kontos: Sperre und Pin gelten schon beim Bauen (guardedUnsignedBuild, im Sende-Lock).
      const { tx, current } = await guardedUnsignedBuild({
        network,
        account: publicKey,
        signal: controller.signal,
        onWaiting: () => setLockWaiting(true),
        buildTimeoutMs: LOAD_IN_LOCK_TIMEOUT_MS,
        build: async ({ adjustAccount }) => {
          setLockWaiting(false);
          const fresh = await server.loadAccount(publicKey);
          const [cur] = classifyClaimableBalances(records.filter((r) => r.id === item.id), fresh);
          if (!cur || !cur.claimableNow || cur.blockedReason) {
            throw new ClaimAbort(t(cur?.blockedReason ? `wallet:claimable.blocked.${cur.blockedReason}` : 'wallet:claimable.notClaimable'));
          }
          // Wird erst spaeter eingereicht: Gebuehrenstufe Schnell (siehe fees.js)
          const fee = await resolveFeePerOp(server, { deferred: true });
          return { tx: buildClaimTx({ account: adjustedAccount(fresh, adjustAccount), item: cur, fee, networkPassphrase, timeoutSeconds }), current: cur };
        },
      });
      // Zwischen Bau und hier: ausgehaengt oder abgebrochen, dann kein Job (Review AB-6).
      if (controller.signal.aborted || !mountedRef.current) return;
      assertFlowNetwork(network);
      const job = await createMultisigJobFromXdr({
        network: getNetworkConfig(network).backendId,
        accountId: publicKey,
        txXdr: tx.toXDR(),
      });
      setPreparedJob({
        // Review SGG-10: Hash lokal; ohne gueltige Job-ID offener Ausgang (Job vielleicht angelegt), keine ID-Zeile.
        hash: txHashHex(tx),
        xdr: job.xdr,
        outcomeNoId: !!job.outcomeOpen,
        // Unsigniert angelegt, das Backend sendet hier nicht; Status trotzdem aus der Antwort (R-2).
        status: job.status,
        submitReason: job.submitReason,
        summary: {
          title: t('multisig:prepare.title'),
          subtitle: t('multisig:prepare.subtitle'),
          items: [
            { label: t('wallet:claimable.jobSource'), value: publicKey },
            { label: t('wallet:claimable.jobClaim'), value: `${amt(current.amount)} ${assetLabel(current.asset, shortenAddress)}` },
            needsTrustline(current) ? { label: t('wallet:claimable.jobTrustline'), value: assetLabel(current.asset, shortenAddress) } : null,
            { label: t('wallet:claimable.jobNetwork'), value: isTestnet ? 'Testnet' : 'Mainnet' },
            job.outcomeOpen ? null : { label: t('multisig:detail.idLabel', 'Job-ID'), value: job.id },
            { label: t('wallet:claimable.jobNoteLabel'), value: t('wallet:claimable.jobHint') },
          ].filter(Boolean),
        },
      });
    } catch (e) {
      if (e instanceof ClaimAbort) {
        setClaimError(e.message);
      } else if (e instanceof SendBlockedError) {
        sendGuard.bump();
        setClaimError(t(`common:payment.send.ambiguousResult.unsignedBlockedReason.${e.reason}`));
      } else {
        console.error('[SKM] claimable balance job creation failed', e);
        setClaimError(describeError(e));
      }
    } finally {
      if (lockAbortRef.current === controller) lockAbortRef.current = null;
      setLockWaiting(false);
      inFlightRef.current = false;
      setClaiming(false);
    }
  };

  const describeError = (e) => {
    if (e instanceof AmbiguousSubmitResultError) return t('wallet:claimable.ambiguous', { hash: e.hash });
    if (e?.code === 'network_mismatch') return t('wallet:claimable.networkMismatch');
    if (e?.code === NETWORK_CHANGED_CODE) return t(e.message);
    const codes = e?.response?.data?.extras?.result_codes;
    if (codes) return t('wallet:claimable.failed', { reason: JSON.stringify(codes) });
    return t('wallet:claimable.failed', { reason: formatErrorForUi(t, e) });
  };

  const executeClaim = async (collected, remember) => {
    if (!claimItem || inFlightRef.current) return;
    const lockEpoch = getLockEpoch();
    inFlightRef.current = true;
    const controller = new AbortController();
    lockAbortRef.current = controller;
    try {
      setClaiming(true);
      setClaimError('');
      // Explizites Netz wie die Passphrase (Default-Pfad wuerde localStorage lesen).
      const server = getHorizonServerForNetwork(network);
      await assertHorizonNetwork(server, networkPassphrase);
      // Gesendet wird nach den Regeln der Sammelzahlung (guardedSubmit): exklusiv pro Netz, gesperrt
      // bei unklarem Eintrag des Kontos (aus jedem Sendeweg), Eintrag vor dem Submit, Pin der
      // Sequence nach "nicht ausgefuehrt". Frisch laden im Lock: Signer, Thresholds und Trustlines
      // koennen sich geaendert haben.
      const { res, built, hash: txHash } = await guardedSubmit({
        network,
        account: publicKey,
        server,
        networkPassphrase,
        // Kein Zahlungsziel (claimClaimableBalance, changeTrust): keine Memo-Pruefung (SEP-29).
        skipMemoRequiredCheck: true,
        signal: controller.signal,
        onWaiting: () => setLockWaiting(true),
        buildTimeoutMs: LOAD_IN_LOCK_TIMEOUT_MS,
        buildTx: async ({ adjustAccount }) => {
          setLockWaiting(false);
          const fresh = await server.loadAccount(publicKey);
          // Schon eingeloest (zweiter Versuch, anderer Tab, Absender hat zurueckgeholt)? Dann nicht
          // senden, sonst kostet der fehlschlagende Versuch nur die Fee (Reste Sendeschutz).
          if (await claimableBalanceExists(server, claimItem.id) === false) {
            throw new ClaimAbort(t('wallet:claimable.alreadyClaimed'));
          }
          const [cur] = classifyClaimableBalances(records.filter((r) => r.id === claimItem.id), fresh);
          if (!cur || !cur.claimableNow || cur.blockedReason) {
            throw new ClaimAbort(t(cur?.blockedReason ? `wallet:claimable.blocked.${cur.blockedReason}` : 'wallet:claimable.notClaimable'));
          }
          const withTrustline = needsTrustline(cur);
          const required = Math.max(
            getRequiredThreshold('claimClaimableBalance', fresh?.thresholds),
            withTrustline ? getRequiredThreshold('changeTrust', fresh?.thresholds) : 0
          );
          const { signers, weight } = collectEffectiveSigners(collected, fresh?.signers);
          if (!signers.length || weight < required) {
            // Job-Hinweis nur, wenn fuer diese Balance kein einzelner Signer reicht (Low, mit Trustline Medium).
            throw new ClaimAbort(t(needsMultipleSignatures(fresh, required) ? 'wallet:claimable.insufficientWeightJob' : 'wallet:claimable.insufficientWeight', { required }));
          }
          const fee = await resolveFeePerOp(server);
          const tx = buildClaimTx({ account: adjustedAccount(fresh, adjustAccount), item: cur, fee, networkPassphrase });
          // Nach den Horizon-Aufrufen: gilt das Netz des Ablaufs noch?
          assertFlowNetwork(network);
          attachSignatures(tx, signers);
          return { tx, item: cur };
        },
        entryData: ({ item: cur }) => ({
          origin: 'claimable',
          summary: { action: t('wallet:claimable.guardAction', { amount: amt(cur.amount), code: cur.asset.code }) },
        }),
      });
      const item = built.item;
      const hash = res?.hash || res?.id || txHash;
      sendGuard.bump();
      setClaimItem(null);
      setInfo(t('wallet:claimable.success', { amount: amt(item.amount), code: item.asset.code, hash }));
      // Erst nach erfolgreicher Signatur und Einreichung merken, und nur, solange das Panel steht (Review AB-5)
      if (mountedRef.current && await rememberAfterSuccess(publicKey, collected, remember, network, lockEpoch) === 'insecure') {
        setClaimError(t('secretKey:remember.insecureContextError'));
      }
      onClaimed?.();
    } catch (e) {
      if (e instanceof ClaimAbort) {
        setClaimError(e.message);
        return;
      }
      sendGuard.bump();
      if (e instanceof SendBlockedError) {
        // Gesperrt: Der Statuskasten zeigt Status und Ausweg, der Signatur-Dialog schliesst.
        setClaimError(t(`common:payment.send.ambiguousResult.blockedReason.${e.reason}`));
        if (CLOSE_ON.includes(e.reason)) setClaimItem(null);
        return;
      }
      console.error('[SKM] claim claimable balance failed', e);
      setClaimError(describeError(e));
      // Ergebnis unklar: kein sofortiges zweites Senden (der Eintrag sperrt das Konto bis Horizon
      // den Ausgang zeigt). Dialog schliessen und neu laden.
      if (e instanceof AmbiguousSubmitResultError) {
        setClaimItem(null);
        onClaimed?.();
      }
    } finally {
      if (lockAbortRef.current === controller) lockAbortRef.current = null;
      setLockWaiting(false);
      inFlightRef.current = false;
      setClaiming(false);
    }
  };

  if (!publicKey) return null;

  // Noetige Schwelle fuer genau diese Balance: Einloesen ist Low, mit neuer Trustline Medium.
  const requiredFor = (item) => Math.max(
    getRequiredThreshold('claimClaimableBalance', account?.thresholds),
    needsTrustline(item) ? getRequiredThreshold('changeTrust', account?.thresholds) : 0
  );

  const renderItem = (item) => {
    const hidden = hiddenIds.includes(item.id);
    // Job nur anbieten, wenn kein einzelner Signer die Schwelle allein erreicht.
    const offerJob = needsMultipleSignatures(account, requiredFor(item));
    return (
      <li key={item.id} className="flex flex-wrap items-center gap-3 px-5 py-3" data-testid="claimable-item" data-claimable-id={item.id}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-gray-900 dark:text-white">
            <span className="tabular-nums">{amt(item.amount)}</span>
            <span className="truncate">{item.asset.code}</span>
            {!item.asset.isNative && looksLikeNativeCode({ code: item.asset.code, isNative: false }) && <FakeNativeBadge />}
            {isDustAmount(item.asset, item.amount) && <DustBadge />}
          </div>
          <div className="truncate font-mono text-xs text-gray-500 dark:text-gray-400">
            {!item.asset.isNative && (
              <span title={item.asset.issuer}>{t('wallet:claimable.issuer', { issuer: shortenAddress(item.asset.issuer) })} · </span>
            )}
            {item.sponsor && <span title={item.sponsor}>{t('wallet:claimable.from', { account: shortenAddress(item.sponsor) })}</span>}
          </div>
          <div className="text-xs text-gray-500 dark:text-gray-400">
            {!item.claimableNow && <span className="font-medium text-gray-700 dark:text-gray-300">{t('wallet:claimable.notClaimable')} </span>}
            {item.claimableNow && item.blockedReason && <span className="font-medium text-gray-700 dark:text-gray-300">{t(`wallet:claimable.blocked.${item.blockedReason}`)} </span>}
            {item.window?.unconditional && t('wallet:claimable.noDeadline')}
            {item.window?.from != null && t('wallet:claimable.fromDate', { date: formatDate(item.window.from) })}
            {item.window?.from != null && item.window?.until != null && ' '}
            {item.window?.until != null && t('wallet:claimable.until', { date: formatDate(item.window.until) })}
            {item.window?.complex && t('wallet:claimable.complexConditions')}
            {needsTrustline(item) && <span> {t('wallet:claimable.withTrustline', { code: item.asset.code })}</span>}
          </div>
          {item.senderClaimant && (
            <div className="text-xs text-amber-800 dark:text-amber-300" data-testid="claimable-sender-claimant">
              {t(item.senderClaimant.unconditional ? 'wallet:claimable.senderReclaimAny' : 'wallet:claimable.senderReclaimLater')}
            </div>
          )}
          {item.window?.complex && (
            <details className="text-xs text-gray-500 dark:text-gray-400" data-testid="claimable-conditions">
              <summary className="cursor-pointer">{t('wallet:claimable.conditionsDetails')}</summary>
              <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all font-mono">{JSON.stringify(item.predicate, null, 2)}</pre>
            </details>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" className={linkBtnCls} onClick={() => toggleHidden(item.id)}>
            {hidden ? t('wallet:claimable.unhide') : t('wallet:claimable.hide')}
          </button>
          {offerJob && (
            <button
              type="button"
              onClick={() => { void prepareJob(item); }}
              disabled={!item.claimableNow || !!item.blockedReason || claiming || sendBlocked}
              className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:border-blue-700 dark:bg-gray-900 dark:text-blue-200"
            >
              {t('wallet:claimable.prepareJob')}
            </button>
          )}
          <button
            type="button"
            onClick={() => startClaim(item)}
            disabled={!item.claimableNow || !!item.blockedReason || claiming || sendBlocked}
            className="rounded-lg border-0 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {t('wallet:claimable.claim')}
          </button>
        </div>
      </li>
    );
  };

  return (
    <section className={`${cardCls} mt-4 overflow-hidden`} data-testid="wallet-home-claimable">
      <div className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-3 dark:border-gray-700">
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
          {t('wallet:claimable.title')}
          <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">
            {items.length}
          </span>
        </h2>
        <div className="flex items-center gap-1">
          {hiddenCount > 0 && (
            <button type="button" className={linkBtnCls} onClick={() => setShowHidden((v) => !v)}>
              {showHidden ? t('wallet:claimable.hideHidden') : t('wallet:claimable.showHidden', { count: hiddenCount })}
            </button>
          )}
          {batchItems.length >= 2 && (
            <button
              type="button"
              onClick={() => { if (blockIfIdentityMode()) return; setInfo(''); setClaimError(''); setShowBatch(true); }}
              className="rounded-lg border-0 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              {t('wallet:batchConvert.button', { count: batchItems.length })}
            </button>
          )}
        </div>
      </div>
      <p className="px-5 pt-3 text-xs text-gray-600 dark:text-gray-300">{t('wallet:claimable.intro')}</p>
      {items.length > 0 && (
        <p className="px-5 pt-1 text-xs text-gray-600 dark:text-gray-300" data-testid="claimable-unsolicited">
          {t('wallet:claimable.unsolicitedNote')}
        </p>
      )}
      {!showBatch && <div className="px-5 pt-3 empty:hidden"><AccountSendGuardNotice guard={sendGuard} network={network} /></div>}
      {/* Im SecretKeyModal steht der Hinweis dort; hier fuer den Job (ohne Modal). */}
      <div className="px-5 pt-2 empty:hidden"><SendLockWaiting waiting={lockWaiting && !claimItem} onCancel={cancelWaiting} /></div>
      {info && <p role="status" className="px-5 pt-2 text-xs text-green-700 dark:text-green-400 break-all">{info}</p>}
      {claimError && !claimItem && <p role="alert" className="px-5 pt-2 text-xs text-red-700 dark:text-red-300">{claimError}</p>}
      {loadError && <p className="px-5 pt-2 text-xs text-red-700 dark:text-red-300">{loadError}</p>}

      {items.length === 0 && !loadError && (
        <p className="px-5 py-3 text-xs text-gray-500 dark:text-gray-400" data-testid="claimable-empty">{t('wallet:claimable.empty')}</p>
      )}

      {known.length > 0 && <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700/70">{known.map(renderItem)}</ul>}

      {noTrust.length > 0 && (
        <div className="mt-2 border-t border-gray-100 dark:border-gray-700/70">
          <div className="px-5 py-2.5">
            {/* Aufklappen per Pfeil wie bei den Assets (Wunsch Michael 13.11.) */}
            <button
              type="button"
              aria-expanded={showNoTrust}
              onClick={() => setShowNoTrust((v) => !v)}
              className="inline-flex items-center gap-2 rounded-md border-0 bg-transparent p-0 text-xs font-semibold text-gray-700 hover:text-blue-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-gray-200 dark:hover:text-blue-300"
              data-testid="claimable-notrust-toggle"
            >
              <span aria-hidden="true" className={`inline-block transition-transform ${showNoTrust ? 'rotate-90' : ''}`}>▸</span>
              {t('wallet:claimable.noTrustTitle', { count: noTrust.length })}
            </button>
          </div>
          {showNoTrust && (
            <>
              <p className="px-5 pb-2 text-xs text-gray-600 dark:text-gray-300">{t('wallet:claimable.noTrustNote')}</p>
              <ul className="divide-y divide-gray-100 dark:divide-gray-700/70">{noTrust.map(renderItem)}</ul>
            </>
          )}
        </div>
      )}

      {truncated && <p className="px-5 py-2 text-xs text-gray-500 dark:text-gray-400">{t('wallet:claimable.truncated', { count: records.length })}</p>}
      {items.length > 0 && (
        <p className="mt-2 border-t border-gray-100 bg-gray-50 px-5 py-2.5 text-xs text-gray-500 dark:border-gray-700/70 dark:bg-gray-900/40 dark:text-gray-400">
          {t('wallet:home.tokenNote')}
        </p>
      )}

      {showBatch && (
        <BatchConvertDialog
          publicKey={publicKey}
          account={account}
          network={network}
          available={available}
          items={batchItems}
          multisig={batchMultisig}
          multisigTimeoutSeconds={multisigTimeoutSeconds}
          fmt={fmt}
          onClose={() => setShowBatch(false)}
          onDone={() => onClaimed?.()}
          sendGuard={sendGuard}
        />
      )}

      {preparedJob && (
        <MultisigPrepareDialog
          open={!!preparedJob}
          onClose={() => setPreparedJob(null)}
          hash={preparedJob.hash}
          xdr={preparedJob.xdr}
          summary={preparedJob.summary}
          jobStatus={preparedJob.status}
          submitReason={preparedJob.submitReason}
          outcomeNoId={!!preparedJob.outcomeNoId}
        />
      )}

      {claimItem && (
        <SecretKeyModal
          onConfirm={(collected, remember) => { void executeClaim(collected, remember); }}
          network={network}
          onCancel={() => {
            // Beendet das Warten am Lock: danach wird nichts gesendet. Ein laufender POST bleibt.
            cancelWaiting();
            setClaimItem(null);
            setClaimError('');
          }}
          errorMessage={claimError}
          thresholds={account?.thresholds}
          signers={account?.signers || []}
          operationType={needsTrustline(claimItem) ? 'changeTrust' : 'claimClaimableBalance'}
          requiredThreshold={Math.max(
            getRequiredThreshold('claimClaimableBalance', account?.thresholds),
            needsTrustline(claimItem) ? getRequiredThreshold('changeTrust', account?.thresholds) : 0
          )}
          isProcessing={claiming}
          waitingForLock={lockWaiting}
          account={account}
        />
      )}
    </section>
  );
}
