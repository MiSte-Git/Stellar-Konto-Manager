// Natives XLM und XLM-Lookalikes (05.12.): alle Formen, natives XLM nur an der Identitaet, Spam-Schutz gleich.
import { Asset, Keypair } from '@stellar/stellar-sdk';
import {
  hasNativeLookalike, isNativeAsset, isNativeLookalike, NATIVE_LOOKALIKE_CODES,
} from '../nativeLookalike.js';
import { looksLikeNativeCode } from '../activity.js';
import { formatAssetLabel } from '../../../components/trading/assetSearchUtils.js';

const ISSUER = Keypair.random().publicKey();
const short = `${ISSUER.slice(0, 8)}...${ISSUER.slice(-8)}`;

describe('isNativeLookalike', () => {
  it('erkennt Tokens mit Code wie XLM in allen Formen, ohne Gross-/Kleinschreibung', () => {
    expect(isNativeLookalike(new Asset('XLM', ISSUER))).toBe(true);
    expect(isNativeLookalike(new Asset('Lumens', ISSUER))).toBe(true);
    expect(isNativeLookalike({ asset_type: 'credit_alphanum12', asset_code: 'STELLAR', asset_issuer: ISSUER })).toBe(true);
    expect(isNativeLookalike({ assetCode: 'xlm', assetIssuer: ISSUER })).toBe(true);
    expect(isNativeLookalike({ code: 'LUMEN', issuer: ISSUER })).toBe(true);
    expect(NATIVE_LOOKALIKE_CODES).toEqual(['XLM', 'LUMEN', 'LUMENS', 'STELLAR']);
  });
  it('Gegenprobe: natives XLM in allen Formen ist nie ein Lookalike', () => {
    for (const native of [Asset.native(), { asset_type: 'native' }, { isNative: true, code: 'XLM' }, { code: 'XLM' }, null, undefined]) {
      expect(isNativeLookalike(native)).toBe(false);
    }
    expect(isNativeAsset(Asset.native())).toBe(true);
    expect(isNativeAsset({ asset_type: 'native' })).toBe(true);
    // Natives XLM nie am Namen: ein Token XLM ist nicht nativ
    expect(isNativeAsset(new Asset('XLM', ISSUER))).toBe(false);
  });
  it('andere Codes sind keine Lookalikes', () => {
    expect(isNativeLookalike(new Asset('USDC', ISSUER))).toBe(false);
    expect(isNativeLookalike(new Asset('XLMM', ISSUER))).toBe(false);
  });
  it('ohne Herausgeber nur bei ausdruecklich nicht nativ (Darstellung wie im Spam-Schutz)', () => {
    expect(isNativeLookalike({ code: 'XLM', isNative: false })).toBe(true);
    expect(isNativeLookalike({ code: 'XLM' })).toBe(false);
  });
  it('hasNativeLookalike', () => {
    expect(hasNativeLookalike([Asset.native(), new Asset('XLM', ISSUER)])).toBe(true);
    expect(hasNativeLookalike([Asset.native(), new Asset('USDC', ISSUER)])).toBe(false);
    expect(hasNativeLookalike(null)).toBe(false);
  });
});

describe('looksLikeNativeCode (Spam-Schutz)', () => {
  it('erkennt jetzt auch SDK-Assets (isNative als Funktion), natives SDK-XLM nicht', () => {
    expect(looksLikeNativeCode(new Asset('XLM', ISSUER))).toBe(true);
    expect(looksLikeNativeCode(Asset.native())).toBe(false);
    expect(looksLikeNativeCode({ code: 'XLM', isNative: false })).toBe(true);
    expect(looksLikeNativeCode({ code: 'XLM', isNative: true })).toBe(false);
  });
});

describe('formatAssetLabel', () => {
  it('Lookalike mit Herausgeber, natives XLM und andere Tokens unveraendert', () => {
    expect(formatAssetLabel(new Asset('XLM', ISSUER))).toBe(`XLM:${short}`);
    expect(formatAssetLabel({ asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: ISSUER })).toBe(`XLM:${short}`);
    expect(formatAssetLabel(Asset.native())).toBe('XLM');
    expect(formatAssetLabel(new Asset('USDC', ISSUER))).toBe('USDC');
  });
});
