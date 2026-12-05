// Kursverlauf des Pool-Paars (LP-Graph 05.12.): eingeklappt, laedt erst beim Aufklappen, Richtung des Paars,
// Gegenwert ohne XLM, gleiche Codes eindeutig, Hinweis auf die Quelle.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import PoolPriceHistory from '../PoolPriceHistory.jsx';
import { poolPricePair } from '../poolPricePair.js';
import { poolAssetLabels } from '../poolAssetLabels.js';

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

// Schreibweise der Reserven: CODE:GABCDEFG...STUVWXYZ (Review LG-10)
const lab = (code, g) => `${code}:${g.slice(0, 8)}...${g.slice(-8)}`;

describe('poolPricePair', () => {
  it('XLM-Pool: Token als Basis, XLM als Gegenwert, wie auf der Token-Seite', () => {
    const p = poolPricePair({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    expect(p).toEqual({ base: { code: 'USDC', issuer: ISSUER }, counter: null, baseLabel: 'USDC', counterLabel: 'XLM', labelA: 'XLM', labelB: 'USDC' });
  });
  it('Paar ohne XLM: B je 1 A in der Reihenfolge des Pools', () => {
    const p = poolPricePair({ assetA: new Asset('EURC', ISSUER2), assetB: new Asset('USDC', ISSUER) });
    expect(p.base).toEqual({ code: 'EURC', issuer: ISSUER2 });
    expect(p.counter).toEqual({ code: 'USDC', issuer: ISSUER });
    expect([p.baseLabel, p.counterLabel, p.labelA, p.labelB]).toEqual(['EURC', 'USDC', 'EURC', 'USDC']);
  });
  it('gleiche Codes: beide mit Issuer, auch bei anderer Gross-/Kleinschreibung (LG-9)', () => {
    const same = poolPricePair({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('USDC', ISSUER2) });
    expect([same.baseLabel, same.counterLabel]).toEqual([lab('USDC', ISSUER), lab('USDC', ISSUER2)]);
    const mixed = poolPricePair({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('usdc', ISSUER2) });
    expect([mixed.labelA, mixed.labelB]).toEqual([lab('USDC', ISSUER), lab('usdc', ISSUER2)]);
  });
  it('LG-1: ein Token namens XLM traegt immer den Issuer, auch gegen ein anderes Token und kleingeschrieben', () => {
    const asCounter = poolPricePair({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('XLM', ISSUER2) });
    expect(asCounter.counter).toEqual({ code: 'XLM', issuer: ISSUER2 });
    expect(asCounter.counterLabel).toBe(lab('XLM', ISSUER2));
    expect(asCounter.baseLabel).toBe('USDC');
    const asBase = poolPricePair({ assetA: new Asset('XLM', ISSUER), assetB: new Asset('ZAR', ISSUER2) });
    expect(asBase.baseLabel).toBe(lab('XLM', ISSUER));
    expect(asBase.counterLabel).toBe('ZAR');
    expect(poolPricePair({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('xlm', ISSUER2) }).counterLabel).toBe(lab('xlm', ISSUER2));
  });
  it('LG-3: natives XLM neben einem Token namens XLM heisst einfach XLM, das Token traegt den Issuer', () => {
    const fake = poolPricePair({ assetA: Asset.native(), assetB: new Asset('XLM', ISSUER) });
    expect(fake.base).toEqual({ code: 'XLM', issuer: ISSUER });
    expect(fake.counter).toBeNull();
    expect(fake.counterLabel).toBe('XLM');
    expect(fake.baseLabel).toBe(lab('XLM', ISSUER));
  });
  it('LG-8: Asset, das das SDK nicht annimmt, ergibt null; fehlende Seite ebenso', () => {
    expect(poolPricePair({ assetA: Asset.native(), assetB: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'kaputt' } })).toBeNull();
    expect(poolPricePair({ assetA: Asset.native(), assetB: { asset_type: 'credit_alphanum4', asset_code: 'US-D', asset_issuer: ISSUER } })).toBeNull();
    expect(poolPricePair(null)).toBeNull();
    expect(poolPricePair({ assetA: Asset.native() })).toBeNull();
  });
});

describe('poolAssetLabels (LG-9)', () => {
  it('gleiche 8+8 Zeichen trotz verschiedener Issuer: voller Issuer', () => {
    const g1 = `GABCDEFG${'A'.repeat(40)}STUVWXYZ`;
    const g2 = `GABCDEFG${'B'.repeat(40)}STUVWXYZ`;
    const { labelA, labelB } = poolAssetLabels(
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: g1 },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: g2 },
    );
    expect(labelA).not.toBe(labelB);
    expect([labelA, labelB]).toEqual([`USDC:${g1}`, `USDC:${g2}`]);
  });
  it('natives XLM neben einem Lookalike mit nativeLabel, sonst schlicht XLM', () => {
    const fake = new Asset('LUMENS', ISSUER);
    expect(poolAssetLabels(Asset.native(), fake, { nativeLabel: 'XLM (nativ)' }).labelA).toBe('XLM (nativ)');
    expect(poolAssetLabels(Asset.native(), fake, { nativeLabel: 'XLM (nativ)' }).labelB).toBe(lab('LUMENS', ISSUER));
    expect(poolAssetLabels(Asset.native(), new Asset('USDC', ISSUER), { nativeLabel: 'XLM (nativ)' }).labelA).toBe('XLM');
  });
  it('Gegenprobe: verschiedene Codes ohne XLM bleiben kurz', () => {
    expect(poolAssetLabels(new Asset('EURC', ISSUER), new Asset('USDC', ISSUER2))).toEqual({ labelA: 'EURC', labelB: 'USDC' });
  });
});

