import { ESTIMATED_FEE_PER_OP_STROOPS, checkSignerReserve, newSignerKeys } from '../signerReserve.js';

const A = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const B = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const C = 'GCTAWY73CNMLONWUID7TMJT55NW4MS2MHMW26O222UGG2PRFE6ZXEH7N';
const acct = (balance, extra = {}) => ({
  signers: [{ key: A, weight: 1 }, { key: B, weight: 1 }],
  subentry_count: 1,
  balances: [{ asset_type: 'native', balance, selling_liabilities: '0.0000000' }],
  ...extra,
});

// Buendel 5 Teil D
describe('signerReserve', () => {
  it('neue Signer: nur mit Gewicht > 0, nicht schon im Konto, ohne Doppel; ohne Konto alle neu', () => {
    const planned = [{ key: B, weight: 1 }, { key: C, weight: 1 }, { key: C, weight: 2 }, { key: 'GXX', weight: 0 }, { key: ` ${C} `, weight: 1 }];
    expect(newSignerKeys(acct('10'), planned)).toEqual([C]);
    expect(newSignerKeys(acct('10'), [{ key: C, weight: 0 }])).toEqual([]);
    expect(newSignerKeys(null, [{ key: B, weight: 1 }])).toEqual([B]);
  });

  it('reicht genau: ok; ein Stroop zu wenig: insufficient mit fehlendem Betrag', () => {
    // Reserve vorher (2 + 1) * 0,5 = 1,5 XLM; neuer Signer 0,5 XLM; Fee 300 Stroops
    const fee = 300n;
    const exact = checkSignerReserve(acct('2.0000300'), { newSigners: 1, feeStroops: fee });
    expect(exact.status).toBe('ok');
    const short = checkSignerReserve(acct('2.0000299'), { newSigners: 1, feeStroops: fee });
    expect(short).toMatchObject({ status: 'insufficient', newSigners: 1, reserve: 5000000n, fee, missing: 1n, available: 5000299n });
  });

  it('Verkaufsauftraege, Sponsoring und mehrere Signer zaehlen mit', () => {
    const res = checkSignerReserve(acct('5', { num_sponsoring: 1, balances: [{ asset_type: 'native', balance: '5', selling_liabilities: '1' }] }), { newSigners: 3 });
    // frei: 5 - 1 - (2 + 1 + 1) * 0,5 = 2; noetig 1,5
    expect(res.status).toBe('ok');
    expect(checkSignerReserve(acct('5', { num_sponsoring: 1, balances: [{ asset_type: 'native', balance: '5', selling_liabilities: '1' }] }), { newSigners: 5 }).status).toBe('insufficient');
  });

  it('fail-closed: ohne Konto oder ohne XLM-Saldo unknown; ohne neue Signer immer ok', () => {
    expect(checkSignerReserve(null, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve({ signers: [] }, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve({ balances: [{ asset_type: 'native' }] }, { newSigners: 1 }).status).toBe('unknown');
    expect(checkSignerReserve(null, { newSigners: 0 }).status).toBe('ok');
    expect(ESTIMATED_FEE_PER_OP_STROOPS).toBe(100n);
  });
});
