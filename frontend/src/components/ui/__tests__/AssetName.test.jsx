// AssetName und NativeLookalikeNotice (XLM-Lookalikes 05.12.)
import React from 'react';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import AssetName, { NativeLookalikeNotice } from '../AssetName.jsx';

const ISSUER = Keypair.random().publicKey();
const wrap = (ui) => render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);

beforeAll(async () => { await i18n.changeLanguage('de'); });

describe('AssetName', () => {
  it('Lookalike: Name mit Herausgeber und Abzeichen', () => {
    wrap(<AssetName asset={new Asset('XLM', ISSUER)} />);
    expect(screen.getByTestId('asset-name')).toHaveTextContent(`XLM:${ISSUER.slice(0, 8)}`);
    expect(screen.getByTestId('activity-fake-native')).toHaveTextContent('Token, kein natives XLM');
  });
  it('natives XLM schlicht, mit nativeMark ausdruecklich nativ, nie mit Abzeichen', () => {
    const { rerender } = wrap(<AssetName asset={Asset.native()} />);
    expect(screen.getByTestId('asset-name')).toHaveTextContent(/^XLM$/);
    rerender(<I18nextProvider i18n={i18n}><AssetName asset={Asset.native()} nativeMark /></I18nextProvider>);
    expect(screen.getByTestId('asset-name')).toHaveTextContent('XLM (nativ)');
    expect(screen.queryByTestId('activity-fake-native')).toBeNull();
  });
  it('Gegenprobe: anderes Token ohne Abzeichen', () => {
    wrap(<AssetName asset={new Asset('USDC', ISSUER)} />);
    expect(screen.getByTestId('asset-name')).toHaveTextContent(/^USDC$/);
    expect(screen.queryByTestId('activity-fake-native')).toBeNull();
  });
});

describe('NativeLookalikeNotice', () => {
  it('nennt je Lookalike einmal Code und Herausgeber und die Tatsache zu nativem XLM, ohne Wertung', () => {
    wrap(<NativeLookalikeNotice assets={[Asset.native(), new Asset('XLM', ISSUER), new Asset('XLM', ISSUER), null]} />);
    const notice = screen.getByTestId('native-lookalike-notice');
    expect(notice.querySelectorAll('p')).toHaveLength(1);
    expect(notice).toHaveTextContent(`XLM ist hier ein Token des Herausgebers ${ISSUER.slice(0, 8)}...${ISSUER.slice(-8)}`);
    expect(notice).toHaveTextContent('Natives XLM von Stellar hat keinen Herausgeber.');
    expect(notice.textContent).not.toMatch(/Betrug|gefälscht|unsicher|sicher/i);
  });
  it('Gegenprobe: ohne Lookalike nichts', () => {
    const { container } = wrap(<NativeLookalikeNotice assets={[Asset.native(), new Asset('USDC', ISSUER)]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
