import { useCallback, useEffect, useRef, useState } from 'react';
import { historyCurrency, isXlmHistoryRange, loadXlmPriceHistory, XLM_HISTORY_RANGES } from '../../utils/xlmPriceHistory.js';

const IDLE = { key: '', loading: false, series: null, error: false, status: null, backoff: false, loadedAt: null };

/**
 * Kursverlauf von XLM in einer Waehrung der Kopfzeile (XLM-Detailseite, 04.12.). Laedt beim Oeffnen und bei jedem
 * Wechsel von Waehrung oder Zeitraum (je 5 Minuten im Cache von xlmPriceHistory.js), neu nur auf reload. Spaete
 * Antworten nach einem Wechsel werden verworfen. Beim Neuladen bleibt die alte Reihe bis zur Antwort stehen; ein alter
 * Fehler gilt sofort als laedt (wie KT-13/KT-17 beim Token-Verlauf).
 */
export default function useXlmPriceHistory({ currency, enabled = true }) {
  const [range, setRange] = useState('7d');
  const [state, setState] = useState(IDLE);
  const requestRef = useRef(0);
  const cur = historyCurrency(currency);
  const key = enabled && cur ? `${cur}|${range}` : '';

  const load = useCallback(async (force) => {
    const id = ++requestRef.current;
    if (!key) { setState(IDLE); return; }
    const [c, r] = key.split('|');
    setState((prev) => (prev.key === key
      ? { ...prev, loading: true, error: false, status: null, backoff: false }
      : { ...IDLE, key, loading: true }));
    try {
      const { series, at, backoff } = await loadXlmPriceHistory({ currency: c, range: r, now: Date.now(), force });
      if (id !== requestRef.current) return;
      // Stand ist der Zeitpunkt des Abrufs, auch aus dem Cache (Review XD-4). backoff: Aktualisieren war gesperrt, die
      // Daten sind die vorhandenen (XD-14)
      setState({ key, loading: false, series, error: false, status: null, backoff: !!backoff, loadedAt: at });
    } catch (err) {
      if (id !== requestRef.current) return;
      setState({ ...IDLE, key, error: true, status: err?.status ?? null, backoff: !!err?.backoff });
    }
  }, [key]);

  useEffect(() => {
    void load(false);
    return () => { requestRef.current += 1; };
  }, [load]);

  const reload = useCallback(() => { void load(true); }, [load]);
  const selectRange = useCallback((next) => {
    if (isXlmHistoryRange(next)) setRange(next);
  }, []);

  const current = state.key === key;
  return {
    range,
    setRange: selectRange,
    reload,
    currency: cur,
    // Laedt erst ab dem Zustand des Effekts: so steht die Statusregion beim ersten Rendern leer im DOM und wechselt
    // dann auf Laedt (wie KT-15), statt mit Text eingefuegt zu werden.
    loading: current && state.loading,
    series: current ? state.series : null,
    error: current && state.error,
    // 429 des SKM-Servers: Begrenzung; 503: Verlauf beim Server gerade nicht verfuegbar (Budget oder Backoff bei
    // CoinGecko), zaehlt nicht in den gemeinsamen Backoff
    rateLimited: current && state.error && state.status === 429,
    unavailable: current && state.error && state.status === 503,
    // Gemeinsamer Backoff mit der Kopfzeile: nicht gefragt (Review XD-1), mit oder ohne vorhandene Daten (XD-14)
    backoff: current && state.backoff,
    loadedAt: current ? state.loadedAt : null,
    daily: isXlmHistoryRange(range) && XLM_HISTORY_RANGES[range].daily,
  };
}
