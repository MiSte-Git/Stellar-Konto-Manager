import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import i18n from '../../i18n.js';

// Buendel 1 (26.11.): Platzhalter von Adressfeldern kommen aus common:addressPlaceholder.*, nicht hart im Code
// (vorher u. a. englisch e.g., GBZVTOY... in Trustlines vergleichen).
describe('Adressfeld-Platzhalter ueber i18n', () => {
  const cwd = globalThis.process.cwd();
  const root = existsSync(`${cwd}/src/components/ClearInputButton.jsx`) ? `${cwd}/src` : `${cwd}/frontend/src`;
  const sourceFiles = () => {
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = `${dir}/${name}`;
        if (name === 'node_modules' || name === '__tests__' || name === 'locales') continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(jsx?|tsx?)$/.test(name) && !/\.test\./.test(name)) files.push(p);
      }
    };
    walk(root);
    return files;
  };

  // Fester Platzhalter als String oder String-Ausdruck, der mit G... oder e.g., G beginnt oder user*domain enthaelt.
  const HARD = /placeholder=(?:"|\{\s*['"`])(?:G(?:\.\.\.|…)|e\.g\.,?\s*G|[^"'`]*user\*domain)/;

  it('kein Adressfeld mit festem Platzhalter im Code', () => {
    const offenders = sourceFiles().filter((p) => HARD.test(readFileSync(p, 'utf8'))).map((p) => p.slice(root.length + 1));
    expect(offenders).toEqual([]);
  });

  it('Gegenprobe: der Waechter erkennt die alten Formen, nicht aber t() und CODE:G...', () => {
    expect(HARD.test('placeholder="G..."')).toBe(true);
    expect(HARD.test('placeholder="e.g., GBZVTOY..."')).toBe(true);
    expect(HARD.test('placeholder="G... oder user*domain"')).toBe(true);
    expect(HARD.test("placeholder={'G… (Issuer)'}")).toBe(true);
    expect(HARD.test("placeholder={t('common:addressPlaceholder.account')}")).toBe(false);
    expect(HARD.test('placeholder="CODE:G..."')).toBe(false);
  });

  it('bekannte Stellen nutzen die Keys', () => {
    const uses = (rel, key) => readFileSync(`${root}/${rel}`, 'utf8').split(`t('common:addressPlaceholder.${key}')`).length - 1;
    expect(uses('components/CompareTrustlines.jsx', 'account')).toBe(1);
    expect(uses('components/SettingsPanel.jsx', 'account')).toBe(1);
    expect(uses('components/wallet/BatchPaymentDialog.jsx', 'account')).toBe(1);
    expect(uses('pages/PracticePage.jsx', 'account')).toBe(1);
    expect(uses('pages/PracticePage.jsx', 'issuer')).toBe(1);
    expect(uses('pages/SendPaymentPage.jsx', 'accountOrFederation')).toBe(1);
  });

  it('DE-Texte vorhanden', async () => {
    await i18n.changeLanguage('de');
    expect(i18n.t('common:addressPlaceholder.account')).toBe('G...');
    expect(i18n.t('common:addressPlaceholder.accountOrFederation')).toBe('G... oder user*domain');
    expect(i18n.t('common:addressPlaceholder.issuer')).toBe('G... (Issuer)');
  });
});
