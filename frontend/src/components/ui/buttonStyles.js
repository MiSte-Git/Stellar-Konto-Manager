// Gemeinsame Button-Klassen fuer Dialoge und Seiten (Dialog-Buttons vereinheitlichen, Stufe A).
// Jede Variante hat Hover, sichtbaren Tastaturfokus und gesperrten Zustand (halb transparent, kein Hover-Effekt).
// Der Mauszeiger fuer gesperrte Knoepfe kommt app-weit aus index.css (button:disabled -> not-allowed).
const BASE = 'inline-flex items-center justify-center gap-1 rounded-sm font-medium transition-colors '
  + 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 '
  + 'disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50';

const SIZE = {
  md: 'px-4 py-2 text-sm',
  sm: 'px-2 py-1 text-xs',
};

const VARIANT = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700 disabled:hover:bg-blue-600',
  secondary: 'border border-gray-300 bg-white text-gray-800 hover:bg-gray-100 disabled:hover:bg-white '
    + 'dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600 dark:disabled:hover:bg-gray-700',
  danger: 'bg-red-600 text-white hover:bg-red-700 disabled:hover:bg-red-600',
  // Bewusst ungewoehnliche Wahl (z. B. trotz Hinweis senden): Rahmen in Amber, keine gefuellte Flaeche.
  warning: 'border border-amber-500 bg-white text-amber-800 hover:bg-amber-50 disabled:hover:bg-white '
    + 'dark:bg-gray-800 dark:text-amber-300 dark:hover:bg-amber-900/30 dark:disabled:hover:bg-gray-800',
};

/** Klassen fuer einen Knopf: btnClass('primary'), btnClass('secondary', 'sm'). Varianten primary, secondary, danger,
 * warning. Unbekannte Werte fallen auf secondary/md. */
export function btnClass(variant = 'secondary', size = 'md') {
  return `${BASE} ${SIZE[size] || SIZE.md} ${VARIANT[variant] || VARIANT.secondary}`;
}

// X oben rechts in Dialogen.
export const DIALOG_CLOSE_CLASS = 'absolute right-3 top-3 rounded-sm px-2 text-xl leading-none text-gray-500 '
  + 'hover:text-gray-800 dark:text-gray-300 dark:hover:text-white '
  + 'focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-40 disabled:cursor-not-allowed aria-disabled:opacity-40 '
  + 'disabled:hover:text-gray-500 dark:disabled:hover:text-gray-300';
