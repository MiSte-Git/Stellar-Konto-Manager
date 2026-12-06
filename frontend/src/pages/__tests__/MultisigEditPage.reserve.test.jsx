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

const hoisted = vi.hoisted(() => ({ balance: '100', balanceAtBuild: null, loads: 0, submits: [], baseReserve: 5000000, ledgerFails: false, loadFails: false, jobAccount: false }));
vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: async (pk) => {
      hoisted.loads += 1;
      if (hoisted.loadFails) throw new Error('Horizon offline');
      const acct = new Account(pk, '100');
      acct.account_id = pk;
      acct.subentry_count = 1;
      acct.signers = [
        { key: pk, weight: 1, type: 'ed25519_public_key' },
        { key: OTHER, weight: 1, type: 'ed25519_public_key' },
      ];
      // ADR 0007: Den Job gibt es nur, wenn kein Signer allein reicht (High 2 bei zwei Signern mit Gewicht 1).
      acct.thresholds = { low_threshold: 1, med_threshold: 1, high_threshold: hoisted.jobAccount ? 2 : 1 };
      const balance = hoisted.loads > 1 && hoisted.balanceAtBuild != null ? hoisted.balanceAtBuild : hoisted.balance;
      acct.balances = balance == null ? [] : [{ asset_type: 'native', balance, selling_liabilities: '0.0000000' }];
      return acct;
    },
    ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => {
      if (hoisted.ledgerFails) throw new Error('offline');
      return { records: [{ base_reserve_in_stroops: hoisted.baseReserve }] };
    } }) }) }),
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
    hoisted.baseReserve = 5000000;
    hoisted.ledgerFails = false;
    hoisted.loadFails = false;
    hoisted.jobAccount = false;
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
  });

  async function confirmDirect() {
    await act(async () => { fireEvent.click(saveButton()); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
  }
  async function createJob() {
    await act(async () => { fireEvent.click(saveButton()); });
    const dialog = screen.getByTestId('multisig-edit-confirm');
    // 2 von 2 ohne Redundanz: Risiko bestaetigen, sonst bleibt der Job gesperrt.
    const ack = within(dialog).queryByLabelText(i18n.t('common:multisigEdit.risk.acknowledge'));
    if (ack) await act(async () => { fireEvent.click(ack); });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
  }
  const errorText = (re) => screen.findAllByText(re);

  it('reicht das XLM nicht: Hinweis mit Reserve, Fee (ca.) und fehlendem Betrag nach Sprache, Speichern gesperrt', async () => {
    // Reserve vorher (2 + 1) * 0,5 = 1,5; frei 0,2; noetig 0,5 plus Fee fuer 2 Operationen (hinzufuegen, entfernen)
    hoisted.balance = '1.7000000';
    await renderWithNewSigner();
    const hint = screen.getByTestId('multisig-reserve-hint');
    expect(hint).toHaveTextContent('Für 1 neuen Signer braucht das Konto 0,5 XLM mehr Reserve, dazu die Fee von ca. 0,00002 XLM');
    expect(hint).toHaveTextContent('Frei verfügbar sind 0,2 XLM, es fehlen ca. 0,30002 XLM');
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

  it('frische Pruefung beim Bauen (Job): XLM inzwischen weg, kein Job; danach zeigt die Seite den Hinweis und bleibt gesperrt (D5-1)', async () => {
    hoisted.jobAccount = true;
    hoisted.balanceAtBuild = '1.6000000';
    await renderWithNewSigner();
    expect(saveButton()).not.toBeDisabled();
    await createJob();
    // exakter Betrag beim Bauen: frei 0,1, noetig 0,5 plus 200 Stroops
    expect((await errorText(/es fehlen 0,40002 XLM/)).length).toBeGreaterThan(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(hoisted.submits).toHaveLength(0);
    expect(screen.getByTestId('multisig-reserve-hint')).toHaveTextContent('Frei verfügbar sind 0,1 XLM');
    expect(saveButton()).toBeDisabled();
  });

  it('Job-Gegenprobe: mit genug XLM wird der Job angelegt, mit Reserve-Hinweis im Ergebnis (D5-13)', async () => {
    hoisted.jobAccount = true;
    await renderWithNewSigner();
    await createJob();
    await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(i18n.t('common:multisigEdit.reserve.jobNote'))).toBeInTheDocument();
  });

  it('frische Pruefung beim direkten Speichern: nichts gesendet, Hinweis bleibt; nach Neu laden mit genug XLM wird gesendet', async () => {
    hoisted.balanceAtBuild = '1.6000000';
    await renderWithNewSigner();
    await confirmDirect();
    expect((await errorText(/es fehlen 0,40002 XLM/)).length).toBeGreaterThan(0);
    expect(hoisted.submits).toHaveLength(0);
    expect(saveButton()).toBeDisabled();

    hoisted.balanceAtBuild = '10';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:multisigEdit.reload') })); });
    await screen.findByText(i18n.t('common:multisigEdit.loaded', { count: 1 }));
    const row = Array.from(document.querySelectorAll('input')).find((i) => i.placeholder === 'G...' && i.value === OTHER);
    await act(async () => { fireEvent.change(row, { target: { value: NEW } }); });
    expect(saveButton()).not.toBeDisabled();
    await confirmDirect();
    await vi.waitFor(() => expect(hoisted.submits).toHaveLength(1));
    // D5-9: nach dem Speichern werden die Salden nachgeladen; ein weiterer neuer Signer meldet nicht "Kontodaten fehlen"
    await screen.findByText(i18n.t('common:multisigEdit.saved', { hash: 'h' }));
    const savedRow = Array.from(document.querySelectorAll('input')).find((i) => i.placeholder === 'G...' && i.value === NEW);
    await act(async () => { fireEvent.change(savedRow, { target: { value: Keypair.random().publicKey() } }); });
    await vi.waitFor(() => expect(screen.queryByTestId('multisig-reserve-hint')).toBeNull());
    expect(saveButton()).not.toBeDisabled();
  });

  it('D5-2: Base Reserve kommt beim Bauen vom Ledger; hoeher als 0,5 XLM sperrt, was mit 0,5 reichen wuerde', async () => {
    hoisted.jobAccount = true;
    // frei 0,5 + 0,0001: mit 0,5 Reserve reicht es, mit 1 XLM nicht (dann auch vorher 3 * 1 = 3 Reserve)
    hoisted.balance = '2.0001';
    hoisted.baseReserve = 10000000;
    await renderWithNewSigner();
    expect(saveButton()).not.toBeDisabled();
    await createJob();
    expect((await errorText(/braucht das Konto 1 XLM mehr Reserve/)).length).toBeGreaterThan(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('D5-2: Base Reserve nicht lesbar: nichts gebaut, kein Job, Hinweis', async () => {
    hoisted.jobAccount = true;
    hoisted.ledgerFails = true;
    await renderWithNewSigner();
    await createJob();
    expect(await screen.findByText(i18n.t('common:multisigEdit.reserve.baseUnavailable'))).toBeInTheDocument();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('D5-3: ohne neuen Signer, nur Schwellen geaendert: Fee nicht bezahlbar sperrt (Anzeige und Bauen)', async () => {
    // genau auf Mindestguthaben (2 + 1) * 0,5 = 1,5
    hoisted.balance = '1.5';
    const view = render(
      <I18nextProvider i18n={i18n}>
        <MultisigEditPage defaultPublicKey={PK} />
      </I18nextProvider>
    );
    await screen.findByText(i18n.t('common:multisigEdit.loaded', { count: 1 }));
    const label = Array.from(view.container.querySelectorAll('label')).find((l) => l.textContent.trim().startsWith(i18n.t('multisigConfig:thresholdLow')));
    await act(async () => { fireEvent.change(label.querySelector('input'), { target: { value: '0' } }); });
    expect(screen.getByTestId('multisig-reserve-hint')).toHaveTextContent('reicht nicht für die Fee von ca. 0,00001 XLM');
    expect(saveButton()).toBeDisabled();
  });

  it('D5-12: Neu laden scheitert nach vorherigem Erfolg: neue Signer gesperrt mit Kontodaten fehlen', async () => {
    await renderWithNewSigner();
    expect(saveButton()).not.toBeDisabled();
    hoisted.loadFails = true;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:multisigEdit.reload') })); });
    await screen.findByText('Horizon offline');
    expect(screen.getByTestId('multisig-reserve-hint')).toHaveTextContent('Kontodaten fehlen');
    expect(saveButton()).toBeDisabled();
  });

  it('Plural: zwei neue Signer', async () => {
    hoisted.balance = '1.7000000';
    const view = await renderWithNewSigner();
    // Signer-Anzahl auf 2: zweite, leere Zeile
    const countLabel = Array.from(view.container.querySelectorAll('label')).find((l) => l.textContent.trim() === i18n.t('multisigConfig:signersCount'));
    await act(async () => { fireEvent.change(countLabel.nextElementSibling, { target: { value: '2' } }); });
    const empty = Array.from(view.container.querySelectorAll('input')).filter((i) => i.placeholder === 'G...' && i.value === '').pop();
    await act(async () => { fireEvent.change(empty, { target: { value: Keypair.random().publicKey() } }); });
    expect(screen.getByTestId('multisig-reserve-hint')).toHaveTextContent('Für 2 neue Signer braucht das Konto 1 XLM mehr Reserve');
  });
});
