import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../apiBase.js';

const PAGE_SIZE = 100;
const LOAD_TIMEOUT_MS = 20_000;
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

async function fetchPage({ query, offset }, signal) {
  const response = await fetch(apiUrl(`multisig/jobs?${query}&limit=${PAGE_SIZE}&offset=${offset}`), {
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('invalid_job_list');
  const jobs = data.map(readJob);

  // PHP zählt pro Abfrage. Node liefert auf der ersten Seite die ganze Liste ohne Header.
  const header = response.headers?.get('X-Total-Count');
  if (header == null && offset === 0) return { jobs, next: null };
  const total = Number(header);
  if (!/^\d+$/.test(header ?? '') || !Number.isSafeInteger(total)) {
    throw new Error('invalid_job_list');
  }
  // Jede gelieferte Zeile zählt für den Offset, auch wenn wir ihre ID schon kennen.
  const nextOffset = offset + jobs.length;
  if (!jobs.length && offset < total) throw new Error('invalid_job_list');
  return { jobs, next: nextOffset < total ? { query, offset: nextOffset } : null };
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

    try {
      const results = await Promise.all(pages.map((page) => fetchPage(page, signal)));
      if (active.current !== controller) return;
      signal.throwIfAborted();
      setState((prev) => {
        const byId = new Map(append ? prev.data.jobs.map((j) => [j.id, j]) : []);
        for (const page of results) {
          for (const job of page.jobs) {
            if (!byId.has(job.id)) byId.set(job.id, job);
          }
        }
        return {
          scope: firstPages,
          loading: false,
          data: { jobs: [...byId.values()], next: results.map((page) => page.next).filter(Boolean) },
          error: null,
        };
      });
    } catch (cause) {
      if (active.current !== controller) return;
      const error = { append, timedOut: signal.reason === 'timeout', message: cause?.message };
      setState((prev) => ({ ...prev, loading: false, error }));
    } finally {
      clearTimeout(timer);
      if (active.current === controller) active.current = null;
      controller.abort();
    }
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
    error: current?.error,
    refresh,
    loadMore,
  };
}
