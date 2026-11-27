import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Account, MuxedAccount } from '@stellar/stellar-sdk';

// Buendel 3: Im Identitaetsmodus (M-Adresse geladen) signiert Tauschen vom Basiskonto. Wie bei Senden
// erscheint vorher der Guard mit dem Wechsel zum Basiskonto, statt direkt in den Handel zu springen.
const hoisted = vi.hoisted(() => ({ submit: vi.fn() }));

vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  handleSourceSubmit: (...args) => hoisted.submit(...args),
}));

const G = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const M = new MuxedAccount(new Account(G, '0'), '42').accountId();
const SLOW = { timeout: 20000 };
vi.setConfig({ testTimeout: 45000 });

async function mount(lastAccount) {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  window.localStorage.setItem('SKM_LAST_ACCOUNT', lastAccount);
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
}

describe('Guard fuer Tauschen im Identitaetsmodus', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.submit.mockImplementation(async () => ({ publicKey: G, summary: { xlmBalance: '100.0000000' } }));
  });

  it('M-Adresse: Tauschen zeigt den Guard und oeffnet den Handel nicht', async () => {
    await mount(M);
    const swap = await screen.findByRole('button', { name: /Tauschen vom Basiskonto/ }, SLOW);
    await act(async () => { fireEvent.click(swap); });
    expect(await screen.findByText('Muxed-Identität ist schreibgeschützt')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Token suchen/ })).toBeNull();
  });

  it('Gegenprobe: G-Konto oeffnet Tauschen ohne Guard', async () => {
    await mount(G);
    const swap = await screen.findByRole('button', { name: /^Tauschen$/ }, SLOW);
    await act(async () => { fireEvent.click(swap); });
    await waitFor(() => expect(screen.queryByText('Muxed-Identität ist schreibgeschützt')).toBeNull());
    expect(window.location.pathname).not.toBe('/');
  });
});
