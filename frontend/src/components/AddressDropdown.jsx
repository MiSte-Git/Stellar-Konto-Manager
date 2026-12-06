import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTrustedWallets } from '../utils/useTrustedWallets.js';
import { createWalletInfoMap, findWalletInfo } from '../utils/walletInfo.js';
import { useGlobalNetwork } from '../utils/globalNetwork.js';
import AddressKindTag from './AddressKindTag.jsx';

// Adressfeld mit Vorschlaegen (Wunsch Michael 26.11.): eine Suchleiste fuer beides. Unter dem Feld stehen zuerst die
// Treffer aus der Eingabe-Historie (options), darunter die Treffer aus der Konten-Liste (Einstellungen) ohne Konten,
// die schon in der Historie stehen. Gibt es in beiden keinen Treffer, erscheint nichts. Bei leerem Feld beide
// Abschnitte vollstaendig. Der fruehere Extraknopf mit eigener Suchleiste (AccountListPicker) entfaellt.
//
// Review AF: Verlaufseintraege uebernehmen Label und Marken (kompromittiert, deaktiviert) aus der Konten-Liste und
// sind auch ueber deren Label und Foederationsadresse auffindbar. Kompromittierte oder deaktivierte Konten bleiben
// waehlbar und sind markiert; die Seite entscheidet ueber Warnungen.
//
// Tastatur (Aufklapp-Muster, kein Combobox, weil Eintraege eigene Knoepfe wie x haben): Pfeil runter im Feld oeffnet
// und springt in die Liste, Pfeil hoch/runter und Pos1/Ende wandern zeilenweise, Pfeil rechts/links wechselt zwischen
// Zeile und x, Entf entfernt einen Verlaufseintrag, Enter waehlt, Escape schliesst und kehrt ins Feld zurueck. Die
// Vorschlaege liegen nicht in der Tab-Reihenfolge; Tab aus dem Feld schliesst die Liste.
//
// Filter (Michael 26.11.): gefiltert wird erst, wenn nach dem Oeffnen getippt wird. Oeffnen per Fokus, Klick oder
// Pfeil runter zeigt die ganze Liste, auch wenn schon ein Konto im Feld steht.

// Im Testnet stehen Konten mit Testnet-Marke zuerst, die Reihenfolge innerhalb bleibt (Wunsch Michael 06.12.). Ohne
// Marke ist das Netz nicht bekannt, diese Konten folgen danach. Im Mainnet bleibt alles wie es ist.
function testnetFirst(entries, isTestnetNetwork) {
  if (!isTestnetNetwork) return entries;
  return [...entries.filter((e) => e.isTestnet), ...entries.filter((e) => !e.isTestnet)];
}

const matches = (query, ...fields) => fields.some((f) => String(f || '').toLowerCase().includes(query));

function accountListEntries(wallets) {
  return (Array.isArray(wallets) ? wallets : [])
    .map((w) => ({
      address: String(w?.address || w?.publicKey || '').trim(),
      label: String(w?.label || '').trim(),
      federation: String(w?.federation || w?.federationAddress || '').trim(),
      isTestnet: !!w?.isTestnet,
      compromised: !!w?.compromised,
      deactivated: !!w?.deactivated,
    }))
    .filter((e) => e.address);
}

function Flags({ t, entry }) {
  if (!entry.isTestnet && !entry.compromised && !entry.deactivated) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {entry.isTestnet && (
        <span className="px-1.5 py-0.5 rounded-sm bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200">
          {t('common:account.testnetLabel', '(Testnet)')}
        </span>
      )}
      {entry.compromised && (
        <span className="px-1.5 py-0.5 rounded-sm bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200">
          {t('common:accountPicker.compromised', 'kompromittiert')}
        </span>
      )}
      {entry.deactivated && (
        <span className="px-1.5 py-0.5 rounded-sm bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
          {t('common:accountPicker.deactivated', 'deaktiviert')}
        </span>
      )}
    </span>
  );
}

