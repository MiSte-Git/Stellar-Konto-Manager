import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../apiBase.js';
import { isTxHash, jobEvidenceRank, readCheckFlag } from './jobResponse.js';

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
  // Review SGA-3, SGB-12: Pruefflags muessen boolesch sein. Jeder andere mitgelieferte Wert (auch null oder "true")
  // gilt als gesetzt: Pruefung ausstehend bzw. unvollstaendig, die Zeile ist nicht auswaehlbar und belegt keine Klaerung.
  let out = job.id === id ? job : { ...job, id };
  // Review SGD-16: ausdruecklicher Misserfolg oder widerspruechliche IDs (id und jobId verschieden) in einer Zeile: nicht
  // auswaehlbar, Hinweis auf Widerspruch wie bei abweichenden Hashes.
  const idConflict = job.id != null && job.jobId != null && job.id !== job.jobId;
  if ((Object.prototype.hasOwnProperty.call(job, 'ok') && job.ok !== true) || idConflict) {
    out = { ...out, liveCheckIncomplete: true, listConflict: true };
  }
  for (const flag of ['ledgerCheckPending', 'liveCheckIncomplete']) {
    if (Object.prototype.hasOwnProperty.call(out, flag) && out[flag] !== undefined && typeof out[flag] !== 'boolean') {
      out = { ...out, [flag]: readCheckFlag(out, flag) };
    }
  }
  return out;
}

// Die Liste hat sich zwischen zwei Seiten verschoben (Job geloescht oder neu): von vorn laden (Review SF-7).
const LIST_SHIFTED = 'job_list_shifted';

// anchorId: letzter Job der vorigen Seite dieser Abfrage. Die Folgeseite beginnt einen Eintrag frueher und muss mit
// ihm anfangen, sonst haette der Offset nach einer Loeschung einen Job uebersprungen (Review SF-7).
// total: Zaehler der vorigen Seite dieser Abfrage. Aendert er sich, hat sich die Liste verschoben (Review SFR-9).
// seen: IDs, die diese Abfrage auf frueheren Seiten schon geliefert hat. Nur der Anker darf wiederkommen; jede weitere
// Wiederholung ist eine widerspruechliche Folge und ein Fehler (Review SFX-14). Ueberschneidungen zwischen Konto- und
// Signerabfrage bleiben erlaubt, jede Abfrage fuehrt ihre eigene Menge.
async function fetchPage({ query, offset, anchorId, total: previousTotal, seen = [] }, signal) {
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
  const known = new Set(seen);
  if ((anchorId ? jobs.slice(1) : jobs).some((job) => known.has(job.id))) throw new Error('invalid_job_list');
  // Jede gelieferte Zeile zählt für den Offset, auch wenn wir ihre ID schon kennen.
  const nextOffset = from + jobs.length;
  if (!jobs.length && from < total) throw new Error('invalid_job_list');
  // Folgeseite ohne Fortschritt (nur der Anker) bei offenem Rest: Antwort passt nicht zum Zaehler.
  if (anchorId && nextOffset <= offset && nextOffset < total) throw new Error('invalid_job_list');
  const last = jobs[jobs.length - 1]?.id;
  for (const job of jobs) known.add(job.id);
  return { jobs, next: nextOffset < total && last ? { query, offset: nextOffset, anchorId: last, total, seen: [...known] } : null, partial };
}

