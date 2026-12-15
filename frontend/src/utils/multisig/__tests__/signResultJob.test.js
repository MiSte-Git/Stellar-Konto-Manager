import { afterEach, describe, expect, it, vi } from 'vitest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { JOB_ACCESS_ERROR, JOB_INTEGRITY_ERROR, signAndMergeResultJob } from '../signResultJob.js';
import { txHashHex } from '../../stellar/txHash.js';

const signer = Keypair.random();
const source = signer.publicKey();

function buildTx(accountId = source, networkPassphrase = Networks.TESTNET) {
  return new TransactionBuilder(new Account(accountId, '100'), { fee: '100', networkPassphrase })
    .addOperation(Operation.bumpSequence({ bumpTo: '0' }))
    .setTimeout(60)
    .build();
}

function jobToSign(tx, expected = {}) {
  return {
    jobId: 'job-1',
    xdr: tx.toXDR(),
    accessToken: `token-1_${'x'.repeat(32)}`,
    expectedJob: { network: 'testnet', accountId: source, txHash: txHashHex(tx), ...expected },
  };
}

function stubFetch() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'pending_signatures' }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const run = (job) => signAndMergeResultJob({ jobToSign: job, keypairs: [signer], clientCollected: [], signers: [] });

afterEach(() => vi.unstubAllGlobals());

describe('signAndMergeResultJob', () => {
  it('sendet die Signatur mit dem Token des Jobs als x-job-token (S8)', async () => {
    const fetchMock = stubFetch();
    const tx = buildTx();
    await expect(run(jobToSign(tx))).resolves.toMatchObject({ status: 'pending_signatures' });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('multisig/jobs/job-1/merge-signed-xdr');
    expect(init.headers['x-job-token']).toBe(`token-1_${'x'.repeat(32)}`);
    expect(url).not.toContain('token-1');
    const sent = TransactionBuilder.fromXDR(JSON.parse(init.body).signedXdr, Networks.TESTNET);
    expect(sent.signatures).toHaveLength(1);
    expect(txHashHex(sent)).toBe(txHashHex(tx));
  });

  // Review SGC-8: ohne gueltiges Token weder Signatur noch Merge. Gegenprobe mit beiden Serverformaten.
  it.each([
    ['fehlend', undefined], ['leer', ''], ['kurz', 'tok'], ['Objekt', { t: 'x'.repeat(43) }], ['Leerraum', ` ${'x'.repeat(43)}`],
  ])('Token %s: keine Signatur, kein Merge', async (_n, token) => {
    const fetchMock = stubFetch();
    const signSpy = vi.spyOn(signer, 'sign');
    await expect(run({ ...jobToSign(buildTx()), accessToken: token })).rejects.toMatchObject({ code: JOB_ACCESS_ERROR });
    expect(signSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    signSpy.mockRestore();
  });
  it.each([['Node base64url', 'A'.repeat(42) + '_'], ['PHP hex', 'a'.repeat(64)]])('Token %s: genau eine Signatur und ein Merge', async (_n, token) => {
    const fetchMock = stubFetch();
    const signSpy = vi.spyOn(signer, 'sign');
    await run({ ...jobToSign(buildTx()), accessToken: token });
    expect(signSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers['x-job-token']).toBe(token);
    signSpy.mockRestore();
  });

  it('signiert und sendet nichts, wenn der Server ein anderes XDR liefert', async () => {
    const fetchMock = stubFetch();
    const swapped = jobToSign(buildTx(Keypair.random().publicKey()));
    swapped.expectedJob.txHash = txHashHex(buildTx());
    await expect(run(swapped)).rejects.toMatchObject({ code: JOB_INTEGRITY_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('signiert nicht bei abweichender Quelle, falschem Netz, fehlenden Daten oder kaputtem XDR', async () => {
    const fetchMock = stubFetch();
    const tx = buildTx();
    const cases = [
      jobToSign(tx, { accountId: Keypair.random().publicKey() }),
      jobToSign(tx, { network: 'public' }),
      jobToSign(tx, { network: 'futurenet' }),
      { ...jobToSign(tx), expectedJob: undefined },
      { ...jobToSign(tx), xdr: 'kaputt' },
    ];
    for (const job of cases) {
      await expect(run(job)).rejects.toMatchObject({ code: JOB_INTEGRITY_ERROR });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('K3: Signierfehler wird geworfen statt verschluckt, nichts wird gesendet', async () => {
    const fetchMock = stubFetch();
    const tx = buildTx();
    const publicOnly = Keypair.fromPublicKey(source);
    await expect(signAndMergeResultJob({ jobToSign: jobToSign(tx), keypairs: [publicOnly], clientCollected: [], signers: [] }))
      .rejects.toThrow('submitTransaction.failed:signingFailed');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