export default function AddressDropdown({
  value,
  onChange,
  onSelect,
  onRemoveOption,
  onClearOptions,
  onBlur,
  placeholder,
  options = [],
  className = '',
  inputClassName = '',
  rightAdornment = null,
  disabled = false,
  inputProps = {},
  // Konten-Liste (Einstellungen) als zweiten Abschnitt unter der Historie durchsuchen.
  includeAccountList = false,
  // Optional 'PUBLIC' oder 'TESTNET': Konten-Liste auf dieses Netz beschraenken (z. B. Sammelzahlung, Review AF-8).
  accountListNetwork,
}) {
  const { t } = useTranslation(['common']);
  const [open, setOpen] = useState(false);
  // true, sobald nach dem Oeffnen getippt wurde; erst dann filtert der Feldinhalt die Liste.
  const [typed, setTyped] = useState(false);
  const openFull = () => { setTyped(false); setOpen(true); };
  const wrapperRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  // Nach einer Wahl kehrt der Fokus ins Feld zurueck, ohne die Liste wieder zu oeffnen.
  const suppressOpenRef = useRef(false);
  const baseId = useId();
  const { wallets } = useTrustedWallets();
  const [globalNetwork] = useGlobalNetwork();
  const isTestnetNetwork = globalNetwork === 'TESTNET';
  const { ref: externalInputRef, ...restInputProps } = inputProps || {};

  const setInputRef = (node) => {
    inputRef.current = node;
    if (typeof externalInputRef === 'function') externalInputRef(node);
    else if (externalInputRef && typeof externalInputRef === 'object') externalInputRef.current = node;
  };

  const query = typed ? String(value || '').trim().toLowerCase() : '';
  const walletInfoMap = useMemo(() => createWalletInfoMap(includeAccountList ? wallets : []), [includeAccountList, wallets]);

  // Verlauf mit Label und Marken aus der Konten-Liste (Review AF-1, AF-2).
  const historyEntries = useMemo(() => options.map((entry) => {
    const info = includeAccountList ? findWalletInfo(walletInfoMap, String(entry.value || '')) : null;
    return {
      ...entry,
      info,
      label: entry.label || info?.label || '',
      isTestnet: !!entry.isTestnet || !!info?.isTestnet,
      compromised: !!info?.compromised,
      deactivated: !!info?.deactivated,
    };
  }), [options, includeAccountList, walletInfoMap]);

  const historyHits = useMemo(() => {
    const hits = query
      ? historyEntries.filter((e) => matches(query, e.value, e.label, e.info?.label, e.info?.federation))
      : historyEntries;
    return testnetFirst(hits, isTestnetNetwork);
  }, [historyEntries, query, isTestnetNetwork]);

  const listHits = useMemo(() => {
    if (!includeAccountList) return [];
    // Konten, die im Verlauf stehen (auch ueber ihre Foederationsadresse), dort zeigen, nicht doppelt.
    const coveredInfos = new Set(historyEntries.map((e) => e.info).filter(Boolean));
    const coveredValues = new Set(historyEntries.map((e) => String(e.value || '').trim().toUpperCase()));
    const hits = accountListEntries(wallets)
      .filter((e) => !accountListNetwork || (accountListNetwork === 'TESTNET') === e.isTestnet)
      .filter((e) => {
        const info = findWalletInfo(walletInfoMap, e.address);
        return !(info && coveredInfos.has(info)) && !coveredValues.has(e.address.toUpperCase());
      })
      .filter((e) => !query || matches(query, e.address, e.label, e.federation));
    return testnetFirst(hits, isTestnetNetwork);
  }, [includeAccountList, accountListNetwork, wallets, walletInfoMap, historyEntries, query, isTestnetNetwork]);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  // Loeschen nur bei leerem Feld: dann ist der ganze Verlauf zu sehen, und der Knopf loescht nie mehr als sichtbar
  // (Review AF-9).
  const canClearOptions = typeof onClearOptions === 'function' && !query && historyHits.length > 0;
  // Nur bei Treffern oeffnen: ohne Treffer in Historie und Konten-Liste erscheint nichts.
  const showDropdown = open && !disabled && (historyHits.length > 0 || listHits.length > 0);
  const showHeadings = includeAccountList;

  const focusInput = () => {
    suppressOpenRef.current = true;
    inputRef.current?.focus();
    suppressOpenRef.current = false;
  };
  const choose = (address) => {
    if (typeof onSelect === 'function') onSelect(address);
    else onChange?.(address);
    setOpen(false);
    setTyped(false);
    focusInput();
  };
  // mousedown verhindern, damit das Feld den Fokus behaelt; gewaehlt wird im click (auch per Tastatur).
  const keepFocus = (e) => e.preventDefault();

  // Zeilenweise Navigation: die Zeilen (Eintraege und "Verlauf loeschen"), nicht die x-Knoepfe.
  const navItems = () => (listRef.current ? [...listRef.current.querySelectorAll('[data-suggestion-nav="row"]')] : []);
  const moveFocus = (target) => {
    const items = navItems();
    if (!items.length) return;
    const active = document.activeElement;
    // Steht der Fokus auf einem x, zaehlt die Zeile dazu.
    const rowOfActive = active?.getAttribute?.('data-suggestion-nav') === 'remove'
      ? active.parentElement?.querySelector('[data-suggestion-nav="row"]')
      : active;
    const index = items.indexOf(rowOfActive);
    let next;
    if (target === 'first') next = 0;
    else if (target === 'last') next = items.length - 1;
    else if (target === 'next') next = index < 0 ? 0 : Math.min(index + 1, items.length - 1);
    else next = index <= 0 ? -1 : index - 1;
    if (next < 0) { focusInput(); return; }
    items[next].focus();
  };

  const onWrapperKeyDown = (e) => {
    if (e.key === 'Escape' && showDropdown && !e.defaultPrevented) {
      e.preventDefault();
      setOpen(false);
      if (e.target !== inputRef.current) focusInput();
      return;
    }
    const inList = listRef.current?.contains(e.target);
    if (e.key === 'ArrowDown') {
      if (!inList && !showDropdown) {
        e.preventDefault();
        openFull();
        // Liste erscheint erst nach dem Rendern.
        setTimeout(() => moveFocus('first'), 0);
        return;
      }
      if (showDropdown) { e.preventDefault(); moveFocus(inList ? 'next' : 'first'); }
    } else if (e.key === 'ArrowUp' && inList) {
      e.preventDefault();
      moveFocus('prev');
    } else if ((e.key === 'Home' || e.key === 'End') && inList) {
      e.preventDefault();
      moveFocus(e.key === 'Home' ? 'first' : 'last');
    } else if (inList && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Delete')) {
      const nav = e.target.getAttribute?.('data-suggestion-nav');
      const rowEl = e.target.parentElement;
      if (e.key === 'ArrowRight' && nav === 'row') {
        const remove = rowEl?.querySelector('[data-suggestion-nav="remove"]');
        if (remove) { e.preventDefault(); remove.focus(); }
      } else if (e.key === 'ArrowLeft' && nav === 'remove') {
        e.preventDefault();
        rowEl?.querySelector('[data-suggestion-nav="row"]')?.focus();
      } else if (e.key === 'Delete' && (nav === 'row' || nav === 'remove')) {
        const remove = nav === 'remove' ? e.target : rowEl?.querySelector('[data-suggestion-nav="remove"]');
        if (remove) { e.preventDefault(); remove.click(); }
      }
    }
  };

  // Tab oder Klick aus dem Feld heraus: Liste schliessen, damit sie nichts ueberdeckt (Review AF-7).
  const onWrapperBlur = (e) => {
    if (!wrapperRef.current?.contains(e.relatedTarget)) setOpen(false);
  };

  const groupProps = (labelId) => (showHeadings ? { role: 'group', 'aria-labelledby': labelId } : {});

  return (
    // Offene Vorschlaege: Escape schliesst nur sie. data-escape-owner, damit ein umgebender Dialog (DialogShell)
    // Escape durchlaesst und nicht ganz schliesst (Review DF-6).
    <div
      className={['relative', className].filter(Boolean).join(' ')}
      ref={wrapperRef}
      data-escape-owner={showDropdown ? '' : undefined}
      onKeyDown={onWrapperKeyDown}
      onBlur={onWrapperBlur}
    >
      <div className="relative">
        <input
          className={inputClassName}
          value={value}
          onChange={(e) => {
            onChange?.(e.target.value);
            setTyped(true);
            setOpen(true);
          }}
          onFocus={() => { if (!suppressOpenRef.current) openFull(); }}
          // Nach einer Wahl ist das Feld fokussiert und die Liste zu: ein Klick oeffnet sie wieder (Review AF-5).
          // Ist sie schon offen, bleibt der Filter, wie er ist.
          onClick={() => { if (!open) openFull(); }}
          onBlur={onBlur}
          placeholder={placeholder}
          autoComplete="off"
          disabled={disabled}
          {...restInputProps}
          ref={setInputRef}
        />
        {rightAdornment}
      </div>
      {showDropdown && (
        <div
          ref={listRef}
          id={`${baseId}-list`}
          className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-sm border bg-white dark:bg-gray-900 shadow-lg"
          data-testid="address-suggestions"
        >
          {historyHits.length > 0 && (
            <div {...groupProps(`${baseId}-history`)} data-testid="address-suggestions-history">
              {showHeadings && (
                <div id={`${baseId}-history`} className="px-3 pt-2 pb-1 text-xs font-semibold text-gray-700 dark:text-gray-300">
                  {t('common:inputHistory.sectionHistory', 'Verlauf')}
                </div>
              )}
              {historyHits.map((entry, i) => (
                <div
                  key={`${entry.value}-${i}`}
                  className="flex items-stretch text-sm hover:bg-gray-100 dark:hover:bg-gray-800"
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    data-suggestion-nav="row"
                    className="min-w-0 flex-1 text-left px-3 py-1 focus:bg-gray-100 dark:focus:bg-gray-800"
                    onMouseDown={keepFocus}
                    onClick={() => choose(entry.value)}
                  >
                    <div className="font-mono break-all">{entry.displayValue || entry.value}</div>
                    {(entry.isTestnet || entry.label || entry.compromised || entry.deactivated) && (
                      <div className="text-xs text-gray-600 dark:text-gray-400 flex flex-wrap gap-2">
                        <Flags t={t} entry={{ isTestnet: entry.isTestnet, compromised: entry.compromised, deactivated: entry.deactivated }} />
                        {entry.label && <span>{entry.label}</span>}
                      </div>
                    )}
                  </button>
                  {typeof onRemoveOption === 'function' && entry.removable !== false && (
                    <button
                      type="button"
                      tabIndex={-1}
                      data-suggestion-nav="remove"
                      className="shrink-0 px-3 text-gray-500 hover:text-red-600 focus:text-red-600 dark:text-gray-400 dark:hover:text-red-300"
                      title={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                      aria-label={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                      onMouseDown={keepFocus}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveOption(entry);
                        focusInput();
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
              {canClearOptions && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-suggestion-nav="row"
                  className="w-full border-t px-3 py-2 text-left text-xs text-red-700 hover:bg-red-50 focus:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/30"
                  onMouseDown={keepFocus}
                  onClick={() => {
                    onClearOptions();
                    setOpen(false);
                    focusInput();
                  }}
                >
                  {t('common:inputHistory.clearField', 'Verlauf dieses Feldes löschen')}
                </button>
              )}
            </div>
          )}
          {listHits.length > 0 && (
            <div
              role="group"
              aria-labelledby={`${baseId}-accounts`}
              className={historyHits.length > 0 ? 'border-t' : ''}
              data-testid="address-suggestions-accounts"
            >
              <div id={`${baseId}-accounts`} className="px-3 pt-2 pb-1 text-xs font-semibold text-gray-700 dark:text-gray-300">
                {t('common:accountPicker.title', 'Konten-Liste')}
              </div>
              {listHits.map((e) => (
                <button
                  key={e.address}
                  type="button"
                  tabIndex={-1}
                  data-suggestion-nav="row"
                  className="block w-full text-left px-3 py-1.5 text-sm hover:bg-gray-100 focus:bg-gray-100 dark:hover:bg-gray-800 dark:focus:bg-gray-800"
                  data-testid="address-suggestion-account"
                  onMouseDown={keepFocus}
                  onClick={() => choose(e.address)}
                >
                  {e.label && <div className="font-medium break-all">{e.label}</div>}
                  <div className="font-mono text-xs break-all text-gray-700 dark:text-gray-300">{e.address}</div>
                  {e.federation && <div className="text-xs break-all text-gray-600 dark:text-gray-400">{e.federation}</div>}
                  {/* C- und W-Adressen nie wie ein normales Konto zeigen (ADR 0012, K6, Review B-2) */}
                  <AddressKindTag address={e.address} className="mt-0.5 inline-block" />
                  <span className="mt-0.5 block text-xs"><Flags t={t} entry={e} /></span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
