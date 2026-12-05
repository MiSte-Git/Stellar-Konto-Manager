// Review NL-15 (05.12.): die Multisig-Auswahl in Liquidity und Trading zeigt den Satz zu einem Token wie XLM.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Asset, Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import { LiquiditySigningOptions } from '../jobParts.jsx';

const ISSUER = Keypair.random().publicKey();
const renderIt = (assets) => render(
  <I18nextProvider i18n={i18n}>
    <LiquiditySigningOptions open choice="job" onChoiceChange={() => {}} onProceed={() => {}} onCancel={() => {}} rows={[]} assets={assets} />
  </I18nextProvider>,
);

beforeAll(async () => { await i18n.changeLanguage('de'); });

it('Satz zur Tatsache bei einem Token namens XLM', () => {
  renderIt([Asset.native(), new Asset('XLM', ISSUER)]);
  expect(screen.getByTestId('native-lookalike-notice')).toHaveTextContent('Natives XLM von Stellar hat keinen Herausgeber.');
});

it('Gegenprobe: ohne Lookalike kein Satz', () => {
  renderIt([Asset.native(), new Asset('USDC', ISSUER)]);
  expect(screen.queryByTestId('native-lookalike-notice')).toBeNull();
});
