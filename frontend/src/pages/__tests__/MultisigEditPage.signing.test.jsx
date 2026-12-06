import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import MultisigEditPage from '../MultisigEditPage.jsx';
import { JOB_CREATE_TIMEOUT_MS } from '../../utils/multisig/jobCreateTimeout.js';
import { hasNavigationGuard } from '../../utils/navigationGuard.js';

// Signieren in MultisigEditPage (ADR 0012, Teilschritt 3):
// - Stelle 9: Die Erstsignatur beim Job-Anlegen mit dem gemerkten Key bleibt optional.
// - K3: Beim direkten Speichern wird ein Signierfehler angezeigt, nichts wird gesendet.
const master = Keypair.random();
const PK = master.publicKey();
const OTHER = Keypair.random().publicKey();
const THIRD = Keypair.random().publicKey();

const hoisted = vi.hoisted(() => ({ failSigning: false, sessionSecret: '', submits: [], thresholds: null, jobAccount: false, rememberMock: vi.fn(), submitGate: null, secretGate: null }));
vi.mock('../../utils/signers/signTransaction.js', async (importOriginal) => {
  const orig = await importOriginal();
  return {
    ...orig,
    attachSignatures: (tx, collected) => {
      if (hoisted.failSigning) throw new Error(orig.SIGNING_FAILED_ERROR);
      return orig.attachSignatures(tx, collected);
    },
  };
});
vi.mock('../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: async (pk) => {
      const acct = new Account(pk, '100');
      acct.account_id = pk;
      // Reserve-Pruefung beim Bauen (Teil D): lesbarer XLM-Saldo
      acct.subentry_count = 1;
      acct.balances = [{ asset_type: 'native', balance: '100.0000000', selling_liabilities: '0.0000000' }];
      acct.signers = [
        { key: pk, weight: 1, type: 'ed25519_public_key' },
        { key: OTHER, weight: 1, type: 'ed25519_public_key' },
      ];
      acct.thresholds = hoisted.thresholds || { low_threshold: 1, med_threshold: 1, high_threshold: 1 };
      // ADR 0007: Den Job gibt es nur, wenn kein Signer allein reicht (2 von 3, ohne Lockout-Risiko).
      if (hoisted.jobAccount) {
        acct.signers.push({ key: THIRD, weight: 1, type: 'ed25519_public_key' });
        acct.thresholds = { low_threshold: 1, med_threshold: 1, high_threshold: 2 };
      }
      return acct;
    },
    ledgers: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [{ base_reserve_in_stroops: 5000000 }] }) }) }) }),
    submitTransaction: async (tx) => { if (hoisted.submitGate) await hoisted.submitGate; hoisted.submits.push(tx); if (hoisted.submitError) throw hoisted.submitError; return { hash: 'h' }; },
  }),
}));
vi.mock('../../utils/stellar/fees.js', async (importOriginal) => ({
  ...(await importOriginal()),
  resolveFeePerOp: async () => '100',
}));
vi.mock('../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getSessionSecret: async () => (hoisted.secretGate ? hoisted.secretGate : hoisted.sessionSecret),
  rememberAfterSuccess: hoisted.rememberMock,
}));
vi.mock('../../components/MultisigPrepareDialog.jsx', () => ({
  default: ({ hash, jobStatus, submitReason }) => (
    <div data-testid="prepared-hash" data-status={jobStatus || ''} data-reason={submitReason || ''}>{hash}</div>
  ),
}));

const thresholdInput = (container, labelKey) => {
  const text = i18n.t(labelKey);
  const label = Array.from(container.querySelectorAll('label')).find((l) => l.textContent.trim().startsWith(text));
  return label?.querySelector('input');
};

