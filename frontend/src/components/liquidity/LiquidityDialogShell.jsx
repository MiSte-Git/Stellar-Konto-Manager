import React, { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import OperationBlocks from '../multisig/OperationBlocks.jsx';
import DialogShell from '../ui/DialogShell.jsx';
import GlossaryInfoIcon from '../GlossaryInfoIcon.jsx';
import { btnClass } from '../ui/buttonStyles.js';

// Knopf-Klassen aus ui/buttonStyles.js (Dialog-Buttons vereinheitlichen, B2b).
export const BTN_PRIMARY = btnClass('primary');
export const BTN_SECONDARY = btnClass('secondary');
export const NOTE_NEUTRAL = 'rounded-sm border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';
export const NOTE_WARN = 'rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100';
export const NOTE_ERROR = 'rounded-sm border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-200';
export const INPUT = 'w-full rounded-sm border border-gray-300 px-3 py-2 font-mono text-sm dark:border-gray-700 dark:bg-gray-900';

/**
 * Rahmen fuer Einzahlen/Abheben auf ui/DialogShell.jsx (B2b): X oben rechts statt Text-Knopf, Escape wie Schliessen,
 * beides gesperrt mit closeDisabled (Signieren und Senden laufen). z-40, damit der alte SecretKeyModal (z-50, spaeter
 * gerendert) darueber liegt; solange er offen ist, tut Escape nichts (DialogShell ueberlaesst es ihm, er wertet es nicht
 * aus, DD-6). Aktionen bleiben im Inhalt der Dialoge.
 */
// Glossar-Links in Faktenzeilen: auf Seiten Navigation in der App, innerhalb des Dialograhmens ein neuer Tab,
// damit Eingaben erhalten bleiben (Review ST4-10). Der Rahmen setzt den Modus, FactRow liest ihn.
const GlossaryModeContext = createContext('inApp');

export default function LiquidityDialogShell({ title, onClose, closeDisabled = false, children, testId }) {
  return (
    <DialogShell title={title} onClose={onClose} closeDisabled={closeDisabled} size="xl" zClass="z-40" testId={testId}>
      <GlossaryModeContext.Provider value="newTab">
        <div className="space-y-3 text-sm">{children}</div>
      </GlossaryModeContext.Provider>
    </DialogShell>
  );
}

/**
 * Eine Faktenzeile: Label links (optional mit kleiner Erklaerung darunter), Wert
 * rechts. Auf schmalen Breiten steht das Label oben und der Wert darunter.
 * Werte brechen nicht innerhalb von Zahlen um; nur mit wrap (lange IDs und
 * Adressen) ist break-all erlaubt.
 */
// glossaryTerm: optionaler Glossar-Eintrag als (i) neben dem Label. Modus aus dem Kontext (Seite 'inApp',
// im LiquidityDialogShell 'newTab'); glossaryMode ueberschreibt ihn nur ausdruecklich.
export function FactRow({ label, hint, value, wrap = false, className = '', glossaryTerm, glossaryMode }) {
  const contextMode = useContext(GlossaryModeContext);
  const mode = glossaryMode || contextMode;
  return (
    <div className={`flex flex-col gap-0.5 py-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3 ${className}`}>
      <dt className="min-w-0">
        <span className="font-semibold">{label}</span>
        {glossaryTerm && (
          <GlossaryInfoIcon term={glossaryTerm} variant="light" mode={mode} className="ml-1 align-text-top" />
        )}
        {hint && <span className="block text-[11px] font-normal text-gray-600 dark:text-gray-400">{hint}</span>}
      </dt>
      <dd className={`font-mono sm:text-right ${wrap ? 'min-w-0 break-all' : 'sm:whitespace-nowrap'}`}>{value}</dd>
    </div>
  );
}

/** Liste von Faktenzeilen: [label, value, { hint, wrap, glossary }?]; falsy Eintraege werden ausgelassen.
 *  Glossar-Modus wie FactRow aus dem Kontext (im Dialograhmen neuer Tab). */
export function FactList({ rows }) {
  return (
    <dl className="text-xs">
      {rows.filter(Boolean).map(([label, value, opts = {}], index) => (
        <FactRow key={`${index}-${label}`} label={label} value={value} hint={opts.hint} wrap={opts.wrap} glossaryTerm={opts.glossary} />
      ))}
    </dl>
  );
}

/** Operationen als Bloecke (describeOperations) vor dem Signieren. */
export function OperationsPreview({ blocks, legend }) {
  const { t } = useTranslation(['liquidity']);
  return (
    <div className={NOTE_NEUTRAL} data-testid="liquidity-ops">
      <div className="mb-1 font-semibold">{t('liquidity:dialog.operations')}</div>
      <OperationBlocks blocks={blocks} showNotes={false} />
      {legend && <div className="mt-1">{legend}</div>}
    </div>
  );
}
