import { act, fireEvent, waitFor } from '@testing-library/react';

// Multisig-Abzeichen im Kopf mit main.jsx: erscheint fuer ein Multisig-Konto aus der Kontozusammenfassung, nicht fuer
// ein einfaches Konto, verschwindet beim Wechsel auf ein anderes Konto (nie ein alter Stand) und oeffnet Multisig
// verwalten. Waehrend ein neues Konto laedt, bleibt das bisherige die angezeigte Quelle.
const hoisted = vi.hoisted(() => ({ submit: vi.fn() }));

vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  handleSourceSubmit: (...args) => hoisted.submit(...args),
}));
vi.mock('../pages/MultisigEditPage.jsx', () => ({ default: () => <div data-testid="multisig-edit-page" /> }));

const G = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const H = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
const SLOW = { timeout: 20000 };
vi.setConfig({ testTimeout: 45000 });

const summaryOf = (pk) => (pk === G
  ? { xlmBalance: '10.0000000', thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 2 }, signers: [{ key: G, weight: 1 }, { key: H, weight: 1 }] }
  : { xlmBalance: '5.0000000', thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 }, signers: [{ key: H, weight: 1 }] });

async function mount(value) {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  if (value) window.localStorage.setItem('SKM_LAST_ACCOUNT', value);
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
}
const badge = () => document.querySelector('[data-testid="header-multisig-badge"]');

describe('Multisig-Abzeichen im Kopf', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.submit.mockImplementation(async (pk) => ({ publicKey: pk, summary: summaryOf(pk) }));
  });

  it('Multisig-Konto: Abzeichen mit 2 Signern, Klick oeffnet Multisig verwalten', async () => {
    await mount(G);
    await waitFor(() => expect(badge()).not.toBeNull(), SLOW);
    expect(badge().textContent).toContain('Multisig · 2 Signer');
    await act(async () => { fireEvent.click(badge()); });
    await waitFor(() => expect(document.querySelector('[data-testid="multisig-edit-page"]')).not.toBeNull(), SLOW);
  });

  it('Wechsel auf ein einfaches Konto: Abzeichen gehoert immer zum angezeigten Konto und verschwindet mit der Uebernahme', async () => {
    await mount(G);
    await waitFor(() => expect(badge()).not.toBeNull(), SLOW);
    let release;
    hoisted.submit.mockImplementation((pk) => new Promise((resolve) => { release = () => resolve({ publicKey: pk, summary: summaryOf(pk) }); }));
    const input = document.querySelector('input.wallet-input');
    await act(async () => {
      fireEvent.change(input, { target: { value: H } });
      fireEvent.submit(input.closest('form'));
    });
    await waitFor(() => expect(hoisted.submit).toHaveBeenCalledWith(H, expect.anything(), expect.anything(), expect.anything()), SLOW);
    // Waehrend des Ladens bleibt G die angezeigte Quelle (wie Saldo und Quelle im Kopf); das Abzeichen gehoert zu G.
    expect(document.body.textContent).toContain(G);
    await act(async () => { release(); });
    await waitFor(() => expect(document.body.textContent).toMatch(/XLM:\s*5/), SLOW);
    expect(badge()).toBeNull();
  });

  it('Gegenprobe: einfaches Konto ohne Abzeichen', async () => {
    await mount(H);
    await waitFor(() => expect(document.body.textContent).toMatch(/XLM:\s*5/), SLOW);
    expect(badge()).toBeNull();
  });
});
