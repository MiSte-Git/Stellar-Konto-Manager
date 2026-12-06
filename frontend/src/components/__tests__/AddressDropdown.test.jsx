// Adressfeld (Wunsch Michael 26.11.): eine Suchleiste fuer Historie und Konten-Liste. Historie zuerst, dann die
// Konten-Liste ohne Doppelte; ohne Treffer in beiden erscheint nichts. Der fruehere Extraknopf mit eigener Suchleiste
// (AccountListPicker) ist entfernt. Uebernommen aus dessen Tests: Markierungen, C-Adresse, Escape im Dialog.
import React, { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';

vi.mock('../../utils/stellar/accountUtils.js', () => ({
  isTestnetAccount: vi.fn(async () => false),
}));

import i18n from '../../i18n.js';
import AddressDropdown from '../AddressDropdown.jsx';
import MultisigConfigForm from '../multisig/MultisigConfigForm.jsx';

const LS_KEY = 'stm_trusted_wallets';
const ADDR_MAIN = 'GAQ6JRJ4IUIXUVZRMGYUGUXFUHYYBRQTWFON4IZEHRS2RY4FCPTEEMWE';
const ADDR_OLD = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const ADDR_TEST = 'GBZVTOY3PQOEQHYOUMBBCTLHQ3SO2RHJ2LDKXZC4EVNCNBY3L6YSWAW6';
const ADDR_C = 'CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR';

function seedWallets(wallets) {
  localStorage.setItem(LS_KEY, JSON.stringify({ wallets }));
}

function Field({ onSelect, onChange, options = [], includeAccountList = true, onClearOptions, onRemoveOption }) {
  const [value, setValue] = useState('');
  return (
    <AddressDropdown
      value={value}
      onChange={(v) => { setValue(v); onChange?.(v); }}
      onSelect={onSelect ? (v) => { setValue(v); onSelect(v); } : undefined}
      options={options}
      onClearOptions={onClearOptions}
      onRemoveOption={onRemoveOption}
      includeAccountList={includeAccountList}
      inputProps={{ 'data-testid': 'addr-input' }}
    />
  );
}

function renderWithI18n(ui) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

const input = () => screen.getByTestId('addr-input');
const type = (text) => fireEvent.change(input(), { target: { value: text } });
const historySection = () => screen.queryByTestId('address-suggestions-history');
const accountSection = () => screen.queryByTestId('address-suggestions-accounts');

describe('AddressDropdown: Historie und Konten-Liste in einer Suche', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('kein Extraknopf und keine zweite Suchleiste mehr', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} />);
    fireEvent.focus(input());
    expect(screen.queryByRole('button', { name: 'Aus Konten-Liste wählen' })).toBeNull();
    expect(screen.queryByPlaceholderText('Nach Label oder Adresse filtern')).toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });

  it('leeres Feld: Historie zuerst, dann die Konten-Liste, beide mit Ueberschrift', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Hauptkonto', isTestnet: false },
      { address: ADDR_TEST, label: 'Spielwiese', isTestnet: true },
    ]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    fireEvent.focus(input());
    const box = screen.getByTestId('address-suggestions');
    const sections = [...box.querySelectorAll('[role="group"]')];
    expect(sections.map((s) => s.getAttribute('data-testid'))).toEqual(['address-suggestions-history', 'address-suggestions-accounts']);
    expect(within(historySection()).getByText('Verlauf')).toBeTruthy();
    expect(within(historySection()).getByText('Alt')).toBeTruthy();
    expect(within(accountSection()).getByText('Konten-Liste')).toBeTruthy();
    expect(within(accountSection()).getByText('Hauptkonto')).toBeTruthy();
    expect(within(accountSection()).getByText('Spielwiese')).toBeTruthy();
    expect(within(accountSection()).getByText('(Testnet)')).toBeTruthy();
  });

  it('der getippte Text filtert beide Abschnitte; was in der Historie steht, erscheint nicht doppelt', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Hauptkonto' },
      { address: ADDR_OLD, label: 'Altes Konto' },
    ]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Altes Konto' }]} />);
    fireEvent.focus(input());
    expect(within(accountSection()).queryByText(ADDR_OLD)).toBeNull();
    type('haupt');
    expect(historySection()).toBeNull();
    expect(within(accountSection()).getByText('Hauptkonto')).toBeTruthy();
    type('GD5K');
    expect(within(historySection()).getByText('Altes Konto')).toBeTruthy();
    expect(accountSection()).toBeNull();
    type('gaq6');
    expect(within(accountSection()).getByText('Hauptkonto')).toBeTruthy();
  });

  it('nur in der Konten-Liste gefunden: Treffer erscheint, ohne Historie', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    fireEvent.focus(input());
    type('Hauptkonto');
    expect(historySection()).toBeNull();
    expect(screen.getAllByTestId('address-suggestion-account')).toHaveLength(1);
  });

  it('in beiden nichts gefunden: keine Liste, auch kein Verlauf-loeschen-Knopf', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    const onClearOptions = vi.fn();
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} onClearOptions={onClearOptions} />);
    fireEvent.focus(input());
    expect(screen.getByText('Verlauf dieses Feldes löschen')).toBeTruthy();
    type('nichts');
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    expect(screen.queryByText('Verlauf dieses Feldes löschen')).toBeNull();
  });

  it('Verlauf loeschen nur bei leerem Feld, nie in einer gefilterten Ansicht (AF-9)', () => {
    const onClearOptions = vi.fn();
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }, { value: ADDR_MAIN }]} onClearOptions={onClearOptions} />);
    fireEvent.focus(input());
    type('Alt');
    expect(screen.getByText('Alt')).toBeTruthy();
    expect(screen.queryByText('Verlauf dieses Feldes löschen')).toBeNull();
    type('');
    fireEvent.click(screen.getByText('Verlauf dieses Feldes löschen'));
    expect(onClearOptions).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(input());
  });

  it('Verlaufseintrag ohne Label: Label und Foederation aus der Konten-Liste, auffindbar, nicht doppelt (AF-1)', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Tresor', federation: 'tresor*example.com' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_MAIN }]} />);
    fireEvent.focus(input());
    type('tresor');
    expect(within(historySection()).getByText('Tresor')).toBeTruthy();
    expect(accountSection()).toBeNull();
    type('example.com');
    expect(within(historySection()).getByText(ADDR_MAIN)).toBeTruthy();
  });

  it('Verlauf ueber die Foederationsadresse deckt das Konto ab: nicht doppelt in der Konten-Liste', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Tresor', federation: 'tresor*example.com' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: 'tresor*example.com' }]} />);
    fireEvent.focus(input());
    expect(within(historySection()).getByText('Tresor')).toBeTruthy();
    expect(accountSection()).toBeNull();
  });

  it('Marken aus der Konten-Liste auch am Verlaufseintrag (AF-2)', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Gehackt', compromised: true },
      { address: ADDR_OLD, label: 'Stillgelegt', deactivated: true },
    ]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_MAIN }, { value: ADDR_OLD }]} />);
    fireEvent.focus(input());
    expect(within(historySection()).getByText('kompromittiert')).toBeTruthy();
    expect(within(historySection()).getByText('deaktiviert')).toBeTruthy();
    expect(accountSection()).toBeNull();
  });

  it('Konten-Liste auf ein Netz beschraenkt, wenn accountListNetwork gesetzt ist (AF-8)', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Haupt', isTestnet: false },
      { address: ADDR_TEST, label: 'Spielwiese', isTestnet: true },
    ]);
    const { unmount } = renderWithI18n(<AddressDropdown value="" onChange={() => {}} options={[]} includeAccountList accountListNetwork="TESTNET" inputProps={{ 'data-testid': 'addr-input' }} />);
    fireEvent.focus(input());
    expect(within(accountSection()).getByText('Spielwiese')).toBeTruthy();
    expect(within(accountSection()).queryByText('Haupt')).toBeNull();
    unmount();
    renderWithI18n(<AddressDropdown value="" onChange={() => {}} options={[]} includeAccountList accountListNetwork="PUBLIC" inputProps={{ 'data-testid': 'addr-input' }} />);
    fireEvent.focus(input());
    expect(within(accountSection()).getByText('Haupt')).toBeTruthy();
    expect(within(accountSection()).queryByText('Spielwiese')).toBeNull();
  });

  it('im Testnet stehen markierte Testnet-Konten zuerst, im Mainnet bleibt die Reihenfolge (Michael 06.12.)', () => {
    const ADDR_TEST2 = 'GCZLMFGOQMVLH352AAUEBUBATMKM7OB6GUTJQ47DOXJDYUYKXDJEZQ7B';
    seedWallets([
      { address: ADDR_MAIN, label: 'Haupt', isTestnet: false },
      { address: ADDR_TEST, label: 'Spielwiese', isTestnet: true },
      { address: ADDR_OLD, label: 'Alt' },
    ]);
    const options = [
      { value: ADDR_C, label: 'Vertrag' },
      { value: ADDR_TEST2, label: 'Testverlauf', isTestnet: true },
    ];
    const labels = (section) => within(section).getAllByRole('button').map((b) => b.textContent).filter((x) => /Haupt|Spielwiese|Alt|Vertrag|Testverlauf/.test(x));
    const order = (section, names) => {
      const text = labels(section).join('|');
      return names.map((n) => text.indexOf(n));
    };
    try {
      localStorage.setItem('SKM_NETWORK', 'TESTNET');
      const { unmount } = renderWithI18n(<Field options={options} />);
      fireEvent.focus(input());
      const [test, haupt, alt] = order(accountSection(), ['Spielwiese', 'Haupt', 'Alt']);
      expect(test).toBeGreaterThanOrEqual(0);
      expect(test).toBeLessThan(haupt);
      expect(haupt).toBeLessThan(alt);
      const [tv, vertrag] = order(historySection(), ['Testverlauf', 'Vertrag']);
      expect(tv).toBeLessThan(vertrag);
      unmount();

      // Gegenprobe Mainnet: Reihenfolge wie gespeichert
      localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      renderWithI18n(<Field options={options} />);
      fireEvent.focus(input());
      const [haupt2, test2] = order(accountSection(), ['Haupt', 'Spielwiese']);
      expect(haupt2).toBeLessThan(test2);
      const [vertrag2, tv2] = order(historySection(), ['Vertrag', 'Testverlauf']);
      expect(vertrag2).toBeLessThan(tv2);
    } finally {
      localStorage.removeItem('SKM_NETWORK');
    }
  });

  it('Eintraege mit publicKey statt address werden gezeigt, ohne Adresse ausgelassen', () => {
    seedWallets([{ publicKey: ADDR_MAIN, label: 'Alt-Format' }, { label: 'Ohne Adresse' }]);
    renderWithI18n(<Field onSelect={() => {}} />);
    fireEvent.focus(input());
    expect(within(accountSection()).getByText('Alt-Format')).toBeTruthy();
    expect(screen.queryByText('Ohne Adresse')).toBeNull();
  });

  it('Verlauf ohne onSelect faellt auf onChange zurueck', () => {
    const onChange = vi.fn();
    renderWithI18n(<Field onChange={onChange} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    fireEvent.focus(input());
    fireEvent.click(screen.getByText('Alt'));
    expect(onChange).toHaveBeenLastCalledWith(ADDR_OLD);
  });

  it('ohne includeAccountList nur die Historie, ohne Ueberschrift und ohne unbenannte Gruppe (Gegenprobe, AF-12)', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} includeAccountList={false} />);
    fireEvent.focus(input());
    expect(accountSection()).toBeNull();
    expect(screen.queryByText('Verlauf')).toBeNull();
    expect(screen.getByText('Alt')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('Gruppen sind ueber ihre Ueberschrift benannt', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    fireEvent.focus(input());
    expect(screen.getByRole('group', { name: 'Verlauf' })).toBe(historySection());
    expect(screen.getByRole('group', { name: 'Konten-Liste' })).toBe(accountSection());
  });

  it('Wahl aus der Konten-Liste geht an onSelect und schliesst die Liste; ohne onSelect an onChange', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    const onSelect = vi.fn();
    const { unmount } = renderWithI18n(<Field onSelect={onSelect} />);
    fireEvent.focus(input());
    fireEvent.click(screen.getByText('Hauptkonto'));
    expect(onSelect).toHaveBeenCalledWith(ADDR_MAIN);
    expect(input().value).toBe(ADDR_MAIN);
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    unmount();
    const onChange = vi.fn();
    renderWithI18n(<Field onChange={onChange} />);
    fireEvent.focus(input());
    fireEvent.click(screen.getByText('Hauptkonto'));
    expect(onChange).toHaveBeenCalledWith(ADDR_MAIN);
  });

  it('Wahl aus der Historie und Entfernen eines Eintrags; mousedown nimmt dem Feld nicht den Fokus', () => {
    const onSelect = vi.fn();
    const onRemoveOption = vi.fn();
    renderWithI18n(<Field onSelect={onSelect} options={[{ value: ADDR_OLD, label: 'Alt' }]} onRemoveOption={onRemoveOption} />);
    fireEvent.focus(input());
    const entry = screen.getByText('Alt').closest('button');
    expect(fireEvent.mouseDown(entry)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Aus Verlauf entfernen' }));
    expect(onRemoveOption).toHaveBeenCalledWith(expect.objectContaining({ value: ADDR_OLD }));
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(entry);
    expect(onSelect).toHaveBeenCalledWith(ADDR_OLD);
  });

  it('markiert kompromittierte und deaktivierte Konten, bleibt waehlbar', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Gehackt', compromised: true },
      { address: ADDR_OLD, label: 'Stillgelegt', deactivated: true },
    ]);
    const onSelect = vi.fn();
    renderWithI18n(<Field onSelect={onSelect} />);
    fireEvent.focus(input());
    expect(screen.getByText('kompromittiert')).toBeTruthy();
    expect(screen.getByText('deaktiviert')).toBeTruthy();
    fireEvent.click(screen.getByText('Gehackt'));
    expect(onSelect).toHaveBeenCalledWith(ADDR_MAIN);
  });

  // Review B-2: eine selbst eingetragene C-Adresse erscheint nie wie ein normales Konto
  it('kennzeichnet eine C-Adresse in der Konten-Liste als Contract, G-Adressen nicht', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Haupt' },
      { address: ADDR_C, label: 'Vertrag' },
    ]);
    renderWithI18n(<Field />);
    fireEvent.focus(input());
    const items = screen.getAllByTestId('address-suggestion-account');
    const withC = items.find((o) => o.textContent.includes(ADDR_C));
    const withG = items.find((o) => o.textContent.includes(ADDR_MAIN));
    expect(within(withC).getByTestId('address-kind-contract')).toHaveTextContent('Contract');
    expect(within(withG).queryByTestId('address-kind-contract')).toBeNull();
  });
});

