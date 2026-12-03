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
import { guardedSubmit, lookupInLedger, mayBeInLedger } from '../guardedSubmit.js';
import { useAccountSendBlock } from '../useAccountSendBlock.js';
import { readSentEntry, writeSentEntry } from '../../batchPayment/batchPaymentStore.js';
import { txHashHex } from '../../stellar/txHash.js';
import { AmbiguousSubmitResultError, PreSubmitCheckError } from '../../stellar/submitTransactionSafely.js';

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
function txFailed400(transaction = 'tx_failed') {
  const e = new Error('Request failed with status code 400');
  e.response = { status: 400, data: { extras: { result_codes: { transaction, operations: ['op_underfunded'] } } } };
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

describe('F5R-7: resolvedDest und federationAccount im gespeicherten Eintrag', () => {
  const account = SRC.publicKey();
  const SECRET = Keypair.random().secret();

  it('Rundlauf, Secret wird leer, Ueberlaenge gekuerzt', () => {
    writeAccountEntry('PUBLIC', account, pinEntry({
      status: 'success', pin: false,
      payment: { dest: 'bob*x.com', amount: '1', assetKey: 'XLM', memoType: 'none', memoVal: '', resolvedDest: DEST, federationAccount: SECRET, extra: 'weg' },
    }));
    const p = readAccountEntry('PUBLIC', account).payment;
    expect(p).toMatchObject({ dest: 'bob*x.com', resolvedDest: DEST, federationAccount: '' });
    expect(p.extra).toBeUndefined();
    writeAccountEntry('PUBLIC', account, pinEntry({ status: 'success', pin: false, payment: { dest: DEST, resolvedDest: 'G'.repeat(300) } }));
    expect(readAccountEntry('PUBLIC', account).payment.resolvedDest.length).toBe(200);
  });
});

describe('Review Pins PN-1 bis PN-5', () => {
  const account = SRC.publicKey();
  const send = (srv, submit) => guardedSubmit({ network: 'PUBLIC', account, server: srv, buildTx: build(new Account(account, '100')), submit });

  it('PN-1: 400, aber erfolgreich im Ledger: unklar statt abgelehnt, Pin frei', async () => {
    writeAccountEntry('PUBLIC', account, pinEntry());
    let sentHash = '';
    const submit = vi.fn(async (_s, tx) => { sentHash = txHashHex(tx); throw txFailed400(); });
    const srv = server((hash) => (hash === sentHash ? { hash, successful: true } : nf()));
    const err = await send(srv, submit).catch((e) => e);
    expect(err).toBeInstanceOf(AmbiguousSubmitResultError);
    expect(err.hash).toBe(sentHash);
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ status: 'ambiguous', hash: sentHash });
    expect(readAccountEntry('PUBLIC', account).pin).toBeFalsy();
  });

  it('PN-2: Codes aus der Vorpruefung und Fehler vor dem POST fragen nicht nach', async () => {
    expect(mayBeInLedger(txFailed400('tx_bad_auth'))).toBe(false);
    expect(mayBeInLedger(txFailed400('tx_too_late'))).toBe(false);
    expect(mayBeInLedger(txFailed400('tx_fee_bump_inner_failed'))).toBe(true);
    expect(mayBeInLedger(new PreSubmitCheckError(new Error('x')))).toBe(false);
    const nonHttp = txFailed400(); nonHttp.response.status = 500;
    expect(mayBeInLedger(nonHttp)).toBe(false);
    for (const err of [txFailed400('tx_bad_auth'), new PreSubmitCheckError(new Error('memo'))]) {
      window.localStorage.clear();
      resetAccountSendGuardMemory();
      writeAccountEntry('PUBLIC', account, pinEntry());
      const lookups = vi.fn(() => nf());
      await expect(send(server(lookups), vi.fn(async () => { throw err; }))).rejects.toBe(err);
      expect(lookups).not.toHaveBeenCalled();
      expect(readAccountEntry('PUBLIC', account)).toMatchObject({ pin: true });
    }
  });

  it('PN-3: Zeitlimit und Abbruch beenden die Abfrage ohne Ergebnis', async () => {
    const hanging = { transactions: () => ({ transaction: () => ({ call: () => new Promise(() => {}) }) }) };
    const t0 = Date.now();
    expect(await lookupInLedger({ server: hanging, hash: 'a'.repeat(64), timeoutMs: 60 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    const ctrl = new AbortController();
    const p = lookupInLedger({ server: hanging, hash: 'a'.repeat(64), signal: ctrl.signal, timeoutMs: 60000 });
    ctrl.abort();
    expect(await p).toBeNull();
  });

  it('PN-4: erst nicht gefunden, beim zweiten Versuch im Ledger: frei', async () => {
    let calls = 0;
    const srv = server((hash) => { calls += 1; return calls === 1 ? nf() : { hash, successful: false }; });
    expect(await lookupInLedger({ server: srv, hash: 'c'.repeat(64), gapMs: 10 })).toBe('failed');
    expect(calls).toBe(2);
  });

  it('PN-5: innerer Hash eines Fee-Bumps zaehlt, ein fremder Hash nicht', async () => {
    const h = 'd'.repeat(64);
    expect(await lookupInLedger({ server: server(() => ({ hash: 'e'.repeat(64), inner_transaction: { hash: h }, successful: false })), hash: h, gapMs: 1 })).toBe('failed');
    expect(await lookupInLedger({ server: server(() => ({ hash: 'e'.repeat(64), successful: false })), hash: h, gapMs: 1, attempts: 1 })).toBeNull();
  });

  it('PN-5: Pin mit anderer Sequence bleibt trotz Treffer', async () => {
    // Eigener Pin auf 101 (wird genutzt), Pin der Sammelzahlung auf 105 waere nicht anwendbar:
    // deshalb nur der eigene Pin und ein Sammelzahlungs-Eintrag eines anderen Kontos mit 101.
    writeAccountEntry('PUBLIC', account, pinEntry());
    writeSentEntry('PUBLIC', 'other', pinEntry({ hash: 'f'.repeat(64), source: Keypair.random().publicKey() }));
    let sentHash = '';
    const submit = vi.fn(async (_s, tx) => { sentHash = txHashHex(tx); throw txFailed400(); });
    await send(server((hash) => (hash === sentHash ? { hash, successful: false } : nf())), submit).catch(() => {});
    expect(readAccountEntry('PUBLIC', account).pin).toBeFalsy();
    expect(readSentEntry('PUBLIC', 'other')).toMatchObject({ pin: true });
  });
});

describe('N4: Erneut senden, Sperre danach weg', () => {
  it('Erfolg: Sperre aufgehoben, Pin frei', async () => {
    const account = SRC.publicKey();
    const tx = signedTx(new Account(account, '100'));
    const hash = txHashHex(tx);
    writeAccountEntry('PUBLIC', account, {
      hash, at: Date.now(), status: 'ambiguous', maxTime: Math.floor(Date.now() / 1000) + 120, seq: String(tx.sequence),
      source: account, origin: 'payment', cause: { kind: 'network', status: null },
    });
    rememberSignedTx('PUBLIC', account, { hash, xdr: tx.toXDR(), networkPassphrase: Networks.PUBLIC });
    writeSentEntry('PUBLIC', 'fp2', pinEntry({ hash: 'b'.repeat(64), seq: String(tx.sequence) }));
    hoisted.submit.mockResolvedValue({ hash });
    const { result } = renderHook(() => useAccountSendBlock({ network: 'PUBLIC', account }));
    await waitFor(() => expect(result.current.block).not.toBeNull());
    await act(async () => { await result.current.resendNow(); });
    expect(readSentEntry('PUBLIC', 'fp2').pin).toBeFalsy();
    expect(result.current.block).toBeNull();
  });
});

describe('N13: dieselbe Aktion waehrend des Wartens am Lock gesendet', () => {
  const account = SRC.publicKey();
  const KEY = JSON.stringify(['swap', '10|native|USDC:GX']);
  const run = (actionKey, submit) => guardedSubmit({
    network: 'PUBLIC', account, server: server(() => nf()), buildTx: build(new Account(account, '100')), submit, actionKey,
  });

  async function twoTabs(keyB) {
    let releaseA;
    const submitA = vi.fn(() => new Promise((resolve) => { releaseA = () => resolve({ hash: 'x' }); }));
    const submitB = vi.fn(async () => ({ hash: 'y' }));
    const a = run(KEY, submitA);
    await waitFor(() => expect(submitA).toHaveBeenCalled());
    const b = run(keyB, submitB);
    // B wartet am Lock, waehrend A sendet
    await new Promise((r) => setTimeout(r, 50));
    expect(submitB).not.toHaveBeenCalled();
    releaseA();
    await a;
    return { b: await b.then(() => null, (e) => e), submitB };
  }

  it('gleiche Aktion: B sendet nicht (sentMeanwhile)', async () => {
    const { b, submitB } = await twoTabs(KEY);
    expect(b).toMatchObject({ reason: 'sentMeanwhile' });
    expect(submitB).not.toHaveBeenCalled();
    expect(readAccountEntry('PUBLIC', account)).toMatchObject({ status: 'success', actionKey: KEY });
  });

  it('Gegenprobe: andere Aktion wird nach dem Warten normal gesendet', async () => {
    const { b, submitB } = await twoTabs(JSON.stringify(['swap', '11|native|USDC:GX']));
    expect(b).toBeNull();
    expect(submitB).toHaveBeenCalledTimes(1);
  }, 10000);

  it('Gegenprobe: ohne Warten (bewusst erneut bestaetigt) wird gesendet', async () => {
    await run(KEY, vi.fn(async () => ({ hash: 'x' })));
    const submit = vi.fn(async () => ({ hash: 'y' }));
    await run(KEY, submit);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('actionKey ueberlebt die Bereinigung, leer und Secret fallen weg', () => {
    writeAccountEntry('PUBLIC', account, pinEntry({ status: 'success', pin: false, actionKey: KEY }));
    expect(readAccountEntry('PUBLIC', account).actionKey).toBe(KEY);
    writeAccountEntry('PUBLIC', account, pinEntry({ status: 'success', pin: false, actionKey: Keypair.random().secret() }));
    expect(readAccountEntry('PUBLIC', account).actionKey).toBeUndefined();
  });
});