// Review SFY-5: Beweiskraft eines Status. Ein Ergebnis aus dem Ledger (gesendet oder fehlgeschlagen) schlaegt einen
// unklaren Submit, der schlaegt einen nur aus Zeit oder Sequence abgeleiteten Endzustand, der schlaegt offen.
// Review SFZ-10: Eine abgeschlossene Klaerung eines unklaren Submits (beide Server setzen resolvedAt nur, wenn sie
// den Status nach dem Ledger-Abgleich aendern) schlaegt den unklaren Submit; ohne resolvedAt oder mit noch
// ausstehender Pruefung bleibt ein Endzustand abgeleitet und verdeckt keinen unklaren Submit.
// Review SGA-3: Als Beleg zaehlt nur ein lesbarer Zeitpunkt (Node toISOString, PHP gmdate c) bei abgeschlossener
// Pruefung. Ein Objekt, ein unlesbarer Text oder eine ausstehende Pruefung belegt nichts.
// Review SGB-12: nur in einem der beiden Serverformate mit gueltigem Kalendertag, nur fuer Endzustaende, die eine
// Klaerung ohne Ledger-Treffer ergibt (expired, obsolete_seq; nicht rejected), und nur bei vollstaendiger Pruefung.
// Die Regel steht in jobResponse.js (isResolvedClarification), der Ergebnisdialog nutzt sie auch (Review SGC-2).
// Rangfolge seit SGC-11 gemeinsam mit dem Job-Detail (jobEvidenceRank in jobResponse.js).
const statusRank = jobEvidenceRank;
const WARNING_FLAGS = ['liveCheckIncomplete', 'ledgerCheckPending'];
const withFlagsOf = (base, other) => {
  const out = { ...base };
  for (const flag of WARNING_FLAGS) if (base[flag] === true || other[flag] === true) out[flag] = true;
  return out;
};
// Review SFZ-5: zwei verschiedene Ledger-Ergebnisse fuer denselben Job sind ein Widerspruch, auch ueber Seiten. Die
// Zeile behaelt den Versandhinweis (gesendet geht vor fehlgeschlagen), damit niemand die Zahlung neu anlegt.
const ledgerConflict = (existing, incoming) => {
  const [shown, other] = incoming.status === 'submitted_success' ? [incoming, existing] : [existing, incoming];
  return { ...withFlagsOf(shown, other), liveCheckIncomplete: true, listConflict: true };
};

// Review SFX-15, SFY-5: Derselbe Job aus zwei Antworten. Der Stand mit hoeherer Beweiskraft gilt (statusRank), ein
// niedrigerer ersetzt ihn nie, auch nicht beim Nachladen. Gleichzeitig geladene Doppelmeldungen (Konto- und
// Signerabfrage desselben Abrufs) vereinen ausserdem ihre Warnungen; widersprechen sie sich bei gleicher Beweiskraft
// (z. B. gesendet und fehlgeschlagen), ist der Stand unsicher: Warnung liveCheckIncomplete, damit nicht auswaehlbar,
// und die Liste bietet Neu laden an (listConflict). Beim Nachladen ist eine Antwort gleicher Beweiskraft eine neue
// Pruefung: ihr Stand und ihre Warnungen gelten.
// Review SGA-3: Dieselbe Job-ID mit anderem Transaktionshash ist kein neuerer Stand desselben Jobs, sondern ein
// Widerspruch. Ein unklarer Submit bleibt dann sichtbar (sonst der Stand mit hoeherer Beweiskraft), die Zeile ist
// nicht auswaehlbar und die Liste bietet Neu laden an.
// Review SGC-14: nur ein Hash im Serverformat (64 Hexzeichen) belegt die Identitaet; leer oder Leerraum nicht.
const hashOf = (job) => (isTxHash(job?.txHash) ? job.txHash : '');
// Im Widerspruch zaehlt eine Klaerung nicht (Rang 2,5 wie 1): Nur ein Ledger-Ergebnis geht einem unklaren Submit vor.
const conflictRank = (job) => {
  const rank = statusRank(job);
  return rank === 2.5 ? 1 : rank;
};
function identityConflict(existing, incoming) {
  const unclear = [existing, incoming].find((job) => String(job?.status || '') === 'submit_unclear');
  const ranked = conflictRank(incoming) > conflictRank(existing) ? incoming : existing;
  // Review SGC-15: ein belegter Ledger-Erfolg bleibt in jedem Widerspruch sichtbar, auch gegen fehlgeschlagen gleichen
  // Rangs und unabhaengig von der Reihenfolge.
  const success = [incoming, existing].find((job) => String(job?.status || '') === 'submitted_success');
  const shown = success || (conflictRank(ranked) === 3 ? ranked : (unclear || ranked));
  const other = shown === existing ? incoming : existing;
  return { ...withFlagsOf(shown, other), liveCheckIncomplete: true, listConflict: true };
}

