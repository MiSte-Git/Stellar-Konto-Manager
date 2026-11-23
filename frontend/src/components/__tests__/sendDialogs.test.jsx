// Stufe B2a (Bestaetigen und Senden auf DialogShell): Fokus auf Abbrechen, Sperre waehrend der Aktion, Escape wie Abbrechen.
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import ConfirmationModal, { CONFIRM_STALL_MS } from '../ConfirmationModal.jsx';
import ConfirmActionModal from '../trading/ConfirmActionModal.jsx';
import { EMPTY_ASSET_FACTS } from '../trading/assetSearchUtils.js';

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });
const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';

function confirmationProps(overrides = {}) {
  return {
    confirmAction: vi.fn(async () => {}),
    setShowConfirm: vi.fn(),
    setError: vi.fn(),
    setSourceSecret: vi.fn(),
    setShowSecretKey: vi.fn(),
    setIsLoading: vi.fn(),
    setResults: vi.fn(),
    isLoading: false,
    ...overrides,
  };
}

describe('ConfirmationModal (Trustlines loeschen)', () => {
  it('Fokus auf Abbrechen, Ja rot rechts; Escape wirkt wie Abbrechen und leert das Secret', () => {
    const props = confirmationProps();
    wrap(<ConfirmationModal {...props} />);
    const actions = screen.getByTestId('dialog-actions').querySelectorAll('button');
    expect(actions[0].textContent).toBe(i18n.t('common:option.cancel'));
    expect(actions[1].textContent).toBe(i18n.t('common:option.yes'));
    expect(actions[1].className).toContain('bg-red-600');
    expect(document.activeElement).toBe(actions[0]);
    esc();
    expect(props.setShowConfirm).toHaveBeenCalledWith(false);
    expect(props.setSourceSecret).toHaveBeenCalledWith('');
    expect(props.confirmAction).not.toHaveBeenCalled();
  });

  it('waehrend des Loeschens: X, Escape und Abbrechen gesperrt, ein zweiter Klick auf Ja loest nichts aus', async () => {
    let finish;
    const props = confirmationProps({ confirmAction: vi.fn(() => new Promise((resolve) => { finish = resolve; })) });
    wrap(<ConfirmationModal {...props} />);
    const yes = screen.getByRole('button', { name: i18n.t('common:option.yes') });
    await act(async () => { fireEvent.click(yes); fireEvent.click(yes); });
    expect(props.confirmAction).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: i18n.t('common:option.cancel') })).toHaveAttribute('aria-disabled', 'true');
    esc();
    expect(props.setShowConfirm).not.toHaveBeenCalled();
    expect(props.setSourceSecret).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    expect(props.setShowConfirm).toHaveBeenCalledWith(false);
  });

  it('DC-2: haengt die Aktion, darf man nach CONFIRM_STALL_MS schliessen; Ja bleibt gesperrt (Gegenprobe davor)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const props = confirmationProps({ confirmAction: vi.fn(() => new Promise(() => {})) });
      wrap(<ConfirmationModal {...props} />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:option.yes') })); });
      await act(async () => { vi.advanceTimersByTime(CONFIRM_STALL_MS - 1); });
      expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByTestId('confirmation-stalled')).toBeNull();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(screen.getByTestId('confirmation-stalled')).toBeInTheDocument();
      expect(screen.getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
      expect(screen.getByRole('button', { name: i18n.t('common:option.yes') })).toBeDisabled();
      esc();
      expect(props.setShowConfirm).toHaveBeenCalledWith(false);
      expect(props.setSourceSecret).toHaveBeenCalledWith('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('DC-6: nennt die betroffenen Trustlines, ab 11 mit Hinweis auf die weiteren', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ assetCode: `T${i}`, assetIssuer: ISSUER }));
    wrap(<ConfirmationModal {...confirmationProps()} items={items} />);
    const box = screen.getByTestId('confirmation-items');
    expect(box.textContent).toContain(i18n.t('common:option.confirm.affectedTrustlines', { count: 12 }));
    expect(box.querySelectorAll('li')).toHaveLength(10);
    expect(box.textContent).toContain(`T0 ${ISSUER}`);
    expect(box.textContent).toContain(i18n.t('common:option.confirm.affectedMore', { count: 2 }));
  });

  it('Ja fuehrt die Aktion aus und schliesst danach', async () => {
    const props = confirmationProps();
    wrap(<ConfirmationModal {...props} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: i18n.t('common:option.yes') })); });
    expect(props.confirmAction).toHaveBeenCalledTimes(1);
    expect(props.setIsLoading.mock.calls).toEqual([[true], [false]]);
    expect(props.setShowConfirm).toHaveBeenCalledWith(false);
  });
});

