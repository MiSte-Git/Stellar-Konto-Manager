// src/components/SecretKeyModal.jsx
import React, { useMemo, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { validateSecretKey } from '../utils/stellar/stellarUtils';
import { isInteractiveSigner, isMultisigAccount as isMultisigAccountRule } from '../utils/signers/signerRules.js';
import { formatErrorForUi } from '../utils/formatErrorForUi.js';
import SendLockWaiting from './wallet/SendLockWaiting.jsx';
import { keypairFromSecret } from '../utils/signers/keyMaterial.js';
import { getRememberedSecretsFor, SESSION_LOCKED_EVENT } from '../utils/sessionSecrets.js';
import DialogShell, { DialogCloseButton } from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import { useStallRelease } from './ui/useStallRelease.js';

function SecretKeyModal({
  onConfirm,
  onCancel,
  errorMessage,
  thresholds = null,
  signers = [],
  forceSignerCount = null,
  operationType = '',
  requiredThreshold = 0,
  isProcessing = false,
  account = null,
  initialCollectAllSignaturesLocally = false,
  onBackToSelection = null,
  secretContext = '',
  initialSecretValues = [],
  allowRememberSession = true,
  // Optionaler Hinweis unter dem Titel, z.B. fuer welches Konto der Key gebraucht wird.
  subtitle = '',
  // Konto, fuer das signiert wird. Ohne Angabe aus account (Horizon: id/account_id).
  accountId = '',
  // Der Vorgang wartet auf einen anderen Sendevorgang (Sende-Lock). "Abbrechen" beendet das Warten.
  waitingForLock = false,
  // Netz des Ablaufs. Gemerkte Keys werden nur vorbelegt, wenn es das aktuelle Netz ist. Ohne Angabe das
  // aktuelle Netz.
  network = undefined,
  // Nur dieser Signer zaehlt (Felder, Pruefung, Vorbelegung), z. B. die Sammelzahlung, die den Master-Key verlangt.
  onlySignerKey = '',
}) {
  const { t } = useTranslation(['secretKey', 'trustline', 'common', 'publicKey']);
  const [secretInputs, setSecretInputs] = useState(
    () => initialSecretValues.length > 0 ? initialSecretValues : ['']
  );
  const [showSecret, setShowSecret] = useState(false);
  const [rememberSession, setRememberSession] = useState(true);
  const [error, setError] = useState(errorMessage || '');
  const [showInfo, setShowInfo] = useState(false);
  const accountData = useMemo(() => {
    if (account?.signers || account?.thresholds) return account;
    if (Array.isArray(signers) || thresholds) return { signers, thresholds };
    return null;
  }, [account, signers, thresholds]);
  const masterPublicKey = useMemo(
    () => accountData?.account_id || accountData?.id || accountData?.accountId || '',
    [accountData]
  );
  const displayAccountId = String(accountId || masterPublicKey || '').trim();
  const allSigners = useMemo(() => {
    const src = Array.isArray(accountData?.signers) ? accountData.signers : signers;
    return Array.isArray(src) ? [...src] : [];
  }, [accountData, signers]);
  const sortedSigners = useMemo(() => {
    const normalized = allSigners
      .map((s) => ({
        publicKey: s.public_key || s.key || s.publicKey,
        weight: Number(s.weight || 0),
        isMaster: masterPublicKey && (s.public_key === masterPublicKey || s.key === masterPublicKey || s.publicKey === masterPublicKey),
      }))
      .filter((s) => !!s.publicKey);
    const masterList = normalized.filter((s) => s.isMaster);
    const active = normalized.filter((s) => !s.isMaster && (s.weight || 0) > 0).sort((a, b) => (b.weight || 0) - (a.weight || 0));
    const disabled = normalized.filter((s) => (s.weight || 0) <= 0 && !s.isMaster);
    return [...masterList, ...active, ...disabled];
  }, [allSigners, masterPublicKey]);
  const masterWeight = useMemo(() => {
    const master = sortedSigners.find((s) => s.isMaster);
    return Number(master?.weight || 0);
  }, [sortedSigners]);
  const effectiveSigners = useMemo(() => {
    // Nur Signer, die interaktiv signieren koennen: Hash- und Pre-Auth-Signer zaehlen weder fuer die
    // Zahl der Eingabefelder noch fuer das Gewicht (signerRules.js).
    const base = allSigners
      .filter((s) => !!(s?.public_key || s?.key || s?.publicKey) && isInteractiveSigner(s))
      .map((s) => ({ public_key: s.public_key || s.key || s.publicKey, weight: Number(s.weight || 0) }))
      .filter((s) => (s.weight || 0) > 0);
    let filtered = base;
    if (secretContext === 'job' && masterWeight > 0 && masterPublicKey) {
      filtered = base.filter((s) => s.public_key === masterPublicKey);
    }
    if (onlySignerKey) {
      filtered = filtered.filter((s) => s.public_key === onlySignerKey);
    }
    return [...filtered].sort((a, b) => (b.weight || 0) - (a.weight || 0));
  }, [allSigners, secretContext, masterWeight, masterPublicKey, onlySignerKey]);
  const minSignerCount = useMemo(() => {
    if (forceSignerCount && Number(forceSignerCount) > 0) {
      return Number(forceSignerCount);
    }
    if (!requiredThreshold || !effectiveSigners.length) return 1;
    let sum = 0;
    let count = 0;
    for (const s of effectiveSigners) {
      sum += Number(s.weight || 0);
      count += 1;
      if (sum >= requiredThreshold) break;
    }
    return Math.max(1, count || 1);
  }, [forceSignerCount, requiredThreshold, effectiveSigners]);

  // Eine Definition von Multisig-Konto fuer die ganze App (signerRules.js, Regel A).
  const isMultisigAccount = useMemo(() => isMultisigAccountRule(accountData), [accountData]);

  const showBackToSelection = useMemo(() => {
    return isMultisigAccount === true && typeof onBackToSelection === 'function';
  }, [isMultisigAccount, onBackToSelection]);

  const displaySigners = useMemo(() => {
    if (!sortedSigners.length) return [];
    if (secretContext === 'job') {
      if (masterWeight > 0) return sortedSigners.filter((s) => s.isMaster);
      return sortedSigners.filter((s) => (s.weight || 0) > 0);
    }
    return sortedSigners;
  }, [sortedSigners, secretContext, masterWeight]);

  const jobSignerHint = useMemo(() => {
    if (secretContext !== 'job') return '';
    if (masterWeight > 0) return t('secretKey:jobSign.masterOnly');
    return t('secretKey:jobSign.anyActive');
  }, [secretContext, masterWeight, t]);

  const thresholdLevel = useMemo(() => {
    if (operationType === 'payment') return 'med';
    if (operationType === 'setOptions') return 'high';
    if (operationType === 'changeTrust') return 'med';
    if (operationType === 'bumpSequence') return 'low';
    if (operationType === 'claimClaimableBalance') return 'low';
    return 'med';
  }, [operationType]);

  useEffect(() => {
    setSecretInputs((prev) => {
      if (prev.length >= minSignerCount) return prev.slice(0, minSignerCount);
      return [...prev, ...Array.from({ length: minSignerCount - prev.length }, () => '')];
    });
  }, [minSignerCount]);

  // Anfangsfokus im ersten Key-Feld setzt DialogShell (initialFocusRef).
  const firstSecretInputRef = useRef(null);

  // initialSecretValues resolves asynchronously in the parent (decrypting remembered
  // session secrets is itself async), so it almost never has data yet on this component's
  // first render - the useState(() => ...) lazy initializer above only ever sees the empty
  // default. Without this, a re-opened modal for an account with remembered secrets would
  // silently show empty inputs instead of prefilling them. Runs once (prefillAppliedRef)
  // rather than on every value change, and only overwrites still-empty inputs, so it can't
  // clobber a secret the user already started typing during that async window.
  //
  // Ohne initialSecretValues belegt der Dialog selbst vor: alle in dieser Sitzung gemerkten Keys der Signer,
  // die hier zaehlen (effectiveSigners: interaktiv, Gewicht > 0, im Job-Kontext ggf. nur der Master), egal
  // unter welchem Konto sie gemerkt wurden. Schwerster Signer zuerst. Ohne bekannte Signer nur der eigene
  // Key des Kontos (Einzelsignatur). Geprueft wird jeder Key wie eingetippt erst beim Bestaetigen.
  const [rememberedValues, setRememberedValues] = useState([]);
  const rememberedLookupKey = useMemo(() => {
    const keys = effectiveSigners.length
      ? effectiveSigners.map((s) => s.public_key)
      : (displayAccountId ? [displayAccountId] : []);
    return keys.join(',');
  }, [effectiveSigners, displayAccountId]);
  useEffect(() => {
    if (initialSecretValues.length || !rememberedLookupKey) return undefined;
    let cancelled = false;
    getRememberedSecretsFor(displayAccountId, rememberedLookupKey.split(','), network)
      .then((values) => { if (!cancelled && values.length) setRememberedValues(values); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [initialSecretValues.length, rememberedLookupKey, displayAccountId, network]);
  const prefillValues = initialSecretValues.length ? initialSecretValues : rememberedValues;

  // Je Feld der vorbelegte Wert und sein Public Key, damit sichtbar ist, mit welchem gemerkten Key signiert wird
  // (Review M-10). Nur Public Keys werden angezeigt; der Wert dient dem Vergleich, ob das Feld noch unveraendert ist.
  const [prefilled, setPrefilled] = useState([]);
  const secretInputsRef = useRef(secretInputs);
  secretInputsRef.current = secretInputs;
  const prefillAppliedRef = useRef(false);
  useEffect(() => {
    if (prefillAppliedRef.current || !prefillValues.length) return;
    prefillAppliedRef.current = true;
    const prev = secretInputsRef.current;
    if (!prev.some((v) => v)) {
      const next = prev.map((_, i) => prefillValues[i] || '');
      setSecretInputs(next);
      setPrefilled(next.map((value) => {
        if (!value) return null;
        try {
          return { value, publicKey: keypairFromSecret(value).publicKey() };
        } catch {
          return null;
        }
      }));
    }
    // Entschluesselte Werte nicht laenger als noetig im State halten (Review M-12).
    setRememberedValues([]);
  }, [prefillValues]);

  // Review M-2: Sperren (Schloss, Inaktivitaet) leert jeden Key im offenen Dialog, eingetippt oder vorbelegt, und
  // verhindert eine spaete Vorbelegung. Bestaetigen geht danach nur mit neu eingegebenem Key.
  const [lockedNotice, setLockedNotice] = useState(false);
  useEffect(() => {
    const onLocked = () => {
      prefillAppliedRef.current = true;
      setRememberedValues([]);
      setPrefilled([]);
      setSecretInputs((prev) => prev.map(() => ''));
      setLockedNotice(true);
    };
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, []);

  React.useEffect(() => {
    setError(errorMessage || '');
  }, [errorMessage]);

  const handleConfirm = () => {
    try {
      const collected = [];
      for (const raw of secretInputs) {
        const sec = (raw || '').trim();
        if (!sec) continue;
        try {
          validateSecretKey(sec);
        } catch {
          throw new Error('submitTransaction.failed:' + 'multisig.invalidSecret');
        }
        let kp;
        try {
          kp = keypairFromSecret(sec);
        } catch {
          throw new Error('submitTransaction.failed:' + 'multisig.invalidSecret');
        }
        const pub = kp.publicKey();
        // Derselbe Key in mehreren Feldern zaehlt nur einmal (sonst doppeltes Gewicht).
        if (collected.some((c) => c.publicKey === pub)) continue;
        if (effectiveSigners.length > 0) {
          const signerMatch = effectiveSigners.find((s) => s.public_key === pub);
          if (!signerMatch) {
            throw new Error('submitTransaction.failed:' + 'multisig.notASigner');
          }
          if ((signerMatch.weight || 0) <= 0) {
            throw new Error('submitTransaction.failed:' + 'multisig.zeroWeightSigner');
          }
          collected.push({ publicKey: pub, weight: signerMatch.weight || 0, keypair: kp });
        } else {
          // Single-Sig/Legacy-Fall: keine effektiven Signer bekannt, nur Syntax prüfen
          collected.push({ publicKey: pub, weight: 0, keypair: kp });
        }
      }
      if (!collected.length) {
        throw new Error('submitTransaction.failed:' + 'multisig.noKeysProvided');
      }
      setError('');
      onConfirm(collected, allowRememberSession && rememberSession, { collectAllSignaturesLocally: initialCollectAllSignaturesLocally }); // Callback an Eltern-Komponente
    } catch (err) {
      setError(formatErrorForUi(t, err));
    }
  };

  const currentWeight = useMemo(() => {
    if (!effectiveSigners.length) return 0;
    let sum = 0;
    const counted = new Set();
    for (const raw of secretInputs) {
      const sec = (raw || '').trim();
      if (!sec) continue;
      try {
        const kp = keypairFromSecret(sec);
        const pub = kp.publicKey();
        if (counted.has(pub)) continue;
        counted.add(pub);
        const signerMatch = effectiveSigners.find((s) => s.public_key === pub);
        if (signerMatch) sum += Number(signerMatch.weight || 0);
      } catch { /* ignore invalid while typing */ }
    }
    return sum;
  }, [secretInputs, effectiveSigners]);

  // Senden laeuft (nicht nur Warten am Lock): Schliessen zeigt den Hinweis statt zu schliessen, Freigabe nach Zeit.
  const sendingBusy = !!isProcessing && !waitingForLock;
  const sendingStalled = useStallRelease(sendingBusy);
  const sendingLocked = sendingBusy && !sendingStalled;

  // B3 (Rahmen aus ui/DialogShell.jsx, AGENTS.md Regel 10, Entscheidung Michael 23.11.): Abbrechen, X und Escape sind
  // immer bedienbar und rufen onCancel. Am Sende-Lock (waitingForLock) beendet das wie bisher das Warten. Laeuft das
  // Senden selbst (isProcessing ohne Warten), schliesst der Dialog nicht, sondern zeigt den Hinweis des Rahmens;
  // haengt es laenger als STALL_RELEASE_MS, ist Schliessen wieder frei (der Vorgang laeuft weiter). Fokus im ersten
  // Key-Feld; Bestaetigen ist nie vorfokussiert.
  return (
    <DialogShell
      title={<span className={error ? 'text-red-700 dark:text-red-400' : ''}>{t('secretKey:label', 'Secret key')}</span>}
      onClose={onCancel}
      closeDisabled={sendingLocked}
      size="lg"
      initialFocusRef={firstSecretInputRef}
      testId="secret-key-modal"
      actions={(
        <>
          {showBackToSelection && (
            // Zurueck wie Abbrechen: waehrend des Sendens Hinweis statt Wechsel (Review DF-4).
            <DialogCloseButton onAction={onBackToSelection} testId="secret-key-back">
              {t('common:option.back', 'Zurück')}
            </DialogCloseButton>
          )}
          <DialogCloseButton>
            {t('common:option.cancel', 'Abbrechen')}
          </DialogCloseButton>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isProcessing}
            className={btnClass('primary')}
          >
            {t('publicKey:submit.button', 'Submit')}
          </button>
        </>
      )}
    >
        {subtitle && (
          <div className="mb-3 text-sm text-gray-700 dark:text-gray-300 break-all" data-testid="secret-modal-subtitle">{subtitle}</div>
        )}
        {!subtitle && displayAccountId && (
          <div className="mb-3 rounded-sm border border-gray-200 bg-gray-50 p-2 text-xs dark:border-gray-700 dark:bg-gray-900" data-testid="secret-modal-account">
            <div className="text-gray-600 dark:text-gray-400">{t('secretKey:accountToSign')}</div>
            <div className="font-mono break-all text-[12px] md:text-[13px] text-gray-900 dark:text-gray-100">{displayAccountId}</div>
          </div>
        )}
        {isProcessing && (
          <div className="mb-3 text-sm text-blue-700 dark:text-blue-300">
            {t('common:main.processing')}
          </div>
        )}
        {isProcessing && waitingForLock && (
          <div className="mb-3"><SendLockWaiting waiting /></div>
        )}
        {sendingStalled && (
          <p className="mb-3 text-sm text-amber-700 dark:text-amber-300" role="status" data-testid="secret-key-stalled">
            {t('secretKey:stalled')}
          </p>
        )}
        {error && (
          <div className="text-center text-xs text-red-700 mb-2">{error}</div>
        )}

        {isMultisigAccount && (
          <div className="mb-3 flex justify-end">
            <button
              type="button"
              className="text-sm text-blue-700 dark:text-blue-300 hover:underline"
              onClick={() => setShowInfo((v) => !v)}
            >
              {showInfo ? t('secretKey:hideMultisigInfo') : t('secretKey:showMultisigInfo')}
            </button>
          </div>
        )}

        {isMultisigAccount && showInfo && (
          <>
            <div className="mb-3 rounded-sm border border-blue-100 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100 space-y-2">
              <div className="font-semibold">{t('secretKey:localFlow.title')}</div>
              <p className="text-xs mt-0.5">{t('secretKey:localFlow.body')}</p>
              <ul className="list-disc ml-4 space-y-1 text-xs mt-1">
                <li>{t('secretKey:localFlow.stepAllKeys')}</li>
                <li>{t('secretKey:localFlow.stepSend')}</li>
              </ul>
              <p className="text-[11px] mt-1 text-amber-700 dark:text-amber-300">{t('secretKey:multisigOptions.localAll.warning')}</p>
              <p className="text-[11px] text-gray-700 dark:text-gray-300">{t('secretKey:multisigInfo.masterExplanation')}</p>
            </div>
            <div className="mb-3 rounded-sm border border-gray-200 bg-gray-50 p-3 text-xs dark:border-gray-700 dark:bg-gray-900">
              <div className="flex flex-col gap-1 mb-2 text-gray-800 dark:text-gray-200">
                <div>{t('secretKey:multisigInfo.summary.multi')}</div>
                <div>{t('secretKey:multisigInfo.requiredThreshold', { level: thresholdLevel, value: requiredThreshold || 0 })}</div>
                <div>{t(`secretKey:operations.${operationType || 'unknown'}`, operationType || '')}</div>
              </div>
              <div className="flex flex-wrap gap-3 items-center">
                <span className="flex items-center gap-1">
                  <span className="font-semibold">{t('secretKey:multisigInfo.thresholdLabel')}:</span>
                  <span>{requiredThreshold || 'n/a'}</span>
                </span>
                <span className="flex items-center gap-1" title={t('secretKey:multisigInfo.masterHint')}>
                  <span className="font-semibold">{t('secretKey:multisigInfo.masterWeightLabel')}:</span>
                  <span>{Number.isFinite(masterWeight) ? masterWeight : 'n/a'}</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="font-semibold">{t('secretKey:multisigInfo.currentWeightLabel')}:</span>
                  <span>{effectiveSigners.length ? currentWeight : 'n/a'}</span>
                </span>
                {operationType && (
                  <span className="rounded-sm bg-blue-100 px-2 py-0.5 text-blue-800 dark:bg-blue-900 dark:text-blue-100 text-[11px] uppercase tracking-wide">
                    {t(`secretKey:operations.${operationType || 'unknown'}`, operationType || '')}
                  </span>
                )}
              </div>
            </div>
          </>
        )}

        {isMultisigAccount && displaySigners.length > 0 && (
          <div className="mb-3 rounded-sm border border-gray-200 bg-gray-50 p-3 text-xs dark:border-gray-700 dark:bg-gray-900">
            <div className="flex items-center justify-between mb-1 text-gray-700 dark:text-gray-300">
              <span className="font-semibold">{t('secretKey:multisigInfo.signers')}:</span>
              <span className="text-[11px] text-gray-500 dark:text-gray-400">
                {t('secretKey:multisigInfo.thresholdLabel')}: {requiredThreshold || 'n/a'}
              </span>
            </div>
            {jobSignerHint && (
              <div className="mb-2 text-[11px] text-amber-700 dark:text-amber-300">{jobSignerHint}</div>
            )}
            <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
              {displaySigners.map((s, idx) => (
                <div key={idx} className="flex justify-between text-[12px]">
                  <span className="font-mono break-all text-[12px] md:text-[13px]">
                    {s.publicKey}
                    {s.isMaster ? ` (${t('secretKey:multisigInfo.master')})` : ''}
                    {!s.isMaster && s.weight <= 0 ? ` (${t('secretKey:multisigInfo.signerDisabled')})` : ''}
                  </span>
                  <span className="ml-2 whitespace-nowrap text-gray-700 dark:text-gray-300">
                    {t('secretKey:multisigInfo.weightLabel', 'Gewichtung')}: {s.weight ?? 0}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2">
          {lockedNotice && (
            <p className="text-xs text-amber-700 dark:text-amber-300" role="status" data-testid="secret-modal-locked">
              {t('secretKey:remember.lockedCleared')}
            </p>
          )}
          {secretInputs.map((val, idx) => (
            <React.Fragment key={idx}>
              <input
                ref={idx === 0 ? firstSecretInputRef : undefined}
                type={showSecret ? 'text' : 'password'}
                value={val}
                // Review SGC-1: Waehrend der Vorgang laeuft, gelten Keys und Merken vom Bestaetigen; nichts mehr aenderbar.
                disabled={!!isProcessing}
                onChange={(e) => {
                  const next = [...secretInputs];
                  next[idx] = e.target.value;
                  setSecretInputs(next);
                }}
                placeholder={t('secretKey:placeholder', 'Enter your secret key')}
                className={`w-full px-4 py-2 border rounded-sm dark:bg-gray-700 dark:text-white ${error ? 'border-red-500 ring-1 ring-red-400' : ''}`}
              />
              {prefilled[idx] && val && prefilled[idx].value === val && (
                <p className="text-xs text-gray-600 dark:text-gray-400 break-all" data-testid="secret-prefilled">
                  {t('secretKey:remember.prefilled', { key: prefilled[idx].publicKey })}
                </p>
              )}
            </React.Fragment>
          ))}
        </div>
        {isMultisigAccount && (
          <div className="mt-2 text-xs text-amber-700 dark:text-amber-300">
            {t('secretKey:multipleSignersThresholdInfo', { threshold: requiredThreshold || 0, requiredSigners: minSignerCount })}
          </div>
        )}

        <label className="flex items-center gap-2 mt-3 text-sm">
          <input
            type="checkbox"
            checked={showSecret}
            onChange={() => setShowSecret(!showSecret)}
          />
          {t('trustline:showSecret', 'Show secret')}
        </label>
        {allowRememberSession && (
          <>
        <label className="flex items-center gap-2 mt-2 text-sm">
          <input
            type="checkbox"
            checked={rememberSession}
            disabled={!!isProcessing}
            onChange={() => setRememberSession(!rememberSession)}
          />
          {t('secretKey:remember.label', 'Remember for this session')}
        </label>
        <p className="text-xs text-gray-500 mt-1">
          {t('secretKey:remember.hint', 'Wird verschlüsselt in deiner Sitzung gespeichert. Automatische Löschung nach 15 Minuten ohne Aktivität oder beim Schließen des Tabs. Schützt nicht vor aktivem Schadcode auf dieser Seite (XSS).')}
          {' '}
          <span
            className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-gray-400 text-[10px] font-bold text-gray-600 dark:border-gray-500 dark:text-gray-300 cursor-help"
            title={t('secretKey:remember.xssTooltip', 'XSS (Cross-Site Scripting) bedeutet: Schadcode, der über eine Sicherheitslücke auf dieser Seite ausgeführt wird. Gegen aktiven Schadcode kann keine Speichermethode vollständig schützen.')}
            aria-label={t('secretKey:remember.xssTooltip', 'XSS (Cross-Site Scripting) bedeutet: Schadcode, der über eine Sicherheitslücke auf dieser Seite ausgeführt wird. Gegen aktiven Schadcode kann keine Speichermethode vollständig schützen.')}
          >
            ?
          </span>
        </p>
          </>
        )}

        <p className="text-xs text-gray-500 mt-2">{t('secretKey:info', 'Enter your secret key only if you want to sign transactions. Without it, you can only view data.')}</p>

    </DialogShell>
  );
}

export default SecretKeyModal;