function mergeJob(existing, incoming, { sameBatch }) {
  // Review SGC-14: schon der erste Treffer ohne Hash im Serverformat ist ungeklaert und nicht auswaehlbar.
  if (!existing) return hashOf(incoming) ? incoming : { ...incoming, liveCheckIncomplete: true, listConflict: true };
  // Review SGB-12: ohne Hash auf einer Seite laesst sich die Identitaet nicht pruefen; das gilt wie ein Widerspruch.
  // Review SGB-13: Ein erkannter Widerspruch bleibt bis zu einem vollstaendigen Neuabruf, unabhaengig vom Rang einer
  // spaeteren Antwort; ein belegter Ledger-Erfolg bleibt dabei sichtbar.
  if (!hashOf(existing) || !hashOf(incoming) || hashOf(existing) !== hashOf(incoming)
    || existing.listConflict === true || incoming.listConflict === true) {
    return identityConflict(existing, incoming);
  }
  const a = statusRank(existing);
  const b = statusRank(incoming);
  if (a > b) return withFlagsOf(existing, incoming);
  if (b > a) return sameBatch ? withFlagsOf(incoming, existing) : incoming;
  if (a === 3 && String(existing.status || '') !== String(incoming.status || '')) return ledgerConflict(existing, incoming);
  // Ein schon erkannter Widerspruch bleibt beim Nachladen stehen, bis die Liste neu geladen wird.
  if (!sameBatch) return existing.listConflict === true ? withFlagsOf(existing, incoming) : incoming;
  const merged = withFlagsOf(existing, incoming);
  if (String(existing.status || '') !== String(incoming.status || '')) {
    merged.liveCheckIncomplete = true;
    merged.listConflict = true;
  }
  return merged;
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
        // Erst die Antworten dieses Abrufs untereinander (gleichzeitig, konservativ), dann gegen den bisherigen Stand
        // (Nachladen: neuere Pruefung, an der bisherigen Stelle; Review SFR-9, SFX-15). Reihenfolge Konto vor Signer.
        const batch = new Map();
        for (const page of results) {
          for (const job of page.jobs) batch.set(job.id, mergeJob(batch.get(job.id), job, { sameBatch: true }));
        }
        const byId = new Map(append ? prev.data.jobs.map((j) => [j.id, j]) : []);
        for (const [id, job] of batch) byId.set(id, mergeJob(byId.get(id), job, { sameBatch: false }));
        // partial gehoert zum Ladestand: Nachladen behaelt ihn, jedes Laden von vorn (Aktualisieren, Neustart nach
        // verschobener Liste) bestimmt ihn neu, ein Konto- oder Filterwechsel verwirft ihn mit den Daten.
        const partial = (append && prev.data.partial) || results.some((page) => page.partial);
        // Widerspruch zwischen Doppeltreffern: eigener Hinweis mit Neu laden (SFY-5), wie partial beim Nachladen behalten.
        // Review SFZ-5: aus den zusammengefuehrten Zeilen, damit auch ein Widerspruch ueber Seiten den Hinweis zeigt.
        const conflict = [...byId.values()].some((job) => job.listConflict === true);
        return {
          scope: firstPages,
          loading: false,
          data: { jobs: [...byId.values()], next: results.map((page) => page.next).filter(Boolean), partial, conflict },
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
    conflict: !!data?.conflict,
    error: current?.error,
    refresh,
    loadMore,
  };
}