describe('ConfirmActionModal (Trading-Pruefansicht)', () => {
  it('Fokus auf Abbrechen, Escape und X rufen onCancel, nie onConfirm', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const foo = new Asset('FOO', ISSUER);
    wrap(
      <ConfirmActionModal
        kind="swap" onCancel={onCancel} onConfirm={onConfirm}
        selectedAsset={{ assetCode: 'FOO', assetIssuer: ISSUER }} swapAmount="10"
        swapPreview={{ path: { destination_amount: '20', path: [] } }} swapSourceLabel="XLM" swapDestinationLabel="FOO"
        minimumDestinationAmount="19" swapSlippage="1" swapDirection="xlm-to-token" swapSourceAsset={Asset.native()}
        swapDestinationAsset={foo} quoteDetails={null} assetFacts={EMPTY_ASSET_FACTS} targetAssetFacts={EMPTY_ASSET_FACTS}
        targetStellarAsset={foo} selectedAssetFactsTitleKey="trading:assetSearch.swapPreview.factsTitle"
        ratioFormatter={() => ''} formatQuoteAge={() => ''} formatPercent={() => ''}
      />,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: i18n.t('common:option.cancel') }));
    // Enter wirkt im Browser auf den fokussierten Knopf; der ist Abbrechen. jsdom loest bei Enter keinen Klick aus,
    // deshalb wird der fokussierte Knopf direkt geklickt.
    fireEvent.click(document.activeElement);
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('ConfirmActionModal: alle Arten mit Fokus auf Abbrechen', () => {
  const base = {
    selectedAsset: { assetCode: 'FOO', assetIssuer: ISSUER }, trustlineLimitAmount: '', trustlineLimit: '',
    trustlineReserveSummary: null, amountFormatter: { format: (v) => String(v) }, assetFacts: EMPTY_ASSET_FACTS,
    targetAssetFacts: EMPTY_ASSET_FACTS, swapRouteStatus: '', swapAmount: '1', swapPreview: { path: { destination_amount: '1', path: [] } },
    swapSourceLabel: 'XLM', swapDestinationLabel: 'FOO', minimumDestinationAmount: '1', swapSlippage: '1', swapDirection: 'xlm-to-token',
    swapSourceAsset: Asset.native(), swapDestinationAsset: new Asset('FOO', ISSUER), targetStellarAsset: new Asset('FOO', ISSUER),
    quoteDetails: null, selectedAssetFactsTitleKey: 'trading:assetSearch.swapPreview.factsTitle',
    ratioFormatter: () => '', formatQuoteAge: () => '', formatPercent: () => '',
    pendingOfferAction: { type: 'create', selling: Asset.native(), buying: new Asset('FOO', ISSUER), amount: '1', price: '1' },
  };
  it.each([['trustline'], ['trustlineSwap'], ['offer']])('%s: Fokus auf Abbrechen, Escape ruft onCancel', (kind) => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    wrap(<ConfirmActionModal kind={kind} onCancel={onCancel} onConfirm={onConfirm} {...base} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: i18n.t('common:option.cancel') }));
    esc();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
