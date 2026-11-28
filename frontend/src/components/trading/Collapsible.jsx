import React, { useId, useState } from 'react';

/**
 * Aufklappbarer Bereich fuer Nebeninfos im Token-Dialog (Entschlackung 28.11.): Kopfzeile als Knopf mit
 * aria-expanded und Pfeil, Inhalt erst beim Oeffnen im DOM. open/onToggle von aussen (gesteuert) oder
 * defaultOpen (eigener Zustand). summary: kurze Zusatzinfo rechts in der Kopfzeile (z. B. Anzahl).
 */
export default function Collapsible({
  title, summary, open: openProp, onToggle, defaultOpen = false, className = '', headerClassName = '', testId, children,
}) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : ownOpen;
  const contentId = useId();
  const toggle = () => {
    if (controlled) onToggle?.(!open);
    else { setOwnOpen((v) => !v); onToggle?.(!open); }
  };
  return (
    <div className={className} data-testid={testId}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={contentId}
        className={`flex w-full items-center justify-between gap-3 text-left font-semibold ${headerClassName || 'text-sm'}`}
      >
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
          <span>{title}</span>
        </span>
        {summary ? <span className="text-xs font-normal text-gray-600 dark:text-blue-200">{summary}</span> : null}
      </button>
      {open && <div id={contentId} className="mt-3">{children}</div>}
    </div>
  );
}
