import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import DialogShell from './ui/DialogShell.jsx';
import { btnClass } from './ui/buttonStyles.js';
import { buildPath } from '../utils/basePath.js';
import { apiUrl } from '../utils/apiBase.js';

// Zeitlimit der Anmeldung (Review DB-1): Waehrend sie laeuft, ist der Dialog nicht schliessbar; ohne Limit saesse man
// bei einem haengenden Server fest.
export const ADMIN_LOGIN_TIMEOUT_MS = 15000;

const ADMIN_NAV = [
  {
    id: 'bugtracker',
    to: 'bugtracker',
    labelKey: 'common:feedback.pages.bugtracker',
  },
];

/**
 * SmallAdminLink zeigt einen unauffälligen Bugtracker-Link unten rechts.
 * Öffnet ein kleines Secret-Modal und navigiert anschließend zur Admin-Ansicht.
 */
export default function SmallAdminLink() {
  const { t } = useTranslation(['common']);
  const [isOpen, setIsOpen] = useState(false);
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [portalRoot, setPortalRoot] = useState(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [error, setError] = useState(null);
  const secretInputRef = useRef(null);

  // Öffnet das Modal mit leerem Eingabefeld.
  const handleLinkClick = (event) => {
    event.preventDefault();
    if (typeof window === 'undefined') return;
    setSecret('');
    setShowSecret(false);
    setError(null);
    setIsOpen(true);
  };

  // Schliessen leert das Secret sofort, nicht erst beim naechsten Oeffnen (Review DB-5).
  const closeDialog = () => {
    setIsOpen(false);
    setSecret('');
    setShowSecret(false);
  };

  // Loggt gegen die serverseitige Session ein (A2-Fix, kein Secret mehr im
  // Frontend) und navigiert erst bei Erfolg zur Admin-Seite.
  const handleConfirm = async () => {
    const value = String(secret || '').trim();
    if (!value || isLoggingIn) return;
    setIsLoggingIn(true);
    setError(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ADMIN_LOGIN_TIMEOUT_MS);
    try {
      const res = await fetch(apiUrl('admin/login'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: value }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.ok) {
        window.location.assign(buildPath('bugtracker'));
      } else if (data?.error === 'too_many_attempts') {
        setError(t('common:bugReport.admin.tooManyAttempts', 'Zu viele Versuche. Bitte später erneut versuchen.'));
      } else {
        setError(t('common:bugReport.admin.loginFailed', 'Falsches Secret.'));
      }
    } catch {
      setError(controller.signal.aborted
        ? t('common:bugReport.admin.timeout')
        : t('common:bugReport.admin.loginFailed', 'Falsches Secret.'));
    } finally {
      clearTimeout(timer);
      setIsLoggingIn(false);
    }
  };

  useEffect(() => {
    if (typeof document === 'undefined') return;
    setPortalRoot(document.body);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.style.overflow = isOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  // Fokus auf das Eingabefeld setzt DialogShell beim Oeffnen (initialFocusRef).

  const linkLabel = t(ADMIN_NAV[0].labelKey);

  return (
    // Unauffaellig am Seitenende im Fluss statt fix positioniert, damit der Link
    // auf schmalen Bildschirmen keinen Inhalt ueberdeckt.
    <div className="px-4 pb-4 pt-2 text-right text-xs opacity-60 hover:opacity-100 transition-opacity" data-testid="admin-link">
      <a
        href={buildPath(ADMIN_NAV[0].to)}
        onClick={handleLinkClick}
        className="underline decoration-dotted"
        aria-label={linkLabel}
        title={linkLabel}
      >
        {linkLabel}
      </a>

      {isOpen && portalRoot && createPortal(
        // Waehrend der Anmeldung laeuft, sind X, Escape und Hintergrund gesperrt.
        <DialogShell
          title={t('common:bugReport.admin.enterSecret')}
          onClose={closeDialog}
          closeDisabled={isLoggingIn}
          closeOnOverlay
          size="sm"
          zClass="z-9999"
          initialFocusRef={secretInputRef}
          testId="admin-login-dialog"
          actions={(
            <>
              <button
                type="button"
                className={btnClass('secondary')}
                onClick={closeDialog}
                disabled={isLoggingIn}
                title={t('common:bugReport.admin.cancel')}
              >
                {t('common:bugReport.admin.cancel')}
              </button>
              <button
                type="button"
                className={btnClass('primary')}
                onClick={handleConfirm}
                disabled={isLoggingIn || !secret.trim()}
                title={t('common:bugReport.admin.confirm')}
              >
                {isLoggingIn ? t('common:common.loading') : t('common:bugReport.admin.confirm')}
              </button>
            </>
          )}
        >
            <label className="block text-xs mb-1">{t('common:bugReport.admin.enterSecret')}</label>
            <div className="relative mb-4">
              <input
                ref={secretInputRef}
                type={showSecret ? 'text' : 'password'}
                className="w-full border rounded-sm px-2 py-2 pr-10"
                placeholder={t('common:bugReport.admin.secretPlaceholder')}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
              <button
                type="button"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-sm hover:bg-gray-100 dark:hover:bg-gray-800"
                onClick={() => setShowSecret((v) => !v)}
                aria-label={t('common:bugReport.admin.secretVisibilityToggle', 'Secret anzeigen/ausblenden')}
                title={t('common:bugReport.admin.secretVisibilityToggle', 'Secret anzeigen/ausblenden')}
              >
                {showSecret ? (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
                    <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C7 20 2.73 16.11 1 12c.67-1.6 1.62-3.05 2.78-4.27" />
                    <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c5 0 9.27 3.89 11 8-0.62 1.49-1.49 2.86-2.56 4.05" />
                    <path d="M14.12 14.12A3 3 0 0 1 9.88 9.88" />
                    <path d="M1 1l22 22" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-5 h-5">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
            {error && (
              <p className="text-xs text-red-700 dark:text-red-300 mb-2">{error}</p>
            )}
        </DialogShell>,
        portalRoot
      )}
    </div>
  );
}
