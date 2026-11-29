import { act, fireEvent, waitFor } from '@testing-library/react';

// Review AB-2 (Variante a): Konto- und Netzwechsel im Kopf laufen mit Navigationswaechter erst nach Trotzdem
// verlassen; bei Bleiben bleiben Netz, Konto und Seite. Eigene Datei: main.jsx mountet beim Import selbst.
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

const headerCheckbox = () => document.querySelector('.wallet-input')?.closest('form')?.querySelector('input[type="checkbox"]');
const headerInput = () => document.querySelector('.wallet-input');
const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';

// Startseite mit Kopf; ein Waechter steht fuer einen laufenden Sendeweg (gleiche Modul-Instanz wie main.jsx)
async function mountHomeWithGuard() {
  window.localStorage.clear();
  window.localStorage.setItem('SKM_NET_INIT', '1');
  window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  window.history.replaceState({}, '', '/');
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  await act(async () => { await import('../main.jsx'); });
  i18n = (await import('../i18n.js')).default;
  await act(async () => { await i18n.changeLanguage('de'); });
  await waitFor(() => expect(headerInput()).not.toBeNull(), SLOW);
  const guard = await import('../utils/navigationGuard.js');
  return guard.registerNavigationGuard('Vorgang laeuft.');
}

describe('Kopf: Konto- und Netzwechsel mit Waechter', () => {
  let unregister;
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
  });
  afterEach(() => { unregister?.(); unregister = null; vi.restoreAllMocks(); });

  it('Netzwechsel: Bleiben laesst das Netz; Trotzdem verlassen wechselt', async () => {
    unregister = await mountHomeWithGuard();
    expect(headerCheckbox().checked).toBe(true);
    await act(async () => { fireEvent.click(headerCheckbox()); });
    await answerGuard(false);
    expect(window.localStorage.getItem('SKM_NETWORK')).toBe('TESTNET');
    expect(headerCheckbox().checked).toBe(true);

    await act(async () => { fireEvent.click(headerCheckbox()); });
    await answerGuard(true);
    await waitFor(() => expect(window.localStorage.getItem('SKM_NETWORK')).toBe('PUBLIC'), SLOW);
    expect(headerCheckbox().checked).toBe(false);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('Kontowechsel: Bleiben laesst das Konto, das Feld zeigt wieder das aktive Konto; Trotzdem verlassen laedt', async () => {
    unregister = await mountHomeWithGuard();
    await act(async () => { fireEvent.change(headerInput(), { target: { value: OTHER } }); });
    await act(async () => { fireEvent.submit(headerInput().closest('form')); });
    const callsAtStay = globalThis.fetch.mock.calls.length;
    await answerGuard(false);
    expect(headerInput().value).toBe('');
    expect(window.localStorage.getItem('SKM_LAST_ACCOUNT')).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(globalThis.fetch.mock.calls.slice(callsAtStay).some(([u]) => String(u).includes(OTHER))).toBe(false);

    await act(async () => { fireEvent.change(headerInput(), { target: { value: OTHER } }); });
    await act(async () => { fireEvent.submit(headerInput().closest('form')); });
    const callsBefore = globalThis.fetch.mock.calls.length;
    await answerGuard(true);
    // Trotzdem verlassen: das Konto wird aufgeloest und geladen (Abfrage an Horizon mit der Adresse)
    await waitFor(() => expect(globalThis.fetch.mock.calls.slice(callsBefore).some(([u]) => String(u).includes(OTHER))).toBe(true), SLOW);
    expect(headerInput().value).toBe(OTHER);
  });

  it('Gegenprobe: ohne Waechter wechselt das Netz sofort ohne Rueckfrage', async () => {
    const u = await mountHomeWithGuard();
    u();
    await act(async () => { fireEvent.click(headerCheckbox()); });
    await waitFor(() => expect(window.localStorage.getItem('SKM_NETWORK')).toBe('PUBLIC'), SLOW);
    expect(guardDialog()).toBeFalsy();
  });
});
