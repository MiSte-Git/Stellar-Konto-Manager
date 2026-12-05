// Name eines Assets mit klarer Trennung von nativem XLM (Bestandsaufnahme 05.12.,
// lokal/analysen/xlm-lookalike-bestandsaufnahme.md). Ein Token mit einem Code wie XLM traegt den Herausgeber und das
// Abzeichen Token, kein natives XLM. Natives XLM heisst schlicht XLM; mit nativeMark (im selben Zusammenhang steht ein
// Lookalike, hasNativeLookalike) ausdruecklich XLM (nativ). Nur Tatsachen, keine Bewertung (Regel 4).
import React from 'react';
import { useTranslation } from 'react-i18next';
import { FakeNativeBadge } from '../wallet/ActivityWarnings.jsx';
import { formatAssetLabel, shortenKey } from '../trading/assetSearchUtils.js';
import { assetCodeOf, assetIssuerOf, isNativeAsset, isNativeLookalike, nativeXlmText } from '../../utils/stellar/nativeLookalike.js';

export default function AssetName({ asset, label, nativeMark = false, badge = true, className = '' }) {
  const { t } = useTranslation(['wallet']);
  // Fehlendes Asset ist nicht nativ (Review NL-5); formatAssetLabel zeigt dann einen Strich
  const native = !!asset && isNativeAsset(asset);
  const lookalike = !native && isNativeLookalike(asset);
  let text = label || formatAssetLabel(asset);
  if (native && nativeMark) text = nativeXlmText(t);
  return (
    <span className={className} data-testid="asset-name" data-native={native ? 'true' : 'false'}>
      {text}
      {lookalike && badge && (
        <span className="ml-1 inline-block align-middle"><FakeNativeBadge /></span>
      )}
    </span>
  );
}

/**
 * Hinweis mit der Tatsache, sichtbar dort, wo man handelt: je Lookalike ein Satz mit Herausgeber. Ohne Lookalike nichts.
 */
// id: fuer aria-describedby an einem Auswahlfeld, solange der Hinweis steht (Review NL-8)
export function NativeLookalikeNotice({ assets, className = '', id }) {
  const { t } = useTranslation(['wallet']);
  const seen = new Set();
  const items = (Array.isArray(assets) ? assets : []).filter((a) => {
    if (!isNativeLookalike(a)) return false;
    const key = `${assetCodeOf(a)}:${assetIssuerOf(a)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!items.length) return null;
  return (
    <div
      className={`rounded-sm border border-gray-300 bg-gray-50 p-2 text-xs text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 ${className}`}
      data-testid="native-lookalike-notice"
      id={id}
    >
      {items.map((a) => (
        <p key={`${assetCodeOf(a)}:${assetIssuerOf(a)}`}>
          {t('wallet:activity.lookalikeNotice', {
            code: assetCodeOf(a),
            issuer: assetIssuerOf(a) ? shortenKey(assetIssuerOf(a)) : '–',
            defaultValue: '{{code}} ist hier ein Token des Herausgebers {{issuer}}, nicht das native XLM. Natives XLM von Stellar hat keinen Herausgeber.',
          })}
        </p>
      ))}
    </div>
  );
}
