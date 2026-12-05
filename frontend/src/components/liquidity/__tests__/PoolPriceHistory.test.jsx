// Kursverlauf des Pool-Paars (LP-Graph 05.12.): eingeklappt, laedt erst beim Aufklappen, Richtung des Paars,
// Gegenwert ohne XLM, gleiche Codes eindeutig, Hinweis auf die Quelle.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import PoolPriceHistory from '../PoolPriceHistory.jsx';
import { poolPricePair } from '../poolPricePair.js';

const hoisted = vi.hoisted(() => ({ useMarket: vi.fn() }));
vi.mock('../../assetDetail/useAssetMarket.js', () => ({ default: (args) => hoisted.useMarket(args) }));

const ISSUER = Keypair.random().publicKey();
const ISSUER2 = Keypair.random().publicKey();
const market = (o = {}) => ({
  loading: false, error: false, data: { loadedAt: Date.now() }, range: '7d', setRange: vi.fn(),
  series: [{ t: Date.now() - 3600000, price: 0.9, xlm: 5 }, { t: Date.now(), price: 0.92, xlm: 7 }],
  seriesLoading: false, seriesError: false, daily: false, ...o,
});
const renderIt = (pool) => render(
  <I18nextProvider i18n={i18n}><PoolPriceHistory pool={pool} network="PUBLIC" /></I18nextProvider>,
);

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => { hoisted.useMarket.mockReset().mockImplementation(() => market()); });

describe('poolPricePair', () => {
  it('XLM-Pool: Token als Basis, XLM als Gegenwert, wie auf der Token-Seite', () => {
    const p = poolPricePair({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    expect(p).toEqual({ base: { code: 'USDC', issuer: ISSUER }, counter: null, baseLabel: 'USDC', counterLabel: 'XLM' });
  });
  it('Paar ohne XLM: B je 1 A in der Reihenfolge des Pools', () => {
    const p = poolPricePair({ assetA: new Asset('EURC', ISSUER2), assetB: new Asset('USDC', ISSUER) });
    expect(p.base).toEqual({ code: 'EURC', issuer: ISSUER2 });
    expect(p.counter).toEqual({ code: 'USDC', issuer: ISSUER });
    expect([p.baseLabel, p.counterLabel]).toEqual(['EURC', 'USDC']);
  });
  it('gleiche Codes: mit gekuerztem Issuer, ein Token namens XLM neben nativem XLM eindeutig', () => {
    const same = poolPricePair({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('USDC', ISSUER2) });
    expect(same.baseLabel).not.toBe(same.counterLabel);
    expect(same.baseLabel).toMatch(new RegExp(`^USDC \\(${ISSUER.slice(0, 4)}`));
    const fake = poolPricePair({ assetA: Asset.native(), assetB: new Asset('XLM', ISSUER) }, 'XLM (nativ)');
    expect(fake.base).toEqual({ code: 'XLM', issuer: ISSUER });
    expect(fake.counter).toBeNull();
    expect(fake.counterLabel).toBe('XLM (nativ)');
    expect(fake.baseLabel).toMatch(/^XLM \(/);
  });
  it('fehlende Seite: null', () => {
    expect(poolPricePair(null)).toBeNull();
    expect(poolPricePair({ assetA: Asset.native() })).toBeNull();
  });
});

describe('PoolPriceHistory', () => {
  it('ist eingeklappt und laedt nichts, bis er aufgeklappt wird; Hinweis auf die Quelle', () => {
    renderIt({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    const toggle = screen.getByRole('button', { name: /Kursverlauf des Paars/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.textContent).toMatch(/XLM je 1 USDC/);
    expect(hoisted.useMarket).not.toHaveBeenCalled();
    // Statusregion steht schon zugeklappt im DOM (wie Trading, KT-15)
    expect(screen.getByTestId('pool-price-history-status')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(hoisted.useMarket).toHaveBeenCalledWith({ code: 'USDC', issuer: ISSUER, network: 'PUBLIC', enabled: true, seriesOnly: true, counter: null });
    expect(screen.getByTestId('pool-price-history-note')).toHaveTextContent('nicht nur aus diesem Pool');
    expect(screen.getByTestId('asset-chart-title').textContent).toMatch(/XLM je 1 USDC/);
    expect(screen.queryByTestId('trading-price-history-details')).toBeNull();
  });

  it('Paar ohne XLM: Gegenwert im Abruf, Volumen und Umkehren in diesem Asset statt XLM', () => {
    renderIt({ assetA: new Asset('EURC', ISSUER2), assetB: new Asset('USDC', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    expect(hoisted.useMarket).toHaveBeenCalledWith(expect.objectContaining({ code: 'EURC', issuer: ISSUER2, counter: { code: 'USDC', issuer: ISSUER } }));
    expect(screen.getByTestId('asset-chart-title').textContent).toMatch(/USDC je 1 EURC/);
    expect(screen.getByRole('columnheader', { name: 'Volumen (USDC)' })).toBeInTheDocument();
    expect(screen.queryByText(/XLM/)).toBeNull();
    fireEvent.click(screen.getByTestId('asset-chart-invert'));
    expect(screen.getByTestId('asset-chart-title').textContent).toMatch(/EURC je 1 USDC/);
    expect(screen.getByTestId('asset-chart-volume-note')).toHaveTextContent('Das Volumen bleibt in USDC.');
  });

  it('Fehler beim Laden: Meldung, Aktualisieren und Ansage in der Statusregion', () => {
    hoisted.useMarket.mockImplementation(() => market({ data: null, error: true, rateLimited: true, reload: vi.fn() }));
    renderIt({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    expect(screen.getByTestId('pool-price-history-error')).toHaveTextContent('Kursverlauf konnte nicht geladen werden.');
    expect(screen.getByTestId('pool-price-history-rate-limited')).toBeInTheDocument();
    expect(screen.getByTestId('pool-price-history-reload')).toBeInTheDocument();
    expect(screen.getByTestId('pool-price-history-status')).toHaveTextContent('Kursverlauf konnte nicht geladen werden.');
  });
});