describe('AddressDropdown: Tastatur und Fokus (AF-4 bis AF-7)', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  const navButtons = () => [...screen.getByTestId('address-suggestions').querySelectorAll('[data-suggestion-nav="row"]')];

  it('Vorschlaege liegen nicht in der Tab-Reihenfolge', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} onRemoveOption={() => {}} onClearOptions={() => {}} />);
    fireEvent.focus(input());
    const buttons = screen.getByTestId('address-suggestions').querySelectorAll('button');
    expect(buttons.length).toBeGreaterThan(2);
    for (const b of buttons) expect(b).toHaveAttribute('tabindex', '-1');
  });

  it('Pfeil runter oeffnet und springt in die Liste; Pfeile wandern; Pfeil hoch am Anfang zurueck ins Feld', async () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    act(() => { input().focus(); });
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'ArrowDown' });
      await new Promise((r) => setTimeout(r, 0));
    });
    const [first, second] = navButtons();
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement).toBe(navButtons().at(-1));
    fireEvent.keyDown(document.activeElement, { key: 'Home' });
    fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(input());
  });

  it('Wahl per Tastatur: Fokus zurueck ins Feld, Liste zu; Klick ins Feld oeffnet wieder', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    const onSelect = vi.fn();
    renderWithI18n(<Field onSelect={onSelect} />);
    act(() => { input().focus(); });
    const item = screen.getByText('Hauptkonto').closest('button');
    act(() => { item.focus(); });
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledWith(ADDR_MAIN);
    expect(document.activeElement).toBe(input());
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    type('');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    fireEvent.click(input());
    expect(screen.getByTestId('address-suggestions')).toBeTruthy();
  });

  it('Entfernen per x laesst den Fokus im Feld', () => {
    const onRemoveOption = vi.fn();
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} onRemoveOption={onRemoveOption} />);
    act(() => { input().focus(); });
    const remove = screen.getByRole('button', { name: 'Aus Verlauf entfernen' });
    act(() => { remove.focus(); });
    fireEvent.click(remove);
    expect(onRemoveOption).toHaveBeenCalled();
    expect(document.activeElement).toBe(input());
  });

  it('Escape auf einem Vorschlag schliesst die Liste und kehrt ins Feld zurueck', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<Field onSelect={() => {}} />);
    act(() => { input().focus(); });
    const item = screen.getByText('Hauptkonto').closest('button');
    act(() => { item.focus(); });
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it('Fokus verlaesst das Feld (Tab): Liste schliesst; Wechsel in die Liste laesst sie offen', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<><Field onSelect={() => {}} /><button type="button">weiter</button></>);
    act(() => { input().focus(); });
    const item = screen.getByText('Hauptkonto').closest('button');
    fireEvent.blur(input(), { relatedTarget: item });
    expect(screen.getByTestId('address-suggestions')).toBeTruthy();
    fireEvent.blur(input(), { relatedTarget: screen.getByRole('button', { name: 'weiter' }) });
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
  });

  it('Feld mit Konto: Oeffnen per Klick oder Pfeil zeigt die ganze Liste, erst Tippen filtert (Michael 26.11.)', async () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Hauptkonto' },
      { address: ADDR_TEST, label: 'Spielwiese' },
    ]);
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }]} />);
    act(() => { input().focus(); });
    fireEvent.click(screen.getByText('Hauptkonto'));
    expect(input().value).toBe(ADDR_MAIN);
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
    fireEvent.click(input());
    expect(within(historySection()).getByText('Alt')).toBeTruthy();
    expect(within(accountSection()).getByText('Hauptkonto')).toBeTruthy();
    expect(within(accountSection()).getByText('Spielwiese')).toBeTruthy();
    // Klick in die offene Liste aendert den Filter nicht; Tippen filtert.
    type('Spiel');
    expect(historySection()).toBeNull();
    expect(within(accountSection()).queryByText('Hauptkonto')).toBeNull();
    fireEvent.click(input());
    expect(within(accountSection()).queryByText('Hauptkonto')).toBeNull();
    // Schliessen und per Pfeil wieder oeffnen: wieder alles.
    fireEvent.keyDown(input(), { key: 'Escape' });
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'ArrowDown' });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(within(accountSection()).getByText('Hauptkonto')).toBeTruthy();
    expect(within(historySection()).getByText('Alt')).toBeTruthy();
  });

  it('Pfeil runter springt zeilenweise ueber das x; Pfeil rechts/links wechselt zum x, Entf entfernt', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    const onRemoveOption = vi.fn();
    renderWithI18n(<Field onSelect={() => {}} options={[{ value: ADDR_OLD, label: 'Alt' }, { value: ADDR_TEST, label: 'Test' }]} onRemoveOption={onRemoveOption} />);
    act(() => { input().focus(); });
    const rowAlt = screen.getByText('Alt').closest('button');
    const rowTest = screen.getByText('Test').closest('button');
    act(() => { rowAlt.focus(); });
    fireEvent.keyDown(rowAlt, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowTest);
    fireEvent.keyDown(rowTest, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rowAlt);
    fireEvent.keyDown(rowAlt, { key: 'ArrowRight' });
    const removeAlt = document.activeElement;
    expect(removeAlt).toHaveAttribute('aria-label', 'Aus Verlauf entfernen');
    // Vom x aus geht Pfeil runter in die naechste Zeile, nicht zum naechsten x.
    fireEvent.keyDown(removeAlt, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowTest);
    fireEvent.keyDown(rowTest, { key: 'ArrowRight' });
    fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(rowTest);
    fireEvent.keyDown(rowTest, { key: 'Delete' });
    expect(onRemoveOption).toHaveBeenCalledWith(expect.objectContaining({ value: ADDR_TEST }));
  });

  it('disabled: keine Liste', () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto' }]);
    renderWithI18n(<AddressDropdown value="" onChange={() => {}} options={[]} includeAccountList disabled inputProps={{ 'data-testid': 'addr-input' }} />);
    fireEvent.focus(input());
    fireEvent.click(input());
    expect(screen.queryByTestId('address-suggestions')).toBeNull();
  });

  it('ein ref aus inputProps erreicht das Eingabefeld', () => {
    const ref = React.createRef();
    renderWithI18n(<AddressDropdown value="" onChange={() => {}} options={[]} inputProps={{ ref, 'data-testid': 'addr-input' }} />);
    expect(ref.current).toBe(input());
  });
});

