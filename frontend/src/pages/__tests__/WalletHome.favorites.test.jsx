// Favoriten auf der Wallet-Seite (Michael 18.12.2026): Stern je Zeile, je Konto und Netz, sichtbar bei eingeklappter
// Assets-Karte; nur lokale Markierung des Nutzers.
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';

const loadAccount = vi.fn();
vi.mock('../../utils/stellar/stellarUtils.js', async () => {
  const chain = { forAccount: () => chain, order: () => chain, limit: () => chain, join: () => chain, call: async () => ({ records: [] }) };
  return (await import('../../test/horizonMock.js')).withNetworkServer({ getHorizonServer: () => ({
    loadAccount,
    payments: () => chain,
    claimableBalances: () => ({ claimant: () => chain }),
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => { throw new Error('offline'); } }) }),
  }) });
});

import WalletHome from '../WalletHome.jsx';
import { XlmPriceContext } from '../../utils/xlmPriceContext.js';
import { FAVORITES_KEY } from '../../utils/wallet/favoriteAssets.js';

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

function renderHome(props = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <XlmPriceContext.Provider value={{ value: 0.5, symbol: 'CHF ', locale: 'de-CH' }}>
        <WalletHome publicKey={PK} onAction={() => {}} onOpenRoute={() => {}} {...props} />
      </XlmPriceContext.Provider>
    </I18nextProvider>
  );
}
const assetsToggle = () => screen.getByRole('button', { name: /Assets/ });
const star = (name) => screen.getByRole('button', { name: new RegExp(`^${name} \\(.*als Favorit markieren$`) });
const favorites = () => screen.queryByTestId('wallet-home-favorites');

describe('WalletHome: Favoriten', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    loadAccount.mockReset();
    loadAccount.mockImplementation(async () => account());
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });

  it('Stern markiert, eingeklappt bleibt nur der Favorit sichtbar, mit Hinweis auf die uebrigen', async () => {
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(favorites()).toBeNull();
    fireEvent.click(assetsToggle());
    const usdcStar = star('USDC');
    expect(usdcStar).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(usdcStar);
    expect(screen.getByRole('button', { name: /^USDC .*nicht mehr als Favorit markieren$/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(assetsToggle());
    const list = favorites();
    expect(list).not.toBeNull();
    expect(within(list).getByText('USDC')).toBeInTheDocument();
    expect(within(list).queryByText('AQUA')).toBeNull();
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent(i18n.t('wallet:home.favorite.collapsedRest', { count: 1 }));
    expect(screen.getByText(/SKM bewertet keine Token/)).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(FAVORITES_KEY))).toEqual({ [`PUBLIC:${PK}`]: [`USDC:${OTHER}`] });
  });

  it('bleibt nach neuem Laden erhalten und laesst sich eingeklappt wieder entfernen', async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify({ [`PUBLIC:${PK}`]: [`AQUA:${OTHER}`] }));
    renderHome();
    const list = await screen.findByTestId('wallet-home-favorites');
    expect(within(list).getByText('AQUA')).toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: /^AQUA .*nicht mehr als Favorit markieren$/ }));
    expect(favorites()).toBeNull();
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent('XLM und 2 Token');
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
    expect(favorites()).toBeNull();
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent('XLM und 2 Token');
  });

  it('unlesbarer Speicher: keine Favoriten, Seite funktioniert', async () => {
    window.localStorage.setItem(FAVORITES_KEY, '{kaputt');
    renderHome();
    await screen.findByTestId('wallet-home-xlm');
    expect(favorites()).toBeNull();
  });
});
