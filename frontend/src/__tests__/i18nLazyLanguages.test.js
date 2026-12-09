import { vi } from 'vitest';

const load = vi.hoisted(() => vi.fn());
vi.mock('../localeResources.js', () => ({ loadLocaleResources: load }));

const locales = {
  de: { common: { title: 'Deutsch', fallback: 'Nur Deutsch' }, menu: { help: 'Hilfe' } },
  en: { common: { title: 'English' } },
  fr: { common: { title: 'Français' }, glossary: { pageTitle: 'Glossaire' } },
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  load.mockReset();
  load.mockImplementation(async (language) => locales[language]);
});

describe('SKM-17: Sprachressourcen', () => {
  it('hat beim ersten Zugriff die gespeicherte Sprache samt Fallback für die Direktseite bereit', async () => {
    localStorage.setItem('i18nextLng', 'fr-CH');
    const { default: i18n } = await import('../i18n.js');

    expect(load.mock.calls).toEqual([['de'], ['fr']]);
    expect(i18n.t('glossary:pageTitle')).toBe('Glossaire');
    expect(i18n.t('common:fallback')).toBe('Nur Deutsch');
    expect(i18n.t('glossary:help')).toBe('Hilfe');
    expect(document.documentElement.lang).toBe('fr');
    expect(i18n.hasResourceBundle('en', 'common')).toBe(false);
  });

  it('startet bei einem nicht ladbaren gespeicherten Bundle mit dem Standard', async () => {
    localStorage.setItem('i18nextLng', 'fr');
    load.mockImplementation(async (lang) => {
      if (lang === 'fr') throw new Error('Offline');
      return locales[lang];
    });

    const { default: i18n } = await import('../i18n.js');
    expect(i18n.t('title')).toBe('Deutsch');
    expect(load.mock.calls).toEqual([['de'], ['fr']]);
  });

  it('speichert einen Sprachwechsel erst nach erfolgreichem Nachladen', async () => {
    const { default: i18n } = await import('../i18n.js');
    expect(load.mock.calls).toEqual([['de']]);
    const pending = Promise.withResolvers();
    load.mockReturnValueOnce(pending.promise);
    const change = i18n.changeLanguage('en');

    expect(i18n.t('title')).toBe('Deutsch');
    expect(localStorage.getItem('i18nextLng')).toBeNull();
    pending.resolve(locales.en);
    await change;
    expect(i18n.t('title')).toBe('English');
    expect(localStorage.getItem('i18nextLng')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('behält die aktive Sprache bei einem Ladefehler und erlaubt einen neuen Versuch', async () => {
    localStorage.setItem('i18nextLng', 'en');
    const { default: i18n } = await import('../i18n.js');
    const failure = new Error('Offline');
    load.mockRejectedValueOnce(failure);
    const callback = vi.fn();
    await i18n.changeLanguage('fr', callback);

    expect(callback).toHaveBeenCalledWith(failure, expect.any(Function));
    expect(i18n.t('title')).toBe('English');
    expect(localStorage.getItem('i18nextLng')).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    await i18n.changeLanguage('fr');
    expect(i18n.t('title')).toBe('Français');
  });

  it('behält bei unterschiedlich schnellen Antworten die letzte Auswahl', async () => {
    const { default: i18n } = await import('../i18n.js');
    const slowEnglish = Promise.withResolvers();
    load.mockReturnValueOnce(slowEnglish.promise);
    const earlier = i18n.changeLanguage('en');
    await i18n.changeLanguage('fr');
    slowEnglish.resolve(locales.en);
    await earlier;

    expect(i18n.t('title')).toBe('Français');
    expect(localStorage.getItem('i18nextLng')).toBe('fr');
    expect(document.documentElement.lang).toBe('fr');
  });

  it('lädt Ressourcen für Import und Export unabhängig von der Oberflächensprache', async () => {
    const { default: i18n, loadLanguageResources } = await import('../i18n.js');
    await Promise.all([loadLanguageResources('fr'), loadLanguageResources('fr')]);

    expect(load.mock.calls).toEqual([['de'], ['fr']]);
    expect(i18n.getResourceBundle('fr', 'glossary')).toEqual(locales.fr.glossary);
    expect(i18n.language).toBe('de');
    expect(localStorage.getItem('i18nextLng')).toBeNull();
  });
});
