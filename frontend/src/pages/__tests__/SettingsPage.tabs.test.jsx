// Schritt 5 (07.12.): Einstellungen mit fuenf Bereichen als echte Tabs, Liste links ab md, Bereich in der URL.
import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import SettingsPage, { SETTINGS_TABS } from '../SettingsPage.jsx';
import { ACCOUNT_FREE_PAGES } from '../../config/mainNavigation.js';

function renderPage() {
  return render(<I18nextProvider i18n={i18n}><MemoryRouter><SettingsPage publicKey="" onBack={() => {}} /></MemoryRouter></I18nextProvider>);
}
const tab = (key) => screen.getByRole('tab', { name: i18n.t(`settings:tabs.${key}`) });

describe('SettingsPage: Bereiche', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
    window.history.replaceState(null, '', '/settings');
  });

  it('fuenf Tabs mit Rollen; genau einer ausgewaehlt und im Tab-Fokus; Panel benannt durch den Tab', () => {
    renderPage();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(SETTINGS_TABS.map((k) => i18n.t(`settings:tabs.${k}`)));
    expect(screen.getByRole('tablist')).toHaveAccessibleName(i18n.t('settings:aria.tabs'));
    expect(tab('general')).toHaveAttribute('aria-selected', 'true');
    expect(tabs.filter((t) => t.getAttribute('tabindex') === '0')).toEqual([tab('general')]);
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(i18n.t('settings:tabs.general'));
  });

  it('Allgemein: kein leerer Kasten mehr; Anzeige, Gebuehr und Multisig-Timeout stehen dort', () => {
    renderPage();
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent(i18n.t('settings:display.title'));
    expect(panel).toHaveTextContent(i18n.t('settings:fees.title'));
    expect(panel).toHaveTextContent(i18n.t('settings:multisig.timeoutTitle'));
    // Jeder Kasten hat Inhalt (frueher SettingsPanel mit allem ausgeschaltet)
    [...panel.querySelectorAll('div.rounded-sm.border')].forEach((box) => expect(box.textContent.trim()).not.toBe(''));
  });

  it('Klick wechselt den Bereich und schreibt ihn in die URL; Allgemein ohne Parameter', () => {
    renderPage();
    fireEvent.click(tab('learn'));
    expect(tab('learn')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(i18n.t('settings:scamSimulator.title'));
    expect(window.location.search).toBe('?tab=learn');
    fireEvent.click(tab('general'));
    expect(window.location.search).toBe('');
  });

  it('Bereich aus der URL; unbekannter Wert faellt auf Allgemein', () => {
    window.history.replaceState(null, '', '/settings?tab=networkExplorer');
    const { unmount } = renderPage();
    expect(tab('networkExplorer')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(i18n.t('settings:sections.explorer'));
    unmount();
    window.history.replaceState(null, '', '/settings?tab=quatsch');
    renderPage();
    expect(tab('general')).toHaveAttribute('aria-selected', 'true');
  });

  it('Pfeiltasten, Home und End wechseln Bereich und Fokus, auch ueber das Ende hinaus', () => {
    renderPage();
    tab('general').focus();
    fireEvent.keyDown(tab('general'), { key: 'ArrowDown' });
    expect(tab('data')).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(tab('data'));
    fireEvent.keyDown(tab('data'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tab('general'));
    fireEvent.keyDown(tab('general'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tab('learn'));
    fireEvent.keyDown(tab('learn'), { key: 'Home' });
    expect(document.activeElement).toBe(tab('general'));
    fireEvent.keyDown(tab('general'), { key: 'End' });
    expect(tab('learn')).toHaveAttribute('aria-selected', 'true');
  });

  it('Daten: Loeschen als Gefahr-Knopf, Export und Import neutral', () => {
    renderPage();
    fireEvent.click(tab('data'));
    expect(screen.getByRole('button', { name: i18n.t('settings:inputHistory.clearAll') }).className).toContain('bg-red-600');
    expect(screen.getByRole('button', { name: i18n.t('settings:export.button') }).className).not.toContain('bg-red-600');
  });

  it('Einstellungen zeigen keine Konto-Kopfzeile', () => {
    expect(ACCOUNT_FREE_PAGES).toContain('settings');
  });
});

// Fund Michael 18.12.2026 (Konsole): Explorer haben nach sanitizeExplorer nur key; die Liste nutzte exp.id als
// React-Key (undefined fuer alle) und der Standard-Abgleich lief ins Leere. Jetzt key, Standard einmal gewaehlt.
describe('SettingsPage: Explorer-Liste', () => {
  it('ohne Key-Warnung, genau ein Standard-Explorer ausgewaehlt', async () => {
    const { vi } = await import('vitest');
    window.history.replaceState(null, '', '/settings?tab=networkExplorer');
    window.localStorage.removeItem('stm.explorers');
    window.localStorage.removeItem('stm.defaultExplorer');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderPage();
      const radios = screen.getAllByRole('radio', { name: i18n.t('settings:explorer.setDefault') });
      expect(radios.length).toBeGreaterThan(1);
      expect(radios.filter((r) => r.checked)).toHaveLength(1);
      expect(err.mock.calls.some((c) => String(c[0]).includes('unique "key"'))).toBe(false);
    } finally {
      err.mockRestore();
    }
  });
});
