// Ablauf-Objekt (Review SGB, Baustein 1): Ein Ablauf (Signieren, Merge, Widerruf, Import, Loeschen, Merken) haelt beim
// Klick fest, was fuer ihn gilt, und prueft vor jeder Wirkung mit einem Aufruf, ob das noch so ist. Fest dabei sind
// Netzepoche, gespeichertes Netz und Sperr-Epoche; jeder Ablauf gibt weitere Quellen mit (Konto, Job, Bestaetigungen,
// Eingaben, Auswahl). Jede Abweichung entwertet den Ablauf endgueltig, auch wenn der Wert spaeter zurueckkehrt.
//
//   const flow = startFlow({ sources: { account: () => accountRef.current } });
//   await something();
//   if (!flow.valid()) return;            // nichts mehr signieren, senden, loeschen, merken
//   rememberAfterSuccess(..., { isStale: flow.isStale });
import { useCallback, useEffect, useRef, useState } from 'react';
import { readStoredNetworkId } from '../../config/networks.js';
import { getNetworkEpoch } from '../globalNetwork.js';
import { getLockEpoch } from '../sessionSecrets.js';

export const FLOW_INVALID_CODE = 'flow_invalid';

export function flowInvalidError() {
  return Object.assign(new Error(FLOW_INVALID_CODE), { code: FLOW_INVALID_CODE });
}

export function isFlowInvalidError(e) {
  return e?.code === FLOW_INVALID_CODE;
}

/**
 * Wert einer Quelle fuer den Vergleich. Listen und Objekte (Auswahl, Eingaben) werden als JSON verglichen, damit eine
 * neue, aber gleiche Liste nicht als Aenderung gilt; eine andere Reihenfolge oder ein anderer Inhalt dagegen schon.
 */
function snapshotOf(value) {
  if (value !== null && typeof value === 'object') {
    try { return `json:${JSON.stringify(value)}`; } catch { return Symbol('unserializable'); }
  }
  return value;
}

/**
 * Startet einen Ablauf. sources: { name: () => wert }. Gibt { valid, isStale, assertValid, dispose, captured } zurueck.
 * valid() ist nach der ersten Abweichung oder nach dispose() fuer immer false.
 */
export function startFlow({ sources = {} } = {}) {
  const all = {
    networkEpoch: getNetworkEpoch,
    storedNetwork: readStoredNetworkId,
    lockEpoch: getLockEpoch,
    ...sources,
  };
  const entries = Object.entries(all);
  const captured = Object.fromEntries(entries.map(([name, read]) => [name, snapshotOf(read())]));
  let disposed = false;
  const valid = () => {
    if (disposed) return false;
    for (const [name, read] of entries) {
      if (!Object.is(snapshotOf(read()), captured[name])) {
        disposed = true;
        return false;
      }
    }
    return true;
  };
  return {
    valid,
    isStale: () => !valid(),
    assertValid: () => { if (!valid()) throw flowInvalidError(); },
    dispose: () => { disposed = true; },
    captured,
  };
}

/**
 * Hoechstens ein Ablauf je Bereich. begin() gibt null zurueck, solange ein Ablauf laeuft (Doppelklick, zweiter Knopf).
 * busy steuert die Sperre der Eingaben des Bereichs. Aushaengen und cancel() entwerten den laufenden Ablauf; end()
 * gibt nur der Ablauf frei, der gerade laeuft.
 */
export function useActionFlow() {
  const currentRef = useRef(null);
  const mountedRef = useRef(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      currentRef.current?.dispose();
    };
  }, []);
  const begin = useCallback((sources = {}) => {
    if (currentRef.current) return null;
    const flow = startFlow({ sources: { mounted: () => mountedRef.current, ...sources } });
    const end = () => {
      if (currentRef.current !== flow) return;
      currentRef.current = null;
      if (mountedRef.current) setBusy(false);
    };
    flow.end = end;
    currentRef.current = flow;
    setBusy(true);
    return flow;
  }, []);
  const cancel = useCallback(() => {
    currentRef.current?.dispose();
  }, []);
  const running = useCallback(() => currentRef.current, []);
  return { begin, cancel, running, busy };
}