async function renderAndChangeLow() {
  const view = render(
    <I18nextProvider i18n={i18n}>
      <MultisigEditPage defaultPublicKey={PK} />
    </I18nextProvider>
  );
  await screen.findByText(i18n.t('common:multisigEdit.loaded', { count: hoisted.jobAccount ? 2 : 1 }));
  await act(async () => { fireEvent.change(thresholdInput(view.container, 'multisigConfig:thresholdLow'), { target: { value: '0' } }); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:multisigEdit.save') })); });
  return view;
}

async function createJob() {
  await renderAndChangeLow();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
  await screen.findByTestId('prepared-hash');
  const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
  return { body, tx: new Transaction(body.txXdr, Networks.TESTNET) };
}

describe('MultisigEditPage: Signieren (Teilschritt 3)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    hoisted.failSigning = false;
    hoisted.sessionSecret = '';
    hoisted.submits.length = 0;
    hoisted.thresholds = null;
    hoisted.jobAccount = false;
    hoisted.rememberMock.mockReset().mockResolvedValue(true);
    hoisted.submitGate = null;
    hoisted.secretGate = null;
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
  });

  it('Stelle 9 Gegenprobe: mit gemerktem Key wird der Job mit Erstsignatur angelegt', async () => {
    hoisted.jobAccount = true;
    hoisted.sessionSecret = master.secret();
    const { body, tx } = await createJob();
    expect(tx.signatures).toHaveLength(1);
    expect(body.clientCollected).toEqual([{ publicKey: PK, weight: 1 }]);
  });

  it('Erstsignatur meldet das Gewicht laut aktuellem Konto, nicht das geplante Master-Gewicht', async () => {
    hoisted.jobAccount = true;
    hoisted.sessionSecret = master.secret();
    const view = await (async () => {
      const v = render(
        <I18nextProvider i18n={i18n}>
          <MultisigEditPage defaultPublicKey={PK} />
        </I18nextProvider>
      );
      await screen.findByText(i18n.t('common:multisigEdit.loaded', { count: hoisted.jobAccount ? 2 : 1 }));
      return v;
    })();
    // Label und Eingabe sind Geschwister (MultisigConfigForm): erstes input nach dem Label.
    const masterLabel = Array.from(view.container.querySelectorAll('label'))
      .find((l) => l.textContent.trim().startsWith(i18n.t('multisigConfig:masterWeight')));
    const masterInput = masterLabel.parentElement.querySelector('input');
    await act(async () => { fireEvent.change(masterInput, { target: { value: '3' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:multisigEdit.save') })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
    await screen.findByTestId('prepared-hash');
    const body = JSON.parse(globalThis.fetch.mock.calls[0][1].body);
    expect(body.clientCollected).toEqual([{ publicKey: PK, weight: 1 }]);
    expect(body.signers.find((x) => x.publicKey === PK).weight).toBe(3);
  });

  it('Sendet das Backend beim Anlegen, geht der Status mit Grund an den Dialog', async () => {
    hoisted.jobAccount = true;
    hoisted.sessionSecret = master.secret();
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({
      id: 'job-1', status: 'submit_unclear', submittedResult: { error: 'Timeout', detail: { message: 'Timeout', extras: {} } },
    }) }));
    await createJob();
    const dialog = screen.getByTestId('prepared-hash');
    expect(dialog.dataset.status).toBe('submit_unclear');
    expect(dialog.dataset.reason).toBe('Timeout');
  });

  it('Stelle 9: scheitert die Erstsignatur, wird der Job unsigniert angelegt, ohne Fehler in der UI', async () => {
    hoisted.jobAccount = true;
    hoisted.sessionSecret = master.secret();
    hoisted.failSigning = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { body, tx } = await createJob();
    expect(tx.signatures).toHaveLength(0);
    expect(body.clientCollected).toEqual([]);
    expect(screen.queryByText(i18n.t('errors:submitTransaction.failed.signingFailed'), { exact: false })).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('B2a: Pruefdialog mit Fokus auf Abbrechen; Escape schliesst ohne Key-Abfrage', async () => {
    await renderAndChangeLow();
    const dialog = screen.getByTestId('multisig-edit-confirm');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement.textContent).toBe(i18n.t('common:option.cancel'));
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.queryByTestId('multisig-edit-confirm')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(hoisted.submits).toHaveLength(0);
  });

  it('DC-3: Doppelklick auf Job anlegen legt einen Job an; waehrenddessen sind Schliessen und beide Wege gesperrt', async () => {
    hoisted.jobAccount = true;
    let release;
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, json: async () => ({ id: 'job-1' }) }); }));
    await renderAndChangeLow();
    const jobBtn = screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') });
    await act(async () => { fireEvent.click(jobBtn); fireEvent.click(jobBtn); });
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(jobBtn).toBeDisabled();
    expect(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })).toBeDisabled();
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    // Buendel 5 Teil A: Navigationswaechter, solange der Job gebaut wird
    expect(hasNavigationGuard()).toBe(true);
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }); });
    expect(screen.getByTestId('multisig-edit-confirm')).toBeInTheDocument();
    await act(async () => { release(); });
    await screen.findByTestId('prepared-hash');
    expect(hasNavigationGuard()).toBe(false);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('DC-3: ohne Antwort bricht das Anlegen nach dem Zeitlimit ab, Dialog zu, Hinweis auf die Job-Liste', async () => {
    hoisted.jobAccount = true;
    globalThis.fetch = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    await renderAndChangeLow();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
      await act(async () => { await Promise.resolve(); });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(JOB_CREATE_TIMEOUT_MS - 1); });
      expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
      await act(async () => { vi.advanceTimersByTime(1); });
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText(i18n.t('multisig:errors.jobCreateTimeout'))).toBeInTheDocument();
    expect(screen.queryByTestId('multisig-edit-confirm')).toBeNull();
  });

  it('ADR 0007: reicht ein Signer allein, nur direkt signieren, ohne Auswahl und ohne Job', async () => {
    await renderAndChangeLow();
    const dialog = screen.getByTestId('multisig-edit-confirm');
    expect(within(dialog).queryByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })).toBeNull();
    expect(within(dialog).queryByText(i18n.t('common:multisigEdit.saveIntro'))).toBeNull();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    expect(document.querySelector('input[type="password"]')).not.toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('ADR 0007 Gegenprobe: reicht kein Signer allein, beide Wege', async () => {
    hoisted.jobAccount = true;
    await renderAndChangeLow();
    const dialog = screen.getByTestId('multisig-edit-confirm');
    expect(within(dialog).getByText(i18n.t('common:multisigEdit.saveIntro'))).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })).toBeInTheDocument();
  });

  it('K3: Signierfehler beim direkten Speichern wird angezeigt, nichts wird gesendet', async () => {
    hoisted.failSigning = true;
    await renderAndChangeLow();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
    expect(await screen.findByText(i18n.t('errors:submitTransaction.failed.signingFailed'), { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/submitTransaction\.failed/)).toBeNull();
    expect(hoisted.submits).toHaveLength(0);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('K3 Gegenprobe: ohne Fehler wird signiert gesendet', async () => {
    await renderAndChangeLow();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
    await screen.findByText(i18n.t('common:multisigEdit.saved', { hash: 'h' }));
    expect(hoisted.submits).toHaveLength(1);
    expect(hoisted.submits[0].signatures).toHaveLength(1);
    // Merken nach Erfolg (17.11.): Haken standardmaessig an, Netz des Ablaufs.
    await waitFor(() => expect(hoisted.rememberMock).toHaveBeenCalledTimes(1));
    const [account, collected, remember, network] = hoisted.rememberMock.mock.calls[0];
    expect(account).toBe(PK);
    expect(collected[0].keypair.publicKey()).toBe(PK);
    expect(remember).toBe(true);
    expect(network).toBe('TESTNET');
  });

  it('op_low_reserve von Horizon erscheint als Hinweis auf die Reserve, nicht als 400 Bad Request', async () => {
    const err = new Error('Transaction submission failed. Server responded: 400 Bad Request');
    err.response = { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_success', 'op_low_reserve', 'op_success'] } } } };
    hoisted.submitError = err;
    try {
      await renderAndChangeLow();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
      const input = document.querySelector('input[type="password"]');
      await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
      expect(await screen.findByText(i18n.t('errors:submitTransaction.failed.multisig.lowReserve'))).toBeInTheDocument();
      expect(screen.queryByText(/400 Bad Request/)).toBeNull();
    } finally {
      hoisted.submitError = null;
    }
  });

  it('B1: Fehler mit Praefix (zu wenig Gewicht) erscheinen uebersetzt, nicht als roher Schluessel', async () => {
    hoisted.thresholds = { low_threshold: 1, med_threshold: 2, high_threshold: 2 };
    await renderAndChangeLow();
    // 2 von 2 ohne Redundanz: Risiko bestaetigen, sonst bleibt der Knopf gesperrt.
    await act(async () => { fireEvent.click(screen.getByLabelText(i18n.t('common:multisigEdit.risk.acknowledge'))); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    // Nur der Master-Key (Gewicht 1), High verlangt 2.
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
    const first = i18n.t('errors:submitTransaction.failed.multisig.insufficientWeight').split('{{')[0].trim().slice(0, 20);
    expect(await screen.findByText(first, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/submitTransaction\.failed/)).toBeNull();
    expect(hoisted.submits).toHaveLength(0);
  });
});

// Review AB-4/AB-9: direktes Speichern unter dem Waechter, ausgehaengt nichts merken und kein Job
describe('MultisigEditPage: Speichern und Job bei ausgehaengter Seite', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    hoisted.failSigning = false;
    hoisted.sessionSecret = '';
    hoisted.submits.length = 0;
    hoisted.thresholds = null;
    hoisted.jobAccount = false;
    hoisted.submitGate = null;
    hoisted.secretGate = null;
    hoisted.rememberMock.mockReset().mockResolvedValue(true);
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'job-1' }) }));
  });

  async function confirmDirectSave() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.testModeButton') })); });
    const input = document.querySelector('input[type="password"]');
    await act(async () => { fireEvent.change(input, { target: { value: master.secret() } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('publicKey:submit.button') })); });
  }

  it('Waechter waehrend des direkten Speicherns, danach frei', async () => {
    let release;
    hoisted.submitGate = new Promise((r) => { release = r; });
    await renderAndChangeLow();
    await confirmDirectSave();
    expect(hasNavigationGuard()).toBe(true);
    await act(async () => { release(); });
    await screen.findByText(i18n.t('common:multisigEdit.saved', { hash: 'h' }));
    expect(hasNavigationGuard()).toBe(false);
  });

  it('ausgehaengt waehrend des Sendens: nichts gemerkt', async () => {
    let release;
    hoisted.submitGate = new Promise((r) => { release = r; });
    const view = await renderAndChangeLow();
    await confirmDirectSave();
    view.unmount();
    expect(hasNavigationGuard()).toBe(false);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(hoisted.submits).toHaveLength(1);
    expect(hoisted.rememberMock).not.toHaveBeenCalled();
  });

  it('ausgehaengt waehrend des Ladens des gemerkten Keys: kein Job angelegt', async () => {
    hoisted.jobAccount = true;
    let release;
    hoisted.secretGate = new Promise((r) => { release = r; });
    const view = await renderAndChangeLow();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
    view.unmount();
    await act(async () => { release(master.secret()); await new Promise((r) => setTimeout(r, 20)); });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('Gegenprobe: bleibt die Seite stehen, wird der Job mit dem gemerkten Key angelegt', async () => {
    hoisted.jobAccount = true;
    let release;
    hoisted.secretGate = new Promise((r) => { release = r; });
    await renderAndChangeLow();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:actions.createMultisigJob') })); });
    await act(async () => { release(master.secret()); });
    await screen.findByTestId('prepared-hash');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
