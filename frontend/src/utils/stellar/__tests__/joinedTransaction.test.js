import { joinedMemo, joinedMemoType, joinedTransaction } from '../joinedTransaction.js';

describe('joinedTransaction (Buendel 3, rec.transaction.memo)', () => {
  it('SDK: Daten aus transaction_attr, transaction ist eine Funktion', () => {
    const rec = { transaction: () => Promise.resolve({}), transaction_attr: { memo: 'abc', memo_type: 'text' } };
    expect(joinedTransaction(rec)).toEqual({ memo: 'abc', memo_type: 'text' });
    expect(joinedMemo(rec)).toBe('abc');
    expect(joinedMemoType(rec)).toBe('text');
  });

  it('rohes fetch: Objekt direkt in transaction', () => {
    expect(joinedMemo({ transaction: { memo: 'x', memo_type: 'text' } })).toBe('x');
  });

  it('eingebettet ohne Memo ergibt leeren Text, nicht null (nichts nachzuladen)', () => {
    expect(joinedMemo({ transaction_attr: { memo_type: 'none' } })).toBe('');
    expect(joinedMemoType({ transaction_attr: { memo_type: 'none' } })).toBe('none');
  });

  it('Gegenprobe: nur die Lazy-Funktion ohne Daten ergibt null (nachladen noetig)', () => {
    const rec = { transaction: () => Promise.resolve({}) };
    expect(joinedTransaction(rec)).toBeNull();
    expect(joinedMemo(rec)).toBeNull();
    expect(joinedMemoType(rec)).toBe('');
    expect(joinedMemo(null)).toBeNull();
  });
});
