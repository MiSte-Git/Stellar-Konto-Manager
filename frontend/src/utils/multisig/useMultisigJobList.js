import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../apiBase.js';

const PAGE_SIZE = 100;
// PHP laedt je Seite bis zu 100 Jobs mit Live-Signern und klaert danach unklare Jobs ueber Horizon; bei kaltem
// Signer-Cache kann das deutlich ueber 20 s dauern (Review SF-6).
const LOAD_TIMEOUT_MS = 60_000;
const EMPTY_JOBS = [];

function readJob(job) {
  const id = job?.id || job?.jobId;
  const textFields = ['accountId', 'txHash', 'status', 'createdAt'];
  const signerFields = ['signers', 'collectedSigners', 'declinedSigners'];
  if (typeof id !== 'string' || !id.trim()
    || textFields.some((key) => job[key] != null && typeof job[key] !== 'string')
    || signerFields.some((key) => job[key] != null && (!Array.isArray(job[key])
      || job[key].some((entry) => !entry || (entry.publicKey != null && typeof entry.publicKey !== 'string'))))) {
    throw new Error('invalid_job_list');
  }
  return job.id === id ? job : { ...job, id };
}

// Die Liste hat sich zwischen zwei Seiten verschoben (Job geloescht oder neu): von vorn laden (Review SF-7).
const LIST_SHIFTED = 'job_list_shifted';

