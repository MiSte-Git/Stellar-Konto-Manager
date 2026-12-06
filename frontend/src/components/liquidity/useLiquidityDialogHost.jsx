import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DepositDialog from './DepositDialog.jsx';
import WithdrawDialog from './WithdrawDialog.jsx';
import RemovePoolTrustDialog from './RemovePoolTrustDialog.jsx';
import BackgroundResultNote from './BackgroundResultNote.jsx';
import AccountSendGuardNotice from '../wallet/AccountSendGuardNotice.jsx';
import { useAccountSendBlock } from '../../utils/submitGuard/useAccountSendBlock.js';
import { useNavigationGuard } from '../../utils/navigationGuard.js';
import { blockIfIdentityMode } from '../../utils/identityWriteGuard.js';

/**
 * Gemeinsamer Rahmen fuer Einzahlen, Abheben und Pool-Trustline entfernen auf der Liste (/trading/pools) und in der
 * Pool-Ansicht (/trading/pools/<id>): offener Dialog, Sendeschutz des Kontos mit Hinweiskasten
 * und das Ergebnis eines Submits, dessen Dialog schon abgebaut war.
 *
 * Konto- oder Netzwechsel und ein neuer resetKey (die Pool-Ansicht gibt die Pool-ID, Review PV-10)
 * schliessen einen offenen Dialog (laufende Schritte verwirft der Dialog beim Unmount). Solange ein
 * Dialog signiert oder sendet (onBusyChange), fragt der Navigationswaechter vor dem Verlassen der Seite
 * (Seitenleiste, Browser-Zurueck, Konto- oder Netzwechsel), denn danach liesse sich das Ergebnis nicht
 * mehr anzeigen (AGENTS.md Regel 10, Review PV-10). Wird ein Dialog abgebaut, waehrend sein Ablauf noch laeuft, bleibt
 * der Waechter bis zum Ende dieses Ablaufs (onDetachedChange, Review AB-11).
 * onDone(poolId) ruft die Seite nach einem erfolgreichen Abschluss im Dialog; refreshToken zaehlt
 * bei jedem Abschluss und bei der Klaerung eines unklaren Sendestatus hoch.
 */
export default function useLiquidityDialogHost({ publicKey, network, hasAccount, onDone, resetKey = '' }) {
  const { t } = useTranslation(['liquidity']);
  // Offener Dialog: { type: 'deposit'|'withdraw'|'removeTrust', poolId, firstAsset }
  const [dialog, setDialog] = useState(null);
  const [refreshToken, setRefreshToken] = useState(0);
  // Ergebnis eines Submits, dessen Dialog schon abgebaut war: { type, hash?, message?, network, publicKey }
  const [backgroundResult, setBackgroundResult] = useState(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  // Unklarer Sendestatus des Kontos (auch aus anderen Sendewegen oder vor einem Neuladen): Sperre
  // und Hinweiskasten der Seite, die Dialoge teilen sie (sendGuard).
  const sendGuard = useAccountSendBlock({
    network,
    account: hasAccount ? publicKey : '',
    onApplied: () => setRefreshToken((v) => v + 1),
    onNotApplied: () => setRefreshToken((v) => v + 1),
  });

  const [busy, setBusy] = useState(false);
  // AB-11: Ablaeufe, deren Dialog beim Konto- oder Netzwechsel abgebaut wurde, die aber noch laufen. Der Waechter
  // bleibt, bis ihr Ergebnis bei backgroundResult angekommen ist; der Wechsel setzt nur busy zurueck.
  const [detachedRuns, setDetachedRuns] = useState(0);
  const handleDetachedChange = useCallback((on) => {
    setDetachedRuns((n) => Math.max(0, n + (on ? 1 : -1)));
  }, []);
  useNavigationGuard(busy || detachedRuns > 0, t('liquidity:dialog.leaveGuard'));

  useEffect(() => {
    setDialog(null);
    setBusy(false);
  }, [publicKey, network, resetKey]);

  const closeDialog = useCallback(() => {
    setDialog(null);
    setBusy(false);
  }, []);

  // Im Identitaetsmodus signiert das Basiskonto: erst der Hinweis zum Wechsel, kein Dialog (Buendel 3).
  const openDialog = useCallback((next) => {
    if (blockIfIdentityMode()) return;
    setDialog(next);
  }, []);
  const openDeposit = useCallback((poolId, firstAsset) => openDialog({ type: 'deposit', poolId, firstAsset }), [openDialog]);
  const openWithdraw = useCallback((poolId) => openDialog({ type: 'withdraw', poolId }), [openDialog]);
  const openRemoveTrust = useCallback((poolId) => openDialog({ type: 'removeTrust', poolId }), [openDialog]);

  const handleDone = (poolId) => {
    setRefreshToken((v) => v + 1);
    onDoneRef.current?.(poolId);
  };

  // Nur die Positionen neu laden: Netz oder Konto koennen inzwischen gewechselt
  // haben, eine Pool-Suche liefe dann im falschen Netz.
  const handleBackgroundResult = (res) => {
    setBackgroundResult(res);
    setRefreshToken((v) => v + 1);
  };

  const notice = hasAccount && !dialog ? <AccountSendGuardNotice guard={sendGuard} network={network} /> : null;
  const background = backgroundResult
    ? <BackgroundResultNote result={backgroundResult} onDismiss={() => setBackgroundResult(null)} />
    : null;
  const dialogs = (
    <>
      {dialog?.type === 'deposit' && hasAccount && (
        <DepositDialog
          poolId={dialog.poolId}
          firstAsset={dialog.firstAsset}
          publicKey={publicKey}
          network={network}
          onClose={closeDialog}
          onDone={() => handleDone(dialog.poolId)}
          onBackgroundResult={handleBackgroundResult}
          onBusyChange={setBusy}
          onDetachedChange={handleDetachedChange}
          sendGuard={sendGuard}
        />
      )}
      {dialog?.type === 'withdraw' && hasAccount && (
        <WithdrawDialog
          poolId={dialog.poolId}
          publicKey={publicKey}
          network={network}
          onClose={closeDialog}
          onDone={() => handleDone(dialog.poolId)}
          onBackgroundResult={handleBackgroundResult}
          onBusyChange={setBusy}
          onDetachedChange={handleDetachedChange}
          sendGuard={sendGuard}
        />
      )}
      {dialog?.type === 'removeTrust' && hasAccount && (
        <RemovePoolTrustDialog
          poolId={dialog.poolId}
          publicKey={publicKey}
          network={network}
          onClose={closeDialog}
          onDone={() => handleDone(dialog.poolId)}
          onBackgroundResult={handleBackgroundResult}
          onBusyChange={setBusy}
          onDetachedChange={handleDetachedChange}
          sendGuard={sendGuard}
        />
      )}
    </>
  );

  return { openDeposit, openWithdraw, openRemoveTrust, refreshToken, notice, background, dialogs, open: !!dialog };
}
