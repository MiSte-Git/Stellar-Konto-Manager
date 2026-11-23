import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Runder Loeschen-Knopf rechts im Eingabefeld (einziges Feld-X im Projekt, siehe AGENTS.md).
 * Das Feld braucht einen relativ positionierten Rahmen um Feld und Knopf und rechts pr-9:
 * Der Knopf belegt auf Mobil 32 px (28 px plus 4 px Abstand). Nach dem Klick geht der Fokus
 * zurueck ins Feld, weil der Knopf beim leeren Feld verschwindet.
 */
export default function ClearInputButton({ onClick }) {
  const { t } = useTranslation(['common']);
  const label = t('common:clear', 'Eingabe löschen');
  const handleClick = (event) => {
    const field = event.currentTarget.parentElement?.querySelector('input, textarea');
    onClick?.(event);
    if (field && field.isConnected && !field.disabled) field.focus();
  };
  return (
    <button
      type="button"
      onClick={handleClick}
      title={label}
      aria-label={label}
      className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 md:w-6 md:h-6 rounded-full bg-gray-300 hover:bg-red-500 text-gray-600 hover:text-white dark:bg-gray-600 dark:text-gray-200 dark:hover:bg-red-600 dark:hover:text-white text-sm flex items-center justify-center"
    >
      ×
    </button>
  );
}
