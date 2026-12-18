import { FAVORITES_KEY, MAX_ACCOUNTS, MAX_PER_ACCOUNT, isFavoriteKey, readFavorites, toggleFavorite } from '../favoriteAssets.js';

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const ISS = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
const memStore = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
};

describe('favoriteAssets', () => {
  it('erkennt gueltige Schluessel wie computeWalletSummary', () => {
    expect(isFavoriteKey(`USDC:${ISS}`)).toBe(true);
    expect(isFavoriteKey(`pool:${'a'.repeat(64)}`)).toBe(true);
    for (const k of ['USDC', `USDC:${ISS.slice(0, -1)}X`, `TOOLONGCODE123:${ISS}`, `pool:${'A'.repeat(64)}`, `pool:${'a'.repeat(63)}`, 42, null]) {
      expect(isFavoriteKey(k), String(k)).toBe(false);
    }
  });

  it('schaltet je Konto und Netz um und speichert', () => {
    const s = memStore();
    expect([...toggleFavorite('PUBLIC', PK, `USDC:${ISS}`, s)]).toEqual([`USDC:${ISS}`]);
    expect([...readFavorites('PUBLIC', PK, s)]).toEqual([`USDC:${ISS}`]);
    expect(readFavorites('TESTNET', PK, s).size).toBe(0);
    expect(readFavorites('PUBLIC', ISS, s).size).toBe(0);
    expect(toggleFavorite('PUBLIC', PK, `USDC:${ISS}`, s).size).toBe(0);
    expect(JSON.parse(s.getItem(FAVORITES_KEY))).toEqual({});
  });

  it('ungueltiges Konto oder ungueltiger Schluessel aendern nichts', () => {
    const s = memStore();
    expect(toggleFavorite('PUBLIC', 'kein-konto', `USDC:${ISS}`, s).size).toBe(0);
    expect(toggleFavorite('PUBLIC', PK, 'USDC', s).size).toBe(0);
    expect(s.getItem(FAVORITES_KEY)).toBeNull();
  });

  it('begrenzt je Konto und die Zahl der Konten', () => {
    const s = memStore();
    const keys = Array.from({ length: MAX_PER_ACCOUNT + 5 }, (_, i) => `pool:${i.toString(16).padStart(64, '0')}`);
    let set;
    for (const k of keys) set = toggleFavorite('PUBLIC', PK, k, s);
    expect(set.size).toBe(MAX_PER_ACCOUNT);
    const all = {};
    for (let i = 0; i < MAX_ACCOUNTS + 3; i += 1) all[`TESTNET:G${i}`] = [`USDC:${ISS}`];
    s.setItem(FAVORITES_KEY, JSON.stringify(all));
    toggleFavorite('PUBLIC', PK, `USDC:${ISS}`, s);
    const after = JSON.parse(s.getItem(FAVORITES_KEY));
    expect(Object.keys(after).length).toBe(MAX_ACCOUNTS);
    expect(after[`PUBLIC:${PK}`]).toEqual([`USDC:${ISS}`]);
  });

  it('unlesbarer oder fremder Inhalt ergibt keine Favoriten', () => {
    const s = memStore();
    for (const raw of ['{kaputt', '[]', '"x"', JSON.stringify({ [`PUBLIC:${PK}`]: 'USDC' })]) {
      s.setItem(FAVORITES_KEY, raw);
      expect(readFavorites('PUBLIC', PK, s).size, raw).toBe(0);
    }
  });
});
