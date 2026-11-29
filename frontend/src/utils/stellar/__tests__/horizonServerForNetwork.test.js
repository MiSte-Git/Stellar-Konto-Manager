import { getHorizonServer, getHorizonServerForNetwork } from '../stellarUtils.js';
import { horizonUrlFor } from '../../../config/networks.js';

// Review Netzwechsel N2: getHorizonServerForNetwork haelt sich an das uebergebene Netz. Seit Teil 3
// (28.11.) gilt auch bei getHorizonServer(url) die URL wie uebergeben; nur ohne URL zaehlt SKM_NETWORK.
const urlOf = (server) => String(server.serverURL);

describe('getHorizonServerForNetwork', () => {
  afterEach(() => window.localStorage.clear());

  it('PUBLIC bleibt PUBLIC, auch wenn localStorage TESTNET zeigt', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(urlOf(getHorizonServerForNetwork('PUBLIC'))).not.toContain('testnet');
  });

  it('TESTNET bleibt TESTNET, auch wenn localStorage PUBLIC zeigt', () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(urlOf(getHorizonServerForNetwork('TESTNET'))).toContain('horizon-testnet.stellar.org');
  });

  // Netz-Konsistenz Teil 3 (28.11.): Eine uebergebene URL gilt wie uebergeben, auch die Mainnet-URL.
  // Vorher wurde sie still auf das gespeicherte Netz umgebogen (hier TESTNET).
  it('getHorizonServer mit Mainnet-URL bleibt Mainnet, auch wenn localStorage TESTNET zeigt', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(urlOf(getHorizonServer(horizonUrlFor('PUBLIC')))).not.toContain('horizon-testnet.stellar.org');
  });

  it('getHorizonServer mit leerer URL ohne Dev-Override: wie ohne URL das gespeicherte Netz (Review N3-3)', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(urlOf(getHorizonServer(''))).toContain('horizon-testnet.stellar.org');
  });

  it('getHorizonServer ohne URL folgt dem gespeicherten Netz', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(urlOf(getHorizonServer())).toContain('horizon-testnet.stellar.org');
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(urlOf(getHorizonServer())).not.toContain('horizon-testnet.stellar.org');
  });
});

describe('deleteTrustlinesInChunks: Netz des Ablaufs', () => {
  afterEach(() => window.localStorage.clear());

  it('signiert nach einem Wechsel in einem anderen Tab keinen weiteren Block', async () => {
    const { Account, Keypair } = await import('@stellar/stellar-sdk');
    const { deleteTrustlinesInChunks } = await import('../stellarUtils.js');
    const kp = Keypair.random();
    const issuer = Keypair.random().publicKey();
    // 101 Trustlines ohne Guthaben: zwei Bloecke (100 + 1)
    const lines = Array.from({ length: 101 }, (_, i) => ({
      asset_type: 'credit_alphanum12', asset_code: `T${i}`, asset_issuer: issuer, balance: '0', buying_liabilities: '0', selling_liabilities: '0',
    }));
    const submitted = [];
    const server = {
      serverURL: 'fake://delete-test',
      loadAccount: async (pk) => Object.assign(new Account(pk, '1'), { balances: lines }),
      operations: () => ({ forAccount: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) }) }),
      feeStats: async () => ({ last_ledger_base_fee: '100', fee_charged: { mode: '100', p95: '100' } }),
      submitTransaction: async (tx) => {
        submitted.push(tx);
        // Nach dem ersten Block wechselt ein anderer Tab das Netz.
        window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
        return { hash: 'h1' };
      },
    };
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const trustlines = lines.map((l) => ({ assetCode: l.asset_code, assetIssuer: issuer, assetType: l.asset_type, assetBalance: '0' }));
    await expect(deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines, accountPublicKey: kp.publicKey(), network: 'TESTNET', server, validateLiveEvery: 0,
    })).rejects.toMatchObject({ code: 'network_changed', message: 'createAccount:networkChanged.stoppedAfterPartial', total: 101 });
    expect(submitted).toHaveLength(1);
  });

  it('gibt bei Abbruch nach dem ersten Block die schon geloeschten Trustlines mit (N2-2)', async () => {
    const { Account, Keypair } = await import('@stellar/stellar-sdk');
    const { deleteTrustlinesInChunks } = await import('../stellarUtils.js');
    const kp = Keypair.random();
    const issuer = Keypair.random().publicKey();
    const lines = Array.from({ length: 101 }, (_, i) => ({
      asset_type: 'credit_alphanum12', asset_code: `U${i}`, asset_issuer: issuer, balance: '0', buying_liabilities: '0', selling_liabilities: '0',
    }));
    const server = {
      serverURL: 'fake://delete-partial',
      loadAccount: async (pk) => Object.assign(new Account(pk, '1'), { balances: lines }),
      operations: () => ({ forAccount: () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) }) }),
      feeStats: async () => ({ last_ledger_base_fee: '100', fee_charged: { mode: '100', p95: '100' } }),
      submitTransaction: async () => { window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); return { hash: 'h1' }; },
    };
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const trustlines = lines.map((l) => ({ assetCode: l.asset_code, assetIssuer: issuer, assetType: l.asset_type, assetBalance: '0' }));
    const err = await deleteTrustlinesInChunks({
      signerKeypairs: [kp], trustlines, accountPublicKey: kp.publicKey(), network: 'TESTNET', server, validateLiveEvery: 0,
    }).catch((e) => e);
    expect(err.code).toBe('network_changed');
    expect(err.total).toBe(101);
    expect(err.deleted).toHaveLength(100);
    expect(err.deleted[0]).toMatchObject({ assetCode: 'U0', assetIssuer: issuer, txId: 'h1' });
  });
});
