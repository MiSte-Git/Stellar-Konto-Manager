import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import AccountListPicker from './AccountListPicker.jsx';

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
  // Shows a button next to the input that picks from the trusted wallet list
  // (Konten-Liste) via onSelect, independent of the input history.
  accountPicker = false,
}) {
  const { t } = useTranslation(['common']);
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  const filtered = useMemo(() => {
    const query = String(value || '').trim().toLowerCase();
    if (!query) return options;
    return options.filter((entry) => {
      const v = String(entry.value || '').toLowerCase();
      const l = String(entry.label || '').toLowerCase();
      return v.includes(query) || (l && l.includes(query));
    });
  }, [options, value]);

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

  const canClearOptions = typeof onClearOptions === 'function' && options.length > 0;
  const showDropdown = open && (filtered.length > 0 || canClearOptions);

  return (
    // Offene Historie: Escape schliesst nur sie. data-escape-owner, damit ein umgebender Dialog (DialogShell)
    // Escape durchlaesst und nicht ganz schliesst (Review DF-6).
    <div
      className={['relative', className].filter(Boolean).join(' ')}
      ref={wrapperRef}
      data-escape-owner={showDropdown ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && showDropdown && !e.defaultPrevented) {
          e.preventDefault();
          setOpen(false);
        }
      }}
    >
      {/* items-start: the input wrapper keeps the input's own height, so a
          rightAdornment centred via top-1/2 stays centred; the picker
          stretches to the row height instead of defining it. */}
      <div className={accountPicker ? 'flex items-start gap-1' : ''}>
        <div className={accountPicker ? 'relative min-w-0 flex-1' : ''}>
          <input
            className={inputClassName}
            value={value}
            onChange={(e) => {
              onChange?.(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={onBlur}
            placeholder={placeholder}
            autoComplete="off"
            disabled={disabled}
            {...inputProps}
          />
          {rightAdornment}
        </div>
        {accountPicker && (
          <AccountListPicker
            disabled={disabled}
            onOpenChange={(isOpen) => { if (isOpen) setOpen(false); }}
            onSelect={(address) => {
              if (typeof onSelect === 'function') onSelect(address);
              else onChange?.(address);
            }}
          />
        )}
      </div>
      {showDropdown && (
        <div className="absolute z-20 mt-1 w-full max-h-64 overflow-y-auto rounded-sm border bg-white dark:bg-gray-900 shadow-lg">
          {filtered.map((entry, i) => (
            <div
              key={`${entry.value}-${i}`}
              className="flex items-stretch text-sm hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-left px-3 py-1"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect?.(entry.value);
                  setOpen(false);
                }}
              >
                <div className="font-mono break-all">{entry.displayValue || entry.value}</div>
                {(entry.isTestnet || entry.label) && (
                  <div className="text-xs text-gray-600 dark:text-gray-400 flex flex-wrap gap-2">
                    {entry.isTestnet && (
                      <span className="px-1.5 py-0.5 rounded-sm bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200">
                        {t('common:account.testnetLabel', '(Testnet)')}
                      </span>
                    )}
                    {entry.label && <span>{entry.label}</span>}
                  </div>
                )}
              </button>
              {typeof onRemoveOption === 'function' && entry.removable !== false && (
                <button
                  type="button"
                  className="shrink-0 px-3 text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-300"
                  title={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                  aria-label={t('common:inputHistory.removeEntry', 'Aus Verlauf entfernen')}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveOption(entry);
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
              className="w-full border-t px-3 py-2 text-left text-xs text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-red-950/30"
              onMouseDown={(e) => {
                e.preventDefault();
                onClearOptions();
                setOpen(false);
              }}
            >
              {t('common:inputHistory.clearField', 'Verlauf dieses Feldes löschen')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
