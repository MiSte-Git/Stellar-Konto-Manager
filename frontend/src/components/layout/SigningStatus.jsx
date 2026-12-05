import React from 'react';
import { useTranslation } from 'react-i18next';

import { ACCOUNT_CHANGED_EVENT, getActiveAccount } from '../../utils/appNavigation.js';
import {
  clearAllSessionSecrets,
  getSessionSecretAccountCount,
  getUsableSignerKeys,
} from '../../utils/sessionSecrets.js';
import NavIcon from './NavIcon.jsx';
import { hintPosition } from './signingHintPosition.js';

const SECRET_CHANGED_EVENT = 'stm-session-secret-changed';
const NETWORK_EVENT = 'stm-network-changed';

// Gleiche Suche wie getSessionSecret(): Signer des Kontos plus der eigene Key des
// Kontos, auch wenn er unter einem anderen Konto gemerkt wurde (Multisig-Jobs).
function readStatus(publicKey) {
  try {
    const usable = getUsableSignerKeys(publicKey);
    return {
      activeHas: usable.length > 0,
      activeCount: usable.length,
      anyAccounts: getSessionSecretAccountCount(),
    };
  } catch {
    return { activeHas: false, activeCount: 0, anyAccounts: 0 };
  }
}

/**
 * Zeigt in der Titelleiste, ob diese Session signieren kann, und erlaubt das
 * sofortige Sperren. Liest nur Existenz und Anzahl der gespeicherten S-Keys,
 * nie den Inhalt. Sperren loescht die S-Keys aller Konten dieser Session.
 * Auf schmalen Bildschirmen werden die Texte per CSS gekuerzt (eine Instanz,
 * damit es nur einen Live-Status-Bereich gibt). Der Chip oeffnet ein Hinweisfeld
 * mit Zustand und Erklaerung, auch per Tippen (Review XD-38).
 */
