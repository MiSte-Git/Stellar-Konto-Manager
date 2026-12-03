// Sammelzahlung als eigene Seite (03.12.): ohne Dialog-Rahmen, folgt dem Netz (Waechter nur beim Senden).
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import BatchPaymentPage from '../BatchPaymentPage.jsx';
import { NETWORK_CHANGED_EVENT } from '../../utils/globalNetwork.js';

vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getHorizonServerForNetwork: () => ({
    loadAccount: async () => { const e = new Error('nf'); e.response = { status: 404 }; throw e; },
    httpClient: { interceptors: { request: { use: () => 0, eject: () => {} } } },
  }),
}));

const renderPage = () => render(<I18nextProvider i18n={i18n}><BatchPaymentPage /></I18nextProvider>);
const switchTo = (network) => act(() => {
  window.localStorage.setItem('SKM_NETWORK', network);
  window.dispatchEvent(new CustomEvent(NETWORK_CHANGED_EVENT, { detail: network }));
});

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
});

describe('BatchPaymentPage', () => {
  it('ist eine Seite ohne Dialog-Rahmen und ohne Schliessen', () => {
    renderPage();
    expect(screen.getByTestId('batch-payment-page')).toBeInTheDocument();
    expect(screen.queryByTestId('batch-payment-dialog')).toBeNull();
    expect(screen.queryByTestId('batch-payment-x')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Sammelzahlung' })).toBeInTheDocument();
    expect(screen.getByText('Netz: Mainnet')).toBeInTheDocument();
  });

  it('folgt dem Netz ohne laufendes Senden: Liste des neuen Netzes mit Hinweis', () => {
    renderPage();
    switchTo('TESTNET');
    expect(screen.getByText('Netz: Testnet')).toBeInTheDocument();
    expect(screen.getByTestId('batch-network-notice').textContent).toMatch(/Liste für Testnet/);
    expect(screen.queryByTestId('batch-open-new-network')).toBeNull();
  });
});
