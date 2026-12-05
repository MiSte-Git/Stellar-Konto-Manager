// Review NL-7 (05.12.): Lernpfad erkennt natives XLM an der Identitaet. Ein Trade oder eine Zahlung mit einem Token
// namens XLM erfuellt keine Uebung mit nativem XLM.
import { Keypair } from '@stellar/stellar-sdk';

const hoisted = vi.hoisted(() => ({ trades: [], payments: [] }));
vi.mock('../../stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServer: () => {
    const chain = (records) => {
      const c = { forAccount: () => c, order: () => c, limit: () => c, join: () => c, call: async () => ({ records, next: null }) };
      return c;
    };
    return { serverURL: 'https://horizon-testnet.stellar.org', trades: () => chain(hoisted.trades), payments: () => chain(hoisted.payments) };
  },
}));
vi.mock('../../net/retry.js', () => ({ withBackoff: (fn) => fn(), classifyError: () => ({ type: 'x' }) }));

import { validatePaymentSent, validateSimpleTrade } from '../practiceActions.js';

const ME = Keypair.random().publicKey();
const DEST = Keypair.random().publicKey();
const ISSUER = Keypair.random().publicKey();

describe('Lernpfad: natives XLM an der Identitaet', () => {
  it('Trade mit Token namens XLM erfuellt keine Uebung mit nativem XLM; Gegenprobe natives XLM', async () => {
    hoisted.trades = [{ id: '1', base_asset_code: 'XLM', base_asset_issuer: ISSUER, counter_asset_code: 'USDC', counter_asset_issuer: ISSUER, base_amount: '5', counter_amount: '1' }];
    const want = [{ asset_type: 'native' }, { code: 'USDC', issuer: ISSUER }];
    expect((await validateSimpleTrade({ accountId: ME, baseAsset: want[0], counterAsset: want[1] })).ok).toBe(false);
    hoisted.trades = [{ id: '2', base_asset_code: undefined, base_asset_issuer: undefined, counter_asset_code: 'USDC', counter_asset_issuer: ISSUER, base_amount: '5', counter_amount: '1' }];
    expect((await validateSimpleTrade({ accountId: ME, baseAsset: want[0], counterAsset: want[1] })).ok).toBe(true);
  });

  it('Zahlung eines Tokens namens XLM erfuellt keine XLM-Zahlung', async () => {
    hoisted.payments = [{ id: '1', type: 'payment', from: ME, to: DEST, asset_type: 'credit_alphanum4', asset_code: 'XLM', asset_issuer: ISSUER, amount: '5', created_at: new Date().toISOString() }];
    expect((await validatePaymentSent({ sourceId: ME, destinationId: DEST })).ok).toBe(false);
    hoisted.payments = [{ id: '2', type: 'payment', from: ME, to: DEST, asset_type: 'native', amount: '5', created_at: new Date().toISOString() }];
    expect((await validatePaymentSent({ sourceId: ME, destinationId: DEST })).ok).toBe(true);
  });
});
