// src/pages/SettingsPage.jsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import SettingsPanel from '../components/SettingsPanel';
import QuizSettings from '../components/quiz/QuizSettings.jsx';
import QuizExportImport from '../components/settings/QuizExportImport.jsx';
import GlossaryExportImport from '../components/settings/GlossaryExportImport.jsx';
import { useSettings, MULTISIG_TIMEOUT_MAX_SECONDS } from '../utils/useSettings.js';
import { FEE_LEVELS, getStoredFeeLevel, setStoredFeeLevel } from '../utils/stellar/fees.js';
import { buildPath } from '../utils/basePath.js';
import { clearAllTextInputHistories } from '../utils/inputHistory.js';
import { clearAllCachedPayments } from '../utils/db/indexedDbClient.js';
import { useConfirmDialog } from '../components/useConfirmDialog.jsx';
import { btnClass } from '../components/ui/buttonStyles.js';

// Bereiche der Einstellungen (Schritt 5, 07.12.): fuenf statt acht Reiter.
export const SETTINGS_TABS = Object.freeze(['general', 'data', 'accounts', 'networkExplorer', 'learn']);
const TAB_PARAM = 'tab';

function readTabFromUrl() {
  try {
    const tab = new URLSearchParams(window.location.search).get(TAB_PARAM);
    return SETTINGS_TABS.includes(tab) ? tab : 'general';
  } catch {
    return 'general';
  }
}

