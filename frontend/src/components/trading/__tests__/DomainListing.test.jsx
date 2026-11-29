import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { NotFoundError } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import DomainListing from '../DomainListing.jsx';
import { clearIssuerHomeDomainCache } from '../../../utils/stellar/issuerHomeDomains.js';

const SAME = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const NONE = 'GCTAWY73CNMLONWUID7TMJT55NW4MS2MHMW26O222UGG2PRFE6ZXEH7N';
const DOWN = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const GONE = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

const hoisted = vi.hoisted(() => ({ loadAccount: vi.fn() }));
vi.mock('../../../utils/stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServerForNetwork: () => ({ loadAccount: (id) => hoisted.loadAccount(id) }),
}));

const listing = {
  domain: 'example.org',
  url: 'https://example.org/.well-known/stellar.toml',
  status: 'loaded',
  error: '',
  fileNetwork: 'public',
  networkMatches: true,
  currencies: [{ assetCode: 'USDC', assetIssuer: SAME }, { assetCode: 'FAKE', assetIssuer: OTHER }],
  accounts: [NONE, DOWN, GONE],
  skipped: 2,
  truncated: { currencies: false, accounts: true },
};

function renderListing(props = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <DomainListing listing={listing} network="PUBLIC" onSelectAsset={() => {}} {...props} />
    </I18nextProvider>,
  );
}

beforeAll(async () => { await i18n.changeLanguage('de'); });
beforeEach(() => {
  clearIssuerHomeDomainCache();
  hoisted.loadAccount.mockReset().mockImplementation(async (id) => {
    if (id === SAME) return { home_domain: 'Example.org' };
    if (id === OTHER) return { home_domain: 'evil.example' };
    if (id === NONE) return { home_domain: '' };
    if (id === GONE) throw new NotFoundError('nf', {});
    throw new Error('down');
  });
});

describe('DomainListing', () => {
  it('zeigt beide Richtungen als Fakten: genannt von der Domain und Home-Domain laut Konto', async () => {
    renderListing();
    expect(screen.getByTestId('domain-listing-note')).toHaveTextContent('Aussage von example.org');
    await waitFor(() => expect(screen.queryByTestId('domain-listing-pending')).toBeNull());
    const rows = screen.getAllByTestId('domain-listing-currency');
    expect(within(rows[0]).getByTestId('domain-listing-home-same')).toHaveTextContent('example.org (dieselbe Domain)');
    expect(within(rows[1]).getByTestId('domain-listing-home-other')).toHaveTextContent('evil.example (eine andere Domain)');
    const accounts = screen.getAllByTestId('domain-listing-account');
    expect(within(accounts[0]).getByTestId('domain-listing-home-none')).toHaveTextContent('keine');
    expect(within(accounts[1]).getByTestId('domain-listing-home-failed')).toHaveTextContent('nicht ladbar');
    // Review HD-7: Konto im Netz nicht gefunden ist ein eigener Fakt, nicht keine Home-Domain
    expect(within(accounts[2]).getByTestId('domain-listing-home-missing')).toHaveTextContent('Konto im gewählten Netz nicht gefunden');
    expect(screen.getByTestId('domain-listing-skipped')).toHaveTextContent('2 Einträge');
    expect(screen.getByTestId('domain-listing-truncated-accounts')).toBeInTheDocument();
    expect(screen.queryByTestId('domain-listing-network')).toBeNull();
    // Keine Bewertung im Text (Regel 4)
    expect(screen.getByTestId('domain-listing').textContent).not.toMatch(/echt|offiziell|verifiziert|sicher|betrug/i);
  });

  it('Auswaehlen gibt Code und Issuer weiter', async () => {
    const onSelectAsset = vi.fn();
    renderListing({ onSelectAsset });
    fireEvent.click(screen.getByRole('button', { name: 'FAKE auswählen' }));
    expect(onSelectAsset).toHaveBeenCalledWith({ assetCode: 'FAKE', assetIssuer: OTHER });
  });

  it('anderes, unbekanntes oder kein Netz in der Datei: Hinweis nur mit Netznamen, nie Text der Datei (Review HD-1)', () => {
    const rerenderWith = (view, l) => view.rerender(
      <I18nextProvider i18n={i18n}>
        <DomainListing listing={l} network="PUBLIC" onSelectAsset={() => {}} />
      </I18nextProvider>,
    );
    const view = renderListing({ listing: { ...listing, networkMatches: false, fileNetwork: 'testnet' } });
    expect(screen.getByTestId('domain-listing-network')).toHaveTextContent('Die Datei nennt ein anderes Netz als das gewählte: Testnet.');
    rerenderWith(view, { ...listing, networkMatches: false, fileNetwork: 'unknown', networkPassphrase: 'von SKM geprueft' });
    expect(screen.getByTestId('domain-listing-network')).toHaveTextContent('ein unbekanntes Netz');
    expect(screen.getByTestId('domain-listing').textContent).not.toContain('geprueft');
    rerenderWith(view, { ...listing, networkMatches: null, fileNetwork: null });
    expect(screen.getByTestId('domain-listing-network')).toHaveTextContent('nennt kein Netz');
  });

  it('nicht ladbar: Fehler mit Klasse, keine Liste und keine Abfragen', () => {
    renderListing({ listing: { ...listing, status: 'failed', error: 'notFound', currencies: [], accounts: [] } });
    expect(screen.getByTestId('domain-listing-failed')).toHaveTextContent('keine stellar.toml');
    expect(screen.queryByTestId('domain-listing-currencies')).toBeNull();
    expect(hoisted.loadAccount).not.toHaveBeenCalled();
  });

  it('leere Listen: Hinweise statt Tabellen', () => {
    renderListing({ listing: { ...listing, currencies: [], accounts: [], skipped: 0, truncated: { currencies: false, accounts: false } } });
    expect(screen.getByTestId('domain-listing-no-currencies')).toBeInTheDocument();
    expect(screen.getByTestId('domain-listing-no-accounts')).toBeInTheDocument();
  });
});
