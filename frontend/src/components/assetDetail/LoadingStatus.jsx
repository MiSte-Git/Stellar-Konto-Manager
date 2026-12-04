// Statusregion fuer Kursdaten (Review KT-8, KT-14): sichtbarer Ladetext plus eine dauerhaft gerenderte Live-Region.
// Eine Region, die erst mit ihrem Text ins DOM kommt, sagen viele Screenreader nicht an; aria-busy wuerde die Ansage bis
// zum Ende des Ladens aufschieben, das Element verschwindet aber vorher. Deshalb bleibt die Region stehen und wechselt
// nur ihren Text: Laedt, danach leer oder das Ergebnis (message, z. B. nicht verfuegbar oder der Rate-Limit-Hinweis).
// Die sichtbaren Hinweise der Aufrufer haben keine eigene Rolle, damit nichts doppelt angesagt wird. Der sichtbare
// Ladetext ist fuer Screenreader ausgeblendet. announce=false: nur der sichtbare Text, die Region liegt beim Aufrufer.
import React from 'react';
import { useTranslation } from 'react-i18next';

// visible=false: nur die Ansage, ohne sichtbaren Ladetext (Kurve bleibt beim Aktualisieren ruhig stehen, Review XD-33).
export default function LoadingStatus({ loading, message = '', testId, announce = true, visible = true }) {
  const { t } = useTranslation(['wallet']);
  const text = t('wallet:assetDetail.market.loading', 'Lädt …');
  return (
    <>
      {loading && visible && <p className="text-sm text-gray-600 dark:text-gray-300" aria-hidden="true">{text}</p>}
      {announce && <span role="status" className="sr-only" data-testid={testId}>{loading ? text : message}</span>}
    </>
  );
}
