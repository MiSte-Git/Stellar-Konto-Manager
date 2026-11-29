// Stand und fester Hinweis zum Filter nach Home-Domain (Wallet-Startseite, Token suchen Modus Im Konto).
// Fakten ohne Bewertung (AGENTS Regel 4): Die Home-Domain traegt jedes Konto selbst ein.
import React from 'react';
import { useTranslation } from 'react-i18next';

export default function HomeDomainFilterNote({ status, anyByDomain, testIdPrefix = 'home-domain-filter' }) {
  const { t } = useTranslation(['common']);
  const { pending = 0, failed = 0, notChecked = 0, total = 0 } = status || {};
  if (!pending && !failed && !notChecked && !anyByDomain) return null;
  return (
    <div className="mt-1 space-y-0.5 text-xs text-gray-600 dark:text-gray-300">
      {pending > 0 && (
        <p role="status" data-testid={`${testIdPrefix}-pending`}>
          {t('common:homeDomainFilter.pending', { done: total - pending, total })}
        </p>
      )}
      {failed > 0 && (
        <p data-testid={`${testIdPrefix}-failed`}>
          {t('common:homeDomainFilter.failed', { count: failed })}
        </p>
      )}
      {notChecked > 0 && (
        <p data-testid={`${testIdPrefix}-notchecked`}>
          {t('common:homeDomainFilter.notChecked', { count: notChecked, max: total })}
        </p>
      )}
      {anyByDomain && (
        <p data-testid={`${testIdPrefix}-hint`}>
          {t('common:homeDomainFilter.hint')}
        </p>
      )}
    </div>
  );
}
