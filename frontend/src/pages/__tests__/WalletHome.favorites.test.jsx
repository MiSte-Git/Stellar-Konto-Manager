// Favoriten auf der Wallet-Seite (Michael 18.12.2026): Stern je Zeile, je Konto und Netz, sichtbar bei eingeklappter
// Assets-Karte; nur lokale Markierung des Nutzers.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';

const loadAccount = vi.fn();
const swapCall = vi.fn();
vi.mock('../../utils/stellar/stellarUtils.js', async () => {
  const chain = { forAccount: () => chain, order: () => chain, limit: () => chain, join: () => chain, call: async () => ({ records: [] }) };
  return (await import('../../test/horizonMock.js')).withNetworkServer({ getHorizonServer: () => ({
    loadAccount,
    payments: () => chain,
    claimableBalances: () => ({ claimant: () => chain }),
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => { throw new Error('offline'); } }) }),
    strictSendPaths: (asset, amount) => ({ call: () => swapCall(asset.getCode(), amount) }),
  }) });
});

import WalletHome from '../WalletHome.jsx';
import { XlmPriceContext } from '../../utils/xlmPriceContext.js';
import { FAVORITES_KEY } from '../../utils/wallet/favoriteAssets.js';
import { clearSwapValueCache } from '../../utils/stellar/tokenSwapValue.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const OTHER = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
const account = () => ({
  subentry_count: 2,
  balances: [
    { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: OTHER, balance: '3' },
    { asset_type: 'credit_alphanum4', asset_code: 'AQUA', asset_issuer: OTHER, balance: '7' },
    { asset_type: 'native', balance: '200', selling_liabilities: '0' },
  ],
});

function renderHome(props = {}, price = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <XlmPriceContext.Provider value={{ value: 0.5, symbol: 'CHF ', locale: 'de-CH', ...price }}>
        <WalletHome publicKey={PK} onAction={() => {}} onOpenRoute={() => {}} {...props} />
      </XlmPriceContext.Provider>
    </I18nextProvider>
  );
}
const assetsToggle = () => screen.getByRole('button', { name: /Assets/ });
const star = (name) => screen.getByRole('button', { name: new RegExp(`^${name} \\(.*als Favorit markieren$`) });
const collapsedList = () => screen.getByTestId('wallet-home-favorites');
// Token-Zeilen der eingeklappten Liste (XLM steht immer darin, Michael 18.12.2026).
const favoriteRows = () => within(collapsedList()).queryAllByTestId('wallet-home-asset-row');

