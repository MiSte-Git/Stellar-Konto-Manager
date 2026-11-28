import React from 'react';
import { useTranslation } from 'react-i18next';
import AssetSearch from '../components/trading/AssetSearch.jsx';

// account/accountLoading aus main.jsx: die Seite folgt dem oben geladenen Konto (28.11.).
export default function TradingAssetsPage({ account, accountLoading } = {}) {
  const { t } = useTranslation(['trading']);
  return (
    <div className="max-w-4xl mx-auto p-4 space-y-4">
      <h1 className="text-2xl font-bold">{t('trading:assetSearch.title')}</h1>
      <AssetSearch account={account} accountLoading={accountLoading} />
    </div>
  );
}
