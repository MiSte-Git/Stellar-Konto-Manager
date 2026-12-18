import React from 'react';
import { useTranslation } from 'react-i18next';
import { isMultisigAccount } from '../utils/signers/signerRules.js';

// Abzeichen im Kopf neben dem Kontotyp: Das geladene Konto ist ein Multisig-Konto nach Regel A (signerRules.js,
// mehr als ein Signer oder High-Schwelle ueber 1). Nur Fakten, keine Bewertung. Angezeigt nur, wenn die Kontodaten
// zum angezeigten Konto und Netz gehoeren (meta.publicKey, meta.network); sonst nichts, nie ein Stand eines anderen
// Kontos. Ein Klick oeffnet Multisig verwalten.

const badgeCls =
  'inline-block px-2 py-0.5 rounded-sm font-semibold bg-purple-100 text-purple-800 hover:bg-purple-200 '
  + 'dark:bg-purple-900/40 dark:text-purple-200 dark:hover:bg-purple-900/60 focus:outline-none focus-visible:ring-2 '
  + 'focus-visible:ring-purple-500';

/**
 * @param {{ meta: { publicKey: string, network: string, signers?: Array<{ weight?: number|string }>,
 *   thresholds?: object } | null, publicKey: string, network: string, onOpen: () => void }} props
 */
export default function MultisigHeaderBadge({ meta, publicKey, network, onOpen }) {
  const { t } = useTranslation(['common']);
  if (!meta || !publicKey || meta.publicKey !== publicKey || meta.network !== network) return null;
  const account = { signers: meta.signers, thresholds: meta.thresholds };
  if (!Array.isArray(meta.signers) || !meta.thresholds || !isMultisigAccount(account)) return null;
  const count = meta.signers.filter((s) => Number(s?.weight || 0) > 0).length;
  const th = meta.thresholds;
  const hint = t('common:accountMode.multisigHint', {
    low: Number(th.low_threshold ?? th.low ?? 0),
    med: Number(th.med_threshold ?? th.med ?? 0),
    high: Number(th.high_threshold ?? th.high ?? 0),
  });
  return (
    <button type="button" className={badgeCls} title={hint} onClick={onOpen} data-testid="header-multisig-badge">
      {t('common:accountMode.multisig', { count })}
      <span className="sr-only">: {hint}</span>
    </button>
  );
}
