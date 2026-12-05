// XLM-Lookalikes Buendel C (05.12.): Ergebnistabelle der Trustlines mit Abzeichen beim Token namens XLM.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import ResultDisplay from '../ResultDisplay.jsx';

const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';

beforeAll(async () => { await i18n.changeLanguage('de'); });

it('ResultDisplay: Abzeichen nur beim Token namens XLM', () => {
  const data = [{ assetCode: 'XLM', assetIssuer: ISSUER }, { assetCode: 'USDC', assetIssuer: ISSUER }];
  render(<I18nextProvider i18n={i18n}><ResultDisplay results={data} sortColumn="assetCode" sortDirection="asc" onSort={() => {}} currentPage={0} itemsPerPage={10} /></I18nextProvider>);
  const rows = screen.getAllByRole('row').slice(1);
  const xlmRow = rows.find((r) => r.textContent.startsWith('XLM'));
  const usdcRow = rows.find((r) => r.textContent.startsWith('USDC'));
  expect(within(xlmRow).getByTestId('activity-fake-native')).toBeInTheDocument();
  expect(within(usdcRow).queryByTestId('activity-fake-native')).toBeNull();
});