export default function SigningStatus() {
  const { t } = useTranslation(['secretKey']);
  const [publicKey, setPublicKey] = React.useState(() => getActiveAccount());
  const [status, setStatus] = React.useState(() => readStatus(getActiveAccount()));
  const [justLocked, setJustLocked] = React.useState(false);
  const lockedTimer = React.useRef(null);
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef(null);
  const popId = React.useId();
  const chipRef = React.useRef(null);
  const [popPos, setPopPos] = React.useState(null);

  // Hinweisfeld fest unter dem Chip, links und rechts ins Fenster begrenzt: Auf dem Handy steht der Chip links in der
  // Leiste, rechtsbuendig ragte das Feld dort links aus dem Fenster (E2E Schmaler Bildschirm, Review XD-38)
  React.useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = chipRef.current?.getBoundingClientRect();
      if (!rect) return;
      setPopPos(hintPosition(rect, document.documentElement.clientWidth || window.innerWidth));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // Hinweisfeld schliesst bei einem Klick oder Tippen ausserhalb (Review XD-38) und bei Escape, egal wo der Fokus
  // steht (Review XD-44, wie LanguageMenu). Lag der Fokus im Status (Chip, Feld), geht er zurueck auf den Chip.
  React.useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      const inside = rootRef.current?.contains(document.activeElement);
      setOpen(false);
      if (inside) chipRef.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Verlaesst der Fokus den Status (Tab weiter in die Seite), schliesst das Feld. Sonst bliebe es offen und laege fest
  // ueber Elementen, die den Fokus bekommen (Review XD-44, WCAG 2.4.11). Fokus auf Sperren bleibt innerhalb.
  const handleBlur = (e) => {
    if (!open) return;
    const next = e.relatedTarget;
    if (next && rootRef.current?.contains(next)) return;
    setOpen(false);
  };

  React.useEffect(() => {
    const onAccount = (e) => {
      const pk = typeof e?.detail?.publicKey === 'string' ? e.detail.publicKey : '';
      setPublicKey(pk);
      setStatus(readStatus(pk));
    };
    window.addEventListener(ACCOUNT_CHANGED_EVENT, onAccount);
    return () => window.removeEventListener(ACCOUNT_CHANGED_EVENT, onAccount);
  }, []);

  // sessionStorage gilt nur fuer diesen Tab, alle Aenderungen kommen ueber das
  // Change-Event (Speichern, Sperren, Inaktivitaets-Timeout). Kein Focus-Polling noetig.
  React.useEffect(() => {
    const refresh = () => setStatus(readStatus(publicKey));
    window.addEventListener(SECRET_CHANGED_EVENT, refresh);
    // Gemerkte Keys gelten je Netz: nach einem Netzwechsel den Status neu lesen.
    window.addEventListener(NETWORK_EVENT, refresh);
    return () => {
      window.removeEventListener(SECRET_CHANGED_EVENT, refresh);
      window.removeEventListener(NETWORK_EVENT, refresh);
    };
  }, [publicKey]);

  React.useEffect(() => () => clearTimeout(lockedTimer.current), []);

  const handleLock = () => {
    clearAllSessionSecrets();
    // Eigenes Event, falls nichts zu loeschen war (Status trotzdem neu lesen)
    try { window.dispatchEvent(new CustomEvent(SECRET_CHANGED_EVENT, { detail: {} })); } catch { /* noop */ }
    setStatus(readStatus(publicKey));
    setJustLocked(true);
    clearTimeout(lockedTimer.current);
    lockedTimer.current = setTimeout(() => setJustLocked(false), 2500);
    // Der Sperren-Knopf verschwindet mit dem Fokus; ohne das stuende die Tastatur danach am Seitenanfang (Review XD-49)
    chipRef.current?.focus();
  };

  if (!publicKey) return null;

  const canSign = status.activeHas;
  const otherOnly = !canSign && status.anyAccounts > 0;
  const showLock = status.anyAccounts > 0;

  const label = canSign
    ? t('secretKey:status.canSign', 'Signieren möglich')
    : t('secretKey:status.viewOnly', 'Nur ansehen');
  const hint = canSign
    ? t('secretKey:status.canSignHint', {
        count: status.activeCount,
        defaultValue: 'Für dieses Konto sind {{count}} Secret Keys verschlüsselt in dieser Browser-Session gespeichert. Sie werden nach 15 Minuten ohne Aktivität oder beim Schliessen des Tabs gelöscht.',
      })
    : otherOnly
      ? t('secretKey:status.otherAccountHint', 'Für dieses Konto ist kein Secret Key gespeichert, aber für ein anderes Konto dieser Session. Sperren löscht alle.')
      : t('secretKey:status.viewOnlyHint', 'Kein Secret Key in dieser Session. Du kannst alles ansehen, aber nichts signieren.');

  const stateText = justLocked ? t('secretKey:status.locked', 'Gesperrt') : label;

  return (
    <div className="relative flex items-center gap-1.5" data-testid="signing-status" ref={rootRef} onBlur={handleBlur}>
      {/* Dauerhafte Statusregion mit dem vollen Zustand (Review XD-38): Screenreader hoeren Signieren moeglich, Nur
          ansehen oder Gesperrt, nie die Kurzform. Eine Instanz, damit es nur eine Ansage gibt. */}
      <span role="status" aria-live="polite" className="sr-only" data-testid="signing-status-live">{stateText}</span>
      {/* Der Chip ist ein Knopf mit Hinweisfeld (Review XD-38): Auf dem Handy steht nur das Symbol, der Text des
          Zustands und der Hinweis gehen per Tippen oder Tastatur auf. Kein title (doppelter Text mit der Maus), der
          Hinweis haengt bei offenem Feld per aria-describedby am Chip (Review XD-44). */}
      <button
        type="button"
        ref={chipRef}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={popId}
        aria-describedby={open ? popId : undefined}
        aria-label={stateText}
        data-testid="signing-status-chip"
        data-state={canSign ? 'canSign' : 'viewOnly'}
        className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 ${
          canSign
            ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200'
            : 'border-gray-200 bg-white text-gray-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300'
        }`}
      >
        <NavIcon name={canSign ? 'lockOpen' : 'eye'} className="h-4 w-4" />
        {/* Sichtbarer Text erst ab sm, die Kopfzeile passt sonst auf 360 px nicht (E2E Schmaler Bildschirm, 04.12.);
            vorgelesen wird aria-label */}
        <span aria-hidden="true" className="hidden sm:inline">
          {justLocked ? stateText : canSign ? (
            <>
              <span className="hidden md:inline">{label}</span>
              <span className="md:hidden">{t('secretKey:status.canSignShort', 'Signieren')}</span>
            </>
          ) : label}
        </span>
        {canSign && status.activeCount > 1 && (
          <span aria-hidden="true" className="rounded-full bg-amber-200/70 px-1.5 text-[10px] tabular-nums dark:bg-amber-400/20">{status.activeCount}</span>
        )}
      </button>
      {open && (
        <div
          id={popId}
          tabIndex={-1}
          data-testid="signing-status-hint"
          style={popPos || { visibility: 'hidden' }}
          className="fixed z-50 rounded-lg border focus:outline-hidden border-gray-200 bg-white p-3 text-left text-xs text-gray-700 shadow-lg dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
        >
          <p className="font-semibold text-gray-900 dark:text-white">{stateText}</p>
          <p className="mt-1">{hint}</p>
        </div>
      )}
      {showLock && (
        <button
          type="button"
          onClick={handleLock}
          title={t('secretKey:status.lockHint', 'Alle gespeicherten Secret Keys dieser Session sofort löschen')}
          aria-label={t('secretKey:status.lock', 'Sperren')}
          data-testid="signing-status-lock"
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-semibold text-gray-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:border-red-400/60 dark:hover:bg-red-500/10 dark:hover:text-red-300"
        >
          <NavIcon name="lock" className="h-4 w-4" />
          <span className="hidden md:inline">{t('secretKey:status.lock', 'Sperren')}</span>
        </button>
      )}
    </div>
  );
}