describe('MultisigConfigForm signer warnings', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('warns for compromised and deactivated signers from the Konten-Liste', () => {
    seedWallets([
      { address: ADDR_MAIN, label: 'Gehackt', compromised: true, isTestnet: false },
      { address: ADDR_OLD, label: 'Stillgelegt', deactivated: true, isTestnet: false },
      { address: ADDR_TEST, label: 'Ok', isTestnet: false },
    ]);
    renderWithI18n(
      <MultisigConfigForm
        signers={[{ key: ADDR_MAIN, weight: 1 }, { key: ADDR_OLD, weight: 1 }, { key: ADDR_TEST, weight: 1 }]}
      />
    );
    expect(screen.getAllByText(/als kompromittiert markiert/)).toHaveLength(1);
    expect(screen.getAllByText(/als deaktiviert markiert/)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Aus Konten-Liste wählen' })).toBeNull();
  });
});

// Review DF-6/DF-7: Escape in einer offenen Liste schliesst nur die Liste, nicht den umgebenden Dialog
// (DialogShell, z. B. Sammelzahlung). Echte Komponenten, kein Stub.
describe('AddressDropdown im Dialog: Escape', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  async function renderInDialog(onClose, options) {
    const { default: DialogShell } = await import('../ui/DialogShell.jsx');
    return renderWithI18n(
      <DialogShell title="Sammelzahlung" onClose={onClose}>
        <AddressDropdown
          value=""
          onChange={() => {}}
          options={options}
          includeAccountList
          inputProps={{ 'data-testid': 'addr-input' }}
        />
      </DialogShell>,
    );
  }

  it('offene Historie: Escape schliesst nur die Liste; danach schliesst Escape den Dialog', async () => {
    const onClose = vi.fn();
    await renderInDialog(onClose, [{ value: ADDR_OLD, label: 'Alt' }]);
    fireEvent.focus(input());
    expect(screen.getByText('Alt')).toBeTruthy();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByText('Alt')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offene Konten-Liste ohne Historie: Escape schliesst nur die Liste', async () => {
    seedWallets([{ address: ADDR_MAIN, label: 'Hauptkonto', isTestnet: false }]);
    const onClose = vi.fn();
    await renderInDialog(onClose, []);
    fireEvent.focus(input());
    expect(screen.getByText('Hauptkonto')).toBeTruthy();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByText('Hauptkonto')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
