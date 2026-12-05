// XLM-Lookalikes Buendel B (05.12.): Suche, Auswahl, Domain-Liste und Pool-Paare markieren ein Token mit einem Code
// wie XLM; natives XLM und andere Tokens bleiben ohne Abzeichen.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import AssetResultsTable from '../AssetResultsTable.jsx';
import AssetPickerField from '../AssetPickerField.jsx';
import DomainListing from '../DomainListing.jsx';
import { poolPairLabel } from '../../liquidity/formatPoolAmount.js';

vi.mock('../../../utils/useIssuerHomeDomains.js', () => ({ default: () => ({ domains: {}, status: 'loaded' }) }));

const ISSUER = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const fake = { assetCode: 'XLM', assetIssuer: ISSUER };
const usdc = { assetCode: 'USDC', assetIssuer: OTHER };

beforeAll(async () => { await i18n.changeLanguage('de'); });

describe('Buendel B', () => {
  it('Suchergebnisse: Abzeichen nur beim Token namens XLM', () => {
    wrap(
      <AssetResultsTable
        assetResults={[fake, usdc]}
        sortedAssetResults={[fake, usdc]}
        assetResultFacts={{}}
        countFormatter={{ format: (v) => String(v) }}
        toggleAssetSort={() => {}}
        sortIndicator={() => ''}
        formatTrustlineCount={() => '1'}
        onSelectAsset={() => {}}
      />,
    );
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows.find((r) => r.textContent.includes('USDC'))).queryByTestId('activity-fake-native')).toBeNull();
    expect(within(rows.find((r) => !r.textContent.includes('USDC'))).getByTestId('activity-fake-native')).toBeInTheDocument();
  });

  it('Asset-Auswahl: Abzeichen im Ergebnis und bei der Wahl', () => {
    wrap(
      <AssetPickerField label="Asset" query="XLM" onQueryChange={() => {}} onSearch={() => {}} onClear={() => {}}
        results={[fake]} selected={fake} onSelect={() => {}} formatTrustlineCount={() => '1'} />,
    );
    expect(within(screen.getByTestId('asset-picker-selected')).getByTestId('activity-fake-native')).toBeInTheDocument();
    expect(within(screen.getByTestId('asset-picker-results')).getByTestId('activity-fake-native')).toBeInTheDocument();
  });

  it('Domain-Liste: Abzeichen und Name des Knopfs mit Herausgeber', () => {
    wrap(<DomainListing listing={{ status: 'loaded', currencies: [fake, usdc], accounts: [] }} network="PUBLIC" onSelectAsset={() => {}} />);
    const rows = screen.getAllByTestId('domain-listing-currency');
    expect(within(rows[0]).getByTestId('activity-fake-native')).toBeInTheDocument();
    expect(within(rows[1]).queryByTestId('activity-fake-native')).toBeNull();
    expect(within(rows[0]).getByRole('button').getAttribute('aria-label')).toContain(`XLM:${ISSUER.slice(0, 8)}`);
  });

  it('Pool-Paar: XLM (nativ) nur neben einem Lookalike', () => {
    const lookPool = { assetA: Asset.native(), assetB: new Asset('XLM', ISSUER) };
    expect(poolPairLabel(lookPool, { nativeLabel: 'XLM (nativ)' })).toBe(`XLM (nativ) / XLM:${ISSUER.slice(0, 8)}...${ISSUER.slice(-8)}`);
    const normal = { assetA: Asset.native(), assetB: new Asset('USDC', OTHER) };
    expect(poolPairLabel(normal, { nativeLabel: 'XLM (nativ)' })).toBe(`XLM / USDC:${OTHER.slice(0, 8)}...${OTHER.slice(-8)}`);
  });
});
