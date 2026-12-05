import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import SigningStatus from '../SigningStatus.jsx';
import { hintPosition } from '../signingHintPosition.js';
import { publishActiveAccount } from '../../../utils/appNavigation.js';
import { hasSessionSecrets, setSessionSecrets } from '../../../utils/sessionSecrets.js';

const ACCOUNT = 'GAQ6JRJ4IUIXUVZRMGYUGUXFUHYYBRQTWFON4IZEHRS2RY4FCPTEEMWE';
const OTHER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const SECRET = 'SDAIDSY2LAXR5HPEJ2CKWQ3QV67VPYLXB6C2ATBY3J7VRKT6YD7SYV6Y';

function renderIt(props) {
  return render(
    <I18nextProvider i18n={i18n}>
      <SigningStatus {...props} />
    </I18nextProvider>
  );
}

describe('SigningStatus', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('de');
  });

  beforeEach(() => {
    sessionStorage.clear();
    act(() => publishActiveAccount(''));
  });

  it('rendert nichts ohne geladenes Konto', () => {
    renderIt();
    expect(screen.queryByTestId('signing-status')).toBeNull();
  });

  it('zeigt Nur ansehen ohne Secret und keinen Sperren-Button', () => {
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'viewOnly');
    expect(screen.getByTestId('signing-status-live')).toHaveTextContent('Nur ansehen');
    // Unter sm nur das Symbol (Kopfzeile passt auf 360 px, 04.12.); vorgelesen wird der Name des Knopfs (XD-38)
    const visible = screen.getByTestId('signing-status-chip').querySelector('span.hidden.sm\\:inline');
    expect(visible).toHaveTextContent('Nur ansehen');
    expect(visible).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('signing-status-lock')).toBeNull();
  });

  it('Netzwechsel: ein auf Testnet gemerkter Key zeigt auf Mainnet Nur ansehen, zurueck wieder Signieren moeglich', async () => {
    localStorage.setItem('SKM_NETWORK', 'TESTNET');
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    await act(async () => { await setSessionSecrets(ACCOUNT, { [ACCOUNT]: SECRET }); });
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'canSign');

    act(() => {
      localStorage.setItem('SKM_NETWORK', 'PUBLIC');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' }));
    });
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'viewOnly');

    act(() => {
      localStorage.setItem('SKM_NETWORK', 'TESTNET');
      window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' }));
    });
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'canSign');
    localStorage.removeItem('SKM_NETWORK');
  });

  it('wechselt auf Signieren moeglich nach dem Change-Event und sperrt alle Konten', async () => {
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    // setSessionSecrets feuert das Change-Event selbst, kein manueller Dispatch noetig
    await act(async () => {
      await setSessionSecrets(ACCOUNT, { [ACCOUNT]: SECRET, [OTHER]: SECRET });
      await setSessionSecrets(OTHER, { [OTHER]: SECRET });
    });
    const chip = screen.getByTestId('signing-status-chip');
    expect(chip).toHaveAttribute('data-state', 'canSign');
    expect(chip).toHaveTextContent('Signieren möglich');
    expect(chip).toHaveTextContent('2');
    // Kein title mehr, der Hinweis kommt aus dem Feld (XD-44)
    expect(chip).not.toHaveAttribute('title');

    fireEvent.click(screen.getByTestId('signing-status-lock'));
    expect(hasSessionSecrets(ACCOUNT)).toBe(false);
    expect(hasSessionSecrets(OTHER)).toBe(false);
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'viewOnly');
    expect(screen.getByTestId('signing-status-live')).toHaveTextContent('Gesperrt');
    expect(screen.getByRole('button', { name: 'Gesperrt' })).toBe(screen.getByTestId('signing-status-chip'));
    expect(screen.queryByTestId('signing-status-lock')).toBeNull();
    // XD-49: Der Sperren-Knopf ist weg, der Fokus steht auf dem Chip statt auf body
    expect(document.activeElement).toBe(screen.getByTestId('signing-status-chip'));
  });

  it('zeigt Signieren moeglich, wenn der eigene Key unter einem Multisig-Konto gemerkt wurde', async () => {
    renderIt();
    await act(async () => { await setSessionSecrets(OTHER, { [ACCOUNT]: SECRET }); });
    act(() => publishActiveAccount(ACCOUNT));
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'canSign');
  });

  it('sendet den Kontowechsel als { publicKey }, wie das Secret-Event', () => {
    const seen = [];
    const handler = (e) => seen.push(e.detail);
    window.addEventListener('stm:activeAccountChanged', handler);
    act(() => publishActiveAccount(ACCOUNT));
    window.removeEventListener('stm:activeAccountChanged', handler);
    expect(seen).toEqual([{ publicKey: ACCOUNT }]);
  });

  it('bietet Sperren an, wenn nur ein anderes Konto Secrets hat', async () => {
    renderIt();
    await act(async () => { await setSessionSecrets(OTHER, { [OTHER]: SECRET }); });
    act(() => publishActiveAccount(ACCOUNT));
    expect(screen.getByTestId('signing-status-chip')).toHaveAttribute('data-state', 'viewOnly');
    expect(screen.getByTestId('signing-status-lock')).toBeInTheDocument();
  });

  it('XD-38: Screenreader hoeren den vollen Zustand, nicht die Kurzform', async () => {
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    expect(screen.getByRole('button', { name: 'Nur ansehen' })).toBe(screen.getByTestId('signing-status-chip'));
    await act(async () => { await setSessionSecrets(ACCOUNT, { [ACCOUNT]: SECRET }); });
    const chip = screen.getByRole('button', { name: 'Signieren möglich' });
    expect(chip).toBe(screen.getByTestId('signing-status-chip'));
    expect(screen.getByRole('status')).toHaveTextContent(/^Signieren möglich$/);
    // Die Kurzform ist nur sichtbar, nicht vorgelesen
    expect(chip.querySelector('span.hidden.sm\\:inline')).toHaveAttribute('aria-hidden', 'true');
  });

  it('XD-38: der Chip oeffnet per Tippen ein Hinweisfeld; Escape und Tippen daneben schliessen es', async () => {
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    await act(async () => { await setSessionSecrets(ACCOUNT, { [ACCOUNT]: SECRET }); });
    const chip = screen.getByTestId('signing-status-chip');
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    const hint = screen.getByTestId('signing-status-hint');
    expect(chip).toHaveAttribute('aria-controls', hint.id);
    expect(hint).toHaveTextContent('Signieren möglich');
    expect(hint).toHaveTextContent('nach 15 Minuten ohne Aktivität');
    expect(hint.textContent).not.toContain(SECRET);
    fireEvent.keyDown(chip, { key: 'Escape' });
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByTestId('signing-status-hint')).toBeInTheDocument();
    // Tippen in das Feld laesst es offen, daneben schliesst es
    fireEvent.pointerDown(screen.getByTestId('signing-status-hint'));
    expect(screen.getByTestId('signing-status-hint')).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
  });

  it('XD-44: Hinweisfeld schliesst, wenn der Fokus den Status verlaesst, und bei Escape ueberall', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <SigningStatus />
        <button type="button" data-testid="outside">Weiter</button>
      </I18nextProvider>
    );
    act(() => publishActiveAccount(ACCOUNT));
    await act(async () => { await setSessionSecrets(ACCOUNT, { [ACCOUNT]: SECRET }); });
    const chip = screen.getByTestId('signing-status-chip');
    const lock = screen.getByTestId('signing-status-lock');
    const outside = screen.getByTestId('outside');

    // Ohne offenes Feld keine Beschreibung; offen haengt der Hinweis am Chip
    expect(chip).not.toHaveAttribute('aria-describedby');
    fireEvent.click(chip);
    const hint = screen.getByTestId('signing-status-hint');
    expect(chip).toHaveAttribute('aria-describedby', hint.id);

    // Gegenprobe: Fokus auf Sperren bleibt im Status, Feld bleibt offen
    fireEvent.blur(chip, { relatedTarget: lock });
    expect(screen.getByTestId('signing-status-hint')).toBeInTheDocument();
    // Fokus in die Seite: Feld zu
    fireEvent.blur(lock, { relatedTarget: outside });
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
    expect(chip).toHaveAttribute('aria-expanded', 'false');

    // Escape am document schliesst, Fokus ausserhalb bleibt, wo er ist
    fireEvent.click(chip);
    expect(screen.getByTestId('signing-status-hint')).toBeInTheDocument();
    outside.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
    expect(document.activeElement).toBe(outside);

    // Escape mit Fokus im Feld: zu, Fokus zurueck auf den Chip
    fireEvent.click(chip);
    act(() => screen.getByTestId('signing-status-hint').focus());
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(screen.queryByTestId('signing-status-hint')).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('XD-38: Hinweisfeld bleibt im Fenster, auch wenn der Chip links steht (E2E 360 px)', () => {
    renderIt();
    act(() => publishActiveAccount(ACCOUNT));
    const chip = screen.getByTestId('signing-status-chip');
    chip.getBoundingClientRect = () => ({ left: 52, right: 92, top: 10, bottom: 46, width: 40, height: 36 });
    const vw = document.documentElement.clientWidth;
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 360 });
    try {
      fireEvent.click(chip);
      const hint = screen.getByTestId('signing-status-hint');
      const left = parseFloat(hint.style.left);
      const width = parseFloat(hint.style.width);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + width).toBeLessThanOrEqual(352);
      expect(hint.style.top).toBe('50px');
    } finally {
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: vw });
    }
  });

  it('hintPosition: rechtsbuendig zum Chip, begrenzt aufs Fenster', () => {
    expect(hintPosition({ left: 52, right: 92, bottom: 46 }, 360)).toEqual({ top: '50px', left: '8px', width: '256px' });
    expect(hintPosition({ left: 300, right: 340, bottom: 46 }, 360)).toEqual({ top: '50px', left: '84px', width: '256px' });
    expect(hintPosition({ left: 900, right: 1000, bottom: 46 }, 1280)).toEqual({ top: '50px', left: '744px', width: '256px' });
    expect(hintPosition({ left: 10, right: 50, bottom: 46 }, 200)).toEqual({ top: '50px', left: '8px', width: '184px' });
  });
});