// Nur den Parameter tab aendern, Pfad, andere Parameter und Hash bleiben; kein neuer Verlaufseintrag je Reiter.
function writeTabToUrl(tab) {
  try {
    const url = new URL(window.location.href);
    if (tab === 'general') url.searchParams.delete(TAB_PARAM);
    else url.searchParams.set(TAB_PARAM, tab);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch { /* noop */ }
}

// Ab md (768 px) stehen die Reiter als Liste links: dann senkrecht fuer Screenreader.
function useIsWide() {
  const query = '(min-width: 768px)';
  const [wide, setWide] = useState(() => {
    try { return window.matchMedia(query).matches; } catch { return false; }
  });
  useEffect(() => {
    let mql;
    try { mql = window.matchMedia(query); } catch { return undefined; }
    const onChange = (e) => setWide(e.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return wide;
}

export default function SettingsPage({ publicKey, onBack: _onBack }) {
  const { t } = useTranslation(['settings', 'quiz']);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const navigate = useNavigate();
  const {
    explorers,
    setExplorers,
    defaultExplorer,
    setDefaultExplorer,
    getSettingsSnapshot,
    applySettingsSnapshot,
    multisigTimeoutSeconds,
    setMultisigTimeoutSeconds,
  } = useSettings();
  const [activeTab, setActiveTab] = useState(readTabFromUrl);
  const vertical = useIsWide();
  const tabRefs = useRef({});
  const selectTab = (tab) => {
    setActiveTab(tab);
    writeTabToUrl(tab);
  };
  // Pfeiltasten wechseln den Reiter und den Fokus (beide Richtungen, die Leiste steht je nach Breite quer oder senkrecht).
  const onTabKeyDown = (e) => {
    const idx = SETTINGS_TABS.indexOf(activeTab);
    let next = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = SETTINGS_TABS[(idx + 1) % SETTINGS_TABS.length];
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = SETTINGS_TABS[(idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length];
    else if (e.key === 'Home') next = SETTINGS_TABS[0];
    else if (e.key === 'End') next = SETTINGS_TABS[SETTINGS_TABS.length - 1];
    if (!next) return;
    e.preventDefault();
    selectTab(next);
    tabRefs.current[next]?.focus();
  };
  const [multisigTimeoutError, setMultisigTimeoutError] = useState('');
  const [feeLevel, setFeeLevel] = useState(() => getStoredFeeLevel());
  const [typingSpeed, setTypingSpeed] = useState(() => {
    try { return localStorage.getItem('skm.scamSimulator.typingSpeed') || 'normal'; } catch { return 'normal'; }
  });
  const [hints, setHints] = useState(() => {
    try { return localStorage.getItem('skm.scamSimulator.hints') !== 'false'; } catch { return true; }
  });
  const [resetScamDone, setResetScamDone] = useState(false);
  const [newExplorerName, setNewExplorerName] = useState('');
  const [newExplorerUrl, setNewExplorerUrl] = useState('');
  const [newExplorerTestnetUrl, setNewExplorerTestnetUrl] = useState('');
  const [explorerError, setExplorerError] = useState('');
  const [editingExplorerId, setEditingExplorerId] = useState(null);
  const isEditingExplorer = Boolean(editingExplorerId);
  const [importError, setImportError] = useState('');
  const [importSuccess, setImportSuccess] = useState('');
  const [clearHistoryDone, setClearHistoryDone] = useState(false);
  const [clearCacheDone, setClearCacheDone] = useState(false);
  const [clearCacheError, setClearCacheError] = useState('');
  const importFileRef = React.useRef(null);
  void _onBack;

  const handleExportSettings = () => {
    try {
      const snapshot = getSettingsSnapshot();
      const json = JSON.stringify(snapshot, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const now = new Date();
      const ts = now.toISOString().replace(/[:.]/g, '-');
      a.href = url;
      a.download = `skm-settings-${ts}.json`;
      document.body.appendChild(a);
      a.click();
      try {
        if (a.parentNode) a.parentNode.removeChild(a);
      } catch {
        /* ignore */
      }
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Settings export failed', err);
    }
  };

  // Handles reading and applying a settings import file.
  const handleImportSettings = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError('');
    setImportSuccess('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      applySettingsSnapshot(parsed);
      setImportSuccess(t('settings:import.success'));
    } catch (err) {
      const key = typeof err?.message === 'string' && err.message.startsWith('settings:') ? err.message : 'settings:import.error.invalid';
      setImportError(key);
    } finally {
      e.target.value = '';
    }
  };

  const explorerList = useMemo(() => explorers || [], [explorers]);
  React.useEffect(() => {
    if (!explorerList.length) return;
    // Explorer haben nach sanitizeExplorer nur key; id nur bei Altdaten.
    if (!defaultExplorer || explorerList.every((e) => (e.key || e.id) !== defaultExplorer)) {
      setDefaultExplorer(explorerList[0].key || explorerList[0].id);
    }
  }, [explorerList, defaultExplorer, setDefaultExplorer]);

  const handleBack = () => {
    try {
      if (window?.history?.length > 1) {
        navigate(-1);
        return;
      }
    } catch { /* noop */ }
    navigate(buildPath(''));
  };

  const addExplorer = () => {
    const name = newExplorerName.trim();
    const urlTemplate = newExplorerUrl.trim();
    const testnetUrlRaw = newExplorerTestnetUrl.trim();
    if (!name) { setExplorerError(t('settings:explorer.validation.nameRequired')); return; }
    if (!urlTemplate) { setExplorerError(t('settings:explorer.validation.urlRequired')); return; }
    try { const u = urlTemplate.replace('{address}', 'GABC'); new URL(u.startsWith('http') ? u : `https://${u}`); } catch { setExplorerError(t('settings:explorer.validation.urlInvalid')); return; }
    if (testnetUrlRaw) {
      try { const u = testnetUrlRaw.replace('{address}', 'GABC'); new URL(u.startsWith('http') ? u : `https://${u}`); } catch { setExplorerError(t('settings:explorer.validation.testnetUrlInvalid')); return; }
    }
    const id = editingExplorerId || `${name}-${urlTemplate}`.toLowerCase().replace(/\s+/g, '-');
    if (explorerList.some((e) => e.urlTemplate === urlTemplate && (e.id || e.key) !== editingExplorerId)) {
      setExplorerError('');
      return;
    }
    const testnetUrlTemplate = testnetUrlRaw || urlTemplate;
    let next;
    if (editingExplorerId) {
      next = explorerList.map((e) => {
        const currentId = e.id || e.key;
        if (currentId === editingExplorerId) {
          return { ...e, id: e.id || currentId, key: e.key || currentId, name, urlTemplate, testnetUrlTemplate };
        }
        return e;
      });
    } else {
      next = [...explorerList, { id, key: id, name, urlTemplate, testnetUrlTemplate }];
    }
    setExplorers(next);
    setExplorerError('');
    setNewExplorerName('');
    setNewExplorerUrl('');
    setNewExplorerTestnetUrl('');
    setEditingExplorerId(null);
  };

  const removeExplorer = (id) => {
    const targetId = id || '';
    if (explorerList.length <= 1) return;
    const next = explorerList.filter((e) => (e.id || e.key) !== targetId);
    setExplorers(next);
    if (editingExplorerId === targetId) {
      setEditingExplorerId(null);
      setNewExplorerName('');
      setNewExplorerUrl('');
      setNewExplorerTestnetUrl('');
    }
    if (defaultExplorer === targetId && next[0]) {
      setDefaultExplorer(next[0].id || next[0].key);
    }
  };

  const handleEditExplorer = (exp) => {
    const editId = exp.id || exp.key;
    setEditingExplorerId(editId);
    setNewExplorerName(exp.name || '');
    setNewExplorerUrl(exp.urlTemplate || '');
    setNewExplorerTestnetUrl(exp.testnetUrlTemplate || '');
  };

  const setAsDefault = (id) => setDefaultExplorer(id);

  const handleClearInputHistory = async () => {
    if (!(await confirm({ message: t('settings:inputHistory.confirm'), danger: true }))) return;
    clearAllTextInputHistories();
    setClearHistoryDone(true);
    setTimeout(() => setClearHistoryDone(false), 3000);
  };

  const handleClearPaymentCache = async () => {
    if (!(await confirm({ message: t('settings:paymentCache.confirm'), danger: true }))) return;
    setClearCacheError('');
    try {
      await clearAllCachedPayments();
      setClearCacheDone(true);
      setTimeout(() => setClearCacheDone(false), 3000);
    } catch (e) {
      setClearCacheError(String(e?.message || 'error'));
    }
  };

  const card = 'rounded-sm border border-gray-200 p-4 space-y-2 dark:border-gray-700';
  const sectionTitle = (key) => (
    <h2 id={`settings-panel-title-${key}`} className="text-xl font-semibold">{t(`settings:sections.${key}`)}</h2>
  );

  return (
    <div className="max-w-5xl mx-auto px-4 pt-6 pb-10 space-y-6">
      <div className="flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={handleBack}
          className={btnClass('secondary')}
          aria-label={t('settings:aria.back')}
        >
          {t('settings:back')}
        </button>
        <h1 className="text-2xl font-bold flex-1 text-center">{t('settings:label', 'Settings')}</h1>
      </div>

      <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8 space-y-6 md:space-y-0">
        {/* Bereiche als Tabs (Regel: echte Tab-Rollen, Pfeiltasten, Home/End). Ab md als Liste links, darunter als
            waagerecht scrollbare Leiste. Der Bereich steht in der URL (?tab=), damit Neu laden und Zurueck ihn behalten. */}
        <div
          role="tablist"
          aria-label={t('settings:aria.tabs')}
          aria-orientation={vertical ? 'vertical' : 'horizontal'}
          className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible border-b md:border-b-0 border-gray-200 dark:border-gray-700 md:self-start md:sticky md:top-4"
          onKeyDown={onTabKeyDown}
        >
          {SETTINGS_TABS.map((tab) => {
            const selected = activeTab === tab;
            return (
              <button
                key={tab}
                ref={(el) => { tabRefs.current[tab] = el; }}
                id={`settings-tab-${tab}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`settings-panel-${tab}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(tab)}
                data-testid={`settings-tab-${tab}`}
                className={`shrink-0 whitespace-nowrap text-left px-3 py-2 text-sm rounded-t-sm md:rounded-sm border-b-2 md:border-b-0 md:border-l-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 ${selected
                  ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800 dark:bg-blue-900/40 dark:text-blue-100'
                  : 'border-transparent text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800'}`}
              >
                {t(`settings:tabs.${tab}`)}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`settings-panel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
          className="min-w-0 space-y-4"
          data-testid={`settings-panel-${activeTab}`}
        >
          {activeTab === 'general' && (
            <>
              {sectionTitle('general')}
              <div className={card}>
                <SettingsPanel publicKey={publicKey} bare showNetwork={false} showTrustedWallets={false} />
              </div>
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:fees.title')}</h3>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('settings:fees.hint')}</p>
                <label className="block text-sm" htmlFor="settings-fee-level">{t('settings:fees.levelLabel')}</label>
                <select
                  id="settings-fee-level"
                  value={feeLevel}
                  onChange={(e) => { setStoredFeeLevel(e.target.value); setFeeLevel(e.target.value); }}
                  className="border rounded-sm px-2 py-1 text-sm"
                >
                  {FEE_LEVELS.map((lvl) => (
                    <option key={lvl} value={lvl}>{t(`settings:fees.${lvl}`)}</option>
                  ))}
                </select>
                <p className="text-xs text-gray-600 dark:text-gray-400">{t('settings:fees.deferredNote')}</p>
              </div>
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:multisig.timeoutTitle', 'Multisig Timeout')}</h3>
                <label className="block text-sm text-gray-700 dark:text-gray-300" htmlFor="settings-multisig-timeout">
                  {t('settings:multisig.timeoutHint', 'Gültigkeitsdauer (Sekunden) für Multisig-Zahlungen, z. B. 86400 = 24h.')}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="settings-multisig-timeout"
                    type="number"
                    min="60"
                    max={MULTISIG_TIMEOUT_MAX_SECONDS}
                    value={multisigTimeoutSeconds}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v) || v <= 0) return;
                      if (v > MULTISIG_TIMEOUT_MAX_SECONDS) {
                        setMultisigTimeoutError(t('settings:multisig.timeoutTooHigh', {
                          maxDays: Math.round(MULTISIG_TIMEOUT_MAX_SECONDS / 86400),
                          maxSeconds: MULTISIG_TIMEOUT_MAX_SECONDS,
                          defaultValue: 'Der Wert darf {{maxDays}} Tage ({{maxSeconds}} Sekunden) nicht überschreiten.',
                        }));
                        return;
                      }
                      setMultisigTimeoutError('');
                      setMultisigTimeoutSeconds(v);
                    }}
                    className="w-32 border rounded-sm px-2 py-1 text-sm"
                  />
                  <span className="text-sm text-gray-600 dark:text-gray-300">{t('settings:multisig.seconds', 'Sekunden')}</span>
                </div>
                {multisigTimeoutError && (
                  <p className="text-sm text-red-600 dark:text-red-400">{multisigTimeoutError}</p>
                )}
              </div>
            </>
          )}

          {activeTab === 'data' && (
            <>
              {sectionTitle('data')}
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:inputHistory.title')}</h3>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('settings:inputHistory.description')}</p>
                {clearHistoryDone && (
                  <p className="text-sm text-green-700 dark:text-green-400">{t('settings:inputHistory.done')}</p>
                )}
                <button type="button" onClick={handleClearInputHistory} className={btnClass('danger')}>
                  {t('settings:inputHistory.clearAll')}
                </button>
              </div>
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:paymentCache.title')}</h3>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('settings:paymentCache.description')}</p>
                {clearCacheDone && (
                  <p className="text-sm text-green-700 dark:text-green-400">{t('settings:paymentCache.done')}</p>
                )}
                {clearCacheError && (
                  <p className="text-sm text-red-700 dark:text-red-400">{clearCacheError}</p>
                )}
                <button type="button" onClick={handleClearPaymentCache} className={btnClass('danger')}>
                  {t('settings:paymentCache.clearAll')}
                </button>
              </div>
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:export.title')}</h3>
                <button type="button" className={btnClass('secondary')} onClick={handleExportSettings}>
                  {t('settings:export.button')}
                </button>
                <h3 className="text-lg font-semibold pt-2">{t('settings:import.title')}</h3>
                <div className="flex flex-wrap gap-2 items-center">
                  <button type="button" className={btnClass('secondary')} onClick={() => importFileRef.current?.click()}>
                    {t('settings:import.button')}
                  </button>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    onChange={handleImportSettings}
                    aria-label={t('settings:import.ariaLabel')}
                  />
                  {importSuccess && (
                    <span className="text-sm text-green-700 dark:text-green-400">{importSuccess}</span>
                  )}
                  {importError && (
                    <span className="text-sm text-red-600">{t(importError)}</span>
                  )}
                </div>
                <p className="text-xs text-gray-600 dark:text-gray-400">{t('settings:import.hint')}</p>
              </div>
            </>
          )}

          {activeTab === 'accounts' && (
            <>
              {sectionTitle('accounts')}
              <div className={card}>
                <SettingsPanel publicKey={publicKey} bare showDisplay={false} showNetwork={false} />
              </div>
            </>
          )}

          {activeTab === 'networkExplorer' && (
            <>
              {sectionTitle('networkExplorer')}
              <div className={card}>
                <SettingsPanel publicKey={publicKey} bare showDisplay={false} showTrustedWallets={false} />
                <p className="text-xs text-gray-600 dark:text-gray-400">{t('settings:network.historyInfo')}</p>
              </div>
              <div className={`${card} space-y-3`}>
                <h3 className="text-lg font-semibold">{t('settings:sections.explorer')}</h3>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('settings:explorer.description')}</p>
                <div className="rounded-sm border border-gray-200 dark:border-gray-700 p-3 space-y-3">
                  <div className="text-sm font-semibold">
                    {isEditingExplorer ? t('common:settings.explorer.editTitle') : t('settings:explorer.addButton')}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 items-start">
                    <label className="text-sm sm:w-40" htmlFor="explorer-name">{t('settings:explorer.nameLabel')}</label>
                    <input
                      id="explorer-name"
                      className="border rounded-sm px-2 py-1 w-full"
                      value={newExplorerName}
                      onChange={(e) => setNewExplorerName(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 items-start">
                    <label className="text-sm sm:w-40" htmlFor="explorer-url">{t('settings:explorer.urlLabel')}</label>
                    <input
                      id="explorer-url"
                      className="border rounded-sm px-2 py-1 w-full"
                      value={newExplorerUrl}
                      onChange={(e) => setNewExplorerUrl(e.target.value)}
                      placeholder="https://…{address}"
                    />
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 items-start">
                    <label className="text-sm sm:w-40" htmlFor="explorer-testnet-url">{t('settings:explorer.testnetUrlLabel')}</label>
                    <input
                      id="explorer-testnet-url"
                      className="border rounded-sm px-2 py-1 w-full"
                      value={newExplorerTestnetUrl}
                      onChange={(e) => setNewExplorerTestnetUrl(e.target.value)}
                      placeholder={t('settings:explorer.testnetUrlPlaceholder')}
                    />
                  </div>
                  {explorerError && <div className="text-sm text-red-600">{explorerError}</div>}
                  <button type="button" onClick={addExplorer} className={btnClass('primary')}>
                    {isEditingExplorer ? t('common:settings.explorer.edit') : t('settings:explorer.addButton')}
                  </button>
                </div>
                <div className="space-y-2">
                  <div className="text-sm font-semibold">{t('settings:explorer.defaultLabel')}</div>
                  {explorerList.length === 0 && (
                    <div className="text-sm text-gray-600">{t('settings:explorer.noEntries')}</div>
                  )}
                  {explorerList.map((exp) => (
                    <div key={exp.key || exp.id} className="flex flex-wrap items-center gap-3 rounded-sm border border-gray-200 dark:border-gray-700 px-3 py-2">
                      <input
                        type="radio"
                        name="default-explorer"
                        checked={defaultExplorer === (exp.key || exp.id)}
                        onChange={() => setAsDefault(exp.key || exp.id)}
                        aria-label={t('settings:explorer.setDefault')}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold">{exp.name}</div>
                        <div className="text-xs text-gray-600 dark:text-gray-400 break-all">
                          {t('settings:explorer.mainnetLabel', 'Mainnet')}: {exp.urlTemplate}
                        </div>
                        {exp.testnetUrlTemplate && exp.testnetUrlTemplate !== exp.urlTemplate && (
                          <div className="text-xs text-gray-600 dark:text-gray-400 break-all">
                            {t('settings:explorer.testnetLabel', 'Testnet')}: {exp.testnetUrlTemplate}
                          </div>
                        )}
                      </div>
                      <button type="button" onClick={() => setAsDefault(exp.key || exp.id)} className={btnClass('secondary', 'sm')}>
                        {t('settings:explorer.setDefault')}
                      </button>
                      <button type="button" onClick={() => handleEditExplorer(exp)} className={btnClass('secondary', 'sm')}>
                        {t('settings:explorer.edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeExplorer(exp.id || exp.key)}
                        className={btnClass('secondary', 'sm')}
                        disabled={explorerList.length <= 1}
                      >
                        {t('settings:explorer.removeButton')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {activeTab === 'learn' && (
            <>
              {sectionTitle('learn')}
              <div className={card}>
                <h3 className="text-lg font-semibold">{t('settings:sections.quiz')}</h3>
                <QuizSettings showTitle={false} />
                <QuizExportImport />
              </div>
              <div className={card}>
                <GlossaryExportImport />
              </div>
              <div className={`${card} space-y-4`}>
                <h3 className="text-lg font-semibold">{t('settings:scamSimulator.title')}</h3>
                <div className="space-y-2">
                  <h4 className="font-semibold">{t('settings:scamSimulator.typingSpeed.label')}</h4>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{t('settings:scamSimulator.typingSpeed.description')}</p>
                  <div className="flex gap-2 flex-wrap" role="radiogroup" aria-label={t('settings:scamSimulator.typingSpeed.label')}>
                    {['slow', 'normal', 'fast'].map((speed) => (
                      <button
                        key={speed}
                        type="button"
                        role="radio"
                        aria-checked={typingSpeed === speed}
                        onClick={() => {
                          setTypingSpeed(speed);
                          try { localStorage.setItem('skm.scamSimulator.typingSpeed', speed); } catch { /* noop */ }
                        }}
                        className={btnClass(typingSpeed === speed ? 'primary' : 'secondary')}
                      >
                        {t(`settings:scamSimulator.typingSpeed.${speed}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <h4 className="font-semibold">{t('settings:scamSimulator.hints.label')}</h4>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{t('settings:scamSimulator.hints.description')}</p>
                  <label className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={hints}
                      onChange={(e) => {
                        const v = e.target.checked;
                        setHints(v);
                        try { localStorage.setItem('skm.scamSimulator.hints', String(v)); } catch { /* noop */ }
                      }}
                      className="w-4 h-4"
                    />
                    <span className="text-sm">{t('settings:scamSimulator.hints.label')}</span>
                  </label>
                </div>
                <div className="space-y-2">
                  <h4 className="font-semibold">{t('settings:scamSimulator.resetStats.label')}</h4>
                  {resetScamDone && <p className="text-sm text-green-600 dark:text-green-400">{t('settings:scamSimulator.resetStats.done')}</p>}
                  <button
                    type="button"
                    onClick={async () => {
                      if (!(await confirm({ message: t('settings:scamSimulator.resetStats.confirm'), danger: true }))) return;
                      try {
                        const raw = localStorage.getItem('skm.learn.progress.v1');
                        if (raw) {
                          const data = JSON.parse(raw);
                          delete data['scam-simulator'];
                          localStorage.setItem('skm.learn.progress.v1', JSON.stringify(data));
                        }
                      } catch { /* noop */ }
                      setResetScamDone(true);
                      setTimeout(() => setResetScamDone(false), 3000);
                    }}
                    className={btnClass('danger')}
                  >
                    {t('settings:scamSimulator.resetStats.button')}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {confirmDialog}
    </div>
  );
}
