import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import ClaimableBalancesPanel from '../ClaimableBalancesPanel.jsx';
import { setIdentityWriteState } from '../../../utils/identityWriteGuard.js';

// Identitaetsmodus (Buendel 3, 27.11.): Einloesen, Job und Sammel-Tausch signieren vom Basiskonto,
// deshalb erst der Hinweis zum Wechsel, kein Dialog und kein Job.
const ME = Keypair.random().publicKey();
const COSIGNER = Keypair.random().publicKey();
const ISSUER = Keypair.random().publicKey();
const id = (n) => `00000000${String(n).padStart(64, '0')}`;
const claimant = [{ destination: ME, predicate: { unconditional: true } }];
const RECORDS = [
  { id: id(1), asset: 'native', amount: '10.0000000', sponsor: ISSUER, claimants: claimant },
  { id: id(2), asset: `FOO:${ISSUER}`, amount: '2.0000000', sponsor: ISSUER, claimants: claimant },
];

const hoisted = vi.hoisted(() => ({ jobMock: vi.fn() }));
vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    claimableBalances: () => ({ claimant: () => ({ limit: () => ({ call: async () => ({ records: RECORDS }) }) }) }),
    loadAccount: async () => { hoisted.jobMock(); throw new Error('offline'); },
    root: async () => { hoisted.jobMock(); throw new Error('offline'); },
  }),
}));
vi.mock('../BatchConvertDialog.jsx', () => ({
  default: () => <div data-testid="batch-dialog" />,
}));

function account(multisig) {
  return Object.assign(new Account(ME, '100'), {
    account_id: ME,
    thresholds: multisig
      ? { low_threshold: 2, med_threshold: 2, high_threshold: 2 }
      : { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
    signers: multisig
      ? [{ key: ME, weight: 1, type: 'ed25519_public_key' }, { key: COSIGNER, weight: 1, type: 'ed25519_public_key' }]
      : [{ key: ME, weight: 1, type: 'ed25519_public_key' }],
    balances: [
      { asset_type: 'native', balance: '100.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'FOO', asset_issuer: ISSUER, balance: '0' },
    ],
  });
}

async function renderPanel(multisig = false) {
  render(
    <I18nextProvider i18n={i18n}>
      <ClaimableBalancesPanel publicKey={ME} account={account(multisig)} network="TESTNET" available={50} fmt={(v) => String(v)} locale="de-CH" />
    </I18nextProvider>
  );
  await screen.findByText('Claimable Balances');
}
const xlmItem = () => screen.getAllByTestId('claimable-item').find((li) => li.getAttribute('data-claimable-id') === id(1));

describe('ClaimableBalancesPanel im Identitaetsmodus', () => {
  const request = vi.fn();
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    request.mockReset();
    hoisted.jobMock.mockReset();
  });
  afterEach(() => setIdentityWriteState(false, null));

  it('Einloesen und Sammel-Tausch zeigen den Hinweis statt eines Dialogs', async () => {
    setIdentityWriteState(true, request);
    await renderPanel();
    fireEvent.click(within(xlmItem()).getByRole('button', { name: 'Einlösen' }));
    fireEvent.click(screen.getByRole('button', { name: /Batch-Convert/ }));
    expect(request).toHaveBeenCalledTimes(2);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByTestId('batch-dialog')).toBeNull();
  });

  it('Job vorbereiten zeigt den Hinweis und fragt Horizon nicht an', async () => {
    setIdentityWriteState(true, request);
    await renderPanel(true);
    fireEvent.click(within(xlmItem()).getByRole('button', { name: i18n.t('wallet:claimable.prepareJob') }));
    expect(request).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(hoisted.jobMock).not.toHaveBeenCalled();
  });

  it('Gegenprobe: ohne Identitaetsmodus oeffnen Einloesen und Sammel-Tausch wie bisher', async () => {
    await renderPanel();
    fireEvent.click(within(xlmItem()).getByRole('button', { name: 'Einlösen' }));
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
    expect(request).not.toHaveBeenCalled();
  });

  it('Gegenprobe: ohne Identitaetsmodus oeffnet der Sammel-Tausch', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /Batch-Convert/ }));
    await screen.findByTestId('batch-dialog');
  });
});
