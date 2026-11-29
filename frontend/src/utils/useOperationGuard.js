// Navigationswaechter fuer laufende Sendewege (Buendel 5 Teil A, Review N4): Solange Senden, Signieren oder das
// Bauen eines Jobs laeuft, fragt die App vor dem Verlassen der Seite nach (utils/navigationGuard.js). Der Waechter
// haelt nur die Seite gemountet, damit das Ergebnis sichtbar bleibt; Sende-Lock, Sperre und Pins bleiben die
// Schutzschicht. Gemeinsamer Text: verspricht nichts Rueckholbares.
import { useTranslation } from 'react-i18next';
import { useNavigationGuard } from './navigationGuard.js';

export default function useOperationGuard(active) {
  const { t } = useTranslation(['common']);
  useNavigationGuard(!!active, t('common:navigationGuard.operationRunning'));
}
