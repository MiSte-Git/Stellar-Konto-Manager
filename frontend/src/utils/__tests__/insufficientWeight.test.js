import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import i18n from '../../i18n.js';
import { formatErrorForUi } from '../formatErrorForUi.js';

// Buendel 2 (27.11.): Der Text zu multisig.insufficientWeight hat Platzhalter {{required}} und {{current}}.
// Jede Stelle, die den Fehler wirft, muss die Werte mitgeben, sonst steht {{required}} woertlich in der Meldung.
describe('insufficientWeight mit Werten', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  const t = i18n.t.bind(i18n);

  it('Meldung zeigt die Gewichte statt der Platzhalter', () => {
    const err = Object.assign(new Error('submitTransaction.failed:multisig.insufficientWeight'), { required: 3, current: 1 });
    const text = formatErrorForUi(t, err);
    expect(text).toContain('Benötigt: 3, vorhanden: 1');
    expect(text).not.toContain('{{');
  });

  it('Gegenprobe: ohne Werte bleiben die Platzhalter stehen', () => {
    expect(formatErrorForUi(t, new Error('submitTransaction.failed:multisig.insufficientWeight'))).toContain('{{required}}');
  });

  it('keine Stelle wirft den Fehler ohne Werte', () => {
    const cwd = globalThis.process.cwd();
    const root = existsSync(`${cwd}/src/i18n.js`) ? `${cwd}/src` : `${cwd}/frontend/src`;
    const offenders = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const p = `${dir}/${name}`;
        if (name === 'node_modules' || name === '__tests__' || name === 'locales') continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(jsx?|tsx?)$/.test(name)) {
          const src = readFileSync(p, 'utf8');
          // new Error('...insufficientWeight') ohne Object.assign davor
          for (const m of src.matchAll(/(Object\.assign\(\s*)?new Error\([^)]*multisig\.?'?\s*\+?\s*'?\.?insufficientWeight'\)/g)) {
            if (!m[1]) offenders.push(p.slice(root.length + 1));
          }
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
