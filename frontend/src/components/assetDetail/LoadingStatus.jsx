// Ladehinweis fuer Kursdaten (Review KT-8): sichtbarer Text plus eine dauerhaft gerenderte Live-Region. Eine Region,
// die erst mit ihrem Text ins DOM kommt, sagen viele Screenreader nicht an; aria-busy wuerde die Ansage bis zum Ende
// des Ladens aufschieben, das Element verschwindet aber vorher. Deshalb bleibt die Region stehen und wechselt nur
// ihren Text; der sichtbare Text ist fuer Screenreader ausgeblendet, damit er nicht doppelt vorkommt.
import React from 'react';
import { useTranslation } from 'react-i18next';

export default function LoadingStatus({ loading, testId }) {
  const { t } = useTranslation(['wallet']);
  const text = t('wallet:assetDetail.market.loading', 'Lädt …');
  return (
    <>
      {loading && <p className="text-sm text-gray-600 dark:text-gray-300" aria-hidden="true">{text}</p>}
      <span role="status" className="sr-only" data-testid={testId}>{loading ? text : ''}</span>
    </>
  );
}
