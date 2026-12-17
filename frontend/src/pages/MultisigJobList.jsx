import React, { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FINAL_JOB_STATUSES, needsSignatureFrom } from '../utils/multisig/jobSigningState.js';
import { useMultisigJobList } from '../utils/multisig/useMultisigJobList.js';
import { readHiddenJobIds, writeHiddenJobIds } from '../utils/multisig/hiddenJobs.js';
import { deleteMultisigJob, getMultisigJobChallenge, signMultisigJobChallenge } from '../utils/multisigApi.js';
import { SESSION_LOCKED_EVENT, getSessionSecret } from '../utils/sessionSecrets.js';
import { useActionFlow } from '../utils/flow/actionFlow.js';
import { keypairFromSecret } from '../utils/signers/keyMaterial.js';
import { DELETE_RATE_WAITS_PER_JOB, deleteRetryWaitSeconds, waitWithCountdown } from '../utils/multisig/deleteRetry.js';
import { formatRetentionDate, retentionHold } from '../utils/multisig/deleteRetention.js';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { useGlobalNetwork } from '../utils/globalNetwork.js';
import { getNetworkConfig, readStoredNetworkId } from '../config/networks.js';
import { INVALID_RESPONSE, isTxHash } from '../utils/multisig/jobResponse.js';

// Eigene Button-Klassen: ohne bg-/px-Klassen greift der globale button-Stil aus index.css
// (dunkler Hintergrund, grosses Padding) und die Buttons passen nicht zum Rest der App.
const BTN = 'rounded-sm border border-gray-300 bg-white px-3 py-1 text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const BTN_DANGER = 'rounded-sm border border-red-300 bg-white px-3 py-1 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-800 dark:bg-gray-900 dark:text-red-200 dark:hover:bg-red-950';
const BTN_ROW_PRIMARY = 'rounded-sm border border-blue-600 bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 whitespace-nowrap';
const BTN_ROW_SECONDARY = 'rounded-sm border border-gray-300 bg-white px-3 py-1 text-xs text-gray-800 hover:bg-gray-50 whitespace-nowrap dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
// Jobs, die nie mehr gueltig werden koennen: kein Signieren mehr anbieten.
const DEAD_JOB_STATUSES = new Set(['obsolete_seq', 'expired']);
// Review SGE-1, SGE-3: Stand einer Zeile fuer das Job-Detail, das ihn ohne gemerkten Key nicht selbst laden kann. Nur die
// Felder, die das Detail fuer Status und Klaerung braucht; fehlende Felder bleiben fehlend (createdAt: Altjob).
// Review SGG-5: resolvedAt unveraendert dazu (belegt eine Klaerung von submit_unclear, Rang des Listenstands im Detail);
// getrennt von ledgerCheckedAt, das ueber die Neuanlage entscheidet.
const DETAIL_ENTRY_FIELDS = ['status', 'ledgerCheckPending', 'liveCheckIncomplete', 'ledgerCheckedAt', 'resolvedAt', 'createdAt', 'txHash'];
function listEntryForDetail(j) {
  const entry = { id: j.id };
  for (const key of DETAIL_ENTRY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(j, key) && j[key] !== undefined) entry[key] = j[key];
  }
  return entry;
}
const BTN_ROW_LINK = 'rounded-sm border-0 bg-transparent px-1 py-0.5 text-xs text-gray-600 hover:underline dark:bg-transparent dark:text-gray-300 whitespace-nowrap';

// Netzwerkfehler von fetch: Chrome 'Failed to fetch', Safari/WebKit 'Load failed', Firefox 'NetworkError ...'.
function isNetworkError(message) {
  return /failed to fetch|load failed|networkerror|network request failed/i.test(String(message || ''));
}

// Blob-URL erst spaeter freigeben: Manche Browser lesen die Datei erst nach dem Speichern-Dialog (Review J-6).
const EXPORT_URL_REVOKE_MS = 60000;

