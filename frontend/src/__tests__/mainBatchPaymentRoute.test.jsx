import { act, screen } from '@testing-library/react';

// Route /batch-payment (Review SZ-1, SZ-8): main.jsx zeigt die Sammelzahlung ohne geladenes Konto, ohne
// Wallet-Kopf, ohne AccountGate und ohne die Meldung Unbekannte Menueauswahl; die Seitenleiste markiert sie.
vi.mock('../pages/BatchPaymentPage.jsx', () => ({ default: () => <div data-testid="stub-batch-page" /> }));

vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const orig = await importOriginal();
  return (await import('../test/horizonMock.js')).withNetworkServer({
    ...orig,
    getHorizonServer: (...args) => {
      const server = orig.getHorizonServer(...args);
      server.ledgers = () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) });
      return server;
    },
  });
});

vi.setConfig({ testTimeout: 45000 });

describe('main.jsx: Sammelzahlung als eigene Seite', () => {
  it('Direktaufruf ohne Konto: Seite da, kein Wallet-Kopf, keine Fehlermeldung, Eintrag in der Seitenleiste markiert', async () => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NET_INIT', '1');
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    window.history.replaceState({}, '', '/batch-payment');
    document.body.innerHTML = '<div id="root"></div>';
    vi.resetModules();
    await act(async () => { await import('../main.jsx'); });

    await screen.findByTestId('stub-batch-page', {}, { timeout: 20000 });
    expect(window.location.pathname).toBe('/batch-payment');
    expect(document.body.textContent).not.toMatch(/Unbekannte Menüauswahl/);
    expect(document.querySelector('input.wallet-input')).toBeNull();
    const current = Array.from(document.querySelectorAll('[aria-current="page"]')).map((el) => el.textContent);
    expect(current.some((text) => /Sammelzahlung/.test(text))).toBe(true);
  });
});
