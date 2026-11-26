import React from 'react';
import { useTranslation } from 'react-i18next';
import { buildPath } from '../utils/basePath.js';
import { navigateToPath } from '../utils/appNavigation.js';

// Kleines (i)-Icon, das auf einen konkreten Glossar-Eintrag verlinkt (Anker #g-<term>).
// Wird als Geschwister-Element neben Buttons platziert, nie als Kind eines <button>,
// da <a> in <button> ungültiges/kaputtes HTML wäre.
//
// variant: 'dark' (Standard, fuer dunkle Flaechen wie das Menue) oder 'light' (Inhaltsflaechen).
// mode: 'link' (Standard, normaler Link), 'inApp' (Linksklick navigiert in der App ohne Neuladen)
// oder 'newTab' (oeffnet in neuem Tab, z.B. aus Dialogen, damit Eingaben erhalten bleiben).
// Das i kommt aus CSS (before:content), damit es nicht im Textinhalt der Zeile landet; den Namen traegt aria-label
// (Glossar: <Begriff>, bei newTab mit Hinweis), title zeigt fuer die Maus den Kurztext. light vergroessert die
// Trefferflaeche per after-Element auf 24 x 24 px (WCAG 2.5.8); dark (Menue) bleibt unveraendert, dort setzt
// der Aufrufer die Position (absolute) selbst.
const VARIANT_CLASSES = {
  dark: 'border-white/70 bg-black/40 text-white hover:bg-black/60',
  light:
    "relative after:absolute after:-inset-1 after:content-[''] " +
    'border-blue-700 bg-white text-blue-700 hover:bg-blue-50 ' +
    'dark:border-blue-300 dark:bg-transparent dark:text-blue-300 dark:hover:bg-blue-900/60',
};

function GlossaryInfoIcon({ term, className = '', variant = 'dark', mode = 'link' }) {
  const { t } = useTranslation(['glossary', 'common']);
  const termTitle = t(`glossary:${term}.title`, term);
  const title = t(`glossary:${term}.short`, termTitle);
  const name = t('common:glossaryIcon.label', { term: termTitle, defaultValue: `Glossar: ${termTitle}` });
  const label = mode === 'newTab' ? `${name} ${t('common:glossaryIcon.newTab', '(öffnet in neuem Tab)')}` : name;

  const handleClick = (e) => {
    e.stopPropagation();
    if (mode !== 'inApp') return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigateToPath(`glossar#g-${term}`);
  };

  return (
    <a
      href={`${buildPath('glossar')}#g-${term}`}
      onClick={handleClick}
      title={title}
      aria-label={label}
      data-testid={`glossary-icon-${term}`}
      {...(mode === 'newTab' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      className={
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ' +
        "text-[10px] font-bold leading-none opacity-80 hover:opacity-100 before:content-['i'] " +
        (VARIANT_CLASSES[variant] || VARIANT_CLASSES.dark) +
        ' ' +
        className
      }
    />
  );
}

export default GlossaryInfoIcon;
