import { act, waitFor } from '@testing-library/react';

// Wiederherstellen des zuletzt geladenen Kontos (SKM_LAST_ACCOUNT) unter React.StrictMode, wie im Dev-Server:
// Der erste Effektlauf wird sofort aufgeraeumt. Vorher blieb das Konto leer und isLoading haengen
// (Pool-Ansicht zeigte "Position wird geladen" ohne Konto, Sichtpruefung Michael 27.11.).
const hoisted = vi.hoisted(() => ({ submit: vi.fn() }));

vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => ({
  ...(await importOriginal()),
  handleSourceSubmit: (...args) => hoisted.submit(...args),
}));

const G = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const SLOW = { timeout: 20000 };
vi.setConfig({ testTimeout: 45000 });

async function mountWithLastAccount(value, path = '/') {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  if (value) window.localStorage.setItem('SKM_LAST_ACCOUNT', value);
  window.history.replaceState({}, '', path);
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
}

describe('Konto wiederherstellen unter StrictMode', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.submit.mockImplementation(async () => ({ publicKey: G, summary: { xlmBalance: '1234.5000000' } }));
  });

  it('laedt das gemerkte Konto und beendet das Laden', async () => {
    await mountWithLastAccount(G);
    await waitFor(() => expect(document.querySelector('input.wallet-input')?.value).toBe(G), SLOW);
    // Saldo statt Laden in der Kontozeile
    await waitFor(() => expect(document.body.textContent).toMatch(/XLM:\s*1\.234,5/), SLOW);
  });

  it('gemerktes Konto gibt es im Netz nicht: Meine Positionen zeigt den Hinweis statt endlos zu laden (LP-Runde 26.11.)', async () => {
    hoisted.submit.mockImplementation(async () => { throw new Error('Konto nicht gefunden'); });
    await mountWithLastAccount(G, '/trading/pools');
    await waitFor(() => expect(document.querySelector('[data-testid="account-gate"]')).not.toBeNull(), SLOW);
    expect(document.body.textContent).toContain('Konto noch nicht aktiviert');
    expect(document.body.textContent).not.toContain('Positionen werden geladen');
    expect(document.querySelector('input.wallet-input')?.value).toBe(G);
  });

  it('Gegenprobe: ohne gemerktes Konto wird nichts geladen', async () => {
    await mountWithLastAccount('');
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(document.querySelector('input.wallet-input')?.value).toBe('');
  });
});