describe('WalletHome: Favoriten', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    loadAccount.mockReset();
    loadAccount.mockImplementation(async () => account());
    swapCall.mockReset();
    swapCall.mockImplementation(async () => ({ records: [] }));
    clearSwapValueCache();
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });

  it('Stern markiert, eingeklappt bleibt nur der Favorit sichtbar, mit Hinweis auf die uebrigen', async () => {
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(favoriteRows()).toHaveLength(0);
    expect(within(collapsedList()).getByTestId('wallet-home-xlm-row')).toBeInTheDocument();
    fireEvent.click(assetsToggle());
    const usdcStar = star('USDC');
    expect(usdcStar).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(usdcStar);
    expect(screen.getByRole('button', { name: /^USDC .*nicht mehr als Favorit markieren$/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(assetsToggle());
    const list = collapsedList();
    expect(favoriteRows()).toHaveLength(1);
    expect(within(list).getByTestId('wallet-home-xlm-row')).toBeInTheDocument();
    expect(within(list).getByText('USDC')).toBeInTheDocument();
    expect(within(list).queryByText('AQUA')).toBeNull();
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent(i18n.t('wallet:home.favorite.collapsedRest', { count: 1 }));
    expect(screen.getByText(/SKM bewertet keine Token/)).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(FAVORITES_KEY))).toEqual({ [`PUBLIC:${PK}`]: [`USDC:${OTHER}`] });
  });

  it('bleibt nach neuem Laden erhalten und laesst sich eingeklappt wieder entfernen', async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`PUBLIC:${PK}`]: [`AQUA:${OTHER}`] }));
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    const list = collapsedList();
    expect(within(list).getByText('AQUA')).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: /^AQUA .*nicht mehr als Favorit markieren$/ }));
    expect(favoriteRows()).toHaveLength(0);
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent('2 weitere Token');
    expect(JSON.parse(window.localStorage.getItem(FAVORITES_KEY))).toEqual({});
  });

  it.each([
    ['anderes Konto', { [`PUBLIC:${OTHER}`]: [`USDC:${OTHER}`] }],
    ['anderes Netz', { [`TESTNET:${PK}`]: [`USDC:${OTHER}`] }],
    ['Asset nicht mehr gehalten', { [`PUBLIC:${PK}`]: [`EURC:${OTHER}`] }],
    ['ungueltiger Eintrag', { [`PUBLIC:${PK}`]: ['USDC', 42, `<b>:${OTHER}`] }],
  ])('kein Favorit sichtbar: %s', async (_n, stored) => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(stored));
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(favoriteRows()).toHaveLength(0);
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent('2 weitere Token');
  });

  it('unlesbarer Speicher: keine Favoriten, Seite funktioniert', async () => {
    window.localStorage.setItem(FAVORITES_KEY, '{kaputt');
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(favoriteRows()).toHaveLength(0);
  });

  // Tauschwert (Entscheidung Michael 18.12.2026): Pfadsuche des ganzen Bestands gegen XLM, bester Betrag, Fiat ueber
  // den XLM-Kurs der Kopfzeile; nur fuer sichtbare Token-Zeilen.
  it('Tauschwert je sichtbarer Token-Zeile mit Fiat, kein Markt und Fehler neutral', async () => {
    swapCall.mockImplementation(async (code) => {
      if (code === 'USDC') return { records: [{ destination_amount: '20.0000000' }, { destination_amount: '27.9000000' }, { destination_amount: 'x' }] };
      if (code === 'AQUA') return { records: [] };
      throw new Error('offline');
    });
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(swapCall).not.toHaveBeenCalled();
    fireEvent.click(assetsToggle());
    const rows = await screen.findAllByTestId('wallet-home-swap-value');
    await waitFor(() => expect(rows[0]).not.toHaveTextContent(i18n.t('wallet:home.swapValue.loading')));
    const byCode = (code) => within(screen.getAllByTestId('wallet-home-asset-row').find((r) => within(r).queryByText(code))).getByTestId('wallet-home-swap-value');
    await waitFor(() => expect(byCode('USDC')).toHaveTextContent(i18n.t('wallet:home.swapValue.ok', { xlm: '27,9' })));
    expect(byCode('USDC')).toHaveTextContent('CHF 13,95');
    await waitFor(() => expect(byCode('AQUA')).toHaveTextContent(i18n.t('wallet:home.swapValue.noMarket')));
    expect(swapCall.mock.calls).toEqual(expect.arrayContaining([['USDC', '3'], ['AQUA', '7']]));
    expect(screen.getByText(/Tauschwert: was ein Tausch/)).toBeInTheDocument();
  });

  it('Tauschwert eingeklappt nur fuer Favoriten, Fehler nicht gecacht', async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`PUBLIC:${PK}`]: [`AQUA:${OTHER}`] }));
    swapCall.mockImplementation(async () => { throw new Error('offline'); });
    renderHome();
    await waitFor(() => expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).toHaveTextContent(i18n.t('wallet:home.swapValue.unavailable')));
    expect(swapCall.mock.calls).toEqual([['AQUA', '7']]);
  });

  it('Klick auf eine Zeile oeffnet die Details, Klick auf den Stern nicht', async () => {
    const onOpenRoute = vi.fn();
    renderHome({ onOpenRoute });
    await screen.findByTestId('wallet-home-xlm');
    fireEvent.click(within(screen.getByTestId('wallet-home-xlm-row')).getByText('Stellar Lumens'));
    fireEvent.click(assetsToggle());
    const usdcRow = screen.getAllByTestId('wallet-home-asset-row').find((r) => within(r).queryByText('USDC'));
    fireEvent.click(within(usdcRow).getByText('USDC'));
    fireEvent.click(star('USDC'));
    expect(onOpenRoute).toHaveBeenCalledTimes(2);
    expect(onOpenRoute.mock.calls[0][0]).toMatch(/XLM/);
    expect(onOpenRoute.mock.calls[1][0]).toContain('USDC');
  });

  it('Kurs aelter als 2 Minuten: Gegenwert von XLM und Tauschwert mit Uhrzeit des Kurses (18.12.2026)', async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`PUBLIC:${PK}`]: [`USDC:${OTHER}`] }));
    swapCall.mockImplementation(async () => ({ records: [{ destination_amount: '27.9' }] }));
    renderHome({}, { stale: true, staleNote: 'Kurs von 14:00' });
    await waitFor(() => expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).toHaveTextContent('CHF 13,95 (Kurs von 14:00)'));
    expect(within(screen.getByTestId('wallet-home-xlm-row')).getByText(/CHF 100,00 \(Kurs von 14:00\)/)).toBeInTheDocument();
  });

  it('Gegenprobe: aktueller Kurs ohne Uhrzeit', async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`PUBLIC:${PK}`]: [`USDC:${OTHER}`] }));
    swapCall.mockImplementation(async () => ({ records: [{ destination_amount: '27.9' }] }));
    renderHome();
    await waitFor(() => expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).toHaveTextContent('CHF 13,95'));
    expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).not.toHaveTextContent('Kurs von');
  });

  it('Testnet: Tauschwert ohne Gegenwert, auch XLM ohne Gegenwert', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`TESTNET:${PK}`]: [`USDC:${OTHER}`] }));
    swapCall.mockImplementation(async () => ({ records: [{ destination_amount: '27.9' }] }));
    renderHome();
    await waitFor(() => expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).toHaveTextContent(i18n.t('wallet:home.swapValue.ok', { xlm: '27,9' })));
    expect(within(collapsedList()).getByTestId('wallet-home-swap-value')).not.toHaveTextContent('CHF');
    expect(within(screen.getByTestId('wallet-home-xlm-row')).queryByText(/CHF/)).toBeNull();
  });
});

