// Stufe B2b: Auswahl Trustline anlegen und Loesch-Uebersicht auf DialogShell. Fokus auf Abbrechen, Escape wie
// Abbrechen, Job anlegen mit Sperre gegen Doppelklick und Zeitlimit (wie Review DC-3 in Multisig verwalten).
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import ListTrustlines from '../ListTrustlines.jsx';
import { consumePendingTrustlineAsset, setMainMounted } from '../../utils/appNavigation.js';
import { prefillTrustlineAsset } from '../../test/pendingTrustlineHelper.js';
import { JOB_CREATE_TIMEOUT_MS } from '../../utils/multisig/jobCreateTimeout.js';
import { LOAD_IN_LOCK_TIMEOUT_MS } from '../../utils/submitGuard/loadTimeout.js';
import { hasNavigationGuard } from '../../utils/navigationGuard.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const SECOND = 'GDXN5EJZNIP3PVL2MLICK5ARFPBYVD7KMHZTCM56ADHB7CECJRHTJY4L';

const hoisted = vi.hoisted(() => ({ account: null, hang: false }));
vi.mock('../../utils/stellar/stellarUtils.js', async (orig) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await orig()),
  getHorizonServer: () => ({ loadAccount: () => (hoisted.hang ? new Promise(() => {}) : Promise.resolve(hoisted.account)) }),
}));
vi.mock('../../utils/stellar/fees.js', async (orig) => ({ ...(await orig()), resolveFeePerOp: vi.fn(async () => '100') }));

function multisigAccount() {
  return Object.assign(new Account(PK, '100'), {
    balances: [],
    signers: [{ key: PK, weight: 1 }, { key: SECOND, weight: 1 }],
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 },
  });
}

function renderList(extra = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ListTrustlines
        trustlines={[]} itemsPerPage={10} currentPage={0} sortColumn="assetCode" sortDirection="asc"
        onSort={() => {}} filters={{}} onFilterChange={() => {}} selectedTrustlines={[]} onToggleAll={() => {}}
        setSelectedTrustlines={() => {}} results={[]} setResults={() => {}} setMenuSelection={() => {}}
        menuSelection="listAll" setSecretKey={() => {}} publicKey={PK} setTrustlines={() => {}}
        isProcessing={false} deleteProgress={null} setIsProcessing={() => {}} setDeleteProgress={() => {}}
        setInfoMessage={() => {}}
        {...extra}
      />
    </I18nextProvider>
  );
}

async function openChoice() {
  prefillTrustlineAsset({ code: 'USD', issuer: ISSUER });
  renderList();
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  // Fokus im Feld Asset-Code des Eingabedialogs.
  expect(document.activeElement).toBe(screen.getByPlaceholderText(i18n.t('trustline:add.assetCodePlaceholder')));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('trustline:add.submit') }));
  return screen.findByTestId('trustline-add-choice');
}

describe('ListTrustlines: Dialoge auf DialogShell (B2b)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    setMainMounted(true);
    consumePendingTrustlineAsset();
    hoisted.account = multisigAccount();
    hoisted.hang = false;
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
  });
  afterEach(() => { setMainMounted(false); vi.useRealTimers(); });

  it('Auswahl: Fokus auf Abbrechen, Escape schliesst ohne Key-Abfrage', async () => {
    const dialog = await openChoice();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: i18n.t('common:option.cancel') }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('trustline-add-choice')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('Job anlegen: Doppelklick legt einen Job an; waehrenddessen sind X, Escape, Abbrechen und beide Wege gesperrt', async () => {
    let release;
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ id: 'job-1' }) }); }));
    const dialog = await openChoice();
    const prepare = within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') });
    await act(async () => { fireEvent.click(prepare); fireEvent.click(prepare); });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(prepare).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: i18n.t('common:option.cancel') })).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    // Buendel 5 Teil A: Navigationswaechter, solange der Job gebaut wird
    expect(hasNavigationGuard()).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('trustline-add-choice')).toBeInTheDocument();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByTestId('trustline-add-choice')).toBeNull());
    expect(hasNavigationGuard()).toBe(false);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('Job anlegen ohne Antwort: nach dem Zeitlimit Hinweis auf die Job-Liste, Auswahl wieder frei (Gegenprobe davor gesperrt)', async () => {
    globalThis.fetch = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const dialog = await openChoice();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(JOB_CREATE_TIMEOUT_MS - 1); });
    expect(within(dialog).getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { vi.advanceTimersByTime(1); });
    vi.useRealTimers();
    expect(await screen.findByText(i18n.t('multisig:errors.jobCreateTimeout'))).toBeInTheDocument();
    expect(within(screen.getByTestId('trustline-add-choice')).getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
  });

  it('Ladezeitlimit 20 s: haengt Horizon beim Bauen des Jobs, Fehlermeldung und Auswahl wieder frei, kein POST', async () => {
    const dialog = await openChoice();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    // Ab jetzt haengt loadAccount.
    hoisted.hang = true;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    expect(within(dialog).getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { vi.advanceTimersByTime(LOAD_IN_LOCK_TIMEOUT_MS); });
    vi.useRealTimers();
    expect(await screen.findByText(i18n.t('errors:submitTransaction.failed.loadTimeout'), { exact: false })).toBeInTheDocument();
    expect(within(screen.getByTestId('trustline-add-choice')).getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    hoisted.hang = false;
  });

  it('Loesch-Uebersicht: Fokus auf Abbrechen, Escape schliesst; waehrend des Job-Anlegens sind Zeilen-Loeschen und Schliessen gesperrt', async () => {
    const tl = { assetCode: 'USD', assetIssuer: ISSUER, assetBalance: '0' };
    let release;
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ id: 'job-1' }) }); }));
    renderList({ trustlines: [tl], selectedTrustlines: [tl] });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]);
    let dialog = screen.getByTestId('trustline-delete-overview');
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: i18n.t('common:option.cancel') }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('trustline-delete-overview')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: i18n.t('trustline:delete') })[0]);
    dialog = screen.getByTestId('trustline-delete-overview');
    const rowDelete = within(dialog.querySelector('tbody')).getByRole('button', { name: i18n.t('common:option.delete') });
    expect(rowDelete).not.toBeDisabled();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.prepareButton') })); });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(rowDelete).toBeDisabled();
    expect(within(dialog).getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('trustline-delete-overview')).toBeInTheDocument();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByTestId('trustline-delete-overview')).toBeNull());
  });
});
