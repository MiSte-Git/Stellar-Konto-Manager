import { describe, expect, it } from 'vitest';
import { Asset } from '@stellar/stellar-sdk';
import { poolIdFor } from '../liquidityPools.js';
import { boundAssetMap, loadPoolTrustlineUsage, poolShareLines, trustlineAssetKey } from '../poolTrustlineUsage.js';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const usdc = new Asset('USDC', ISSUER);
const eurc = new Asset('EURC', ISSUER);
const XLM_USDC = poolIdFor(Asset.native(), usdc);
const USDC_EURC = poolIdFor(usdc, eurc);

const record = (id, a, b) => ({ id, fee_bp: 30, total_shares: '10.0000000', total_trustlines: '1', reserves: [{ asset: a, amount: '1.0000000' }, { asset: b, amount: '1.0000000' }] });
const RECORDS = {
  [XLM_USDC]: record(XLM_USDC, 'native', `USDC:${ISSUER}`),
  [USDC_EURC]: record(USDC_EURC, `USDC:${ISSUER}`, `EURC:${ISSUER}`),
};

function server({ balances, records = RECORDS, failPool = null }) {
  const calls = [];
  return {
    calls,
    loadAccount: async (id) => { calls.push(['account', id]); return { balances }; },
    liquidityPools: () => ({
      liquidityPoolId: (id) => ({
        call: async () => {
          calls.push(['pool', id]);
          if (id === failPool) throw Object.assign(new Error('x'), { response: { status: 503 } });
          if (!records[id]) throw Object.assign(new Error('nf'), { response: { status: 404 } });
          return records[id];
        },
      }),
    }),
  };
}

describe('poolTrustlineUsage', () => {
  it('liest Pool-Share-Zeilen und wirft bei einer Zeile ohne Pool-ID', () => {
    expect(poolShareLines({ balances: [
      { asset_type: 'native', balance: '5' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: XLM_USDC, balance: '0.0000000' },
    ] })).toEqual([{ poolId: XLM_USDC, shares: 0n }]);
    expect(() => poolShareLines({ balances: [{ asset_type: 'liquidity_pool_shares', balance: '1' }] })).toThrow('invalidLine');
  });

  it('bindet beide Token jedes Pools, XLM nie, auch bei 0 Shares', async () => {
    const s = server({ balances: [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: XLM_USDC, balance: '0.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: USDC_EURC, balance: '3.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '0' },
    ] });
    const res = await loadPoolTrustlineUsage(s, PK);
    expect(res.pools.map((p) => [p.poolId, p.shares])).toEqual([[XLM_USDC, 0n], [USDC_EURC, 30000000n]].sort((a, b) => a[0].localeCompare(b[0])));
    expect([...res.bound.keys()].sort()).toEqual([trustlineAssetKey('EURC', ISSUER), trustlineAssetKey('USDC', ISSUER)].sort());
    expect(res.bound.get(trustlineAssetKey('USDC', ISSUER)).map((e) => e.poolId).sort()).toEqual([XLM_USDC, USDC_EURC].sort());
    expect(res.bound.has(':')).toBe(false);
    expect(s.calls[0]).toEqual(['account', PK]);
  });

  it('ohne Pool-Trustlines: nichts gebunden, keine Pool-Abfrage', async () => {
    const s = server({ balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance: '0' }] });
    const res = await loadPoolTrustlineUsage(s, PK);
    expect(res.pools).toEqual([]);
    expect(res.bound.size).toBe(0);
    expect(s.calls).toEqual([['account', PK]]);
  });

  it('fail-closed: ein nicht ladbarer, unbekannter oder falscher Pool wirft', async () => {
    const lines = [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: XLM_USDC, balance: '0' }];
    await expect(loadPoolTrustlineUsage(server({ balances: lines, failPool: XLM_USDC }), PK)).rejects.toThrow();
    await expect(loadPoolTrustlineUsage(server({ balances: lines, records: {} }), PK)).rejects.toThrow();
    // Horizon liefert die Daten eines anderen Pools
    await expect(loadPoolTrustlineUsage(server({ balances: lines, records: { [XLM_USDC]: RECORDS[USDC_EURC] } }), PK)).rejects.toThrow('poolIdMismatch');
  });

  it('fail-closed: Konto ohne balances-Liste wirft, leere Liste ist leere Nutzung (TO-1)', async () => {
    expect(() => poolShareLines({})).toThrow('invalidAccount');
    expect(() => poolShareLines({ balances: 'x' })).toThrow('invalidAccount');
    expect(poolShareLines({ balances: [] })).toEqual([]);
    const s = server({ balances: undefined });
    await expect(loadPoolTrustlineUsage(s, PK)).rejects.toThrow('invalidAccount');
  });

  it('wirft bei unlesbarem Bestand und bei Abbruch mitten im Laden', async () => {
    await expect(loadPoolTrustlineUsage(server({ balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: XLM_USDC, balance: 'abc' }] }), PK))
      .rejects.toThrow('invalidAmount');
    const lines = [
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: XLM_USDC, balance: '0' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: USDC_EURC, balance: '0' },
    ];
    await expect(loadPoolTrustlineUsage(server({ balances: lines }), PK, { isCancelled: () => true })).rejects.toThrow('incomplete');
  });

  it('boundAssetMap fuehrt ein Token mit allen Pools', () => {
    const pool = (a, b) => ({ assetA: a, assetB: b });
    const map = boundAssetMap([{ poolId: 'p1', pool: pool(Asset.native(), usdc) }, { poolId: 'p2', pool: pool(eurc, usdc) }]);
    expect(map.get(trustlineAssetKey('USDC', ISSUER)).map((e) => e.poolId)).toEqual(['p1', 'p2']);
  });
});
