import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import { resetServerNetworkCalls, serverNetworkCalls } from '../../../test/horizonMock.js';

const call = vi.fn();
const opsCall = vi.fn(async () => ({ records: [] }));
const effectsCall = vi.fn(async () => ({ records: [] }));
vi.mock('../../../utils/stellar/stellarUtils.js', async () => {
  const chain = { forAccount: () => chain, order: () => chain, limit: () => chain, join: () => chain, call: (...a) => call(...a) };
  const ops = { forAccount: () => ops, order: () => ops, limit: () => ops, join: () => ops, call: (...a) => opsCall(...a) };
  const fx = { forOperation: () => fx, limit: () => fx, call: (...a) => effectsCall(...a) };
  return (await import('../../../test/horizonMock.js')).withNetworkServer({ getHorizonServer: () => ({ payments: () => chain, operations: () => ops, effects: () => fx }) });
});

const settings = { explorers: [], defaultExplorerKey: '' };
vi.mock('../../../utils/useSettings.js', () => ({ useSettings: () => settings }));

import RecentActivity from '../RecentActivity.jsx';

const ME = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const FRIEND = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const FAKE = 'GD5KJAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAZVKM';

const H = (c) => c.repeat(64);
const records = [
  { id: '1', type: 'payment', from: FAKE, to: ME, amount: '0.0000001', asset_type: 'native', transaction_hash: H('a'), created_at: '2026-10-14T10:00:00Z', transaction: { memo_type: 'text', memo: '<img src=x onerror=alert(1)> claim reward at gift.example.com' } },
  { id: '2', type: 'payment', from: ME, to: FRIEND, amount: '25', asset_type: 'native', transaction_hash: H('b'), created_at: '2026-10-13T10:00:00Z', transaction: { memo_type: 'none' } },
  { id: '3', type: 'payment', from: FRIEND, to: ME, amount: '10', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: FRIEND, transaction_hash: H('c'), created_at: '2026-10-12T10:00:00Z', transaction: { memo_type: 'text', memo: 'Miete' } },
  // kaputtes Datum und ungueltiger Hash duerfen nicht crashen und keinen Link erzeugen
  { id: '4', type: 'payment', from: FRIEND, to: ME, amount: '3', asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: FRIEND, transaction_hash: '../login', created_at: 'kein-datum', transaction: { memo_type: 'none' } },
];

function renderIt(network = 'PUBLIC') {
  return render(
    <I18nextProvider i18n={i18n}>
      <RecentActivity publicKey={ME} network={network} locale="de-CH" fmt={(n) => String(n)} onShowAll={() => {}} />
    </I18nextProvider>
  );
}

