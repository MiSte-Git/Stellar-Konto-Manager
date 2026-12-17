import { afterEach, describe, expect, it } from 'vitest';
import { HOME_ON_ACCOUNT_CHANGE, MANAGED_MENU_SELECTIONS, pathForMenuState, readMenuStateFromUrl } from '../mainMenuRoutes.js';

const ID = 'a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088';
const at = (path) => window.history.replaceState({}, '', path);

describe('mainMenuRoutes', () => {
  afterEach(() => at('/'));

  it('erkennt die Pool-Ansicht vor der Liste und die Liste weiter mit ?pool=', () => {
    at(`/trading/pools/${ID}`);
    expect(readMenuStateFromUrl()).toEqual({ menuSelection: 'liquidityPool', activeJobId: null, activeJobToken: null });
    at('/trading/pools/xyz');
    expect(readMenuStateFromUrl().menuSelection).toBe('liquidityPool');
    at('/trading/pools');
    expect(readMenuStateFromUrl().menuSelection).toBe('liquidityPools');
    at(`/trading/pools?pool=${ID}`);
    expect(readMenuStateFromUrl().menuSelection).toBe('liquidityPools');
    at('/');
    expect(readMenuStateFromUrl().menuSelection).toBeNull();
  });

  it('behaelt den Pfad der Pool-Ansicht und faellt sonst auf die Liste zurueck', () => {
    at(`/trading/pools/${ID}`);
    expect(pathForMenuState('liquidityPool', null)).toBe(`/trading/pools/${ID}`);
    at('/');
    expect(pathForMenuState('liquidityPool', null)).toBe('/trading/pools');
    expect(pathForMenuState('liquidityPools', null)).toBe('/trading/pools');
  });

  // Review SGG-9: Auf jedem erkannten Jobpfad faellt ein alter Parameter token weg, bevor ueber die ID entschieden wird,
  // auch bei ungueltiger ID (Jobliste). Uebrige Query und Anker bleiben, der Verlaufseintrag wird ersetzt: Zurueck fuehrt
  // nicht mehr zur Adresse mit Token.
  it.each([
    ['ungueltige ID', '/multisig/jobs/%20job-1%20', null],
    ['gueltige ID', '/multisig/jobs/job-1', 'job-1'],
  ])('SGG-9: %s mit ?token=: Token aus der Adresse, Rest bleibt, auch nach Zurueck', async (_n, path, id) => {
    at('/start');
    window.history.pushState({}, '', `${path}?token=TEST&x=1#anker`);
    const lengthBefore = window.history.length;
    const state = readMenuStateFromUrl();
    expect(state.menuSelection).toBe('multisigJobs');
    expect(state.activeJobId).toBe(id);
    expect(state.activeJobToken).toBeNull();
    expect(window.location.pathname).toBe(path);
    expect(window.location.search).toBe('?x=1');
    expect(window.location.hash).toBe('#anker');
    expect(window.history.length).toBe(lengthBefore);
    window.history.pushState({}, '', '/multisig/jobs');
    await new Promise((resolve) => {
      window.addEventListener('popstate', resolve, { once: true });
      window.history.back();
    });
    expect(window.location.pathname).toBe(path);
    expect(window.location.search).toBe('?x=1');
    expect(window.location.href).not.toContain('TEST');
  });

  it('SGG-9 Gegenprobe: andere Seiten behalten ?token=', () => {
    at('/settings?token=TEST');
    readMenuStateFromUrl();
    expect(window.location.search).toBe('?token=TEST');
  });

  it('fuehrt die Pool-Ansicht als URL-Ansicht und verlaesst sie bei Konto- oder Netzwechsel', () => {
    expect(MANAGED_MENU_SELECTIONS).toContain('liquidityPool');
    expect(HOME_ON_ACCOUNT_CHANGE).toContain('liquidityPool');
    expect(Object.isFrozen(HOME_ON_ACCOUNT_CHANGE)).toBe(true);
  });

  it('Sammelzahlung als eigene Ansicht mit Pfad, bleibt bei Konto- oder Netzwechsel (03.12.)', () => {
    at('/batch-payment');
    expect(readMenuStateFromUrl()).toEqual({ menuSelection: 'batchPayment', activeJobId: null, activeJobToken: null });
    expect(pathForMenuState('batchPayment', null)).toBe('/batch-payment');
    expect(MANAGED_MENU_SELECTIONS).toContain('batchPayment');
    expect(HOME_ON_ACCOUNT_CHANGE).not.toContain('batchPayment');
  });
});
