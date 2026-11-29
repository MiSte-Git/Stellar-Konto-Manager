import { act, fireEvent, waitFor } from '@testing-library/react';

// Review C5-3: Vormerkungen fuer die Zielansicht (stm:openMenu mit before) laufen in main.jsx erst
// mit dem Wechsel, bei Bleiben nie. Eigene Datei: main.jsx mountet beim Import selbst, und aeltere
// App-Instanzen aus anderen Tests wuerden dasselbe Ereignis ohne Waechter verarbeiten.
const hoisted = vi.hoisted(() => ({ existing: new Set() }));

vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const orig = await importOriginal();
  return (await import('../test/horizonMock.js')).withNetworkServer({
    ...orig,
    // Kein echter Horizon-Aufruf
    getHorizonServer: (...args) => {
      const server = orig.getHorizonServer(...args);
      server.ledgers = () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) });
      server.loadAccount = async (pk) => {
        if (hoisted.existing.has(pk)) return { accountId: () => pk };
        throw Object.assign(new Error('not found'), { response: { status: 404 } });
      };
      return server;
    },
  });
});

const SLOW = { timeout: 20000 };
vi.setConfig({ testTimeout: 45000 });

const pageRadio = (value) => document.querySelector(`input[name="network"][value="${value}"]`);
const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);
const buttonByText = (text) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent.trim() === text);
const openView = (id) => act(async () => { window.dispatchEvent(new CustomEvent('stm:openMenu', { detail: id })); });

let i18n;
let confirmSpy;

// Rueckfrage des Navigationswaechters (eigene Kennung, Review C5-2)
const guardDialog = () => document.querySelector('[data-testid="navigation-guard"]');
const guardTexts = [];
async function answerGuard(leave) {
  await waitFor(() => expect(guardDialog()).toBeTruthy(), SLOW);
  const dlg = guardDialog();
  guardTexts.push(dlg.querySelector('p')?.textContent || '');
  await act(async () => {
    fireEvent.click(dlg.querySelector(leave ? '[data-testid="navigation-guard-ok"]' : '[data-testid="navigation-guard-cancel"]'));
  });
  expect(guardDialog()).toBeFalsy();
}

async function mountOnCreateAccountWithActivation({ activate = true } = {}) {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
  i18n = (await import('../i18n.js')).default;
  await act(async () => { await i18n.changeLanguage('de'); });
  await openView('createAccount');
  await waitFor(() => expect(pageRadio('TESTNET')).not.toBeNull(), SLOW);

  await act(async () => { fireEvent.click(buttonByText(i18n.t('multisigCreate:generateKeys'))); });
  // Secret Key startet verborgen: fuer die Pruefungen anzeigen
  expect(byTestId('create-secret').textContent).not.toMatch(/^S/);
  await act(async () => { fireEvent.click(byTestId('create-secret-toggle')); });
  const sec = byTestId('create-secret').textContent;
  expect(sec).toMatch(/^S[A-Z2-7]{55}$/);
  if (!activate) return { sec };
  await act(async () => { fireEvent.click(byTestId('create-backup-confirm')); });
  await act(async () => { fireEvent.click(byTestId('create-activate')); });
  await waitFor(() => expect(byTestId('create-activation')).not.toBeNull(), SLOW);
  return { sec };
}

describe('Menuewechsel mit Vormerkung', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('before laeuft nicht nach Bleiben und genau einmal nach Trotzdem verlassen', async () => {
    const { sec } = await mountOnCreateAccountWithActivation({ activate: false });
    const before = vi.fn();
    const open = () => act(async () => {
      window.dispatchEvent(new CustomEvent('stm:openMenu', { detail: { id: 'feedback', before } }));
    });
    await open();
    await answerGuard(false);
    expect(before).not.toHaveBeenCalled();
    expect(byTestId('create-secret').textContent).toBe(sec);
    await open();
    await answerGuard(true);
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(before).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();

    // Gegenprobe ohne Waechter: before laeuft sofort mit dem Wechsel
    const before2 = vi.fn();
    await act(async () => { window.dispatchEvent(new CustomEvent('stm:openMenu', { detail: { id: 'settings', before: before2 } })); });
    expect(before2).toHaveBeenCalledTimes(1);
    expect(guardDialog()).toBeFalsy();
  });
});
