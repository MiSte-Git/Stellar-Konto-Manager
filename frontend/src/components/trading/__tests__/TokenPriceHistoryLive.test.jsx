// Kursverlauf in der Token-Ansicht mit dem echten useAssetMarket und gemocktem Horizon (Review KT-9 bis KT-11):
// Rate-Limit bei 30 Tagen bis 1 Jahr, Fehlertexte des Tradings, Ladehinweis als Live-Region, spaete Antwort nach
// einem Netzwechsel.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import TokenPriceHistory from '../TokenPriceHistory.jsx';
import { clearAggregationCache, DAY_MS } from '../../../utils/stellar/assetMarket.js';

const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';

// Je Netz eine Funktion (start, resolution) => Promise mit { records }; zaehlt die Aufrufe.
const hoisted = vi.hoisted(() => ({ handlers: {}, calls: [] }));
vi.mock('../../../utils/stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServerForNetwork: (network) => ({
    serverURL: new URL(`https://horizon-${network.toLowerCase()}.example`),
    tradeAggregation: (_base, _counter, start, _end, resolution) => {
      hoisted.calls.push({ network, resolution });
      const c = { limit: () => c, order: () => c, call: () => hoisted.handlers[network](start, resolution) };
      return c;
    },
  }),
}));

const rec = (t, close) => ({ timestamp: String(t), open: String(close), close: String(close), high: String(close), low: String(close), counter_volume: '1' });
const recentRecords = () => {
  const now = Date.now();
  return { records: [rec(now - 3 * 3600000, 2), rec(now - 3600000, 3)] };
};
const err = (status) => Object.assign(new Error(`http ${status}`), { response: { status } });

const ui = (network) => (
  <I18nextProvider i18n={i18n}>
    <TokenPriceHistory key={network} code="USDC" issuer={ISSUER} network={network} />
  </I18nextProvider>
);
const open = () => fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));

beforeEach(() => {
  clearAggregationCache();
  hoisted.calls.length = 0;
  hoisted.handlers = {};
});

describe('TokenPriceHistory mit echtem Hook', () => {
  it('KT-9/KT-10: 429 bei 1 Jahr zeigt den Rate-Limit-Hinweis des Kursverlaufs und Aktualisieren', async () => {
    hoisted.handlers.PUBLIC = async (_start, resolution) => {
      if (resolution === DAY_MS) throw err(429);
      return recentRecords();
    };
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('asset-chart');
    expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    const hint = await screen.findByTestId('trading-price-history-rate-limited');
    expect(hint).toHaveTextContent('der Kursverlauf ist deshalb nicht verfügbar');
    expect(hint).not.toHaveTextContent('ein Teil');
    // Aktualisieren fragt wirklich neu (Fehler werden nicht gecacht)
    hoisted.handlers.PUBLIC = async () => recentRecords();
    const before = hoisted.calls.length;
    fireEvent.click(screen.getByTestId('trading-price-history-reload'));
    await waitFor(() => expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull());
    expect(hoisted.calls.filter((c) => c.resolution === DAY_MS).length).toBeGreaterThan(0);
    expect(hoisted.calls.length).toBeGreaterThan(before);
  });

  it('KT-9: anderer Fehler bei 1 Jahr: nicht verfuegbar, Aktualisieren, kein Rate-Limit-Hinweis', async () => {
    hoisted.handlers.PUBLIC = async (_start, resolution) => {
      if (resolution === DAY_MS) throw err(500);
      return recentRecords();
    };
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('asset-chart');
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    expect(await screen.findByText('nicht verfügbar')).toBeInTheDocument();
    expect(screen.getByTestId('trading-price-history-reload')).toBeInTheDocument();
    expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull();
  });

  it('KT-9: Gesamtfehler mit 429: Texte zum Kursverlauf, nicht zu Marktdaten', async () => {
    hoisted.handlers.PUBLIC = async () => { throw err(429); };
    render(ui('PUBLIC'));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Kursverlauf konnte nicht geladen werden.');
    expect(screen.getByTestId('trading-price-history-rate-limited')).toHaveTextContent('der Kursverlauf ist deshalb nicht verfügbar');
    expect(screen.queryByText(/Marktdaten/)).toBeNull();
  });

  it('KT-8: Ladehinweis ueber eine dauerhafte Live-Region, ohne aria-busy', async () => {
    let release;
    hoisted.handlers.PUBLIC = () => new Promise((resolve) => { release = () => resolve(recentRecords()); });
    render(ui('PUBLIC'));
    open();
    const region = screen.getByTestId('trading-price-history-status');
    expect(region).toHaveAttribute('role', 'status');
    await waitFor(() => expect(region).toHaveTextContent('Lädt …'));
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    await act(async () => { release(); });
    await screen.findByTestId('asset-chart');
    // Dieselbe Region bleibt, ihr Text wird leer
    expect(screen.getByTestId('trading-price-history-status')).toBe(region);
    expect(region).toHaveTextContent('');
  });

  it('KT-11: Netzwechsel klappt zu; spaete Antwort des alten Netzes erscheint nicht', async () => {
    let releasePublic;
    hoisted.handlers.PUBLIC = () => new Promise((resolve) => { releasePublic = () => resolve(recentRecords()); });
    hoisted.handlers.TESTNET = async () => ({ records: [] });
    const view = render(ui('PUBLIC'));
    open();
    await waitFor(() => expect(releasePublic).toBeTypeOf('function'));
    view.rerender(ui('TESTNET'));
    const toggle = screen.getByRole('button', { name: /Kursverlauf/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    open();
    await screen.findByTestId('asset-chart-empty');
    await act(async () => { releasePublic(); });
    expect(screen.getByTestId('asset-chart-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('asset-chart')).toBeNull();
    expect(hoisted.calls.map((c) => c.network)).toEqual(['PUBLIC', 'TESTNET']);
    expect(within(screen.getByTestId('trading-price-history')).queryByText(/nicht geladen/)).toBeNull();
  });
});
