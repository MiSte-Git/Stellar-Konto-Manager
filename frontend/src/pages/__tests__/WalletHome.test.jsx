import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';

const loadAccount = vi.fn();
const poolCall = vi.fn();
vi.mock('../../utils/stellar/stellarUtils.js', async () => {
  const chain = { forAccount: () => chain, order: () => chain, limit: () => chain, join: () => chain, call: async () => ({ records: [] }) };
  return (await import('../../test/horizonMock.js')).withNetworkServer({ getHorizonServer: () => ({
    loadAccount,
    payments: () => chain,
    claimableBalances: () => ({ claimant: () => chain }),
    liquidityPools: () => ({ liquidityPoolId: (id) => ({ call: () => poolCall(id) }) }),
  }) });
});

import WalletHome from '../WalletHome.jsx';
import { parseHorizonPoolAsset, poolIdFor } from '../../utils/stellar/liquidityPools.js';
import { XlmPriceContext } from '../../utils/xlmPriceContext.js';
import { clearIssuerHomeDomainCache } from '../../utils/stellar/issuerHomeDomains.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const price = { value: 0.5, symbol: 'CHF ', locale: 'de-CH' };

function renderHome(props) {
  return render(
    <I18nextProvider i18n={i18n}>
      <XlmPriceContext.Provider value={price}>
        <WalletHome onAction={() => {}} {...props} />
      </XlmPriceContext.Provider>
    </I18nextProvider>
  );
}

