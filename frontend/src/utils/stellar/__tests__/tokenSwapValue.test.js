import { cachedSwapValue, clearSwapValueCache, quoteSwapValue, SWAP_VALUE_TTL_MS } from '../tokenSwapValue.js';

const ISS = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
const asset = (balanceText) => ({ code: 'USDC', issuer: ISS, balanceText });
const serverWith = (impl) => {
  const calls = [];
  return { calls, strictSendPaths: (src, amount, dest) => { calls.push([src.getCode(), amount, dest.map((d) => d.isNative())]); return { call: () => impl() }; } };
};

describe('tokenSwapValue', () => {
  beforeEach(() => clearSwapValueCache());

  it('nimmt den besten gueltigen Zielbetrag gegen XLM fuer den ganzen Bestand', async () => {
    const s = serverWith(async () => ({ records: [{ destination_amount: '1.5' }, { destination_amount: '27.9000000' }, { destination_amount: '99999999999999' }, { destination_amount: '-1' }] }));
    expect(await quoteSwapValue(s, asset('3.0000000'))).toEqual({ status: 'ok', xlm: '27.9000000' });
    expect(s.calls).toEqual([['USDC', '3.0000000', [true]]]);
  });

  it('kein Markt, Bestand 0, Fehler und ungueltiger Betrag', async () => {
    expect(await quoteSwapValue(serverWith(async () => ({ records: [] })), asset('3'))).toEqual({ status: 'noMarket' });
    expect(await quoteSwapValue(serverWith(async () => ({ records: [{ destination_amount: '0' }] })), asset('3'))).toEqual({ status: 'noMarket' });
    const zero = serverWith(async () => ({ records: [] }));
    expect(await quoteSwapValue(zero, asset('0.0000000'))).toEqual({ status: 'none' });
    expect(zero.calls).toHaveLength(0);
    expect(await quoteSwapValue(serverWith(async () => { throw new Error('x'); }), asset('3'))).toEqual({ status: 'unavailable' });
    for (const bad of ['', '1e3', '-1', '1.12345678', 'abc', undefined]) {
      expect(await quoteSwapValue(serverWith(async () => ({ records: [] })), asset(bad)), String(bad)).toEqual({ status: 'unavailable' });
    }
  });

  it('Cache je Netz und Bestand mit Frist, Fehler werden nicht gecacht', async () => {
    let n = 0;
    const s = serverWith(async () => { n += 1; return { records: [{ destination_amount: String(n) }] }; });
    expect((await cachedSwapValue(s, 'PUBLIC', asset('3'), 0)).xlm).toBe('1');
    expect((await cachedSwapValue(s, 'PUBLIC', asset('3'), SWAP_VALUE_TTL_MS - 1)).xlm).toBe('1');
    expect((await cachedSwapValue(s, 'TESTNET', asset('3'), 0)).xlm).toBe('2');
    expect((await cachedSwapValue(s, 'PUBLIC', asset('4'), 0)).xlm).toBe('3');
    expect((await cachedSwapValue(s, 'PUBLIC', asset('3'), SWAP_VALUE_TTL_MS)).xlm).toBe('4');
    const failing = serverWith(async () => { throw new Error('x'); });
    clearSwapValueCache();
    await cachedSwapValue(failing, 'PUBLIC', asset('3'), 0);
    await cachedSwapValue(failing, 'PUBLIC', asset('3'), 1);
    expect(failing.calls).toHaveLength(2);
  });
});
