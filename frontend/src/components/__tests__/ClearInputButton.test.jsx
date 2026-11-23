import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { existsSync } from 'node:fs';
import i18n from '../../i18n.js';
import ClearInputButton from '../ClearInputButton.jsx';

describe('ClearInputButton', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });

  it('ist beschriftet, loest nicht als Submit aus und ruft onClick', () => {
    const onClick = vi.fn();
    render(<I18nextProvider i18n={i18n}><ClearInputButton onClick={onClick} /></I18nextProvider>);
    const button = screen.getByRole('button', { name: 'Eingabe löschen' });
    expect(button).toHaveAttribute('title', 'Eingabe löschen');
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('absolute', 'right-1', 'rounded-full', 'w-7', 'h-7', 'md:w-6', 'md:h-6', 'bg-gray-300', 'hover:bg-red-500');
    // Review CA-4: im Dunkelmodus eigener Kreis statt hellgrau.
    expect(button).toHaveClass('dark:bg-gray-600', 'dark:text-gray-200');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('gibt den Fokus nach dem Loeschen ins Feld zurueck (Review CA-4)', () => {
    function Field() {
      const [value, setValue] = useState('abc');
      return (
        <div className="relative">
          <input aria-label="Feld" value={value} onChange={(e) => setValue(e.target.value)} />
          {value ? <ClearInputButton onClick={() => setValue('')} /> : null}
        </div>
      );
    }
    render(<I18nextProvider i18n={i18n}><Field /></I18nextProvider>);
    const button = screen.getByRole('button', { name: 'Eingabe löschen' });
    button.focus();
    fireEvent.click(button);
    expect(screen.getByLabelText('Feld').value).toBe('');
    expect(screen.queryByRole('button', { name: 'Eingabe löschen' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Feld'));
  });

  it('Gegenprobe: ohne Feld im Rahmen kein Fehler, onClick laeuft', () => {
    const onClick = vi.fn();
    render(<I18nextProvider i18n={i18n}><div><ClearInputButton onClick={onClick} /></div></I18nextProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Eingabe löschen' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

// Stufe C mit Review CA-1 und CA-5: Feld-X nur ueber ClearInputButton, an jeder bekannten Stelle,
// und das Feld hat rechts genug Platz (pr-9) fuer den Knopf.
describe('ClearInputButton: einheitlich verwendet', () => {
  // import.meta.url ist unter jsdom keine file-URL: Wurzel aus dem Startverzeichnis (frontend/ oder Repo-Wurzel).
  const cwd = globalThis.process.cwd();
  const root = existsSync(`${cwd}/src/components/ClearInputButton.jsx`) ? `${cwd}/src` : `${cwd}/frontend/src`;
  const read = (rel) => readFileSync(`${root}/${rel}`, 'utf8');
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

  // Knopf mit "absolute" in seinen Attributen, dessen einziger Inhalt ein X-Zeichen ist. Der Inhalt ist der Text
  // nach dem letzten ">" vor </button> (Attribute duerfen "=>" enthalten).
  const findFieldX = (src) => [...src.matchAll(/<button\b[\s\S]*?<\/button>/g)].some(([block]) => {
    const content = block.match(/>([^<>]*)<\/button>$/);
    if (!content || !/^\s*(×|✕|✖|&times;|x|X)\s*$/.test(content[1])) return false;
    return /\babsolute\b/.test(block.slice(0, block.length - content[0].length + 1));
  });

  it('kein eigener Knopf, der absolut im Feld sitzt und nur ein X zeigt (ausser ClearInputButton)', () => {
    const offenders = [];
    for (const p of sourceFiles()) {
      if (p.endsWith('/ClearInputButton.jsx')) continue;
      const src = readFileSync(p, 'utf8');
      if (findFieldX(src)) offenders.push(p.slice(root.length + 1));
    }
    expect(offenders).toEqual([]);
  });

  it('Gegenprobe: der Waechter erkennt die alte Form, auch mit Template-Literal und anderer Reihenfolge', () => {
    const old = '<button type="button" className={`rounded-full absolute right-1.5 ${x}`} onClick={f}>\n  &times;\n</button>';
    expect(findFieldX(old)).toBe(true);
    // Pfeilfunktion im onClick (enthaelt ">") wie im alten main.jsx.
    expect(findFieldX('<button className="absolute right-1 rounded-full" onClick={() => { a(); b(); }}>\n  ×\n</button>')).toBe(true);
    expect(findFieldX('<button className="ml-2" onClick={() => x()}>×</button>')).toBe(false);
  });

  const expected = {
    'main.jsx': 1,
    'components/CompareTrustlines.jsx': 1,
    'components/trading/AccountTokenList.jsx': 1,
    'components/trading/AssetSearchForm.jsx': 1,
    'components/trading/AssetPickerField.jsx': 1,
    'pages/BalancePage.jsx': 2,
    'pages/WalletHome.jsx': 1,
    'pages/SendPaymentPage.jsx': 3,
  };

  it('jede bekannte Stelle nutzt ClearInputButton (Anzahl je Datei)', () => {
    for (const [file, count] of Object.entries(expected)) {
      expect([file, (read(file).match(/<ClearInputButton\b/g) || []).length]).toEqual([file, count]);
    }
    const users = sourceFiles()
      .filter((p) => !p.endsWith('/ClearInputButton.jsx') && /<ClearInputButton\b/.test(readFileSync(p, 'utf8')))
      .map((p) => p.slice(root.length + 1))
      .sort();
    expect(users).toEqual(Object.keys(expected).sort());
  });

  it('Felder mit ClearInputButton haben rechts pr-9, kein schmaleres pr-* (Review CA-1)', () => {
    for (const file of Object.keys(expected)) {
      const src = read(file);
      expect([file, src.match(/\bpr-[1-8]\b/g)?.filter((c) => c !== 'pr-2') || []]).toEqual([file, []]);
      expect([file, (src.match(/\bpr-9\b/g) || []).length >= expected[file]]).toEqual([file, true]);
    }
  });
});