describe('PoolPriceHistory', () => {
  it('ist eingeklappt und laedt nichts, bis er aufgeklappt wird; Hinweis auf die Quelle', () => {
    renderIt({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    const toggle = screen.getByRole('button', { name: /Kursverlauf des Paars/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle.textContent).toMatch(/XLM \/ USDC/);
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
    // LG-2: Kopfzeile ohne Richtung, sie widerspricht dem Titel nach dem Umkehren nicht
    const head = screen.getByRole('button', { name: /Kursverlauf des Paars/ });
    expect(head.textContent).toMatch(/EURC \/ USDC/);
    expect(head.textContent).not.toMatch(/je 1/);
  });

  it('LG-1: Token namens XLM als Gegenwert ist nicht natives XLM, Texte mit Issuer', () => {
    const fakeLabel = lab('XLM', ISSUER2);
    renderIt({ assetA: new Asset('USDC', ISSUER), assetB: new Asset('XLM', ISSUER2) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    expect(hoisted.useMarket).toHaveBeenCalledWith(expect.objectContaining({ code: 'USDC', counter: { code: 'XLM', issuer: ISSUER2 } }));
    expect(screen.getByTestId('asset-chart-title')).toHaveTextContent(`${fakeLabel} je 1 USDC`);
    expect(screen.getByRole('columnheader', { name: `Volumen (${fakeLabel})` })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Volumen (XLM)' })).toBeNull();
    fireEvent.click(screen.getByTestId('asset-chart-invert'));
    expect(screen.getByTestId('asset-chart-volume-note')).toHaveTextContent(`Das Volumen bleibt in ${fakeLabel}.`);
  });

  it('LG-1 Gegenprobe: natives XLM behaelt die XLM-Texte und das XLM-Format', () => {
    hoisted.useMarket.mockImplementation(() => market({ series: [{ t: Date.now(), price: 0.1, xlm: 0.004 }] }));
    renderIt({ assetA: Asset.native(), assetB: new Asset('USDC', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    expect(screen.getByRole('columnheader', { name: 'Volumen (XLM)' })).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent(/< 0[.,]01/);
  });

  it('LG-3: natives XLM gegen ein Token namens XLM ohne geschachtelte Klammern', () => {
    renderIt({ assetA: Asset.native(), assetB: new Asset('XLM', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toContain('Volumen (XLM)');
    headers.forEach((h) => expect(h).not.toMatch(/\([^)]*\(/));
    expect(screen.getByTestId('asset-chart-title')).toHaveTextContent(`XLM je 1 ${lab('XLM', ISSUER)}`);
  });

  it('LG-4: Volumen unter 0,01 in einem anderen Gegenwert mit signifikanten Stellen', () => {
    hoisted.useMarket.mockImplementation(() => market({ series: [{ t: Date.now() - 3600000, price: 15, xlm: 0.004 }, { t: Date.now(), price: 15.2, xlm: 0.0031 }] }));
    renderIt({ assetA: new Asset('BTC', ISSUER2), assetB: new Asset('ETH', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent(/0[.,]004/);
    expect(table).toHaveTextContent(/0[.,]0031/);
    expect(table).not.toHaveTextContent('<');
  });

  it('LG-7: zwischen 1 und 1000 ebenso 4 signifikante Stellen, darueber 2 Nachkommastellen', () => {
    hoisted.useMarket.mockImplementation(() => market({ series: [{ t: Date.now() - 3600000, price: 15, xlm: 1.004 }, { t: Date.now(), price: 15.2, xlm: 123456.789 }] }));
    renderIt({ assetA: new Asset('BTC', ISSUER2), assetB: new Asset('ETH', ISSUER) });
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf des Paars/ }));
    const cells = [...screen.getByRole('table').querySelectorAll('tbody td:last-child')].map((td) => td.textContent);
    expect(cells[0]).toMatch(/^1[.,]004$/);
    expect(cells[1]).toMatch(/^123[.,'’ ]?456[.,]79$/);
  });

  it('LG-8: Pool mit ungueltigem Asset zeigt keinen Abschnitt', () => {
    const { container } = renderIt({ assetA: Asset.native(), assetB: { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'kaputt' } });
    expect(container).toBeEmptyDOMElement();
    expect(hoisted.useMarket).not.toHaveBeenCalled();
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
