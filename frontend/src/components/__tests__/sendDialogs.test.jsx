// Stufe B2a (Bestaetigen und Senden auf DialogShell): Fokus auf Abbrechen, Sperre waehrend der Aktion, Escape wie Abbrechen.
// ConfirmationModal (Attrappe Trustlines vergleichen) entfernt mit TO-8; Loeschen laeuft ueber Meine Trustlines.
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset } from '@stellar/stellar-sdk';
import i18n from '../../i18n.js';
import ConfirmActionModal from '../trading/ConfirmActionModal.jsx';
import { EMPTY_ASSET_FACTS } from '../trading/assetSearchUtils.js';

const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });
const ISSUER = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';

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
