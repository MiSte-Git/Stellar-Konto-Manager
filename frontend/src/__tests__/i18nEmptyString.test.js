// i18next 27: returnEmptyString ist standardmaessig false. SKM setzt es auf true, damit absichtlich leere Texte
// (Quiz-Hinweise, Lernbereich) leer bleiben und nicht auf Fallback oder Schluessel springen.
import i18n from '../i18n.js';
import deQuiz from '../locales/de/quiz.json';

describe('i18n leere Texte', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('ein absichtlich leerer Text bleibt leer', () => {
    expect(deQuiz.l4.q3.hint).toBe('');
    expect(i18n.options.returnEmptyString).toBe(true);
    expect(i18n.t('quiz:l4.q3.hint')).toBe('');
  });

  it('ein fehlender Schluessel liefert weiter den Schluessel', () => {
    expect(i18n.t('quiz:gibtEsNicht.xyz')).toBe('gibtEsNicht.xyz');
  });
});
