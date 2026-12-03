// N13R-3/N13R-4: Schluessel einer Trading-Aktion ist stabil zwischen Tabs (Sprache, Zahlenschreibweise,
// neu erzeugte Asset-Objekte) und enthaelt den Mindestbetrag der Vorschau nicht.
import { Asset, Keypair } from '@stellar/stellar-sdk';
import { tradingActionKey } from '../tradingActionKey.js';

const ISSUER = Keypair.random().publicKey();
const usdc = () => new Asset('USDC', ISSUER);

describe('tradingActionKey', () => {
  it('Swap: Betrag kanonisch, Paar aus neuen Asset-Objekten gleich, genauer Inhalt', () => {
    const a = tradingActionKey({ type: 'swap', amount: '10', source: Asset.native(), destination: usdc() });
    expect(JSON.parse(a)).toEqual(['swap', '10', 'native', `USDC:${ISSUER}`]);
    for (const amount of ['10.0', '010', '10,00', ' 10 ']) {
      expect(tradingActionKey({ type: 'swap', amount, source: Asset.native(), destination: usdc() })).toBe(a);
    }
    expect(tradingActionKey({ type: 'swap', amount: '10.0000001', source: Asset.native(), destination: usdc() })).not.toBe(a);
    expect(tradingActionKey({ type: 'trustlineSwap', amount: '10', source: Asset.native(), destination: usdc() })).not.toBe(a);
    expect(tradingActionKey({ type: 'swap', amount: '10', source: usdc(), destination: Asset.native() })).not.toBe(a);
  });

  it('Swap: Mindestbetrag und Slippage gehoeren nicht zum Schluessel', () => {
    const base = { type: 'swap', amount: '10', source: Asset.native(), destination: usdc() };
    expect(tradingActionKey({ ...base, payload: { min: '1.2', slippage: '1' } })).toBe(tradingActionKey({ ...base, payload: { min: '1.3', slippage: '2' } }));
  });

  it('Trustline: Asset und Limit kanonisch', () => {
    const k = tradingActionKey({ type: 'trustline', asset: usdc(), limit: '1000' });
    expect(JSON.parse(k)).toEqual(['trustline', `USDC:${ISSUER}`, '1000']);
    expect(tradingActionKey({ type: 'trustline', asset: usdc(), limit: '1000.00' })).toBe(k);
  });

  it('Order: Paar, Betrag und Preis kanonisch, Offer-ID', () => {
    const payload = { selling: Asset.native(), buying: usdc(), amount: '50', price: '0.75', offerId: '0' };
    const k = tradingActionKey({ type: 'offer', payload });
    expect(JSON.parse(k)).toEqual(['offer', 'native', `USDC:${ISSUER}`, '50', '0.75', '0']);
    expect(tradingActionKey({ type: 'offer', payload: { ...payload, amount: '50.0', price: '0.750', selling: Asset.native() } })).toBe(k);
    expect(tradingActionKey({ type: 'offer', payload: { ...payload, price: '0.76' } })).not.toBe(k);
  });

  it('Storno: nur die Offer-ID', () => {
    expect(JSON.parse(tradingActionKey({ type: 'cancelOffer', payload: { offerId: '123', amount: '0' } }))).toEqual(['cancelOffer', '123']);
  });

  it('unlesbare Zahl trifft nur denselben Rohtext', () => {
    const k = tradingActionKey({ type: 'swap', amount: 'abc', source: Asset.native(), destination: usdc() });
    expect(k).toBe(tradingActionKey({ type: 'swap', amount: 'abc', source: Asset.native(), destination: usdc() }));
    expect(k).not.toBe(tradingActionKey({ type: 'swap', amount: 'abd', source: Asset.native(), destination: usdc() }));
  });

  it('langer Schluessel wird als SHA-256 gespeichert, nicht abgeschnitten', () => {
    const other = new Asset('LONGCODE1234', Keypair.random().publicKey());
    const k = tradingActionKey({ type: 'offer', payload: { selling: usdc(), buying: other, amount: '9223372036854.7758', price: '1234567.1234567', offerId: '987654321987' } });
    expect(k).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(k.length).toBeLessThanOrEqual(200);
  });
});

describe('tradingActionKey: Trustline-Limit (N13R-7)', () => {
  it('leeres Limit und Standard-Limit sind verschiedene Schluessel (fail-open, der State ist nie leer)', () => {
    const a = tradingActionKey({ type: 'trustline', asset: usdc(), limit: '' });
    const b = tradingActionKey({ type: 'trustline', asset: usdc(), limit: '922337203685.4775807' });
    expect(a).not.toBe(b);
  });
});