// JSON-Datei mit Jobs, gleiches Format fuer Exportieren und den Export vor dem Loeschen (J1). Wirft bei Fehlern.
function downloadJobsJson(jobs, netLabel, accountId, suffix = '') {
  const payload = JSON.stringify(jobs || [], null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    link.href = url;
    link.download = `multisig-jobs-${netLabel}-${accountId || 'unknown'}-${ts}${suffix ? `-${suffix}` : ''}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), EXPORT_URL_REVOKE_MS);
  }
}

function MultisigJobList({ onBack, publicKey, onOpenDetail, refreshKey = 0 }) {
  const { t, i18n } = useTranslation(['multisig', 'common']);
  const [onlyPendingForMe, setOnlyPendingForMe] = useState(false);
  const [includeSignerJobs, setIncludeSignerJobs] = useState(true);
  // Ausblenden (nur lokal) und Loeschen abgeschlossener Jobs (Auswahl).
  const [hiddenIds, setHiddenIds] = useState(() => new Set());
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [deletePanel, setDeletePanel] = useState(null); // { needsKey } solange offen
  const [deleteInput, setDeleteInput] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleteResult, setDeleteResult] = useState(null); // { deleted, failed: [{ id, reason }], stopped, cancelled }
  // Warten nach 429: { seconds, done, total } solange die Liste wartet
  const [deleteWait, setDeleteWait] = useState(null);
  // Review J-6: zweiter Schritt nach dem Export, { count } solange die Rueckfrage offen ist. Key und exportierte Jobs
  // nur im Ref (nicht im State); geloescht werden genau die exportierten Jobs.
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const deletePendingRef = useRef(null); // { kp, jobs }
  // Sofortige Sperre gegen Doppelklick: der State greift erst nach dem naechsten Render.
  const deleteInFlightRef = useRef(false);
  // Review SGB-14 bis SGB-17: Loeschen ist ein Ablauf ab dem Klick auf Loeschen bis zum Ende des Laufs. Er haelt Konto,
  // Netz, Sperre und die Auswahl (ID, Hash, Status) fest; waehrenddessen ist die Auswahl gesperrt.
  const deleteFlow = useActionFlow();
  const cancelDeleteFlow = deleteFlow.cancel;
  // Abbruch des laufenden Loeschens (Abbrechen, Kontowechsel, Verlassen der Seite)
  const deleteAbortRef = useRef(null);
  // Grund des Abbruchs: 'user' (Abbrechen, Ergebnis zeigen) oder 'switch' (Kontowechsel, Netzwechsel, Verlassen der
  // Seite: das Ergebnis gehoert nicht mehr zu dieser Ansicht, Review B1-1).
  useEffect(() => () => { deleteAbortRef.current?.abort('switch'); }, []);
  // Review SGC-13: Oeffnen des Loeschfelds hat eine eigene Generation; ein spaet zurueckkehrendes Key-Lesen oeffnet kein
  // inzwischen geschlossenes oder zurueckgesetztes Feld.
  const openGenRef = useRef(0);
  const [openingPanel, setOpeningPanel] = useState(false);
  // Review SGC-12: Sperre, Konto- oder Netzwechsel beenden den Loeschablauf vollstaendig: laufender Lauf und Countdown
  // abbrechen, ein auf die Bestaetigung wartender Ablauf wird freigegeben (sonst bliebe die Auswahl gesperrt), Key-Feld
  // und Vormerkung leeren.
  const resetDeleteFlow = useCallback((abortReason) => {
    deleteAbortRef.current?.abort(abortReason);
    cancelDeleteFlow();
    const pending = deletePendingRef.current;
    deletePendingRef.current = null;
    pending?.flow?.end();
    openGenRef.current += 1;
    setOpeningPanel(false);
    setDeleteConfirm(null);
    setDeleteInput('');
  }, [cancelDeleteFlow]);

  // Review SGA-5: dasselbe Netz wie der Kopf (gemeinsamer Leser und Registry), nicht der woertliche Speicherwert. Ein
  // Wechsel setzt Auswahl und laufendes Loeschen unten zurueck.
  const [activeNetwork] = useGlobalNetwork();
  const netLabel = getNetworkConfig(activeNetwork).backendId;

  const accountId = (() => {
    const direct = (publicKey || '').trim();
    if (direct) return direct;
    try { return (window.localStorage?.getItem('SKM_LAST_ACCOUNT') || '').trim(); } catch { return ''; }
  })();
  // Review SGC-13: Ablaeufe lesen Konto und Netz der aktuellen Anzeige, nicht die Werte vom Klick.
  const accountRef = useRef(accountId);
  accountRef.current = accountId;
  const netLabelRef = useRef(netLabel);
  netLabelRef.current = netLabel;
  // Anzeige und gespeichertes Netz stimmen ueberein (ein anderer Tab kann schon gewechselt haben, bevor das Ereignis da
  // ist): sonst weder Key lesen noch exportieren oder loeschen.
  const networkMatches = () => getNetworkConfig(readStoredNetworkId()).backendId === netLabelRef.current;

  const { jobs, loading, loaded, hasMore, partial, conflict, error, refresh, loadMore } = useMultisigJobList({
    network: netLabel,
    accountId,
    // Auch bei fremden Konten kann meine Unterschrift fehlen.
    includeSigner: includeSignerJobs || onlyPendingForMe,
    refreshKey,
  });
  useEffect(() => {
    setHiddenIds(readHiddenJobIds(netLabel, accountId));
    // Ein laufendes Loeschen gehoert zum vorherigen Konto oder Netz: vor dem naechsten Job beenden.
    resetDeleteFlow('switch');
    setSelected(new Set());
    setDeletePanel(null);
    setDeleteResult(null);
    setDeleteError('');
  }, [netLabel, accountId, resetDeleteFlow]);

  const renderStatus = (status) => t(`multisig:list.status.${status}`, status);

  const jobsToShow = useMemo(() => {
    const visible = showHidden ? jobs : jobs.filter((j) => !hiddenIds.has(j.id));
    if (!onlyPendingForMe || !accountId) return visible;
    return visible.filter((j) => needsSignatureFrom(j, accountId));
  }, [jobs, onlyPendingForMe, accountId, hiddenIds, showHidden]);
  const hiddenCount = useMemo(() => jobs.filter((j) => hiddenIds.has(j.id)).length, [jobs, hiddenIds]);
  // ES-8: Ein noch nicht im Ledger geklaerter Job ist nicht loeschbar (Backend 409 ledger_check_pending).
  // J1: Gesendete Jobs bleiben bis deletableAt (Backend, Serveruhr), bis dahin nur ausblenden.
  // SFR-11: Ohne vollstaendige Live-Pruefung nicht auswaehlbar (das Backend prueft beim Loeschen ohnehin live).
  // Review SGC-14: nur mit Hash im Serverformat, sonst laesst sich die Identitaet der Zeile nicht pruefen.
  const isDeletable = (j) => FINAL_JOB_STATUSES.has(String(j?.status || '')) && j?.ledgerCheckPending !== true
    && j?.liveCheckIncomplete !== true && isTxHash(j?.txHash) && !retentionHold(j).held;
  const retentionText = (j) => {
    const hold = retentionHold(j);
    if (!hold.held) return '';
    return hold.date
      ? t('multisig:list.retentionHint', { date: formatRetentionDate(hold.date, i18n.language) })
      : t('multisig:list.retentionHintNoDate');
  };
  const deletableShown = useMemo(() => jobsToShow.filter(isDeletable), [jobsToShow]);
  const selectedShown = useMemo(() => deletableShown.filter((j) => selected.has(j.id)), [deletableShown, selected]);
  // Review SGA-4: aktueller Stand fuer laufende Loeschablaeufe (Closures halten den Stand vom Klick).
  const listStateRef = useRef({ loading: false, jobsById: new Map(), selectedShown: [] });
  listStateRef.current = { loading, jobsById: new Map(jobs.map((j) => [j.id, j])), selectedShown };
  // Ein vorgemerkter Job darf nur geloescht werden, wenn die Liste nicht laedt und er unveraendert loeschbar ist:
  // gleiche ID, gleicher Hash, gleicher Status, ohne neue Warnung oder neuen Widerspruch.
  const stillDeletable = (job) => {
    const state = listStateRef.current;
    if (state.loading) return false;
    const current = state.jobsById.get(job.id);
    return !!current && isDeletable(current) && current.listConflict !== true && isTxHash(job.txHash)
      && current.txHash === job.txHash && String(current.status || '') === String(job.status || '');
  };
  const listChanged = () => {
    deletePendingRef.current = null;
    setDeleteConfirm(null);
    setDeleteInput('');
    setDeleteError(t('multisig:list.deleteListChanged'));
  };
  // Festgehaltene Auswahl des Ablaufs: ID, Hash und Status je Job, in Reihenfolge.
  const selectionKey = () => listStateRef.current.selectedShown.map((j) => ({ id: j.id, txHash: j.txHash || '', status: j.status || '' }));
  // Review SGB-15: Sperren entwertet den Loeschablauf samt eingegebenem Key, vorgemerktem Keypair, Bestaetigung und
  // Wartezeit; ein laufender Lauf stoppt vor der naechsten Challenge (der Ablauf prueft die Sperr-Epoche).
  useEffect(() => {
    // Review SGC-12: auch ein wartender Ablauf wird freigegeben und ein laufender Countdown sofort beendet.
    // Review SGD-15: Ein gemerkter Key gilt nach der Sperre nicht mehr; ein offenes Feld verlangt die Eingabe erneut.
    const onLocked = () => {
      resetDeleteFlow('lock');
      setDeletePanel((panel) => (panel ? { needsKey: true } : panel));
    };
    window.addEventListener(SESSION_LOCKED_EVENT, onLocked);
    return () => window.removeEventListener(SESSION_LOCKED_EVENT, onLocked);
  }, [resetDeleteFlow]);
  // Review SGD-15: Netzwechsel hin und zurueck vor dem naechsten Rendern aendert netLabel nicht. Die gemeinsame Netzepoche
  // (utils/globalNetwork.js, Listener beim Laden des Moduls registriert) hat dann den Ablauf schon entwertet: wartende
  // Bestaetigung und Wartezeit sofort zuruecksetzen.
  useEffect(() => {
    const onNetworkEvent = (e) => {
      if (e?.type === 'storage' && e.key != null && e.key !== 'SKM_NETWORK') return;
      const pending = deletePendingRef.current;
      const running = deleteFlow.running();
      if ((pending && !pending.flow.valid()) || (running && !running.valid())) {
        resetDeleteFlow('switch');
        setDeletePanel(null);
      }
    };
    window.addEventListener('storage', onNetworkEvent);
    window.addEventListener('stm-network-changed', onNetworkEvent);
    return () => {
      window.removeEventListener('storage', onNetworkEvent);
      window.removeEventListener('stm-network-changed', onNetworkEvent);
    };
  }, [resetDeleteFlow, deleteFlow]);

  const toggleHidden = (id) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeHiddenJobIds(netLabel, accountId, next);
      return next;
    });
  };
  const toggleSelected = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allSelected = deletableShown.length > 0 && selectedShown.length === deletableShown.length;
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(deletableShown.map((j) => j.id)));

  // Loeschen: je Job eine Challenge holen, mit dem Key des geladenen Kontos und Zweck
  // `delete` signieren und loeschen. Das Backend loescht nur Jobs im Endzustand und nur fuer
  // aktuelle Signer des Job-Kontos (live geprueft); ein Job-Token wird dafuer nicht gebraucht.
  const openDeletePanel = async () => {
    if (openingPanel) return;
    const gen = ++openGenRef.current;
    const account = accountId;
    const net = netLabel;
    setDeleteError('');
    setDeleteInput('');
    setDeleteResult(null);
    // Review SGC-13: vor dem Lesen Anzeige und gespeichertes Netz abgleichen, Netz ausdruecklich uebergeben.
    if (!networkMatches()) {
      setDeleteError(t('multisig:list.deleteListChanged'));
      return;
    }
    setOpeningPanel(true);
    try {
      const stored = await getSessionSecret(account, account, net);
      if (gen !== openGenRef.current || accountRef.current !== account || netLabelRef.current !== net) return;
      setDeletePanel({ needsKey: !stored });
    } finally {
      if (gen === openGenRef.current) setOpeningPanel(false);
    }
  };
  const deleteSelected = async () => {
    if (deleting || deleteConfirm || !selectedShown.length) return;
    if (!networkMatches()) {
      setDeleteError(t('multisig:list.deleteListChanged'));
      return;
    }
    // Review SGB-16, SGC-13: Auswahl, Konto und Netz gelten ab dem Klick (aktuelle Werte per Ref); der Ablauf sperrt
    // Auswahl und Key-Feld bis zum Ende. Verwendet wird der Key vom Klick.
    const flow = deleteFlow.begin({ account: () => accountRef.current, net: () => netLabelRef.current, selection: selectionKey });
    if (!flow) return;
    const typedKey = deleteInput.trim();
    let keepFlow = false;
    try {
      keepFlow = await runDelete(flow, typedKey);
    } finally {
      if (!keepFlow) flow.end();
    }
  };
  // Gibt true zurueck, wenn der Ablauf mit der Bestaetigung weiterlaeuft.
  const runDelete = async (flow, typedKey) => {
    setDeleteError('');
    const stored = await getSessionSecret(accountId, accountId, netLabel);
    // Review SGB-15/16/17: Abbrechen, Sperre, Wechsel oder geaenderte Auswahl waehrend des Key-Lesens: kein Export.
    if (!flow.valid()) {
      listChanged();
      return false;
    }
    let kp;
    try {
      kp = keypairFromSecret(stored || typedKey);
    } catch {
      setDeleteError(t('multisig:detail.unlock.invalid', 'Ungültiger Secret Key.'));
      return false;
    }
    if (kp.publicKey() !== accountId) {
      setDeleteError(t('multisig:detail.unlock.wrongKey', { account: accountId, defaultValue: 'Dieser Secret Key gehört nicht zum geladenen Konto {{account}}.' }));
      return false;
    }
    // Review SGA-4: nach dem Key-Lesen der aktuelle Stand; waehrend eines Abrufs kein Export. Die Auswahl ist dieselbe
    // wie beim Klick (flow.valid oben, SGB-16).
    const toDelete = listStateRef.current.selectedShown;
    if (!toDelete.length || !toDelete.every(stillDeletable)) {
      listChanged();
      return false;
    }
    // J1: Vor der ersten Anfrage die ausgewaehlten Jobs als JSON speichern. Scheitert das, wird nichts geloescht.
    try {
      downloadJobsJson(toDelete, netLabel, accountId, 'loeschung');
    } catch (e) {
      console.error('export before delete failed', e);
      setDeleteError(t('multisig:list.deleteExportFailed'));
      return false;
    }
    // Review J-6: Ob der Browser die Datei gespeichert hat, meldet er nicht. Deshalb erst nach eigener Bestaetigung
    // loeschen (Fokus auf Abbrechen); Abbrechen loescht nichts.
    deletePendingRef.current = { kp, jobs: toDelete, flow };
    setDeleteConfirm({ count: toDelete.length });
    return true;
  };
  const cancelDeleteConfirm = () => {
    deletePendingRef.current?.flow?.end();
    deletePendingRef.current = null;
    setDeleteConfirm(null);
    // Kein Secret im Feld stehen lassen, wie nach jedem Lauf.
    setDeleteInput('');
    setDeleteError(t('multisig:list.deleteConfirmCancelled'));
  };
  const confirmDelete = async () => {
    const pending = deletePendingRef.current;
    deletePendingRef.current = null;
    setDeleteConfirm(null);
    if (!pending) return;
    if (deleteInFlightRef.current || deleting) { pending.flow?.end(); return; }
    // Review SGA-4, SGB-15: Seit dem Export geladen, geaendert, gesperrt oder gewechselt: verwerfen und neu exportieren
    // lassen, nichts loeschen.
    if (!pending.flow.valid() || !pending.jobs.every(stillDeletable)) {
      pending.flow.end();
      listChanged();
      return;
    }
    deleteInFlightRef.current = true;
    try {
      await runDeleteLoop(pending.kp, pending.jobs, pending.flow);
    } finally {
      deleteInFlightRef.current = false;
      pending.flow.end();
    }
  };
  const runDeleteLoop = async (kp, toDelete, flow) => {
    setDeleteError('');
    setDeleting(true);
    const controller = new AbortController();
    deleteAbortRef.current = controller;
    const { signal } = controller;
    let deleted = 0;
    const failed = [];
    let stopped = 0;
    let cancelled = false;
    let index = 0;
    let rateWaits = 0;
    let listChangedDuringRun = false;
    while (index < toDelete.length) {
      if (signal.aborted) {
        cancelled = true;
        stopped = toDelete.length - index;
        break;
      }
      const job = toDelete[index];
      // Review SGA-4, SGB-15: vor jeder Loeschanfrage (auch nach einer Wartezeit); aendert sich der Stand, die Sperre,
      // das Konto oder das Netz waehrend des Laufs, Rest nicht loeschen.
      if (!flow.valid() || !stillDeletable(job)) {
        listChangedDuringRun = true;
        stopped = toDelete.length - index;
        break;
      }
      try {
        const { challenge } = await getMultisigJobChallenge(job.id, accountId);
        // Review SGB-14: nach der Challenge und vor ihrer Signatur erneut; Abbrechen zaehlt hier ebenso.
        if (signal.aborted) {
          cancelled = true;
          stopped = toDelete.length - index;
          break;
        }
        if (!flow.valid() || !stillDeletable(job)) {
          listChangedDuringRun = true;
          stopped = toDelete.length - index;
          break;
        }
        await deleteMultisigJob(job.id, accountId, signMultisigJobChallenge(kp.secret(), challenge, 'delete'), challenge);
        deleted += 1;
        index += 1;
        rateWaits = 0;
      } catch (e) {
        // Zu viele Anfragen: die gemeldete Zeit abwarten und denselben Job erneut versuchen.
        if (e?.status === 429) {
          if (rateWaits >= DELETE_RATE_WAITS_PER_JOB) {
            stopped = toDelete.length - index;
            break;
          }
          rateWaits += 1;
          const done = index;
          const waited = await waitWithCountdown(deleteRetryWaitSeconds(e), signal, (seconds) => {
            if (!signal.aborted) setDeleteWait({ seconds, done, total: toDelete.length });
          });
          setDeleteWait(null);
          if (!waited) {
            cancelled = true;
            stopped = toDelete.length - index;
            break;
          }
          continue;
        }
        index += 1;
        rateWaits = 0;
        const reason = e?.status === 403
          ? t('multisig:list.deleteNotSigner', 'kein Signer')
          : e?.status === 503
            ? t('multisig:list.deleteHorizonUnavailable', 'Horizon nicht erreichbar')
          : e?.message === 'not_final'
            ? t('multisig:list.deleteNotFinal', 'nicht abgeschlossen')
          : e?.message === 'ledger_check_pending'
            ? t('multisig:list.deleteLedgerCheckPending')
          : e?.message === 'retention_period'
            ? (Number.isFinite(Date.parse(e?.deletableAt || ''))
              ? t('multisig:list.deleteRetention', { date: formatRetentionDate(new Date(Date.parse(e.deletableAt)), i18n.language) })
              : t('multisig:list.deleteRetentionNoDate'))
          : e?.message === 'multisig.jobs.invalid_challenge'
            ? t('multisig:list.deleteInvalidChallenge')
          // Review SGC-16: 2xx ohne ok:true: nicht als geloescht zaehlen; die Liste wird danach neu geladen.
          : e?.code === INVALID_RESPONSE
            ? t('multisig:list.deleteUnclear')
            : String(e?.message || 'delete_failed');
        failed.push({ id: job.id, reason });
      }
    }
    if (deleteAbortRef.current === controller) deleteAbortRef.current = null;
    setDeleteWait(null);
    setDeleting(false);
    // Wechsel oder Verlassen: kein Ergebnis und kein Neuladen in einer Ansicht, zu der der Lauf nicht mehr gehoert.
    if (signal.aborted && signal.reason === 'switch') return;
    setDeleteInput('');
    setDeletePanel(null);
    setSelected(new Set());
    setDeleteResult({ deleted, failed, stopped, cancelled, listChanged: listChangedDuringRun });
    refresh();
  };
  // Abbrechen: vor dem Loeschen schliesst es das Feld, waehrend des Loeschens beendet es den Lauf vor dem naechsten
  // Job (ein schon gesendeter Job wird noch gezaehlt).
  const cancelDelete = () => {
    if (deleting) {
      deleteAbortRef.current?.abort('user');
      return;
    }
    // Review SGB-17: Abbrechen waehrend des Key-Lesens entwertet den Ablauf, es folgen weder Export noch Bestaetigung.
    // Review SGD-14: auch ein noch laufendes Oeffnen gilt danach nicht mehr.
    openGenRef.current += 1;
    setOpeningPanel(false);
    deleteFlow.cancel();
    deletePendingRef.current?.flow?.end();
    deletePendingRef.current = null;
    setDeleteConfirm(null);
    setDeletePanel(null);
    setDeleteInput('');
    // Mit dem Feld schliesst auch seine Meldung (sie stuende sonst ausserhalb weiter, SGD-14).
    setDeleteError('');
  };

  const handleExport = () => {
    try {
      downloadJobsJson(jobsToShow, netLabel, accountId);
    } catch (e) {
      console.error('export failed', e);
    }
  };

  const renderSignerBadges = (job) => {
    const collected = new Set((job?.collectedSigners || []).map((s) => s.publicKey));
    const declined = new Set((job?.declinedSigners || []).map((d) => d?.publicKey));
    const shortPk = (pk) => {
      const val = pk || '';
      if (val.length <= 16) return val || t('multisig:list.signer.unknown', 'Signer');
      return `${val.slice(0, 8)}…${val.slice(-8)}`;
    };
    return (
      <div className="flex flex-wrap gap-1">
        {(job?.signers || []).map((s) => {
          const pk = s.publicKey || '';
          const signed = collected.has(pk);
          const isDeclined = !signed && declined.has(pk);
          const short = shortPk(pk);
          const tone = signed
            ? 'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-200'
            : isDeclined
              ? 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200'
              : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-100';
          return (
            <span
              key={pk || Math.random()}
              className={`px-2 py-0.5 rounded-sm text-xs ${tone}`}
              title={pk}
            >
              {short || t('multisig:list.signer.unknown', 'Signer')}
              {' '}
              {signed
                ? t('multisig:list.signer.signed', '✓')
                : isDeclined
                  ? t('multisig:list.signer.declined', 'abgelehnt')
                  : t('multisig:list.signer.missing', '…')}
            </span>
          );
        })}
      </div>
    );
  };

  if (!accountId) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">{t('multisig:list.title')}</h1>
          <div className="flex gap-2">
            <button className={BTN} onClick={onBack}>{t('common:option.back', 'Zurück')}</button>
          </div>
        </div>
        <div className="text-sm text-gray-700 dark:text-gray-200">
          {t('multisig:list.noAccount', 'Bitte lade zuerst ein Konto.')}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t('multisig:list.title')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {accountId && (
            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-200">
              <input
                type="checkbox"
                checked={onlyPendingForMe}
                onChange={(e) => setOnlyPendingForMe(!!e.target.checked)}
              />
              {t('multisig:list.filter.mine', 'Nur Aufträge, die ich noch signieren muss')}
            </label>
          )}
          {accountId && (
            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-200">
              <input
                type="checkbox"
                checked={includeSignerJobs || onlyPendingForMe}
                disabled={onlyPendingForMe}
                onChange={(e) => setIncludeSignerJobs(!!e.target.checked)}
              />
              {t('multisig:list.filter.assigned', 'Auch Aufträge, bei denen ich Signer bin')}
            </label>
          )}
          <button className={BTN} onClick={onBack}>{t('common:option.back', 'Zurück')}</button>
          <button className={BTN} onClick={refresh} disabled={loading}>{t('common:refresh', 'Refresh')}</button>
          <button className={BTN} onClick={handleExport} disabled={!jobsToShow || jobsToShow.length === 0 || loading}>
            {t('multisig:list.export', 'Exportieren')}
          </button>
          <button
            className={BTN_DANGER}
            onClick={() => { void openDeletePanel(); }}
            disabled={!selectedShown.length || loading || deleting || openingPanel || deleteFlow.busy || !!deletePanel}
          >
            {t('multisig:list.deleteSelected', { n: selectedShown.length, defaultValue: 'Auswahl löschen ({{n}})' })}
          </button>
        </div>
      </div>
      {hiddenCount > 0 && (
        <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-200">
          <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(!!e.target.checked)} />
          {t('multisig:list.showHidden', { n: hiddenCount, defaultValue: 'Ausgeblendete anzeigen ({{n}})' })}
        </label>
      )}
      {/* Review SGD-14: Fehler vor dem ersten Oeffnen (etwa abweichendes Netz) ausserhalb des noch geschlossenen Felds. */}
      {deleteError && !deletePanel && (
        <div className="text-xs text-red-700 dark:text-red-300" role="alert" data-testid="job-delete-open-error">{deleteError}</div>
      )}
      {deletePanel && (
        <form
          className="border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/30 rounded-sm p-3 space-y-2"
          data-testid="job-delete-panel"
          onSubmit={(e) => { e.preventDefault(); void deleteSelected(); }}
        >
          <div className="text-sm font-semibold">{t('multisig:list.deleteTitle', { n: selectedShown.length, defaultValue: '{{n}} abgeschlossene Jobs löschen' })}</div>
          <p className="text-xs text-gray-700 dark:text-gray-300">
            {t('multisig:list.deleteHint', { account: accountId, defaultValue: 'Gelöscht werden die Jobs für alle Signer. Erlaubt ist das nur für abgeschlossene Jobs (abgelaufen, veraltet, abgelehnt, gesendet oder fehlgeschlagen erst 90 Tage nach dem Senden). SKM meldet sich dafür je Job mit dem Secret Key von {{account}} an; der Key verlässt den Browser nicht.' })}
          </p>
          <p className="text-xs text-gray-700 dark:text-gray-300" data-testid="job-delete-ledger-hint">
            {t('multisig:list.deleteLedgerHint')}
          </p>
          <p className="text-xs text-gray-700 dark:text-gray-300" data-testid="job-delete-export-hint">
            {t('multisig:list.deleteExportHint')}
          </p>
          {deletePanel.needsKey && (
            <input
              type="password"
              value={deleteInput}
              disabled={deleting || deleteFlow.busy || !!deleteConfirm}
              onChange={(e) => setDeleteInput(e.target.value)}
              aria-label={t('multisig:list.deleteKeyLabel', 'Secret Key zum Löschen')}
              className="w-full border-2 border-red-400 rounded-sm px-3 py-2 text-sm bg-white dark:bg-gray-800"
              placeholder={t('secretKey:placeholder', 'Secret Key eingeben')}
              autoComplete="off"
              spellCheck="false"
            />
          )}
          {deleteError && <div className="text-xs text-red-700 dark:text-red-300" role="alert">{deleteError}</div>}
          {deleteWait && (
            <div className="text-xs text-amber-800 dark:text-amber-200" role="status" data-testid="job-delete-wait">
              {t('multisig:list.deleteWaiting', { seconds: deleteWait.seconds, done: deleteWait.done, total: deleteWait.total })}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className="px-3 py-1 rounded-sm border text-sm" onClick={cancelDelete}>
              {t('common:option.cancel', 'Abbrechen')}
            </button>
            <button type="submit" className="px-3 py-1 rounded-sm bg-red-600 text-white text-sm disabled:opacity-50" disabled={deleting || loading || deleteFlow.busy || !!deleteConfirm || (deletePanel.needsKey && !deleteInput.trim())}>
              {deleting ? t('common:common.loading') : t('multisig:list.deleteConfirm', 'Löschen')}
            </button>
          </div>
        </form>
      )}
      {deleteConfirm && (
        <ConfirmDialog
          title={t('multisig:list.deleteConfirmTitle', { n: deleteConfirm.count })}
          message={t('multisig:list.deleteConfirmMessage', { n: deleteConfirm.count })}
          confirmLabel={t('multisig:list.deleteConfirmNow')}
          danger
          testId="job-delete-confirm"
          onConfirm={() => { void confirmDelete(); }}
          onCancel={cancelDeleteConfirm}
        />
      )}
      {deleteResult && (
        <div className="text-sm" role="status" data-testid="job-delete-result">
          {t('multisig:list.deleteDone', { n: deleteResult.deleted, defaultValue: '{{n}} Jobs gelöscht.' })}
          {deleteResult.stopped > 0 && (
            <span className="text-amber-700 dark:text-amber-300">
              {' '}
              {deleteResult.listChanged
                ? t('multisig:list.deleteListChanged')
                : deleteResult.cancelled
                  ? t('multisig:list.deleteCancelled', { n: deleteResult.stopped })
                  : t('multisig:list.deleteRateLimited', { n: deleteResult.stopped })}
            </span>
          )}
          {deleteResult.failed.length > 0 && (
            <span className="text-red-700 dark:text-red-300">
              {' '}
              {t('multisig:list.deleteFailed', {
                list: deleteResult.failed.map((f) => `${f.id.slice(0, 8)}… (${f.reason})`).join(', '),
                defaultValue: 'Nicht gelöscht: {{list}}',
              })}
            </span>
          )}
        </div>
      )}
      {error && (
        <div className="space-y-1 text-sm text-red-600 dark:text-red-400" data-testid="job-list-error">
          <div role="alert">
            <div>{error.append ? t('multisig:list.loadMoreFailed')
              : error.timedOut ? t('multisig:list.loadTimedOut')
                : isNetworkError(error.message) ? t('multisig:list.loadFailedNetwork') : t('multisig:list.loadFailed')}</div>
            {loaded && !error.append && <div>{t('multisig:list.stale')}</div>}
            {isNetworkError(error.message) && (
              <div className="text-xs opacity-80">{t('multisig:list.errorDetail', { detail: error.message })}</div>
            )}
          </div>
          <button type="button" className={BTN} onClick={error.append ? loadMore : refresh} disabled={loading}>
            {t('multisig:list.retryLoad')}
          </button>
        </div>
      )}
      {/* SFR-11: Hinweis, kein Fehler (role status wie die uebrigen Hinweise der Liste); Fehler stehen oben als alert. */}
      {(partial || conflict) && (
        <div className="space-y-1 text-sm text-amber-800 dark:text-amber-200" data-testid="job-list-partial">
          {partial && <div role="status">{t('multisig:list.partialCheck')}</div>}
          {/* SFY-5: zwei Abfragen lieferten fuer denselben Auftrag verschiedene Staende. */}
          {conflict && <div role="status" data-testid="job-list-conflict">{t('multisig:list.conflictCheck')}</div>}
          <button type="button" className={BTN} onClick={refresh} disabled={loading}>{t('common:refresh')}</button>
        </div>
      )}
      {loading && <div role="status" className="text-sm text-gray-600">{t('common:common.loading')}</div>}
      {loaded && (onlyPendingForMe || (!showHidden && hiddenIds.size > 0)) && (
        <div role="status" className="text-sm text-gray-600">
          {t('multisig:list.filteredProgress', { count: jobs.length })}
        </div>
      )}
      {loaded && !jobsToShow.length && !hasMore && !error && !loading && (
        <div className="text-sm text-gray-600">{t('multisig:list.empty')}</div>
      )}
      {jobsToShow && jobsToShow.length > 0 && (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left border-b">
                <th className="px-2 py-1">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    disabled={!deletableShown.length || deleteFlow.busy}
                    onChange={toggleAll}
                    aria-label={t('multisig:list.selectAllFinal', 'Alle abgeschlossenen auswählen')}
                  />
                </th>
                <th className="px-2 py-1">{t('multisig:detail.accountLabel')}</th>
                <th className="px-2 py-1">{t('multisig:detail.txHashLabel')}</th>
                <th className="px-2 py-1">{t('multisig:detail.statusLabel')}</th>
                <th className="px-2 py-1">{t('multisig:list.signatures', 'Signaturen')}</th>
                <th className="px-2 py-1">{t('common:createdAt', 'Angelegt')}</th>
                <th className="px-2 py-1"></th>
              </tr>
            </thead>
            <tbody>
              {jobsToShow.map((j) => (
                <tr key={j.id} className={`border-b last:border-0 ${hiddenIds.has(j.id) ? 'opacity-60' : ''}`} data-testid="job-row">
                  <td className="px-2 py-1">
                    <input
                      type="checkbox"
                      checked={selected.has(j.id)}
                      disabled={!isDeletable(j) || deleteFlow.busy}
                      onChange={() => toggleSelected(j.id)}
                      aria-label={t('multisig:list.select', { id: j.id, defaultValue: 'Job {{id}} auswählen' })}
                      title={isDeletable(j) ? '' : j?.ledgerCheckPending === true ? t('multisig:list.ledgerCheckPending')
                        : j?.listConflict === true ? t('multisig:list.conflictRow')
                          : j?.liveCheckIncomplete === true ? t('multisig:list.liveCheckIncomplete')
                          : retentionText(j) || t('multisig:list.notDeletable', 'Nur abgeschlossene Jobs können gelöscht werden. Offene Jobs ablehnen oder widerrufen.')}
                    />
                  </td>
                  <td className="px-2 py-1 font-mono break-all">{j.accountId}</td>
                  <td className="px-2 py-1 font-mono break-all">{(j.txHash || '').slice(0, 12)}…</td>
                  <td className="px-2 py-1">
                    {DEAD_JOB_STATUSES.has(String(j.status || '')) ? (
                      <div>
                        <span className="font-semibold text-red-700 dark:text-red-300">{renderStatus(j.status)}</span>
                        {j.ledgerCheckPending === true
                          ? <div className="text-xs text-amber-800 dark:text-amber-200" data-testid="job-ledger-check-pending-hint">{t('multisig:list.ledgerCheckPending')}</div>
                          : <div className="text-xs text-red-700 dark:text-red-300" data-testid="job-dead-hint">{t('multisig:list.deadHint')}</div>}
                      </div>
                    ) : renderStatus(j.status)}
                    {/* ES-8: z. B. rejected mit verbrauchter Sequence, noch nicht geklaert. */}
                    {j.ledgerCheckPending === true && !DEAD_JOB_STATUSES.has(String(j.status || '')) && (
                      <div className="text-xs text-amber-800 dark:text-amber-200" data-testid="job-ledger-check-pending-hint">{t('multisig:list.ledgerCheckPending')}</div>
                    )}
                    {/* Offener Job: warum er nicht loeschbar ist und wie er endet (Michael 06.12.). */}
                    {!FINAL_JOB_STATUSES.has(String(j.status || '')) && j.status !== 'submit_unclear' && j.ledgerCheckPending !== true && (
                      <div className="text-xs text-gray-700 dark:text-gray-300" data-testid="job-open-not-deletable-hint">{t('multisig:list.openNotDeletable')}</div>
                    )}
                    {/* SFR-11: nicht live geprueft, gespeicherter Stand; Grund, warum er gerade nicht loeschbar ist. */}
                    {j.liveCheckIncomplete === true && (
                      <div className="text-xs text-amber-800 dark:text-amber-200" data-testid="job-live-check-incomplete-hint">
                        {t(j.listConflict === true ? 'multisig:list.conflictRow' : 'multisig:list.liveCheckIncomplete')}
                      </div>
                    )}
                    {/* ADR 0014: im Ledger gefunden, nicht ueber diesen Job gesendet (ES-10). */}
                    {j.submittedExternally === true && (j.status === 'submitted_success' || j.status === 'submitted_failed') && (
                      <div className="text-xs text-gray-700 dark:text-gray-300" data-testid="job-submitted-externally-hint">
                        {j.status === 'submitted_failed' ? t('multisig:list.submittedExternallyFailed') : t('multisig:list.submittedExternally')}
                      </div>
                    )}
                    {/* J1: gesendet, Aufbewahrungsfrist laeuft noch. */}
                    {retentionText(j) && (
                      <div className="text-xs text-gray-700 dark:text-gray-300" data-testid="job-retention-hint">{retentionText(j)}</div>
                    )}
                    {/* ADR 0013: fremde op.source, das Backend sendet nicht automatisch. */}
                    {Array.isArray(j.foreignOpSources) && j.foreignOpSources.length > 0 && !FINAL_JOB_STATUSES.has(String(j.status || '')) && j.status !== 'submit_unclear' && (
                      <div className="text-xs text-amber-800 dark:text-amber-200" data-testid="job-foreign-sources-hint">{t('multisig:list.foreignSources')}</div>
                    )}
                  </td>
                  <td className="px-2 py-1">
                    <div className="text-xs text-gray-700 dark:text-gray-300">
                      {t('multisig:list.signaturesProgress', {
                        collected: j.collectedWeight ?? 0,
                        required: j.requiredWeight ?? 0,
                      })}
                    </div>
                    {renderSignerBadges(j)}
                  </td>
                  <td className="px-2 py-1">{j.createdAt}</td>
                  <td className="px-2 py-1 text-right">
                    <div className="flex flex-col items-end gap-1">
                    <button
                      className={FINAL_JOB_STATUSES.has(String(j.status || '')) ? BTN_ROW_SECONDARY : BTN_ROW_PRIMARY}
                      onClick={() => onOpenDetail(j.id, listEntryForDetail(j))}
                    >
                      {FINAL_JOB_STATUSES.has(String(j.status || ''))
                        ? t('multisig:list.detailsOnly', 'Details')
                        : t('multisig:list.details', 'Details anzeigen')}
                    </button>
                    <button
                      className={BTN_ROW_LINK}
                      onClick={() => toggleHidden(j.id)}
                    >
                      {hiddenIds.has(j.id) ? t('multisig:list.unhide', 'Einblenden') : t('multisig:list.hide', 'Ausblenden')}
                    </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasMore && !error && (
        <button type="button" className={BTN} onClick={loadMore} disabled={loading}>
          {t('multisig:list.loadMore')}
        </button>
      )}
    </div>
  );
}

export default MultisigJobList;
