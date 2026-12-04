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
    const hint = await screen.findByTestId('asset-chart-rate-limited');
    expect(hint).toHaveTextContent('der Verlauf für diesen Zeitraum ist deshalb nicht verfügbar');
    expect(hint).not.toHaveTextContent('ein Teil');
    // Aktualisieren fragt wirklich neu (Fehler werden nicht gecacht)
    hoisted.handlers.PUBLIC = async () => recentRecords();
    const before = hoisted.calls.length;
    fireEvent.click(screen.getByTestId('trading-price-history-reload'));
    // Der Hinweis verschwindet sofort (KT-17); danach kommt die neue Reihe mit einer neuen Abfrage der Tageswerte
    await waitFor(() => expect(screen.queryByTestId('asset-chart-rate-limited')).toBeNull());
    await screen.findByTestId('asset-chart');
    await waitFor(() => expect(hoisted.calls.slice(before).some((c) => c.resolution === DAY_MS)).toBe(true));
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
    expect(screen.queryByTestId('asset-chart-rate-limited')).toBeNull();
    // Ansage ueber die Region der Token-Ansicht (Review KT-14)
    // Ansage mit Bezug, nicht nur nicht verfuegbar (Review KT-19)
    // Die Region folgt per Effekt einen Render spaeter
    await waitFor(() => expect(screen.getByTestId('trading-price-history-status')).toHaveTextContent('Kursverlauf für diesen Zeitraum nicht verfügbar.'));
  });

  it('KT-9: Gesamtfehler mit 429: Texte zum Kursverlauf, nicht zu Marktdaten', async () => {
    hoisted.handlers.PUBLIC = async () => { throw err(429); };
    render(ui('PUBLIC'));
    open();
    expect(await screen.findByTestId('trading-price-history-error')).toHaveTextContent('Kursverlauf konnte nicht geladen werden.');
    expect(screen.getByTestId('trading-price-history-rate-limited')).toHaveTextContent('der Kursverlauf ist deshalb nicht verfügbar');
    expect(screen.queryByText(/Marktdaten/)).toBeNull();
    // Eine Ansage mit Fehler und Grund, kein zusaetzliches alert (Review KT-14)
    expect(screen.queryByRole('alert')).toBeNull();
    const region = screen.getByTestId('trading-price-history-status');
    await waitFor(() => expect(region).toHaveTextContent('Kursverlauf konnte nicht geladen werden.'));
    expect(region).toHaveTextContent('der Kursverlauf ist deshalb nicht verfügbar');
  });

  it('KT-8: Ladehinweis ueber eine dauerhafte Live-Region, ohne aria-busy', async () => {
    let release;
    hoisted.handlers.PUBLIC = () => new Promise((resolve) => { release = () => resolve(recentRecords()); });
    render(ui('PUBLIC'));
    // Region steht schon zugeklappt leer im DOM (Review KT-15)
    const region = screen.getByTestId('trading-price-history-status');
    expect(region).toHaveAttribute('role', 'status');
    expect(region.textContent).toBe('');
    expect(hoisted.calls).toHaveLength(0);
    open();
    expect(screen.getByTestId('trading-price-history-status')).toBe(region);
    await waitFor(() => expect(region).toHaveTextContent('Lädt …'));
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    await act(async () => { release(); });
    await screen.findByTestId('asset-chart');
    // Dieselbe Region bleibt, ihr Text wird leer
    expect(screen.getByTestId('trading-price-history-status')).toBe(region);
    await waitFor(() => expect(region.textContent).toBe(''));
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

  it('KT-16: Netzwechsel ohne key: der Hook verwirft die spaete Antwort des alten Netzes selbst', async () => {
    let releasePublic;
    hoisted.handlers.PUBLIC = () => new Promise((resolve) => { releasePublic = () => resolve(recentRecords()); });
    hoisted.handlers.TESTNET = async () => ({ records: [] });
    const plain = (network) => (
      <I18nextProvider i18n={i18n}><TokenPriceHistory code="USDC" issuer={ISSUER} network={network} /></I18nextProvider>
    );
    const view = render(plain('PUBLIC'));
    open();
    await waitFor(() => expect(releasePublic).toBeTypeOf('function'));
    view.rerender(plain('TESTNET'));
    await screen.findByTestId('asset-chart-empty');
    await act(async () => { releasePublic(); });
    expect(screen.getByTestId('asset-chart-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('asset-chart')).toBeNull();
  });

  it('KT-12: Aktualisieren behaelt beim Klick den Fokus; nach dem Laden liegt er im Bereich, nicht auf body', async () => {
    let fail = true;
    let release;
    hoisted.handlers.PUBLIC = () => (fail
      ? Promise.reject(err(500))
      : new Promise((resolve) => { release = () => resolve(recentRecords()); }));
    render(ui('PUBLIC'));
    open();
    const btn = await screen.findByTestId('trading-price-history-reload');
    fail = false;
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    expect(screen.getByTestId('trading-price-history-reload')).toBe(btn);
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    expect(hoisted.calls).toHaveLength(2);
    await act(async () => { release(); });
    await screen.findByTestId('asset-chart');
    expect(screen.queryByTestId('trading-price-history-reload')).toBeNull();
    // Fokus auf den gewaehlten Zeitraum (Review KT-18)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '7 Tage' }));
  });

  it('KT-12: auch bei einem Fehler der Tageswerte bleibt der Fokus erhalten', async () => {
    let failDay = true;
    let release;
    hoisted.handlers.PUBLIC = (_start, resolution) => {
      if (resolution !== DAY_MS) return Promise.resolve(recentRecords());
      if (failDay) return Promise.reject(err(500));
      return new Promise((resolve) => { release = () => resolve(recentRecords()); });
    };
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('asset-chart');
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    const btn = await screen.findByTestId('trading-price-history-reload');
    failDay = false;
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    expect(document.activeElement).toBe(btn);
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByTestId('trading-price-history-reload')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '1 Jahr' }));
  });

  it('KT-18: hat der Nutzer den Knopf vor der Antwort verlassen, wird der Fokus nicht verschoben', async () => {
    let fail = true;
    let release;
    hoisted.handlers.PUBLIC = () => (fail
      ? Promise.reject(err(500))
      : new Promise((resolve) => { release = () => resolve(recentRecords()); }));
    render(ui('PUBLIC'));
    open();
    const btn = await screen.findByTestId('trading-price-history-reload');
    fail = false;
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    // Klick daneben: der Knopf verliert den Fokus ohne relatedTarget
    await act(async () => { btn.blur(); await Promise.resolve(); });
    expect(document.activeElement).toBe(document.body);
    await act(async () => { release(); });
    await screen.findByTestId('asset-chart');
    expect(screen.queryByTestId('trading-price-history-reload')).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it('KT-17: Aktualisieren nach 429 bei 1 Jahr zeigt sofort Laden statt nicht verfuegbar und Hinweis', async () => {
    hoisted.handlers.PUBLIC = async (_start, resolution) => {
      if (resolution === DAY_MS) throw err(429);
      return recentRecords();
    };
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('asset-chart');
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    await screen.findByTestId('asset-chart-rate-limited');
    // Nach Ablauf des Caches: die 7-Tage-Reihe wird echt abgefragt und bleibt offen
    clearAggregationCache();
    hoisted.handlers.PUBLIC = (_start, resolution) => (resolution === DAY_MS ? Promise.resolve(recentRecords()) : new Promise(() => {}));
    const btn = screen.getByTestId('trading-price-history-reload');
    act(() => { btn.focus(); });
    fireEvent.click(btn);
    await waitFor(() => expect(screen.queryByTestId('asset-chart-rate-limited')).toBeNull());
    expect(screen.queryByText('nicht verfügbar')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('trading-price-history-status')).toHaveTextContent('Lädt …'));
    expect(document.activeElement).toBe(btn);
    expect(btn).toHaveAttribute('aria-disabled', 'true');
  });

  it('KT-13: Aktualisieren nach Gesamt-429 nimmt den Rate-Limit-Hinweis sofort weg', async () => {
    let limited = true;
    hoisted.handlers.PUBLIC = () => (limited ? Promise.reject(err(429)) : new Promise(() => {}));
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('trading-price-history-rate-limited');
    limited = false;
    fireEvent.click(screen.getByTestId('trading-price-history-reload'));
    await waitFor(() => expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('trading-price-history-status')).toHaveTextContent('Lädt …'));
  });

  it('KT-14: hoechstens eine Live-Region traegt gleichzeitig Text', async () => {
    hoisted.handlers.PUBLIC = async (_start, resolution) => {
      if (resolution === DAY_MS) throw err(429);
      return recentRecords();
    };
    render(ui('PUBLIC'));
    open();
    await screen.findByTestId('asset-chart');
    fireEvent.click(screen.getByRole('button', { name: '1 Jahr' }));
    await screen.findByTestId('asset-chart-rate-limited');
    const filled = [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')]
      .filter((el) => el.textContent.trim());
    expect(filled).toHaveLength(1);
    expect(filled[0]).toBe(screen.getByTestId('trading-price-history-status'));
  });
});