// anchorId: letzter Job der vorigen Seite dieser Abfrage. Die Folgeseite beginnt einen Eintrag frueher und muss mit
// ihm anfangen, sonst haette der Offset nach einer Loeschung einen Job uebersprungen (Review SF-7).
// total: Zaehler der vorigen Seite dieser Abfrage. Aendert er sich, hat sich die Liste verschoben (Review SFR-9).
async function fetchPage({ query, offset, anchorId, total: previousTotal }, signal) {
  const from = anchorId ? offset - 1 : offset;
  const response = await fetch(apiUrl(`multisig/jobs?${query}&limit=${PAGE_SIZE}&offset=${from}`), {
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('invalid_job_list');
  const jobs = data.map(readJob);
  // Dieselbe ID zweimal in einer Antwort: widerspruechliche Seite (Review SFR-9).
  if (new Set(jobs.map((job) => job.id)).size !== jobs.length) throw new Error('invalid_job_list');

  // SFR-11: Der Server hat nicht alle Jobs live bei Horizon geprueft (Zeitbudget oder Horizon-Fehler). Header oder
  // Feld je Job, damit ein Proxy, der den Header verwirft, den Hinweis nicht verschluckt.
  const partial = response.headers?.get('X-Skm-List-Partial') === '1' || jobs.some((job) => job.liveCheckIncomplete === true);

  // Beide Backends zaehlen nach Netz, Konto und Signer, vor einem Statusfilter (SFR-10). PHP liefert hoechstens
  // eine Seite, Node ignoriert limit und offset und liefert die ganze Liste mit demselben Zaehler.
  const header = response.headers?.get('X-Total-Count');
  // Ohne Zaehler gilt eine Liste nur dann als vollstaendig, wenn sie nicht genau eine volle Seite ist: PHP liefert
  // hoechstens PAGE_SIZE, eine volle Seite ohne Header kann abgeschnitten sein (Proxy verwirft ihn), Review SF-7.
  if (header == null && offset === 0 && jobs.length !== PAGE_SIZE) return { jobs, next: null, partial };
  const total = Number(header);
  if (!/^\d+$/.test(header ?? '') || !Number.isSafeInteger(total)) {
    throw new Error('invalid_job_list');
  }
  // Mehr Zeilen, als laut Zaehler ab diesem Offset uebrig sind: widerspruechlich (Review SFR-9).
  if (jobs.length > Math.max(0, total - from)) throw new Error('invalid_job_list');
  // Anderer Zaehler als auf der vorigen Seite oder anderer Anker: Liste verschoben, von vorn laden. Der Zaehler faengt
  // auch Loeschen und Hinzukommen gleichzeitig nicht ab, wenn beide sich aufheben; dann zeigt die Liste bis zum
  // Aktualisieren einen alten Stand (nur Anzeige, Aktionen prueft der Server).
  if (anchorId && ((previousTotal != null && total !== previousTotal) || jobs[0]?.id !== anchorId)) throw new Error(LIST_SHIFTED);
  // Jede gelieferte Zeile zählt für den Offset, auch wenn wir ihre ID schon kennen.
  const nextOffset = from + jobs.length;
  if (!jobs.length && from < total) throw new Error('invalid_job_list');
  // Folgeseite ohne Fortschritt (nur der Anker) bei offenem Rest: Antwort passt nicht zum Zaehler.
  if (anchorId && nextOffset <= offset && nextOffset < total) throw new Error('invalid_job_list');
  const last = jobs[jobs.length - 1]?.id;
  return { jobs, next: nextOffset < total && last ? { query, offset: nextOffset, anchorId: last, total } : null, partial };
}

export function useMultisigJobList({ network, accountId, includeSigner, refreshKey }) {
  const firstPages = useMemo(() => {
    if (!accountId) return [];
    const queries = [new URLSearchParams({ network, accountId })];
    if (includeSigner) queries.push(new URLSearchParams({ network, signer: accountId }));
    return queries.map((query) => ({ query: query.toString(), offset: 0 }));
  }, [network, accountId, includeSigner]);

  const [state, setState] = useState(null);
  const [refreshCount, setRefreshCount] = useState(0);
  const active = useRef(null);
  const current = state?.scope === firstPages ? state : null;
  const data = current?.data;

  const requestPages = useCallback(async (pages, append = false) => {
    active.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const timer = setTimeout(() => controller.abort('timeout'), LOAD_TIMEOUT_MS);
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    setState((prev) => ({
      scope: firstPages,
      loading: true,
      data: prev?.scope === firstPages ? prev.data : null,
      error: prev?.scope === firstPages ? prev.error : null,
    }));

    let restart = false;
    try {
      const results = await Promise.all(pages.map((page) => fetchPage(page, signal)));
      if (active.current !== controller) return;
      signal.throwIfAborted();
      setState((prev) => {
        const byId = new Map(append ? prev.data.jobs.map((j) => [j.id, j]) : []);
        for (const page of results) {
          for (const job of page.jobs) {
            // Beim Nachladen gilt der neuere Stand eines schon bekannten Jobs (z. B. der Anker, inzwischen geklaert),
            // an seiner bisherigen Stelle (Review SFR-9). Beim ersten Laden zaehlt der erste Treffer (Konto vor Signer).
            if (append || !byId.has(job.id)) byId.set(job.id, job);
          }
        }
        // partial gehoert zum Ladestand: Nachladen behaelt ihn, jedes Laden von vorn (Aktualisieren, Neustart nach
        // verschobener Liste) bestimmt ihn neu, ein Konto- oder Filterwechsel verwirft ihn mit den Daten.
        const partial = (append && prev.data.partial) || results.some((page) => page.partial);
        return {
          scope: firstPages,
          loading: false,
          data: { jobs: [...byId.values()], next: results.map((page) => page.next).filter(Boolean), partial },
          error: null,
        };
      });
    } catch (cause) {
      if (active.current !== controller) return;
      if (append && cause?.message === LIST_SHIFTED && !signal.aborted) {
        restart = true;
      } else {
        const error = { append, timedOut: signal.reason === 'timeout', message: cause?.message };
        setState((prev) => ({ ...prev, loading: false, error }));
      }
    } finally {
      clearTimeout(timer);
      if (active.current === controller) active.current = null;
      controller.abort();
    }
    // Verschobene Liste: ganz neu laden statt anhaengen, damit kein Job fehlt.
    if (restart) setRefreshCount((count) => count + 1);
  }, [firstPages]);

  useEffect(() => {
    if (!firstPages.length) return;
    void requestPages(firstPages);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [firstPages, requestPages, refreshCount, refreshKey]);

  const refresh = () => setRefreshCount((count) => count + 1);
  const loadMore = () => {
    if (!active.current && data?.next.length) void requestPages(data.next, true);
  };

  return {
    jobs: data?.jobs ?? EMPTY_JOBS,
    loading: current?.loading ?? firstPages.length > 0,
    loaded: !!data,
    hasMore: !!data?.next.length,
    partial: !!data?.partial,
    error: current?.error,
    refresh,
    loadMore,
  };
}
