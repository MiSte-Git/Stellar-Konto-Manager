import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { amountFormatter, numberLocale } from '../utils/amountFormat.js';
import { fetchAccountCreatedAt, fetchGroupfundByMemo, fetchInvestedPerToken } from '../utils/stellar/investmentUtils';
import ProgressBar from './ProgressBar';
import { useSettings } from '../utils/useSettings';
import { buildDefaultFilename } from '../utils/filename';
import { csvLine } from '../utils/csvEscape.js';
import { getHorizonServerForNetwork } from '../utils/stellar/stellarUtils';
import { useTrustedWallets } from '../utils/useTrustedWallets.js';
import { isNativeLookalike } from '../utils/stellar/nativeLookalike.js';
import { FakeNativeBadge } from './wallet/ActivityWarnings.jsx';

/**
 * Zeigt zwei Sichten:
 *  - "Memos (Groupfund)": ausgehende XLM-Zahlungen mit Memo, gruppiert + Summe je Memo
 *  - "Token (gekaufte Menge)": Summen je Asset (CODE:ISSUER) aus Trades + eingehenden Asset-Payments
 * Alle sichtbaren Texte laufen über t().
 */
// network: Netz der Seite (Review N3-6, vorher gespeichertes Netz ueber getHorizonServer()).
export default function InvestedTokensPanel({ publicKey, network = 'PUBLIC' }) {
  const { t, i18n } = useTranslation(['investedTokens', 'xlmByMemo', 'common', 'token']);
  const numLocale = numberLocale(i18n);
  const [view, setView] = useState('memo'); // 'memo' | 'token'
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [sortKey, setSortKey] = useState('memo'); // memo: 'memo' | 'occurrences' | 'amount' | 'destination' | 'label' | 'date'; token: 'token' | 'amount' | 'issuer'
  const [sortDir, setSortDir] = useState('asc'); // 'asc' | 'desc'
  // Mode: either show totals OR filter to QSI GF
  const [scopeMode, setScopeMode] = useState('totals'); // 'totals' | 'qsi'
  const showTotals = scopeMode === 'totals';
  const qsiOnly = scopeMode === 'qsi';
  const { decimalsMode, fullHorizonUrl, autoUseFullHorizon } = useSettings();
  const { wallets } = useTrustedWallets();
  // Optionaler Zeitraumfilter (lokales Datum)
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  // History bounds (must be defined before using in useMemo below)
  const [historyAvailableFrom, setHistoryAvailableFrom] = useState('');
  const [_historyLoading, setHistoryLoading] = useState(false);
  const abortRef = React.useRef(null);
  const heartbeatRef = React.useRef(null);
  // Helpers to handle date bounds
  const toInputDate = (iso) => { try { return String(iso).slice(0, 10); } catch { return ''; } };
  const constrainDates = !(autoUseFullHorizon && fullHorizonUrl);
  const minFrom = useMemo(() => historyAvailableFrom ? toInputDate(historyAvailableFrom) : '', [historyAvailableFrom]);
  // Clamp fromDate to earliest server history when needed
  useEffect(() => {
    try {
      if (!constrainDates) return;
      if (!fromDate || !historyAvailableFrom) return;
      const f = new Date(fromDate);
      const min = new Date(historyAvailableFrom);
      if (f < min) setFromDate(toInputDate(historyAvailableFrom));
    } catch { /* noop */ }
  }, [fromDate, historyAvailableFrom, constrainDates]);

  // Locale-aware number formatter for token/XLM amounts (with thousands separators and selectable fraction digits)
  const tokenAmountFmt = useMemo(() => {
    const isAuto = decimalsMode === 'auto';
    const n = isAuto ? undefined : Math.max(0, Math.min(7, Number(decimalsMode)));
    // exakt ohne Gleitkomma (Tausendertrenner, 26.11.)
    return amountFormatter(numLocale, {
      minimumFractionDigits: isAuto ? 0 : n,
      maximumFractionDigits: isAuto ? 7 : n,
    });
  }, [numLocale, decimalsMode]);

  // Map Zieladresse -> Info aus Settings-Datei (Label, compromised, deactivated)
  const walletInfoMap = useMemo(() => {
    try {
      if (!wallets?.length) return new Map();
      return new Map(
        wallets.map(w => [w.address, { label: w.label, compromised: !!w.compromised, deactivated: !!w.deactivated }])
      );
    } catch {
      return new Map();
    }
  }, [wallets]);

  useEffect(() => {
    // Reset Sortierung beim Wechsel der Ansicht und vorherige Daten leeren,
    // damit keine Token-Daten in der Memo-Tabelle angezeigt werden (und umgekehrt)
    setData(null);
    if (view === 'memo') {
      setSortKey('memo');
      setSortDir('asc');
    } else {
      setSortKey('token');
      setSortDir('asc');
    }
  }, [view]);

  /** Lädt die Daten je nach Ansicht (Memo vs. Token) */
  const load = async () => {
    setLoading(true);
    setErr('');
    const t0 = Date.now();
    const updateHeartbeat = () => {
      const elapsedMs = Date.now() - t0;
      setProgressState((s) => ({ ...s, elapsedMs }));
    };
    const hb = setInterval(updateHeartbeat, 1000);
    heartbeatRef.current = hb;

    try {
      let res = null;
      const onProgress = (p) => {
        setProgressState((s) => ({ ...s, ...p }));
      };
      // Setup abort controller
      if (abortRef.current) {
        try { abortRef.current.abort(); } catch { /* noop */ }
      }
      const controller = new AbortController();
      abortRef.current = controller;

      if (view === 'memo') {
        const mkISO = (d, end) => {
          if (!d) return undefined;
          if (end) {
            // Mitternacht des Folgetags → alle Sekunden des toDate sind inkludiert
            const dt = new Date(`${d}T00:00:00Z`);
            dt.setUTCDate(dt.getUTCDate() + 1);
            return dt.toISOString();
          }
          return `${d}T00:00:00Z`;
        };
        const fromISO = mkISO(fromDate, false);
        const toISO = mkISO(toDate, true);
        res = await fetchGroupfundByMemo({ publicKey, network, limitPages: 5000, onProgress, fromISO, toISO, signal: controller.signal });
      } else {
        res = await fetchInvestedPerToken({ publicKey, network, limitPages: 5000, onProgress, signal: controller.signal });
      }
      // Wenn inzwischen abgebrochen oder ein neuer Controller aktiv ist, Ergebnis ignorieren
      if (controller.signal.aborted || abortRef.current !== controller) return;
      setData(res);
    } catch (e) {
      setData(null);
      const msg = e?.message || '';
      if (e?.isAborted || String(msg).includes('aborted')) {
        setErr('');
      } else {
        const detail = (typeof e?.detail === 'string' && e.detail)
          || String(msg).replace(/^fetchInvestedTokens\.failed:/, '')
          || 'unknown';
        setErr({ key: 'error.fetchInvestedTokens.failed', detail });
      }
    } finally {
      clearInterval(hb);
      if (heartbeatRef.current) { try { clearInterval(heartbeatRef.current); } catch { /* noop */ } heartbeatRef.current = null; }
      setLoading(false);
      setProgressState((s) => s.phase !== 'idle' ? { ...s, phase: 'done' } : s);
    }
  };

  const onCancel = () => {
    try { abortRef.current?.abort(); } catch { /* noop */ }
    if (heartbeatRef.current) { try { clearInterval(heartbeatRef.current); } catch { /* noop */ } heartbeatRef.current = null; }
    setLoading(false);
    setProgressState({ phase: 'idle', page: 0, elapsedMs: 0 });
    setErr('');
  };

  const [progressState, setProgressState] = useState({ phase: 'idle', page: 0, elapsedMs: 0 });
  const [accountCreatedAt, setAccountCreatedAt] = useState('');
  
  useEffect(() => {
    if (publicKey) {
      setProgressState({ phase: 'idle', page: 0, elapsedMs: 0 });
      // Manuell starten über Button
    }
  }, [publicKey, view]);

  // Konto-Erstellungsdatum (exakte create_account) und frühester verfügbarer Ledger des Servers ermitteln
  useEffect(() => {
    let cancelled = false;
    async function fetchInfo() {
      setAccountCreatedAt('');
      setHistoryAvailableFrom('');
      if (!publicKey) return;
      setHistoryLoading(true);
      const server = getHorizonServerForNetwork(network);
      // 1) Ältester Ledger – sofort setzen, damit Hinweis direkt erscheint
      try {
        const led = await server.ledgers().order('asc').limit(1).cursor('1').call();
        const earliestLedger = led?.records?.[0]?.closed_at || '';
        if (!cancelled) setHistoryAvailableFrom(earliestLedger);
      } catch { /* noop */ }
      // 2) Erstellungsdatum aus der ersten Operation (leer = vor der History-Grenze, unbekannt)
      try {
        const createdAt = await fetchAccountCreatedAt({ server, publicKey });
        if (!cancelled) setAccountCreatedAt(createdAt);
      } catch { /* noop */ }
      if (!cancelled) setHistoryLoading(false);
    }
    fetchInfo();
    return () => { cancelled = true; };
  }, [publicKey, network]);

  if (!publicKey) return <div className="p-3 text-sm">{t('investedTokens:hintEnterPublicKey')}</div>;

  return (
    <div className="p-4 space-y-3">
      {/* Auswahl der Ansicht + Aktionen */}
      {/* Immer sichtbare Info Box über den Filtern */}
      {historyAvailableFrom && constrainDates && (
        <div className="text-xs text-amber-700 dark:text-amber-400 mb-1 text-left border border-amber-300/80 dark:border-amber-500/60 rounded-sm px-2 py-1">
          {(() => {
            const fmt = new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'medium' });
            const availStr = fmt.format(new Date(historyAvailableFrom));
            const fromStr = minFrom ? fmt.format(new Date(minFrom)) : availStr;
            return t('investedTokens:history.hintFullHistory', { from: fromStr, available: availStr });
          })()}
        </div>
      )}
      <div className="border-2 border-gray-200 dark:border-gray-700 rounded-sm p-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          {/* Linker Block: Filterlabel + Ansichtsauswahl + Datum+Radio direkt daneben */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <label className="text-sm">{t('investedTokens:view.label')}</label>
              <select
                className="border rounded-sm px-2 py-1"
                value={view}
                onChange={(e) => setView(e.target.value)}
              >
                <option value="memo">{t('investedTokens:view.memo')}</option>
                <option value="token">{t('investedTokens:view.token')}</option>
              </select>
            </div>
            {view === 'memo' && (
              <div className="flex items-center gap-6">
                <div className="flex flex-col text-xs gap-1 items-start">
                  <label className="inline-flex items-center gap-1">
                    <span className="inline-block w-28 text-right">{t('xlmByMemo:date.from')}</span>
                    <input type="date" min={constrainDates ? (minFrom || undefined) : undefined} value={fromDate} onChange={(e)=>{
                      const v = e.target.value;
                      if (constrainDates && minFrom && v && new Date(v) < new Date(minFrom)) setFromDate(minFrom); else setFromDate(v);
                    }} className="border rounded-sm px-1 py-0.5" />
                  </label>
                  <label className="inline-flex items-center gap-1">
                    <span className="inline-block w-28 text-right">{t('xlmByMemo:date.to')}</span>
                    <input type="date" value={toDate} onChange={(e)=>setToDate(e.target.value)} className="border rounded-sm px-1 py-0.5" />
                  </label>
                </div>
                <div className="flex flex-col text-xs gap-1 items-start">
                  <label className="inline-flex items-center gap-1"><input type="radio" name="scopeMode" checked={scopeMode==='totals'} onChange={()=>setScopeMode('totals')} />{t('investedTokens:toggles.showTotals')}</label>
                  <label className="inline-flex items-center gap-1"><input type="radio" name="scopeMode" checked={scopeMode==='qsi'} onChange={()=>setScopeMode('qsi')} />{t('investedTokens:toggles.qsiOnly')}</label>
                </div>
              </div>
            )}
          </div>
          {/* Rechter Block: Buttons rechtsbündig */}
          <div className="flex items-center gap-2 ml-auto">
            <button className="border rounded-sm px-3 py-1" onClick={load} disabled={loading}>
              {loading ? t('common:common.loading') : t('investedTokens:action.load', 'Laden')}
            </button>
            {loading && (
              <button className="border rounded-sm px-3 py-1" onClick={onCancel}>
                {t('common:progress.cancel')}
              </button>
            )}
            <button className="border rounded-sm px-3 py-1" onClick={() => { try { if (!data?.items) return; if (view === 'memo') exportCsvMemo(); else exportCsvToken(); } catch { /* noop */ } }}>
              {t('common:option.export.csv')}
            </button>
          </div>
        </div>
      </div>
          

        {err && <div className="text-red-600 text-sm text-center">{typeof err === 'string' ? t(err) : t(err.key, { detail: err.detail })}</div>}

      {(loading || (view === 'memo' && progressState.elapsedMs > 0)) && (
        <div className="mt-2">
          <ProgressBar
            progress={loading ? null : 1}
            phase={progressState.phase || (view === 'memo' ? 'scan_payments' : 'scan_tx')}
            page={progressState.page}
            etaMs={progressState.etaMs}
            oldest={progressState.oldestOnPage}
            elapsedMs={progressState.elapsedMs}
          />
        </div>
      )}

      {/* Datenanzeige */}
      {data && view === 'memo' && (() => {
        const rows = data.items.map((it) => {
          const addr = it.topDestination || '';
          const info = addr ? (walletInfoMap.get(addr) || {}) : {};
          const label = info.label || '';
          const date = it.sample?.created_at ? new Date(it.sample.created_at) : null;
          return {
            memo: it.group,
            occurrences: it.occurrences,
            amount: Number(it.totalAmount || 0),
            destination: addr,
            label: label,
            compromised: !!info.compromised,
            deactivated: !!info.deactivated,
            date,
          };
        }).filter(r => !qsiOnly || (r.label && r.label.length > 0));
        const sorted = [...rows].sort((a, b) => {
          const dir = sortDir === 'asc' ? 1 : -1;
          switch (sortKey) {
            case 'occurrences':
              return (a.occurrences - b.occurrences) * dir;
            case 'amount':
              return (a.amount - b.amount) * dir;
            case 'destination':
              return String(a.destination).localeCompare(String(b.destination)) * dir;
            case 'label':
              return String(a.label).localeCompare(String(b.label)) * dir;
            case 'compromised':
              return ((a.compromised === b.compromised) ? 0 : a.compromised ? 1 : -1) * dir;
            case 'deactivated':
              return ((a.deactivated === b.deactivated) ? 0 : a.deactivated ? 1 : -1) * dir;
            case 'date':
              return ((a.date?.getTime() || 0) - (b.date?.getTime() || 0)) * dir;
            case 'memo':
            default:
              return String(a.memo).localeCompare(String(b.memo)) * dir;
          }
        });
        const onSort = (key) => {
          if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
          else { setSortKey(key); setSortDir('asc'); }
        };
        return (
          <div className="space-y-2 border-2 border-gray-200 dark:border-gray-700 rounded-sm p-3">
            {/* Summary container centered */}
            <div className="text-center space-y-1">
              <div className="text-lg font-semibold">{t('investedTokens:total', { count: sorted.length })}</div>
              {(showTotals || qsiOnly) && (
                <div className="text-sm">Summe: {tokenAmountFmt.format(sorted.reduce((s, r) => s + (r.amount || 0), 0))} XLM</div>
              )}
              {(() => {
                const dates = sorted.map(r => r.date).filter(Boolean).sort((a,b)=>a-b);
                const fmt = new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'medium' });
                const range = dates.length > 0 ? `${fmt.format(dates[0])} — ${fmt.format(dates[dates.length-1])}` : null;
                const created = accountCreatedAt ? fmt.format(new Date(accountCreatedAt)) : null;
                const avail = historyAvailableFrom ? fmt.format(new Date(historyAvailableFrom)) : null;
                return (
                  <div className="text-xs text-gray-500 dark:text-gray-400 space-y-0.5">
                    {range && (<div>Zeitraum: {range}</div>)}
                    {avail && (<div>{t('investedTokens:history.availableFrom')}: {avail}</div>)}
                    <div>{t('common:account.createdAt')}: {created ? created : t('common:account.createdAtUnknown')}</div>

                  </div>
                );
              })()}
              {qsiOnly && (
                <div className="text-xs text-blue-700 dark:text-blue-300">{t('investedTokens:hints.qsiListSet')}</div>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left border-b">
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('memo')}>{t('investedTokens:columns.memo')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('occurrences')}>{t('investedTokens:columns.payments')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('amount')}>{t('investedTokens:columns.amount')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('destination')}>{t('investedTokens:columns.destination')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('label')}>{t('investedTokens:columns.label')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('date')}>{t('investedTokens:columns.date')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('compromised')}>{t('investedTokens:columns.compromised')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('deactivated')}>{t('investedTokens:columns.deactivated')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r, idx) => (
                    <tr key={r.memo + idx} className={idx % 2 ? 'bg-gray-50 dark:bg-gray-800/40' : ''}>
                      <td className="px-2 py-1 whitespace-pre-wrap break-all">{r.memo}</td>
                      <td className="px-2 py-1">{r.occurrences}</td>
                      <td className="px-2 py-1">{tokenAmountFmt.format(r.amount)} XLM</td>
                      <td className="px-2 py-1 font-mono break-all">{r.destination}</td>
                      <td className="px-2 py-1">{r.label}</td>
                      <td className="px-2 py-1">{r.date ? new Intl.DateTimeFormat(i18n.language || undefined, { dateStyle: 'medium' }).format(r.date) : '-'}</td>
                      <td className="px-2 py-1">{r.compromised ? t('common:option.yes') : t('common:option.no')}</td>
                      <td className="px-2 py-1">{r.deactivated ? t('common:option.yes') : t('common:option.no')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {data && view === 'token' && (() => {
        const rows = data.items.map((it) => {
          const key = String(it.group || '');
          const idx = key.indexOf(':');
          const token = idx >= 0 ? key.slice(0, idx) : key;
          const issuer = idx >= 0 ? key.slice(idx + 1) : '';
          return {
            token,
            issuer,
            amount: Number(it.totalAmount || 0),
          };
        });
        const sorted = [...rows].sort((a, b) => {
          const dir = sortDir === 'asc' ? 1 : -1;
          switch (sortKey) {
            case 'issuer':
              return String(a.issuer).localeCompare(String(b.issuer)) * dir;
            case 'amount':
              return (a.amount - b.amount) * dir;
            case 'token':
            default:
              return String(a.token).localeCompare(String(b.token)) * dir;
          }
        });
        const onSort = (key) => {
          if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
          else { setSortKey(key); setSortDir('asc'); }
        };
        return (
          <div className="space-y-2 border-2 border-gray-200 dark:border-gray-700 rounded-sm p-3">
            <div className="text-lg font-semibold">
              {t('investedTokens:totalTokens', { count: sorted.length })}
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left border-b">
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('token')}>{t('investedTokens:columns.token')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('amount')}>{t('investedTokens:columns.amount')}</th>
                    <th className="px-2 py-1 cursor-pointer" onClick={() => onSort('issuer')}>{t('investedTokens:columns.issuer')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r, idx) => (
                    <tr key={r.token + r.issuer + idx} className={idx % 2 ? 'bg-gray-50 dark:bg-gray-800/40' : ''}>
                      <td className="px-2 py-1 break-all">
                        {r.token}
                        {/* Token mit einem Code wie XLM erscheint seit Review NL-7 mit Abzeichen statt gar nicht */}
                        {isNativeLookalike({ code: r.token, issuer: r.issuer }) && <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>}
                      </td>
                      <td className="px-2 py-1">{tokenAmountFmt.format(r.amount)}</td>
                      <td className="px-2 py-1 font-mono break-all">{r.issuer}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-xs text-gray-500">
              {t('investedTokens:walletCapInfo')}
            </div>
          </div>
        );
      })()}
    </div>
  );

  function exportCsvMemo() {
    if (!data?.items) return;
    const rows = data.items.map((it) => {
      const addr = it.topDestination || '';
      const info = addr ? (walletInfoMap.get(addr) || {}) : {};
      const label = info.label || '';
      const compromised = info.compromised ? 'YES' : 'NO';
      const deactivated = info.deactivated ? 'YES' : 'NO';
      const dateIso = it.sample?.created_at ? new Date(it.sample.created_at).toISOString() : '';
      return [it.group, it.occurrences, Number(it.totalAmount || 0).toFixed(7), addr, label, dateIso, compromised, deactivated];
    });
    const header = [
      t('investedTokens:columns.memo'),
      t('investedTokens:columns.payments'),
      t('investedTokens:columns.amount'),
      t('investedTokens:columns.destination'),
      t('investedTokens:columns.label'),
      t('investedTokens:columns.date'),
      t('investedTokens:columns.compromised'),
      t('investedTokens:columns.deactivated'),
    ];
    downloadCsv([header, ...rows]);
  }

  function exportCsvToken() {
    if (!data?.items) return;
    const rows = data.items.map((it) => {
      const key = String(it.group || '');
      const idx = key.indexOf(':');
      const token = idx >= 0 ? key.slice(0, idx) : key;
      const issuer = idx >= 0 ? key.slice(idx + 1) : '';
      return [token, Number(it.totalAmount || 0), issuer];
    });
    const header = [
      t('investedTokens:columns.token'),
      t('investedTokens:columns.amount'),
      t('investedTokens:columns.issuer'),
    ];
    downloadCsv([header, ...rows]);
  }

  function downloadCsv(dataRows) {
    // Labels, Memos und Token-Codes koennen von Dritten stammen: Schutz gegen Formeln.
    const csv = dataRows.map((r) => csvLine(r, ',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const menuName = t('token:purchases');
    a.download = buildDefaultFilename({ publicKey, menuLabel: menuName, ext: 'csv' });
    document.body.appendChild(a);
    a.click();
    try {
      if (a.parentNode) a.parentNode.removeChild(a);
    } catch {
      /* ignore */
    }
    URL.revokeObjectURL(url);
  }
}
