import { depositSharePreview, ownPoolShares, withdrawSharePreview } from '../sharePreview.js';

const POOL = 'a'.repeat(64);
const account = (balance) => ({ balances: [
  { asset_type: 'native', balance: '100.0000000' },
  ...(balance === undefined ? [] : [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL, balance }]),
] });

describe('sharePreview', () => {
  it('ownPoolShares: Saldo in Stroops, ohne Pool-Trustline 0, ohne Konto null', () => {
    expect(ownPoolShares(account('12.5000000'), POOL)).toBe(125000000n);
    expect(ownPoolShares(account(), POOL)).toBe(0n);
    expect(ownPoolShares(null, POOL)).toBeNull();
  });

  it('Gegenprobe: unlesbarer oder negativer Saldo ergibt null statt einer Zahl', () => {
    expect(ownPoolShares(account('abc'), POOL)).toBeNull();
    expect(ownPoolShares(account('-1.0000000'), POOL)).toBeNull();
  });

  it('Einzahlen: vorhanden plus erhalten, Anteil bezogen auf Total plus neue', () => {
    const p = depositSharePreview({ current: 100n, expectedShares: 50n, totalShares: 950n });
    expect(p.current).toBe(100n);
    expect(p.after).toBe(150n);
    expect(p.shareAfter).toBeCloseTo(0.15, 12);
    // erste Einzahlung eines Kontos
    expect(depositSharePreview({ current: 0n, expectedShares: 10n, totalShares: 990n }).shareAfter).toBeCloseTo(0.01, 12);
  });

  it('Einzahlen: ohne erwartete Shares, unlesbaren Saldo oder Total keine Vorschau', () => {
    expect(depositSharePreview({ current: null, expectedShares: 10n, totalShares: 100n })).toBeNull();
    expect(depositSharePreview({ current: 0n, expectedShares: 0n, totalShares: 100n })).toBeNull();
    expect(depositSharePreview({ current: 0n, expectedShares: 10n, totalShares: null })).toBeNull();
  });

  it('Abheben: danach = vorhanden minus abgegeben, alles abheben ergibt 0', () => {
    expect(withdrawSharePreview({ current: 100n, shares: 30n })).toEqual({ current: 100n, after: 70n });
    expect(withdrawSharePreview({ current: 100n, shares: 100n })).toEqual({ current: 100n, after: 0n });
  });

  it('Gegenprobe Abheben: mehr als vorhanden, 0 oder ungueltig ergibt keine Vorschau', () => {
    expect(withdrawSharePreview({ current: 100n, shares: 101n })).toBeNull();
    expect(withdrawSharePreview({ current: 100n, shares: 0n })).toBeNull();
    expect(withdrawSharePreview({ current: 100n, shares: null })).toBeNull();
    expect(withdrawSharePreview({ current: null, shares: 1n })).toBeNull();
  });
});
