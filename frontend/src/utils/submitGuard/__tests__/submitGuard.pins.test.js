// N4 und N5 (Review Buendel 4a): Pins werden auch nach "Erneut senden" und nach einer direkten
// 400-Antwort fuer eine im Ledger fehlgeschlagene Transaktion freigegeben.
import { renderHook, act, waitFor } from '@testing-library/react';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const hoisted = vi.hoisted(() => ({ submit: vi.fn() }));
vi.mock('../../stellar/submitTransactionSafely.js', async (orig) => ({
  ...(await orig()),
  submitTransactionSafely: (...args) => hoisted.submit(...args),
}));
vi.mock('../../stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServerForNetwork: () => ({}),
}));

import {
  readAccountEntry, rememberSignedTx, resetAccountSendGuardMemory, writeAccountEntry,
} from '../accountSendGuard.js';
import { guardedSubmit } from '../guardedSubmit.js';
import { useAccountSendBlock } from '../useAccountSendBlock.js';
import { readSentEntry, writeSentEntry } from '../../batchPayment/batchPaymentStore.js';
import { txHashHex } from '../../stellar/txHash.js';

const SRC = Keypair.random();
const DEST = Keypair.random().publicKey();
const nf = () => { const e = new Error('nf'); e.response = { status: 404 }; return e; };

function signedTx(seqAccount) {
  const tx = new TransactionBuilder(seqAccount, { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.payment({ destination: DEST, amount: '1', asset: Asset.native() }))
    .setTimeout(60).build();
  tx.sign(SRC);
  return tx;
}

function build(seqAccount) {
  return async ({ adjustAccount }) => ({ tx: signedTx(adjustAccount ? adjustAccount(seqAccount) : seqAccount), meta: {} });
}

function server(tx) {
  return {
    transactions: () => ({ transaction: (hash) => ({ call: async () => { const r = tx(hash); if (r instanceof Error) throw r; return r; } }) }),
  };
}

// 400 mit result_codes wie von Horizon (kein SubmittedTransactionFailedError, nicht unklar).
function txFailed400() {
  const e = new Error('Request failed with status code 400');
  e.response = { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } };
  return e;
}

const pinEntry = (o = {}) => ({
  hash: 'a'.repeat(64), at: Date.now(), settledAt: Date.now(), status: 'notApplied', maxTime: 2000, seq: '101',
  source: SRC.publicKey(), origin: 'payment', pin: true, ...o,
});

beforeEach(() => {
  window.localStorage.clear();
  resetAccountSendGuardMemory();
  hoisted.submit.mockReset();
});

describe('N5: direkte 400-Antwort mit Pin', () => {
  const account = SRC.publicKey();

  it('Transaktion im Ledger fehlgeschlagen: Pin frei, Eintrag wie vorher', async () => {
    writeAccountEntry('PUBLIC', account, pinEntry());
    let sentHash = '';
    const submit = vi.fn(async (_s, tx) => { sentHash = txHashHex(tx); throw txFailed400(); });
    const srv = server((hash) => (hash === sentHash ? { hash, successful: false } : nf()));
    await expect(guardedSubmit({ network: 'PUBLIC', account, server: srv, buildTx: build(new Account(account, '100')), submit }))
      .rejects.toThrow('400');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ status: 'notApplied', seq: '101' });
    expect(readAccountEntry('PUBLIC', account).pin).toBeFalsy();
  });

  it('Gegenprobe: Hash nicht im Ledger (nur Vorpruefung abgelehnt): Pin bleibt', async () => {
    writeAccountEntry('PUBLIC', account, pinEntry());
    const submit = vi.fn(async () => { throw txFailed400(); });
    await expect(guardedSubmit({ network: 'PUBLIC', account, server: server(() => nf()), buildTx: build(new Account(account, '100')), submit }))
      .rejects.toThrow('400');
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ status: 'notApplied', pin: true });
  });

  it('Gegenprobe: Abfrage scheitert: Pin bleibt', async () => {
    writeAccountEntry('PUBLIC', account, pinEntry());
    const submit = vi.fn(async () => { throw txFailed400(); });
    const err = new Error('down'); err.response = { status: 503 };
    await expect(guardedSubmit({ network: 'PUBLIC', account, server: server(() => err), buildTx: build(new Account(account, '100')), submit }))
      .rejects.toThrow('400');
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ pin: true });
  });

  it('Pin der Sammelzahlung mit derselben Sequence wird ebenfalls frei', async () => {
    writeSentEntry('PUBLIC', 'fp', pinEntry({ hash: 'b'.repeat(64), seq: '101' }));
    let sentHash = '';
    const submit = vi.fn(async (_s, tx) => { sentHash = txHashHex(tx); throw txFailed400(); });
    const srv = server((hash) => (hash === sentHash ? { hash, successful: false } : nf()));
    await expect(guardedSubmit({ network: 'PUBLIC', account, server: srv, buildTx: build(new Account(account, '100')), submit }))
      .rejects.toThrow('400');
    expect(readSentEntry('PUBLIC', 'fp').pin).toBeFalsy();
  });

  it('ohne Pin wird nicht nachgefragt', async () => {
    const lookups = vi.fn(() => nf());
    const submit = vi.fn(async () => { throw txFailed400(); });
    await expect(guardedSubmit({ network: 'PUBLIC', account, server: server(lookups), buildTx: build(new Account(account, '100')), submit }))
      .rejects.toThrow('400');
    expect(lookups).not.toHaveBeenCalled();
  });
});

describe('N4: Erneut senden gibt Pins frei', () => {
  const account = SRC.publicKey();

  function setupAmbiguousWithBatchPin() {
    // Unklare Transaktion mit Sequence 101, gebaut mit dem Pin einer Sammelzahlungs-Zahlung.
    const tx = signedTx(new Account(account, '100'));
    const hash = txHashHex(tx);
    writeSentEntry('PUBLIC', 'fp', pinEntry({ hash: 'b'.repeat(64), seq: String(tx.sequence) }));
    writeAccountEntry('PUBLIC', account, {
      hash, at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 120, seq: String(tx.sequence),
      source: account, origin: 'payment', cause: { kind: 'network', status: null },
    });
    rememberSignedTx('PUBLIC', account, { hash, xdr: tx.toXDR(), networkPassphrase: Networks.PUBLIC });
    return hash;
  }

  it('Erfolg: Eintrag gesendet, Pin derselben Sequence frei', async () => {
    setupAmbiguousWithBatchPin();
    hoisted.submit.mockResolvedValue({ hash: 'x' });
    const { result } = renderHook(() => useAccountSendBlock({ network: 'PUBLIC', account }));
    await waitFor(() => expect(result.current.block).not.toBeNull());
    await act(async () => { await result.current.resendNow(); });
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ status: 'success' });
    expect(readSentEntry('PUBLIC', 'fp').pin).toBeFalsy();
  });

  it('Gegenprobe: abgelehnt: Pin bleibt', async () => {
    setupAmbiguousWithBatchPin();
    hoisted.submit.mockRejectedValue(txFailed400());
    const { result } = renderHook(() => useAccountSendBlock({ network: 'PUBLIC', account }));
    await waitFor(() => expect(result.current.block).not.toBeNull());
    await act(async () => { await result.current.resendNow(); });
    expect(readSentEntry('PUBLIC', 'fp')).toMatchObject({ pin: true });
  });
});
