// B2b: Einzahlen/Abheben auf DialogShell. X statt Text-Knopf, Escape wie Schliessen, gesperrt mit closeDisabled; liegt
// der alte Secret-Key-Dialog (z-50) darueber, behandelt er Escape selbst und der Rahmen bleibt offen.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import LiquidityDialogShell, { BTN_PRIMARY, BTN_SECONDARY } from '../LiquidityDialogShell.jsx';
import { btnClass } from '../../ui/buttonStyles.js';

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });

describe('LiquidityDialogShell', () => {
  it('Dialog mit Titel, X und Escape schliessen', () => {
    const onClose = vi.fn();
    wrap(<LiquidityDialogShell title="Einzahlen" onClose={onClose} testId="lq">x</LiquidityDialogShell>);
    expect(screen.getByRole('dialog', { name: 'Einzahlen' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dialog-x'));
    esc();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closeDisabled sperrt X und Escape', () => {
    const onClose = vi.fn();
    wrap(<LiquidityDialogShell title="Einzahlen" onClose={onClose} closeDisabled>x</LiquidityDialogShell>);
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    esc();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('alter Secret-Key-Dialog darueber: Escape geht an ihn, der Rahmen bleibt offen (Gegenprobe ohne ihn)', () => {
    const onClose = vi.fn();
    const legacy = vi.fn();
    window.addEventListener('keydown', legacy);
    try {
      const { rerender } = wrap(
        <LiquidityDialogShell title="Einzahlen" onClose={onClose}>
          <div className="fixed inset-0 z-50">Secret</div>
        </LiquidityDialogShell>,
      );
      esc();
      expect(onClose).not.toHaveBeenCalled();
      expect(legacy).toHaveBeenCalledTimes(1);
      rerender(<I18nextProvider i18n={i18n}><LiquidityDialogShell title="Einzahlen" onClose={onClose}>x</LiquidityDialogShell></I18nextProvider>);
      esc();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', legacy);
    }
  });

  it('Knopf-Klassen kommen aus buttonStyles', () => {
    expect(BTN_PRIMARY).toBe(btnClass('primary'));
    expect(BTN_SECONDARY).toBe(btnClass('secondary'));
  });
});
