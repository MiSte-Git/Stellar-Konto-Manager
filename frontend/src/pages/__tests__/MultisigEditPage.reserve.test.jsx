import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import MultisigEditPage from '../MultisigEditPage.jsx';

// Buendel 5 Teil D: Reserve fuer neue Signer plus Fee gegen verfuegbares XLM, vor dem Signieren (direkt und Job).
const master = Keypair.random();
const PK = master.publicKey();
const OTHER = Keypair.random().publicKey();
const NEW = Keypair.random().publicKey();

const hoisted = vi.hoisted(() => ({ balance: '100', balanceAtBuild: null, loads: 0, submits: [] }));
vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: async (pk) => {
      hoisted.loads += 1;
      const acct = new Account(pk, '100');
      acct.account_id = pk;
      acct.subentry_count = 1;
      acct.signers = [
        { key: pk, weight: 1, type: 'ed25519_public_key' },
        { key: OTHER, weight: 1, type: 'ed25519_public_key' },
      ];
      acct.thresholds = { low_threshold: 1, med_threshold: 1, high_threshold: 1 };
      const balance = hoisted.loads > 1 && hoisted.balanceAtBuild != null ? hoisted.balanceAtBuild : hoisted.balance;
      acct.balances = balance == null ? [] : [{ asset_type: 'native', balance, selling_liabilities: '0.0000000' }];
      return acct;
    },
    submitTransaction: async (tx) => { hoisted.submits.push(tx); return { hash: 'h' }; },
  }),
}));
vi.mock('../../utils/stellar/fees.js', async (importOriginal) => ({ ...(await importOriginal()), resolveFeePerOp: async () => '100' }));

async function renderWithNewSigner() {
  const view = render(
    <I18nextProvider i18n={i18n}>
      <MultisigEditPage defaultPublicKey={PK} />
    </I18nextProvider>
  );
  await screen.findByText(i18n.t('common:multisigEdit.loaded', { count: 1 }));
  // Bestehenden Signer durch einen neuen ersetzen: der neue kommt hinzu (Reserve), der alte wird danach entfernt
  // und zaehlt nicht gegen (die Transaktion fuegt zuerst hinzu)
  const row = Array.from(view.container.querySelectorAll('input')).find((i) => i.placeholder === 'G...' && i.value === OTHER);
  await act(async () => { fireEvent.change(row, { target: { value: NEW } }); });
  return view;
}
const saveButton = () => screen.getByRole('button', { name: i18n.t('common:multisigEdit.save') });

describe('MultisigEditPage: Reserve fuer neue Signer (Teil D)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    hoisted.balance = '100';
    hoisted.balanceAtBuild = null;
    hoisted.loads = 0;
    hoisted.submits.length = 0;
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
  });

  it('reicht das XLM nicht: Hinweis mit fehlendem Betrag, Speichern gesperrt', async () => {
    // Reserve vorher (2 + 1) * 0,5 = 1,5; frei 0,2; noetig 0,5 plus Fee
    hoisted.balance = '1.7000000';
    await renderWithNewSigner();
    const hint = screen.getByTestId('multisig-reserve-hint');
    expect(hint).toHaveTextContent('Für 1 neuen Signer braucht das Konto 0.5000000 XLM mehr Reserve');
    expect(hint).toHaveTextContent('Frei verfügbar sind 0.2000000 XLM');
    expect(hint).toHaveTextContent(/es fehlen 0\.30\d+ XLM/);
    expect(saveButton()).toBeDisabled();
  });

  it('Gegenprobe: mit genug XLM kein Hinweis, Speichern frei', async () => {
    await renderWithNewSigner();
    expect(screen.queryByTestId('multisig-reserve-hint')).toBeNull();
    expect(saveButton()).not.toBeDisabled();
  });

  it('fail-closed: Konto ohne XLM-Saldo sperrt bei neuem Signer', async () => {
    hoisted.balance = null;
    await renderWithNewSigner();
    expect(screen.getByTestId('multisig-reserve-hint')).toHaveTextContent('Kontodaten fehlen');
    expect(saveButton()).toBeDisabled();
  });

  it('frische Pruefung beim Bauen: XLM inzwischen weg, kein Job und nichts gesendet', async () => {
    hoisted.balanceAtBuild = '1.6000000';
    await renderWithNewSigner();
    expect(saveButton()).not.toBeDisabled();
    await act(async () => { fireEvent.click(saveButton()); });
    const dialog = screen.getByTestId('multisig-edit-confirm');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
    expect(await screen.findByText(/es fehlen 0\.40\d+ XLM/)).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(hoisted.submits).toHaveLength(0);
  });

  it('frische Pruefung beim direkten Speichern: nichts signiert gesendet; Gegenprobe mit genug XLM wird gesendet', async () => {
    hoisted.balanceAtBuild = '1.6000000';
    await renderWithNewSigner();
    await act(async () => { fireEvent.click(saveButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
    expect(await screen.findByText(/es fehlen 0\.40\d+ XLM/)).toBeInTheDocument();
    expect(hoisted.submits).toHaveLength(0);

    hoisted.balanceAtBuild = '10';
    await act(async () => { fireEvent.click(saveButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input2 = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input2, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
    await vi.waitFor(() => expect(hoisted.submits).toHaveLength(1));
  });
});

