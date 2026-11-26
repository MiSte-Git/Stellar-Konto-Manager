import React from 'react';
import { useTranslation } from 'react-i18next';
import { numberLocale } from '../../utils/amountFormat.js';
import { buildPath } from '../../utils/basePath.js';
import { navigateToPath } from '../../utils/appNavigation.js';
import { getGlossaryDisplayTitle } from '../../utils/glossary.ts';
import { GLOSSARY_TERMS, SECTIONS, explainerFeeBps } from './poolExplainerData.js';

// Erklaerung fuer Laien (LP Stufe 4): sichtbarer Kurztext, Details aufklappbar.
// Steht auf Liquidity Pools und in der Pool-Ansicht. feeBps aus dem Pool, sonst Protokollwert (poolExplainerData.js).

function GlossaryLink({ term }) {
  const { t } = useTranslation(['glossary']);
  return (
    <a
      href={`${buildPath('glossar')}#g-${term}`}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigateToPath(`glossar#g-${term}`);
      }}
      className="font-semibold text-blue-700 underline hover:no-underline dark:text-blue-300"
    >
      {getGlossaryDisplayTitle(term, t)}
    </a>
  );
}

export default function PoolExplainer({ feeBps }) {
  const { t, i18n } = useTranslation(['liquidity']);
  const bps = explainerFeeBps(feeBps);
  const percent = new Intl.NumberFormat(numberLocale(i18n), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(bps / 100);
  return (
    <section
      aria-label={t('liquidity:explainer.summary')}
      className="rounded-sm border border-gray-200 bg-white p-3 text-sm text-gray-700 dark:border-blue-900 dark:bg-blue-900/40 dark:text-gray-200"
      data-testid="pool-explainer"
    >
      <p>{t('liquidity:explainer.teaser', { percent })}</p>
      <details className="mt-2">
        <summary className="cursor-pointer rounded-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:text-blue-300">
          {t('liquidity:explainer.summary')}
        </summary>
        <dl className="mt-2 space-y-2">
          {SECTIONS.map((key) => (
            <div key={key}>
              <dt className="font-semibold">{t(`liquidity:explainer.${key}.title`)}</dt>
              <dd className="mt-0.5">{t(`liquidity:explainer.${key}.text`, { percent })}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2">
          {t('liquidity:explainer.glossary')}{' '}
          {GLOSSARY_TERMS.map((term, index) => (
            <React.Fragment key={term}>
              {index > 0 && ', '}
              <GlossaryLink term={term} />
            </React.Fragment>
          ))}
        </p>
      </details>
    </section>
  );
}
