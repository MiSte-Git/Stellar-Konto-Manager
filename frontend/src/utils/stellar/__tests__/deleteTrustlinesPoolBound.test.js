import { afterEach, describe, expect, it } from 'vitest';
import { Account, Asset, Keypair } from '@stellar/stellar-sdk';
import { deleteTrustlinesInChunks } from '../stellarUtils.js';
import { poolIdFor } from '../liquidityPools.js';

// LP Stufe 3: an eine Pool-Share-Trustline gebundene Asset-Trustlines werden nie mitgesendet, sonst
// scheitert der ganze Block an op_cannot_delete. Laesst sich die Pool-Nutzung nicht laden, wird nichts gesendet.
const issuer = Keypair.random().publicKey();
const usdc = new Asset('USDC', issuer);
const POOL = poolIdFor(Asset.native(), usdc);
const assetLine = (code) => ({ asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer, balance: '0.0000000', buying_liabilities: '0', selling_liabilities: '0', limit: '1' });
const poolLine = { asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL, balance: '0.0000000' };
const poolRecord = { id: POOL, fee_bp: 30, total_shares: '0', total_trustlines: '1', reserves: [{ asset: 'native', amount: '0.0000000' }, { asset: `USDC:${issuer}`, amount: '0.0000000' }] };

function makeServer({ balancesSeq, poolFails = false, poolFailsAfter = Infinity }) {
  let poolCalls = 0;
  const submitted = [];
  let loads = 0;
  return {
    submitted,
    serverURL: `fake://pool-bound-${Math.random()}`,
    loadAccount: async (pk) => {
      const balances = balancesSeq[Math.min(loads, balancesSeq.length - 1)];
      loads += 1;
      return Object.assign(new Account(pk, '1'), { balances });
    },
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => {
      poolCalls += 1;
      if (poolFails || poolCalls > poolFailsAfter) throw new Error('offline');
      return poolRecord;
    } }) }),
    operations: () => ({ forAccount: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) }) }),
    feeStats: async () => ({ last_ledger_base_fee: '100', fee_charged: { mode: '100', p95: '100' } }),
    submitTransaction: async (tx) => { submitted.push(tx); return { hash: `h${submitted.length}` }; },
  };
}

const asTrustline = (l) => ({ assetCode: l.asset_code, assetIssuer: issuer, assetType: l.asset_type, assetBalance: '0' });

