// Kursverlauf in der Token-Ansicht (03.12.): eingeklappt, laedt erst beim Aufklappen, Link zur Detailseite.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import TokenPriceHistory from '../TokenPriceHistory.jsx';

const hoisted = vi.hoisted(() => ({ useMarket: vi.fn(), navigate: vi.fn() }));
vi.mock('../../assetDetail/useAssetMarket.js', () => ({ default: (args) => hoisted.useMarket(args) }));
vi.mock('../../../utils/appNavigation.js', async (orig) => ({ ...(await orig()), navigateToPath: (...a) => hoisted.navigate(...a) }));

const ISSUER = Keypair.random().publicKey();
const market = (o = {}) => ({
  loading: false, error: false, data: { loadedAt: Date.now() }, range: '7d', setRange: vi.fn(),
  series: [{ t: Date.now() - 3600000, price: 0.1, volumeXlm: 5 }, { t: Date.now(), price: 0.12, volumeXlm: 7 }],
  seriesLoading: false, seriesError: false, daily: false, ...o,
});
const renderIt = (props = {}) => render(
  <I18nextProvider i18n={i18n}><TokenPriceHistory code="USDC" issuer={ISSUER} network="PUBLIC" {...props} /></I18nextProvider>,
);

beforeEach(() => { hoisted.useMarket.mockReset().mockImplementation(() => market()); hoisted.navigate.mockReset(); });

describe('TokenPriceHistory', () => {
  it('ist eingeklappt und laedt nichts, bis er aufgeklappt wird', () => {
    renderIt();
    const toggle = screen.getByRole('button', { name: /Kursverlauf/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(hoisted.useMarket).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(hoisted.useMarket).toHaveBeenCalledWith({ code: 'USDC', issuer: ISSUER, network: 'PUBLIC', enabled: true });
    expect(screen.getByTestId('asset-chart-title').textContent).toMatch(/XLM je 1 USDC/);
    expect(screen.getAllByRole('button', { name: '1 Jahr' })).toHaveLength(1);
  });

  it('Zeitraum und Umkehren wie auf der Detailseite', () => {
    const m = market();
    hoisted.useMarket.mockImplementation(() => m);
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    fireEvent.click(screen.getByRole('button', { name: '30 Tage' }));
    expect(m.setRange).toHaveBeenCalledWith('30d');
    fireEvent.click(screen.getByTestId('asset-chart-invert'));
    expect(screen.getByTestId('asset-chart-title').textContent).toMatch(/USDC je 1 XLM/);
  });

  it('Laden und Fehler', () => {
    hoisted.useMarket.mockImplementation(() => market({ data: null, loading: true }));
    const { unmount } = renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    expect(screen.getByText('Lädt …')).toBeInTheDocument();
    unmount();
    hoisted.useMarket.mockImplementation(() => market({ data: null, error: true }));
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    expect(screen.getByRole('alert').textContent).toMatch(/nicht geladen/);
  });

  it('Link fuehrt zur Asset-Detailseite', () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    fireEvent.click(screen.getByTestId('trading-price-history-details'));
    expect(hoisted.navigate).toHaveBeenCalledWith(`assets/USDC-${ISSUER}`);
  });

  it('ungueltiges Asset: nichts', () => {
    renderIt({ issuer: 'GBAD' });
    expect(screen.queryByTestId('trading-price-history')).toBeNull();
  });
});
