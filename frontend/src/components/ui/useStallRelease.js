// Sperre mit Freigabe nach Zeit (AGENTS.md Regel 10): Waehrend busy ist ein Dialog nicht schliessbar. Haengt der
// Vorgang laenger als ms (z. B. Anfrage ohne eigenes Zeitlimit), liefert der Hook stalled = true; der Dialog darf dann
// schliessen und zeigt einen Hinweis. Der Vorgang selbst laeuft weiter und wird nicht abgebrochen.
import { useEffect, useState } from 'react';

export const STALL_RELEASE_MS = 60000;

export function useStallRelease(busy, ms = STALL_RELEASE_MS) {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (!busy) { setStalled(false); return undefined; }
    const timer = setTimeout(() => setStalled(true), ms);
    return () => clearTimeout(timer);
  }, [busy, ms]);
  return busy && stalled;
}
