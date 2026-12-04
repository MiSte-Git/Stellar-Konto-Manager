// Die Sprache des Dokuments folgt der App-Sprache (gefunden 04.12. vor der Screenreader-Pruefung): sonst lesen
// Screenreader deutsche Texte mit englischer Aussprache, weil index.html fest lang=en hatte.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import i18n from '../i18n.js';

afterAll(async () => { await i18n.changeLanguage('de'); });

describe('lang am html-Element', () => {
  it('index.html startet mit der Standardsprache de', () => {
    const html = readFileSync(resolve(globalThis.process.cwd(), 'index.html'), 'utf8');
    expect(html).toMatch(/<html lang="de">/);
    expect(i18n.options.lng).toBe('de');
  });

  it('nach dem Start ist lang die aktuelle Sprache', async () => {
    await i18n.changeLanguage('de');
    expect(document.documentElement.getAttribute('lang')).toBe('de');
  });

  it('wechselt mit der Sprache der App', async () => {
    await i18n.changeLanguage('en');
    expect(document.documentElement.getAttribute('lang')).toBe('en');
    await i18n.changeLanguage('fr');
    expect(document.documentElement.getAttribute('lang')).toBe('fr');
    await i18n.changeLanguage('de');
    expect(document.documentElement.getAttribute('lang')).toBe('de');
  });
});