describe('deleteTrustlinesInChunks mit Pool-Trustlines', () => {
  afterEach(() => window.localStorage.clear());

  it('laesst eine an einen Pool gebundene Trustline aus und loescht die uebrigen', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = [assetLine('USDC'), assetLine('FREE')];
    const server = makeServer({ balancesSeq: [[...lines, poolLine]] });
    const deleted = await deleteTrustlinesInChunks({ signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server });
    expect(deleted.map((d) => d.assetCode)).toEqual(['FREE']);
    expect(server.submitted).toHaveLength(1);
    expect(server.submitted[0].operations.map((op) => op.line.code)).toEqual(['FREE']);
  });

  it('sendet nichts, wenn die Pool-Nutzung nicht ladbar ist', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = [assetLine('FREE')];
    const server = makeServer({ balancesSeq: [[...lines, poolLine]], poolFails: true });
    const err = await deleteTrustlinesInChunks({ signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server })
      .catch((e) => e);
    // fester Text statt roher Meldung (Review TP-3), Ursache bleibt erhalten
    expect(err).toMatchObject({ code: 'pool_usage_unavailable', message: 'trustline:pool.deleteBlocked' });
    expect(err.cause.message).toBe('offline');
    expect(server.submitted).toHaveLength(0);
  });

  it('prueft vor jedem Block neu: eine inzwischen gebundene Trustline im zweiten Block wird ausgelassen', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    // 100 freie Trustlines, im zweiten Block USDC; nach dem ersten Block entsteht die Pool-Trustline.
    const free = Array.from({ length: 100 }, (_, i) => assetLine(`F${i}`));
    const all = [...free, assetLine('USDC')];
    const server = makeServer({ balancesSeq: [all, all, all, [...all, poolLine]] });
    const skipped = [];
    const deleted = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines: all.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server, validateLiveEvery: 1,
      onSkippedBound: (list) => skipped.push(...list),
    });
    expect(deleted).toHaveLength(100);
    expect(server.submitted).toHaveLength(1);
    expect(deleted.some((d) => d.assetCode === 'USDC')).toBe(false);
    // ausgelassen und gemeldet (Review TP-1)
    expect(skipped.map((tl) => tl.assetCode)).toEqual(['USDC']);
  });

  it('Ladefehler der Pool-Nutzung nach einem gesendeten Block: Abbruch mit den schon geloeschten (TO-5)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const free = Array.from({ length: 101 }, (_, i) => assetLine(`G${i}`));
    // Pool-Trustline mit einem anderen Asset, damit die Nutzung den Pool laedt; zweites Laden scheitert.
    const server = makeServer({ balancesSeq: [[...free, poolLine]], poolFailsAfter: 1 });
    const err = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines: free.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server, validateLiveEvery: 1,
    }).catch((e) => e);
    expect(err).toMatchObject({ code: 'pool_usage_unavailable', message: 'trustline:pool.deleteBlocked', total: 101 });
    expect(err.deleted).toHaveLength(100);
    expect(server.submitted).toHaveLength(1);
  });

  it('ist alles Gewaehlte gebunden, wirft es pool_bound statt nicht gefunden (TP-1)', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = [assetLine('USDC')];
    const server = makeServer({ balancesSeq: [[...lines, poolLine]] });
    const err = await deleteTrustlinesInChunks({ signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server })
      .catch((e) => e);
    expect(err).toMatchObject({ code: 'pool_bound', message: 'trustline:pool.boundNow' });
    expect(err.skippedBound.map((tl) => tl.assetCode)).toEqual(['USDC']);
    expect(server.submitted).toHaveLength(0);
  });
});

describe('deleteTrustlinesInChunks: Abbruch durch den Aufrufer (Review AB-3)', () => {
  afterEach(() => window.localStorage.clear());

  it('nach dem Abbruch waehrend Block 1 wird kein weiterer Block gesendet', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = Array.from({ length: 250 }, (_, i) => assetLine(`C${i}`));
    const server = makeServer({ balancesSeq: [lines] });
    let cancelled = false;
    const origSubmit = server.submitTransaction;
    server.submitTransaction = async (tx) => { const r = await origSubmit(tx); cancelled = true; return r; };
    const err = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server,
      isCancelled: () => cancelled,
    }).catch((e) => e);
    expect(err).toMatchObject({ code: 'flow_cancelled', message: 'trustline:deleted.stopped', total: 250 });
    expect(err.deleted).toHaveLength(100);
    expect(server.submitted).toHaveLength(1);
  });

  it('Gegenprobe: ohne Abbruch werden alle drei Bloecke gesendet', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = Array.from({ length: 250 }, (_, i) => assetLine(`D${i}`));
    const server = makeServer({ balancesSeq: [lines] });
    const deleted = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server,
      isCancelled: () => false,
    });
    expect(deleted).toHaveLength(250);
    expect(server.submitted).toHaveLength(3);
  });

  it('bricht vor dem Signieren ab, wenn der Abbruch waehrend des Ladens kommt: nichts gesendet', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const kp = Keypair.random();
    const lines = Array.from({ length: 5 }, (_, i) => assetLine(`E${i}`));
    const server = makeServer({ balancesSeq: [lines] });
    let cancelled = false;
    const origLoad = server.loadAccount;
    server.loadAccount = async (...a) => { const r = await origLoad(...a); cancelled = true; return r; };
    const err = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines: lines.map(asTrustline), accountPublicKey: kp.publicKey(), network: 'TESTNET', server,
      isCancelled: () => cancelled,
    }).catch((e) => e);
    expect(err).toMatchObject({ code: 'flow_cancelled' });
    expect(err.deleted).toBeUndefined();
    expect(server.submitted).toHaveLength(0);
  });
});
