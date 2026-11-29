import {
  consumePendingMainView,
  consumePendingTrustlineAsset,
  getActiveRouteItemId,
  openAddTrustline,
  openMainView,
  resolveMainItemId,
  setMainMounted,
} from '../appNavigation.js';

describe('appNavigation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    consumePendingMainView();
  });

  it('ordnet Main-Ansichten Sidebar-Eintraegen zu', () => {
    expect(resolveMainItemId(null)).toBe('home');
    expect(resolveMainItemId('balance')).toBe('home');
    expect(resolveMainItemId('liquidityPool')).toBe('liquidityPools');
    expect(resolveMainItemId('deleteAll')).toBeNull();
    expect(resolveMainItemId('multisigJobs')).toBe('multisigJobs');
    expect(resolveMainItemId('gibtsNicht')).toBeNull();
  });

  it('erkennt eigene Routen', () => {
    expect(getActiveRouteItemId('/learn/scam-simulator')).toBe('scamSimulator');
    expect(getActiveRouteItemId('/discover')).toBe('discover');
    expect(getActiveRouteItemId('/quiz')).toBe('quiz');
    expect(getActiveRouteItemId('/story')).toBe('story');
    expect(getActiveRouteItemId('/glossar')).toBe('glossary');
    expect(getActiveRouteItemId('/legal')).toBe('legal');
    expect(getActiveRouteItemId('/')).toBeNull();
    expect(getActiveRouteItemId('/settings')).toBeNull();
  });

  it('oeffnet die Trustline-Seite und liefert das vorgemerkte Asset genau einmal, erst mit dem Wechsel', () => {
    setMainMounted(true);
    const handler = vi.fn();
    window.addEventListener('stm:openMenu', handler);
    openAddTrustline({ code: 'USD', issuer: 'GISSUER' });
    window.removeEventListener('stm:openMenu', handler);
    const detail = handler.mock.calls[0][0].detail;
    expect(detail.id).toBe('listAll');
    // Review C5-3: Main ruft before erst beim Wechsel; bei Bleiben bleibt nichts vorgemerkt
    expect(consumePendingTrustlineAsset()).toBeNull();
    detail.before();
    expect(consumePendingTrustlineAsset()).toEqual({ code: 'USD', issuer: 'GISSUER' });
    expect(consumePendingTrustlineAsset()).toBeNull();
    setMainMounted(false);
  });

  it('ohne Main: Trustline-Asset wird mit dem Wechsel zur Startroute vorgemerkt', () => {
    setMainMounted(false);
    window.history.replaceState({}, '', '/quiz');
    openAddTrustline({ code: 'USD', issuer: 'GISSUER' });
    expect(window.location.pathname).toBe('/');
    expect(consumePendingMainView()).toBe('listAll');
    expect(consumePendingTrustlineAsset()).toEqual({ code: 'USD', issuer: 'GISSUER' });
  });

  it('merkt die Ansicht vor, wenn Main nicht gemountet ist', () => {
    setMainMounted(false);
    window.history.replaceState({}, '', '/quiz');
    const handler = vi.fn();
    window.addEventListener('stm:openMenu', handler);
    openMainView('payments');
    window.removeEventListener('stm:openMenu', handler);
    expect(handler).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
    expect(consumePendingMainView()).toBe('payments');
    expect(consumePendingMainView()).toBeNull();
  });

  it('schliesst das Glossar-Overlay, bevor eine Ansicht geoeffnet wird', () => {
    setMainMounted(true);
    window.history.replaceState({}, '', '/glossar');
    const handler = vi.fn();
    window.addEventListener('stm:openMenu', handler);
    openMainView('compare');
    window.removeEventListener('stm:openMenu', handler);
    expect(window.location.pathname).toBe('/');
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].detail).toBe('compare');
    setMainMounted(false);
  });
});