describe('RecentActivity', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });

  beforeEach(() => {
    window.localStorage.clear();
    call.mockReset();
    call.mockResolvedValue({ records });
    settings.explorers = [];
    settings.defaultExplorerKey = '';
  });

  // Review N3-5: der Verlauf fragt das Netz der Seite ab, nicht das gespeicherte Netz.
  it('fragt Horizon im Netz der Seite ab (TESTNET bei gespeichertem PUBLIC)', async () => {
    resetServerNetworkCalls();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    renderIt('TESTNET');
    await waitFor(() => expect(call).toHaveBeenCalled());
    expect(new Set(serverNetworkCalls)).toEqual(new Set(['TESTNET']));
  });

  it('blendet Kleinstzahlungen standardmaessig aus und kann sie einblenden', async () => {
    renderIt();
    expect(await screen.findByText(/Miete/)).toBeInTheDocument();
    expect(screen.getAllByTestId('activity-item')).toHaveLength(3);
    expect(screen.getByText(/1 Kleinstzahlung ausgeblendet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Anzeigen' }));
    expect(screen.getAllByTestId('activity-item')).toHaveLength(4);
  });

  it('rendert Memos nur als Text und warnt vor aehnlichen Adressen', async () => {
    window.localStorage.setItem('SKM_HIDE_DUST', '0');
    const { container } = renderIt();
    expect(await screen.findByText(/claim reward/)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    const badge = screen.getByTestId('activity-lookalike');
    expect(badge).toBeInTheDocument();
    const row = badge.closest('[data-testid="activity-item"]');
    expect(within(row).getByTitle(FAKE)).toBeInTheDocument();
    expect(screen.getByText(/Mindestens ein Absender/)).toBeInTheDocument();
    expect(screen.getByTestId('activity-url')).toBeInTheDocument();
    expect(screen.getByTestId('activity-fake-native')).toBeInTheDocument();
  });

  it('setzt Explorer-Links nur fuer http(s)', async () => {
    settings.explorers = [{ key: 'bad', txTemplate: 'javascript:alert({tx})' }];
    settings.defaultExplorerKey = 'bad';
    const { container, unmount } = renderIt();
    await screen.findByText(/Miete/);
    expect(container.querySelector('a')).toBeNull();
    unmount();

    settings.explorers = [{ key: 'se', txTemplate: 'https://stellar.expert/explorer/public/tx/{tx}' }];
    settings.defaultExplorerKey = 'se';
    renderIt();
    await screen.findByText(/Miete/);
    const links = screen.getAllByRole('link');
    // 3 sichtbare Eintraege, aber nur 2 gueltige Hashes -> 2 Links
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', `https://stellar.expert/explorer/public/tx/${H('b')}`);
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('zeigt eingeloeste Claimable Balances als Eingang', async () => {
    opsCall.mockResolvedValueOnce({ records: [{
      id: '999', paging_token: '999', type: 'claim_claimable_balance', source_account: ME, claimant: ME,
      created_at: '2026-10-15T10:00:00Z', transaction_hash: H('d'), transaction_successful: true, balance_id: '00',
    }] });
    effectsCall.mockResolvedValueOnce({ records: [
      { type: 'claimable_balance_claimed', asset: 'native', amount: '75.0000000' },
      { type: 'claimable_balance_sponsorship_removed', former_sponsor: FRIEND },
    ] });
    renderIt();
    expect(await screen.findByText('Claimable Balance eingelöst')).toBeInTheDocument();
    const first = screen.getAllByTestId('activity-item')[0];
    expect(first).toHaveTextContent('Claimable Balance eingelöst');
    expect(first).toHaveTextContent('75');
  });
  it('NL-6: Pool mit einem Token namens XLM: natives XLM ausdruecklich nativ, das Token mit Herausgeber', async () => {
    call.mockResolvedValue({ records: [] });
    opsCall.mockResolvedValueOnce({ records: [{
      id: '10', paging_token: '10', type: 'liquidity_pool_deposit', source_account: ME, created_at: '2026-11-13T08:13:57Z',
      transaction_hash: H('f'), transaction_successful: true, liquidity_pool_id: 'cd'.repeat(32),
      reserves_deposited: [{ asset: 'native', amount: '1' }, { asset: `XLM:${FRIEND}`, amount: '1' }],
      shares_received: '1',
    }] });
    renderIt();
    expect(await screen.findByText('In Pool eingezahlt')).toBeInTheDocument();
    expect(screen.getByTestId('activity-pool-label')).toHaveTextContent(`Pool XLM (nativ) / XLM:${FRIEND.slice(0, 8)}...${FRIEND.slice(-8)}`);
  });

  it('NL-11: leere Reserve gilt nicht als natives XLM', async () => {
    call.mockResolvedValue({ records: [] });
    opsCall.mockResolvedValueOnce({ records: [{
      id: '11', paging_token: '11', type: 'liquidity_pool_deposit', source_account: ME, created_at: '2026-11-13T08:13:57Z',
      transaction_hash: H('a'), transaction_successful: true, liquidity_pool_id: 'ef'.repeat(32),
      reserves_deposited: [{ asset: '', amount: '1' }, { asset: `XLM:${FRIEND}`, amount: '1' }],
      shares_received: '1',
    }] });
    renderIt();
    expect(await screen.findByText('In Pool eingezahlt')).toBeInTheDocument();
    const label = screen.getByTestId('activity-pool-label').textContent;
    expect(label).not.toContain('nativ');
    expect(label).toContain(`– / XLM:${FRIEND.slice(0, 8)}`);
  });

  it('zeigt eine Pool-Einzahlung mit beiden Betraegen statt einer namenlosen Aktion', async () => {
    call.mockResolvedValue({ records: [] });
    opsCall.mockResolvedValueOnce({ records: [{
      id: '9', paging_token: '9', type: 'liquidity_pool_deposit', source_account: ME, created_at: '2026-11-13T08:13:57Z',
      transaction_hash: H('e'), transaction_successful: true, liquidity_pool_id: 'ab'.repeat(32),
      reserves_deposited: [{ asset: 'native', amount: '32.9' }, { asset: `LDEX:${FRIEND}`, amount: '3197655.5217' }],
      shares_received: '10255.9',
    }] });
    renderIt();
    expect(await screen.findByText('In Pool eingezahlt')).toBeInTheDocument();
    expect(screen.getByTestId('activity-pool-label')).toHaveTextContent('Pool XLM / LDEX');
    const amounts = screen.getAllByTestId('activity-pool-amount').map((el) => el.textContent);
    expect(amounts[0]).toBe('−32.9 XLM');
    // Nicht-XLM-Seiten mit gekuerztem Issuer (Review W2)
    expect(amounts[1]).toBe(`−3197655.5217 LDEX${FRIEND.slice(0, 6)}…${FRIEND.slice(-6)}`);
    expect(screen.queryByTestId('activity-fake-native')).toBeNull();
  });
  it('Pool mit einem Token namens XLM zeigt die Warnung, auch wenn das Token auf der zweiten Seite steht (W2)', async () => {
    call.mockResolvedValue({ records: [] });
    opsCall.mockResolvedValueOnce({ records: [{
      id: '10', paging_token: '10', type: 'liquidity_pool_deposit', source_account: ME, created_at: '2026-11-13T08:13:57Z',
      transaction_hash: H('f'), transaction_successful: true, liquidity_pool_id: 'cd'.repeat(32),
      reserves_deposited: [{ asset: `USDC:${FRIEND}`, amount: '5' }, { asset: `XLM:${FAKE}`, amount: '100' }],
      shares_received: '1',
    }] });
    renderIt();
    expect(await screen.findByText('In Pool eingezahlt')).toBeInTheDocument();
    expect(screen.getByTestId('activity-fake-native')).toBeInTheDocument();
  });

  // K6 (ADR 0012): Contract-Gegenpartei als Contract gekennzeichnet, G und M unveraendert
  it('kennzeichnet eine Contract-Gegenpartei, G und M bleiben ohne Etikett', async () => {
    const C = 'CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR';
    const M = 'MCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYAAAAAAAAAAAACE3C';
    call.mockResolvedValue({ records: [
      { id: 'c1', type: 'payment', from: C, to: ME, amount: '4', asset_type: 'native', transaction_hash: H('1'), created_at: '2026-10-15T10:00:00Z', transaction: { memo_type: 'none' } },
      { id: 'c2', type: 'payment', from: ME, to: FRIEND, amount: '5', asset_type: 'native', transaction_hash: H('2'), created_at: '2026-10-14T10:00:00Z', transaction: { memo_type: 'none' } },
      { id: 'c3', type: 'payment', from: M, to: ME, amount: '6', asset_type: 'native', transaction_hash: H('3'), created_at: '2026-10-13T10:00:00Z', transaction: { memo_type: 'none' } },
    ] });
    renderIt();
    const items = await screen.findAllByTestId('activity-item');
    expect(items).toHaveLength(3);
    const tags = screen.getAllByTestId('address-kind-contract');
    expect(tags).toHaveLength(1);
    expect(tags[0]).toHaveTextContent('Contract');
    expect(within(items[0]).getByTestId('address-kind-contract')).toBeInTheDocument();
    expect(within(items[1]).queryByTestId('address-kind-contract')).toBeNull();
    expect(within(items[2]).queryByTestId('address-kind-contract')).toBeNull();
    // Reine Typangabe: keine Warnfarbe
    expect(tags[0].className).not.toMatch(/amber|red|yellow|orange/);
  });
});
