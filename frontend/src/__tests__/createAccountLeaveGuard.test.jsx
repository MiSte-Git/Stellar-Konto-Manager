import { act, fireEvent, waitFor } from '@testing-library/react';

// Review N21-3: Nach gesendeter Aktivierung fragt die App vor dem Verlassen von "Neues Konto
// erstellen" nach (Menue, Browser-Zurueck). Bleiben behaelt Seite und Secret Key, nach
// "Fertig, Key gesichert" wird nicht mehr gefragt. main.jsx mountet beim Import selbst.
// KS-9: Die Rueckfrage ist ein Dialog der App (NavigationGuardDialog), kein window.confirm.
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

describe('Neues Konto erstellen: Verlassen mit offenem Vermerk', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (
      String(url).startsWith('https://friendbot.stellar.org')
        ? new Response('{"hash":"fb"}', { status: 200 })
        : new Response('{}', { status: 200 })
    ));
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    guardTexts.length = 0;
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('Menuewechsel fragt nach; Abbrechen behaelt Seite und Key; Bestaetigen verlaesst', async () => {
    const { sec } = await mountOnCreateAccountWithActivation();
    const leaveText = i18n.t('multisigCreate:leaveGuard.confirm');

    await openView('feedback');
    // Dialog der App: Titel, Text der Seite, Anfangsfokus auf Bleiben
    await waitFor(() => expect(guardDialog()).toBeTruthy(), SLOW);
    const dlg = guardDialog();
    expect(dlg.textContent).toContain(i18n.t('common:navigationGuard.title'));
    expect(dlg.querySelector('[data-testid="navigation-guard-cancel"]').textContent).toBe(i18n.t('common:navigationGuard.stay'));
    expect(document.activeElement).toBe(dlg.querySelector('[data-testid="navigation-guard-cancel"]'));
    expect(confirmSpy).not.toHaveBeenCalled();
    // Escape heisst Bleiben
    await act(async () => { fireEvent.keyDown(document.activeElement, { key: 'Escape' }); });
    expect(guardDialog()).toBeFalsy();
    expect(pageRadio('TESTNET')).not.toBeNull();
    expect(byTestId('create-secret').textContent).toBe(sec);

    await openView('feedback');
    await answerGuard(false);
    expect(guardTexts).toEqual([leaveText]);
    expect(pageRadio('TESTNET')).not.toBeNull();
    expect(byTestId('create-secret').textContent).toBe(sec);

    await openView('feedback');
    expect(pageRadio('TESTNET')).not.toBeNull();
    await answerGuard(true);
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(document.body.textContent).not.toContain(sec);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('Browser-Zurueck innerhalb der App fragt nach; Abbrechen behaelt Seite, Key und URL', async () => {
    const { sec } = await mountOnCreateAccountWithActivation();
    // Browser geht zurueck auf eine eigene Route (unmountet sonst Main samt Seite)
    window.history.replaceState({}, '', '/quiz');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    // Eintrag sofort wiederhergestellt, waehrend der Dialog fragt
    expect(window.location.pathname).toBe('/');
    await answerGuard(false);
    expect(window.location.pathname).toBe('/');
    expect(pageRadio('TESTNET')).not.toBeNull();
    expect(byTestId('create-secret').textContent).toBe(sec);
    // Aufraeumen: Diese App-Instanz bleibt gemountet (main.jsx mountet selbst) und hoert
    // weiter auf stm:openMenu; ohne Abschluss fragte ihr Waechter im naechsten Test mit.
    await act(async () => { fireEvent.click(byTestId('create-activation-finish')); });
  });

  it('KS-2: nur erzeugte Schluessel: Menuewechsel fragt nach; nach Schluessel verwerfen ohne Nachfrage', async () => {
    const { sec } = await mountOnCreateAccountWithActivation({ activate: false });
    await openView('feedback');
    await answerGuard(false);
    expect(guardTexts).toEqual([i18n.t('multisigCreate:leaveGuard.confirmKeys')]);
    expect(pageRadio('TESTNET')).not.toBeNull();
    expect(byTestId('create-secret').textContent).toBe(sec);

    // Schluessel verwerfen (Rueckfrage bestaetigen), danach verlaesst der Menuewechsel direkt
    await act(async () => { fireEvent.click(byTestId('create-keys-discard')); });
    await act(async () => { fireEvent.click(byTestId('confirm-dialog-ok')); });
    expect(byTestId('create-secret')).toBeNull();
    await openView('feedback');
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(guardDialog()).toBeFalsy();
    expect(guardTexts).toHaveLength(1);
  });

  // Review C5-3: Vorbelegung (Spende) erst mit dem Wechsel, bei Bleiben unveraendert
  it('Spenden mit Rueckfrage: Bleiben laesst alles; Trotzdem verlassen verlaesst die Seite', async () => {
    const { sec } = await mountOnCreateAccountWithActivation({ activate: false });
    const donation = 'GBXKZ5LITZS5COXM5275MQCTRKEK5M2UVR3GARY35OKH32WUMVL67X7M';
    const hasDonation = () => Array.from(document.querySelectorAll('input')).some((i) => i.value === donation);
    await openView('donate');
    await answerGuard(false);
    expect(byTestId('create-secret').textContent).toBe(sec);
    expect(hasDonation()).toBe(false);
    await openView('donate');
    await answerGuard(true);
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(document.body.textContent).not.toContain(sec);
  });

  it('Gegenprobe: nach Fertig, Key gesichert verlaesst der Menuewechsel ohne Nachfrage', async () => {
    await mountOnCreateAccountWithActivation();
    await act(async () => { fireEvent.click(byTestId('create-activation-finish')); });
    await openView('feedback');
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(guardDialog()).toBeFalsy();
  });
  // KS-6: React-Router-Link im Footer von Main (Impressum) haengte die Seite ohne Rueckfrage aus
  const imprintLink = () => document.querySelector('a[href$="/legal"]');
  const clickLink = (a) => act(async () => {
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });

  it('KS-6: Impressum-Link fragt nach; Abbrechen behaelt Seite und Key; Bestaetigen navigiert', async () => {
    const { sec } = await mountOnCreateAccountWithActivation({ activate: false });
    expect(imprintLink()).not.toBeNull();

    await clickLink(imprintLink());
    await answerGuard(false);
    expect(guardTexts).toEqual([i18n.t('multisigCreate:leaveGuard.confirmKeys')]);
    expect(window.location.pathname).toBe('/');
    expect(pageRadio('TESTNET')).not.toBeNull();
    expect(byTestId('create-secret').textContent).toBe(sec);

    await clickLink(imprintLink());
    expect(window.location.pathname).toBe('/');
    await answerGuard(true);
    await waitFor(() => expect(window.location.pathname).toBe('/legal'), SLOW);
    await waitFor(() => expect(pageRadio('TESTNET')).toBeNull(), SLOW);
    expect(document.body.textContent).not.toContain(sec);
    expect(guardTexts).toHaveLength(2);
  });

  it('Gegenprobe: ohne Schluessel navigiert der Impressum-Link ohne Rueckfrage', async () => {
    const { sec } = await mountOnCreateAccountWithActivation({ activate: false });
    await act(async () => { fireEvent.click(byTestId('create-keys-discard')); });
    await act(async () => { fireEvent.click(byTestId('confirm-dialog-ok')); });
    expect(document.body.textContent).not.toContain(sec);

    await clickLink(imprintLink());
    await waitFor(() => expect(window.location.pathname).toBe('/legal'), SLOW);
    expect(guardDialog()).toBeFalsy();
  });
});
