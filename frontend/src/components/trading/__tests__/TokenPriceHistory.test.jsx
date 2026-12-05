// Kursverlauf in der Token-Ansicht (03.12.): eingeklappt, laedt erst beim Aufklappen, Link zur Detailseite.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import TokenPriceHistory from '../TokenPriceHistory.jsx';
import DialogShell from '../../ui/DialogShell.jsx';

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
const renderInDialog = (closeDisabled) => render(
  <I18nextProvider i18n={i18n}>
    <DialogShell title="USDC" onClose={() => {}} closeDisabled={closeDisabled}>
      <TokenPriceHistory code="USDC" issuer={ISSUER} network="PUBLIC" />
    </DialogShell>
  </I18nextProvider>,
);

beforeEach(() => { hoisted.useMarket.mockReset().mockImplementation(() => market()); hoisted.navigate.mockReset(); });

describe('TokenPriceHistory', () => {
  it('ist eingeklappt und laedt nichts, bis er aufgeklappt wird', () => {
    renderIt();
    const toggle = screen.getByRole('button', { name: /Kursverlauf/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(hoisted.useMarket).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    // Nur die Reihe, ohne Orderbuch und Pfadsuche (Review KT-3)
    // Gegenwert XLM (counter null), seit der Pool-Verlauf denselben Baustein nutzt (LP-Graph 05.12.)
    expect(hoisted.useMarket).toHaveBeenCalledWith({ code: 'USDC', issuer: ISSUER, network: 'PUBLIC', enabled: true, seriesOnly: true, counter: null });
    // Kopf neutral, unter der Kopfzeile nur das Paar, keine zweite Ueberschrift Kursverlauf (Review KT-5, KT-6)
    expect(toggle.textContent).toMatch(/gegen XLM/);
    expect(toggle.textContent).not.toMatch(/in XLM/);
    expect(screen.queryByRole('heading', { name: /Kursverlauf/ })).toBeNull();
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
    // Ladehinweis wird angesagt (Review KT-5)
    expect(screen.getByRole('status')).toHaveTextContent('Lädt …');
    unmount();
    const reload = vi.fn();
    hoisted.useMarket.mockImplementation(() => market({ data: null, error: true, reload }));
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    expect(screen.getByTestId('trading-price-history-error').textContent).toMatch(/nicht geladen/);
    expect(screen.getByTestId('trading-price-history-status')).toHaveTextContent('Kursverlauf konnte nicht geladen werden.');
    expect(screen.queryByRole('alert')).toBeNull();
    // Kein Graph, aber Link und Neuladen (Review KT-4, KT-7)
    expect(screen.queryByTestId('asset-chart-title')).toBeNull();
    expect(screen.getByTestId('trading-price-history-details')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('trading-price-history-reload'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('KT-4/KT-14: 429 bei den Tageswerten: Hinweis an der Stelle des Verlaufs, Neuladen', () => {
    // Zustand wie vom echten Hook bei 429 auf den Tageswerten (Review KT-10; echter Ablauf in TokenPriceHistoryLive)
    const reload = vi.fn();
    hoisted.useMarket.mockImplementation(() => market({ range: '365d', daily: true, series: null, seriesError: true, seriesRateLimited: true, reload }));
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    expect(screen.getByTestId('asset-chart-rate-limited')).toHaveTextContent(/Horizon begrenzt/);
    expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull();
    expect(screen.getByText('nicht verfügbar')).toBeInTheDocument();
    // Nur die Region der Token-Ansicht, keine zweite aus PriceHistory
    expect(screen.queryByTestId('asset-chart-status')).toBeNull();
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(screen.getByTestId('trading-price-history-status')).toHaveTextContent('Verlauf für diesen Zeitraum');
    fireEvent.click(screen.getByTestId('trading-price-history-reload'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('KT-4 Gegenprobe: ohne Fehler kein Neuladen und kein Rate-Limit-Hinweis', () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    expect(screen.queryByTestId('trading-price-history-reload')).toBeNull();
    expect(screen.queryByTestId('trading-price-history-rate-limited')).toBeNull();
  });

  it('Link fuehrt zur Asset-Detailseite, als echter Link (KT-5)', () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    const link = screen.getByTestId('trading-price-history-details');
    expect(link.tagName).toBe('A');
    expect(link.getAttribute('href')).toMatch(new RegExp(`/assets/USDC-${ISSUER}$`));
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(hoisted.navigate).toHaveBeenCalledWith(`assets/USDC-${ISSUER}`);
  });

  it('KT-5: Klick mit Strg (neuer Tab) bleibt beim Browser', () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    // Nach der Pruefung die Standardaktion verhindern: jsdom kann nicht navigieren (Review KT-11)
    let preventedByLink = null;
    const stop = (e) => { preventedByLink = e.defaultPrevented; e.preventDefault(); };
    document.addEventListener('click', stop);
    try {
      screen.getByTestId('trading-price-history-details').dispatchEvent(ev);
    } finally {
      document.removeEventListener('click', stop);
    }
    expect(preventedByLink).toBe(false);
    expect(hoisted.navigate).not.toHaveBeenCalled();
  });

  it('KT-1: im Dialog waehrend eines Vorgangs kein Verlassen, Hinweis, Link ohne href', () => {
    renderInDialog(true);
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    const link = screen.getByTestId('trading-price-history-details');
    expect(link).not.toHaveAttribute('href');
    expect(link).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(link);
    expect(hoisted.navigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('dialog-busy-hint')).toBeInTheDocument();
    // Auch per Tastatur
    fireEvent.keyDown(link, { key: 'Enter' });
    expect(hoisted.navigate).not.toHaveBeenCalled();
  });

  it('KT-1 Gegenprobe: im Dialog ohne Vorgang fuehrt der Link zur Detailseite', () => {
    renderInDialog(false);
    fireEvent.click(screen.getByRole('button', { name: /Kursverlauf/ }));
    const link = screen.getByTestId('trading-price-history-details');
    expect(link).toHaveAttribute('href');
    fireEvent.click(link);
    expect(hoisted.navigate).toHaveBeenCalledWith(`assets/USDC-${ISSUER}`);
    expect(screen.queryByTestId('dialog-busy-hint')).toBeNull();
  });

  it('ungueltiges Asset: nichts', () => {
    renderIt({ issuer: 'GBAD' });
    expect(screen.queryByTestId('trading-price-history')).toBeNull();
  });

  it('KT-7: XLM (ohne Issuer): kein Kursverlauf', () => {
    renderIt({ code: 'XLM', issuer: '' });
    expect(screen.queryByTestId('trading-price-history')).toBeNull();
    expect(hoisted.useMarket).not.toHaveBeenCalled();
  });
});
