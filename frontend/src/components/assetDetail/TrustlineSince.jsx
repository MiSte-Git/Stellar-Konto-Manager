import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getHorizonServerForNetwork } from '../../utils/stellar/stellarUtils.js';
import { findTrustlineSince, MAX_PAGES } from '../../utils/stellar/trustlineSince.js';
import LoadingStatus from './LoadingStatus.jsx';

/**
 * Trustline-Datum auf Knopfdruck. Eltern setzen key aus Netz, Konto und Asset, damit ein Wechsel frisch startet.
 * formatDate: Datum mit Uhrzeit wie die anderen Angaben der Seite.
 */
export default function TrustlineSince({ account, code, issuer, network, formatDate }) {
  const { t } = useTranslation(['wallet']);
  const [state, setState] = useState({ status: 'idle' });
  const alive = useRef(true);
  const buttonRef = useRef(null);
  const valueRef = useRef(null);
  // Der Knopf verschwindet beim Suchen. Lag der Fokus auf ihm, geht er an den Wert statt an den Seitenanfang.
  const focusValue = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const canSearch = state.status === 'idle' || state.status === 'error';
  useEffect(() => {
    if (canSearch || !focusValue.current) return;
    focusValue.current = false;
    valueRef.current?.focus();
  }, [canSearch]);

  const search = async () => {
    focusValue.current = typeof document !== 'undefined' && document.activeElement === buttonRef.current;
    setState({ status: 'loading', page: 0 });
    try {
      const result = await findTrustlineSince({
        server: getHorizonServerForNetwork(network),
        account, code, issuer,
        onProgress: (page) => { if (alive.current) setState({ status: 'loading', page }); },
        isCancelled: () => !alive.current,
      });
      if (alive.current && result) setState(result);
    } catch {
      if (alive.current) setState({ status: 'error' });
    }
  };

  const date = (v) => (v ? formatDate(v) : '–');
  let content;
  let message = '';
  switch (state.status) {
    case 'loading':
      // Fortschritt nur sichtbar (jede Seite anzusagen waere zu viel); angesagt wird Laedt, danach das Ergebnis.
      content = <span aria-hidden="true">{t('wallet:assetDetail.trustlineSince.loading', { page: state.page, max: MAX_PAGES, defaultValue: 'Suche im Verlauf … (Seite {{page}} von höchstens {{max}})' })}</span>;
      break;
    case 'found':
      message = date(state.at);
      content = <span data-testid="trustline-since-date">{message}</span>;
      break;
    case 'olderThan':
      message = t('wallet:assetDetail.trustlineSince.olderThan', { date: date(state.oldest), defaultValue: 'älter als {{date}}' });
      content = <span data-testid="trustline-since-older">{message}</span>;
      break;
    case 'notInHistory':
      message = state.oldest
        ? t('wallet:assetDetail.trustlineSince.notInHistory', { date: date(state.oldest), defaultValue: 'vor dem {{date}} (älterer Verlauf ist bei Horizon nicht verfügbar)' })
        : t('wallet:assetDetail.trustlineSince.noHistory', 'nicht im verfügbaren Verlauf');
      content = <span data-testid="trustline-since-none">{message}</span>;
      break;
    case 'error':
      message = t('wallet:assetDetail.trustlineSince.error', 'konnte nicht geladen werden');
      content = <span data-testid="trustline-since-error">{message}</span>;
      break;
    default:
      content = null;
  }
  return (
    <div>
      <dt className="text-xs text-gray-500 dark:text-gray-400">{t('wallet:assetDetail.trustlineSince.label', 'Trustline angelegt')}</dt>
      <dd
        ref={valueRef}
        tabIndex={-1}
        className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-sm text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-gray-100"
        data-testid="trustline-since-value"
      >
        {content}
        <LoadingStatus loading={state.status === 'loading'} message={message} visible={false} testId="trustline-since-status" />
        {canSearch && (
          <button
            ref={buttonRef}
            type="button"
            onClick={search}
            className="rounded-sm border border-gray-300 px-2 py-0.5 font-sans text-xs font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700"
            data-testid="trustline-since-search"
          >
            {state.status === 'error'
              ? t('wallet:assetDetail.trustlineSince.retry', 'Erneut suchen')
              : t('wallet:assetDetail.trustlineSince.search', 'Datum suchen')}
          </button>
        )}
      </dd>
    </div>
  );
}
