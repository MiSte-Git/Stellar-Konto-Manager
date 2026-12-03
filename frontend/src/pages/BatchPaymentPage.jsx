// Sammelzahlung als eigene Seite (Menuepunkt, 03.12.): braucht kein geladenes Konto, jede Zeile hat
// ihren Sender. Die Seite folgt dem Netz: Ohne laufendes Senden schliesst der Inhalt beim Wechsel
// (onNetworkChangeClose) und die Liste des neuen Netzes erscheint mit Hinweis. Laeuft ein Senden,
// stoppt es wie bisher nach der laufenden Zahlung; das Ergebnis bleibt stehen, der Knopf im Ergebnis
// oeffnet danach die Liste des aktuellen Netzes (Review SZ-3).
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import BatchPaymentPanel from '../components/wallet/BatchPaymentPanel.jsx';
import { readStoredNetworkId } from '../config/networks.js';

const networkLabel = (n) => (n === 'TESTNET' ? 'Testnet' : 'Mainnet');

export default function BatchPaymentPage() {
  const { t } = useTranslation(['batchPayment']);
  // mount: Netz und Zaehler; jedes Oeffnen haengt den Inhalt neu ein, auch fuer dasselbe Netz nach einem
  // Rueckwechsel (Review SZ-3). focus: nach dem Oeffnen Fokus auf die Ueberschrift (SZ-10).
  const [mount, setMount] = useState(() => ({ network: readStoredNetworkId(), n: 0, focus: false }));
  const [notice, setNotice] = useState('');

  const openNetwork = (next) => {
    setNotice(t('batchPayment:page.networkChanged', { network: networkLabel(next) }));
    setMount((m) => ({ network: next, n: m.n + 1, focus: true }));
  };

  return (
    <div className="space-y-3">
      {notice && (
        <div role="status" data-testid="batch-network-notice" className="text-sm bg-amber-50 dark:bg-amber-900/30 border border-amber-300/60 text-amber-800 dark:text-amber-200 rounded-sm p-3 max-w-4xl mx-auto">
          {notice}
          <button type="button" className="ml-2 underline text-xs" onClick={() => setNotice('')}>{t('common:close', 'Schliessen')}</button>
        </div>
      )}
      <BatchPaymentPanel
        key={`${mount.network}:${mount.n}`}
        focusHeading={mount.focus}
        onNetworkChangeClose={() => openNetwork(readStoredNetworkId())}
      />
    </div>
  );
}
