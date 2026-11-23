// Stufe B2c: Multisig- und sonstige Dialoge auf DialogShell. Fokus, Schliesswege, Sperren und Freigabe nach Zeit.
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import MultisigPrepareDialog from '../MultisigPrepareDialog.jsx';
import MultisigResultDialog from '../multisig/MultisigResultDialog.jsx';
import MultisigSigningOptions from '../multisig/MultisigSigningOptions.jsx';
import QrScanDialog from '../wallet/QrScanDialog.jsx';
import { useStallRelease } from '../ui/useStallRelease.js';

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });

describe('MultisigPrepareDialog', () => {
  it('Schliessen statt Abbrechen, mit Fokus; X und Escape schliessen', () => {
    const onClose = vi.fn();
    wrap(<MultisigPrepareDialog open onClose={onClose} hash="h" xdr="AAAA" summary={{ items: [] }} />);
    const close = screen.getByTestId('dialog-actions').querySelector('button');
    expect(close.textContent).toBe(i18n.t('common:close'));
    expect(document.activeElement).toBe(close);
    expect(screen.queryByRole('button', { name: i18n.t('common:option.cancel') })).toBeNull();
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('MultisigResultDialog', () => {
  it('Fokus auf Schliessen, Zurueck links daneben, Escape schliesst', () => {
    const onClose = vi.fn();
    const onBack = vi.fn();
    wrap(<MultisigResultDialog type="xdr" xdr="AAAA" onClose={onClose} onBack={onBack} />);
    const buttons = screen.getByTestId('dialog-actions').querySelectorAll('button');
    expect([...buttons].map((b) => b.textContent)).toEqual([i18n.t('common:option.back'), i18n.t('common:close')]);
    expect(document.activeElement).toBe(buttons[1]);
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe('MultisigSigningOptions', () => {
  it('Erklaerdialog darueber: Escape schliesst nur ihn, nicht die Auswahl', () => {
    const onCancel = vi.fn();
    wrap(<MultisigSigningOptions open choice="job" onChoiceChange={() => {}} onProceed={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('multisig:confirm.options.infoButton') }));
    expect(screen.getByTestId('multisig-signing-options-info')).toBeInTheDocument();
    esc();
    expect(screen.queryByTestId('multisig-signing-options-info')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    // Gegenprobe: das naechste Escape bricht die Auswahl ab.
    esc();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('QrScanDialog', () => {
  it('Escape und X wie Abbrechen', async () => {
    const onClose = vi.fn();
    wrap(<QrScanDialog onResult={() => null} onClose={onClose} />);
    await screen.findByRole('dialog', { name: i18n.t('wallet:qrScan.title') });
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('useStallRelease', () => {
  it('erst nach ms frei, sofort zurueck, wenn busy endet (Gegenprobe kurz davor)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { result, rerender } = renderHook(({ busy }) => useStallRelease(busy, 1000), { initialProps: { busy: true } });
      act(() => { vi.advanceTimersByTime(999); });
      expect(result.current).toBe(false);
      act(() => { vi.advanceTimersByTime(1); });
      expect(result.current).toBe(true);
      rerender({ busy: false });
      expect(result.current).toBe(false);
      rerender({ busy: true });
      expect(result.current).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