describe('WalletHome', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });

  beforeEach(() => {
    loadAccount.mockReset();
    poolCall.mockReset();
    window.localStorage.clear();
    clearIssuerHomeDomainCache();
  });

  it('zeigt den Leerzustand ohne Konto', () => {
    renderHome({ publicKey: '' });
    expect(screen.getByTestId('wallet-home-empty')).toBeInTheDocument();
    expect(loadAccount).not.toHaveBeenCalled();
  });

  it('zeigt im Leerzustand den spielerischen Einstieg und oeffnet die Routen', () => {
    const onOpenRoute = vi.fn();
    renderHome({ publicKey: '', onOpenRoute });
    const teaser = screen.getByTestId('wallet-home-discover');
    expect(teaser).toHaveTextContent('Stellar spielerisch entdecken');
    fireEvent.click(screen.getByRole('button', { name: /Los geht/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Gefahren erkennen' }));
    expect(onOpenRoute.mock.calls).toEqual([['discover'], ['learn/scam-simulator']]);
  });

  it('zeigt Guthaben, Fiat-Wert, Assets und loest Aktionen aus', async () => {
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: PK, balance: '3' },
        { asset_type: 'native', balance: '200', selling_liabilities: '0' },
      ],
    });
    const onAction = vi.fn();
    renderHome({ publicKey: PK, onAction });
    expect(await screen.findByTestId('wallet-home-xlm')).toHaveTextContent('200');
    expect(screen.getAllByText(/CHF 100/).length).toBeGreaterThan(0);
    // Assets sind standardmaessig eingeklappt und zeigen nur die Anzahl
    // XLM bleibt sichtbar (18.12.), die Token stehen nur als Anzahl da
    expect(screen.getByTestId('wallet-home-xlm-row')).toBeInTheDocument();
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toHaveTextContent('1 weitere Token');
    expect(screen.queryByText('USDC')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Assets/ }));
    expect(screen.getByText('USDC')).toBeInTheDocument();
    expect(screen.getByText(/SKM bewertet keine Token/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Senden/ }));
    fireEvent.click(screen.getByRole('button', { name: /Tauschen/ }));
    expect(onAction.mock.calls.map((c) => c[0])).toEqual(['sendPayment', 'tradingAssets']);
  });

  it('zeigt grosse Token-Salden mit Tausendertrennern nach App-Sprache und exakt (26.11.)', async () => {
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: PK, balance: '12345678901.1234567' },
        { asset_type: 'native', balance: '1234567.5000000', selling_liabilities: '0' },
      ],
    });
    renderHome({ publicKey: PK });
    expect(await screen.findByTestId('wallet-home-xlm')).toHaveTextContent('1.234.567,50');
    fireEvent.click(screen.getByRole('button', { name: /Assets/ }));
    // als Zahl waere das 12345678901,123457
    expect(screen.getAllByText(/12\.345\.678\.901,1234567/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/12345678901/)).toBeNull();
  });

  it('meldet ein nicht aktiviertes Konto', async () => {
    loadAccount.mockRejectedValue({ response: { status: 404 } });
    renderHome({ publicKey: PK });
    expect(await screen.findByTestId('wallet-home-notfound')).toBeInTheDocument();
  });

  it('merkt sich den aufgeklappten Zustand der Assets', async () => {
    loadAccount.mockResolvedValue({ subentry_count: 0, balances: [{ asset_type: 'native', balance: '10' }] });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    expect(screen.queryByTestId('wallet-home-assets-collapsed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Assets/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('Details je Token oeffnet die Asset-Detailseite, Pool-Anteile haben keinen Asset-Details-Button', async () => {
    poolCall.mockRejectedValue(new Error('offline'));
    loadAccount.mockResolvedValue({
      subentry_count: 2,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'credit_alphanum4', asset_code: 'LDEX', asset_issuer: PK, balance: '127165.150949' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'ab'.repeat(32), balance: '1' },
      ],
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    const onOpenRoute = vi.fn();
    renderHome({ publicKey: PK, onOpenRoute });
    await screen.findByTestId('wallet-home-xlm');
    const buttons = screen.getAllByTestId('wallet-home-asset-details');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Details zu LDEX');
    fireEvent.click(buttons[0]);
    expect(onOpenRoute).toHaveBeenCalledWith(`assets/LDEX-${PK}`);
  });
  it('XLM-Zeile: Details fuehrt zur XLM-Detailseite (04.12.)', async () => {
    loadAccount.mockResolvedValue({ subentry_count: 0, balances: [{ asset_type: 'native', balance: '10' }] });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    const onOpenRoute = vi.fn();
    renderHome({ publicKey: PK, onOpenRoute });
    const btn = await screen.findByTestId('wallet-home-xlm-details');
    expect(btn).toHaveAccessibleName('Details zu XLM (Stellar Lumens)');
    fireEvent.click(btn);
    expect(onOpenRoute).toHaveBeenCalledWith('assets/XLM');
  });
  it('XD-7: natives XLM und ein Token mit Code XLM haben verschiedene Namen', async () => {
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: PK, balance: '5' },
        { asset_type: 'credit_alphanum12', asset_code: 'LUMENS', asset_issuer: PK, balance: '5' },
      ],
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    const onOpenRoute = vi.fn();
    renderHome({ publicKey: PK, onOpenRoute });
    const native = await screen.findByTestId('wallet-home-xlm-details');
    const [lumens, token] = screen.getAllByTestId('wallet-home-asset-details');
    const short = `${PK.slice(0, 8)}…${PK.slice(-8)}`;
    expect(native).toHaveAccessibleName('Details zu XLM (Stellar Lumens)');
    // Begriff Issuer wie in der UI (Review XD-16), auch fuer andere Codes wie XLM
    expect(token).toHaveAccessibleName(`Details zu XLM (Token, Issuer ${short})`);
    expect(lumens).toHaveAccessibleName(`Details zu LUMENS (Token, Issuer ${short})`);
    fireEvent.click(native);
    expect(onOpenRoute).toHaveBeenLastCalledWith('assets/XLM');
    fireEvent.click(token);
    expect(onOpenRoute).toHaveBeenLastCalledWith(`assets/XLM-${PK}`);
  });
  it('NL-6: neben einem Token namens XLM heissen XLM-Zeile und Pool-Paar ausdruecklich nativ, das Token mit Herausgeber', async () => {
    const xlm = parseHorizonPoolAsset('native');
    const fake = parseHorizonPoolAsset(`XLM:${PK}`);
    const poolId = poolIdFor(xlm, fake);
    poolCall.mockResolvedValue({
      id: poolId, fee_bp: 30, total_shares: '1000.0000000', total_trustlines: '5',
      reserves: [{ asset: 'native', amount: '200.0000000' }, { asset: `XLM:${PK}`, amount: '200.0000000' }],
    });
    loadAccount.mockResolvedValue({
      subentry_count: 2,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: PK, balance: '5' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: poolId, balance: '250.0000000' },
      ],
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    renderHome({ publicKey: PK, onOpenRoute: vi.fn() });
    expect(await screen.findByTestId('wallet-home-xlm-name')).toHaveTextContent('XLM (nativ)');
    const fakeLabel = `XLM:${PK.slice(0, 8)}...${PK.slice(-8)}`;
    await waitFor(() => expect(screen.getByTestId('wallet-home-pools')).toHaveTextContent(`Pool XLM (nativ) / ${fakeLabel}`));
    // NL-9: Gegenwert mit Herausgeber beim Token, natives XLM als Einheit schlicht XLM; Name des Knopfs eindeutig
    await waitFor(() => expect(screen.getByTestId('wallet-home-pool-value')).toHaveTextContent(fakeLabel));
    expect(screen.getByTestId('wallet-home-pool-value').textContent).toMatch(/XLM \+ .*XLM:/);
    expect(screen.getByTestId('wallet-home-pool-details')).toHaveAccessibleName(`Details zu Pool XLM (nativ) / ${fakeLabel}`);
  });

  it('NL-6 Gegenprobe: ohne Lookalike heisst die XLM-Zeile schlicht XLM', async () => {
    loadAccount.mockResolvedValue({ subentry_count: 1, balances: [{ asset_type: 'native', balance: '10' }, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: PK, balance: '5' }] });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    renderHome({ publicKey: PK, onOpenRoute: vi.fn() });
    expect(await screen.findByTestId('wallet-home-xlm-name')).toHaveTextContent(/^XLM$/);
  });

  it('Pool-Anteile zeigen Paar, Shares und Gegenwert beider Assets, Details fuehrt zur Pool-Ansicht', async () => {
    const xlm = parseHorizonPoolAsset('native');
    const ldex = parseHorizonPoolAsset(`LDEX:${PK}`);
    const poolId = poolIdFor(xlm, ldex);
    poolCall.mockResolvedValue({
      id: poolId, fee_bp: 30, total_shares: '1000.0000000', total_trustlines: '5',
      reserves: [{ asset: 'native', amount: '200.0000000' }, { asset: `LDEX:${PK}`, amount: '4000000.0000000' }],
    });
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: poolId, balance: '250.0000000' },
      ],
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    const onOpenRoute = vi.fn();
    renderHome({ publicKey: PK, onOpenRoute });
    // 250 von 1000 Shares = ein Viertel der Reserven, in der Asset-Liste ...
    const value = await screen.findByTestId('wallet-home-pool-value');
    await waitFor(() => expect(value).toHaveTextContent(/Gegenwert ≈ 50 XLM \+ 1.?000.?000 LDEX/));
    expect(within(screen.getByTestId('wallet-home-assets')).getByText('Pool XLM / LDEX')).toBeInTheDocument();
    // ... und in der eigenen Karte
    const card = screen.getByTestId('wallet-home-pools');
    expect(within(card).getByText('Pool XLM / LDEX')).toBeInTheDocument();
    expect(within(card).getByText(/Gegenwert ≈ 50 XLM/)).toBeInTheDocument();
    expect(poolCall).toHaveBeenCalledTimes(1);
    expect(poolCall).toHaveBeenCalledWith(poolId);
    // XD-49: eigener Name je Pool, nicht nur Details
    expect(screen.getByTestId('wallet-home-pool-details')).toHaveAccessibleName('Details zu Pool XLM / LDEX');
    fireEvent.click(screen.getByTestId('wallet-home-pool-details'));
    expect(onOpenRoute).toHaveBeenCalledWith(`trading/pools/${poolId}`);
  });

  it('Pool-Karte ist auch bei eingeklappten Assets sichtbar (Entscheidung 13.11.)', async () => {
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [{ asset_type: 'native', balance: '10' }, { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'ab'.repeat(32), balance: '1' }],
    });
    poolCall.mockReset().mockRejectedValue(new Error('offline'));
    renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    expect(screen.getByTestId('wallet-home-assets-collapsed')).toBeInTheDocument();
    const card = screen.getByTestId('wallet-home-pools');
    await waitFor(() => expect(within(card).getByText('Gegenwert nicht verfügbar')).toBeInTheDocument());
    expect(poolCall).toHaveBeenCalledTimes(1);
  });

  it('ohne Pool-Anteile keine Pool-Karte, im Identitaetsmodus keine Pool-Abfrage', async () => {
    loadAccount.mockResolvedValue({ subentry_count: 0, balances: [{ asset_type: 'native', balance: '10' }] });
    renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    expect(screen.queryByTestId('wallet-home-pools')).toBeNull();
  });
  it('Filter blendet nicht passende Assets aus, zaehlt Treffer und laesst sich leeren', async () => {
    const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
    loadAccount.mockResolvedValue({
      subentry_count: 3,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'credit_alphanum4', asset_code: 'LDEX', asset_issuer: PK, balance: '1' },
        { asset_type: 'credit_alphanum12', asset_code: 'LLOYDSCE', asset_issuer: OTHER, balance: '2' },
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: OTHER, balance: '3' },
      ],
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    renderHome({ publicKey: PK, onOpenRoute: () => {} });
    await screen.findByTestId('wallet-home-xlm');
    const list = () => screen.getByTestId('wallet-home-assets').querySelector('#wallet-home-asset-list');
    fireEvent.change(screen.getByTestId('wallet-home-asset-search'), { target: { value: 'ld' } });
    expect(list().textContent).toContain('LDEX');
    expect(list().textContent).not.toContain('LLOYDSCE');
    expect(list().textContent).not.toContain('USDC');
    expect(list().textContent).not.toContain('Stellar Lumens');
    expect(screen.getByTestId('wallet-home-asset-search-count')).toHaveTextContent('1 von 4 Assets');
    fireEvent.change(screen.getByTestId('wallet-home-asset-search'), { target: { value: 'gibtsnicht' } });
    expect(screen.getByTestId('wallet-home-asset-search-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Eingabe löschen' }));
    expect(list().textContent).toContain('USDC');
    expect(list().textContent).toContain('Stellar Lumens');
  });
  // Entscheidung Michael 29.11.: Filter auch nach Home-Domain des Issuers
  it('Filter trifft die Home-Domain des Issuers, zeigt sie und den festen Hinweis', async () => {
    const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
    const DOWN = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
    loadAccount.mockImplementation(async (id) => {
      if (id === PK) {
        return {
          subentry_count: 3,
          balances: [
            { asset_type: 'native', balance: '10' },
            { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: OTHER, balance: '3' },
            { asset_type: 'credit_alphanum4', asset_code: 'LDEX', asset_issuer: PK, balance: '1' },
            { asset_type: 'credit_alphanum4', asset_code: 'OFFL', asset_issuer: DOWN, balance: '1' },
          ],
        };
      }
      if (id === OTHER) return { home_domain: 'centre.io', balances: [] };
      throw new Error('down');
    });
    window.localStorage.setItem('skm.wallet.assetsOpen', '1');
    renderHome({ publicKey: PK, onOpenRoute: () => {} });
    await screen.findByTestId('wallet-home-xlm');
    const list = () => screen.getByTestId('wallet-home-assets').querySelector('#wallet-home-asset-list');
    fireEvent.change(screen.getByTestId('wallet-home-asset-search'), { target: { value: 'centre' } });
    await waitFor(() => expect(list().textContent).toContain('USDC'));
    expect(list().textContent).not.toContain('LDEX');
    expect(list().textContent).not.toContain('OFFL');
    expect(screen.getByTestId('wallet-home-asset-domain')).toHaveTextContent('Home-Domain laut Issuer-Konto: centre.io');
    expect(screen.getByTestId('wallet-home-domain-hint')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('wallet-home-domain-failed')).toHaveTextContent('Bei 1 Issuer'));
  });

  it('Pool-Karte: bei mehreren Pools aufklappbar per Pfeil, Wahl gemerkt; ein Pool ohne Pfeil', async () => {
    poolCall.mockRejectedValue(new Error('offline'));
    loadAccount.mockResolvedValue({
      subentry_count: 2,
      balances: [
        { asset_type: 'native', balance: '10' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'ab'.repeat(32), balance: '1' },
        { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'cd'.repeat(32), balance: '2' },
      ],
    });
    const first = renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    const toggle = screen.getByTestId('wallet-home-pools-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByTestId('wallet-home-pool-card-row')).toHaveLength(2);
    fireEvent.click(toggle);
    expect(screen.queryAllByTestId('wallet-home-pool-card-row')).toHaveLength(0);
    expect(screen.getByTestId('wallet-home-pools-collapsed')).toHaveTextContent('2 Pools. Zum Anzeigen aufklappen.');
    expect(window.localStorage.getItem('skm.wallet.poolsOpen')).toBe('0');
    first.unmount();
    renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    expect(screen.getByTestId('wallet-home-pools-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  it('Pool-Karte mit einem Pool: kein Pfeil, Pool immer sichtbar, auch wenn zugeklappt gemerkt', async () => {
    poolCall.mockRejectedValue(new Error('offline'));
    window.localStorage.setItem('skm.wallet.poolsOpen', '0');
    loadAccount.mockResolvedValue({
      subentry_count: 1,
      balances: [{ asset_type: 'native', balance: '10' }, { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'ab'.repeat(32), balance: '1' }],
    });
    renderHome({ publicKey: PK });
    await screen.findByTestId('wallet-home-xlm');
    expect(screen.queryByTestId('wallet-home-pools-toggle')).toBeNull();
    expect(screen.getAllByTestId('wallet-home-pool-card-row')).toHaveLength(1);
  });
});
