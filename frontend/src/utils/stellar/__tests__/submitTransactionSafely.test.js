// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  AmbiguousSubmitResultError,
  SubmittedTransactionFailedError,
  txResultCodeFromXdr,
  findSubmittedTransaction,
  isAmbiguousSubmitError,
  submitTransactionSafely,
} from '../submitTransactionSafely.js';

function httpError(status, resultCodes) {
  const err = new Error(`http ${status}`);
  err.response = { status, data: resultCodes ? { extras: { result_codes: resultCodes } } : {} };
  return err;
}

function fakeTx(hashHex) {
  // Echte Bytes wie vom SDK (ab v17 ein reines Uint8Array), nicht nur ein toString-Stub.
  const bytes = Uint8Array.from(hashHex.match(/../g), (h) => parseInt(h, 16));
  // Ohne Memo und ohne Zahlungsoperation: die Memo-Pruefung (seit SFY-8 immer ohne skip) laedt kein Konto.
  return { hash: () => bytes, memo: { type: 'none' }, operations: [] };
}

function fakeServer({ transactionImpl, submitImpl } = {}) {
  return {
    transactions: () => ({
      transaction: (hash) => ({
        call: () => (transactionImpl ? transactionImpl(hash) : Promise.reject(httpError(404))),
      }),
    }),
    submitTransaction: submitImpl || vi.fn(),
    loadAccount: vi.fn(async () => ({ data_attr: {} })),
  };
}

describe('isAmbiguousSubmitError', () => {
  it('is not ambiguous when Horizon returned explicit result_codes', () => {
    expect(isAmbiguousSubmitError(httpError(400, { transaction: 'tx_bad_seq' }))).toBe(false);
  });

  it('is ambiguous when there is no response at all (network failure)', () => {
    expect(isAmbiguousSubmitError(new Error('network down'))).toBe(true);
  });

  it.each([408, 429, 500, 502, 503, 504])('treats HTTP %s without result_codes as ambiguous', (status) => {
    expect(isAmbiguousSubmitError(httpError(status))).toBe(true);
  });

  it('is not ambiguous for an unrelated status without result_codes', () => {
    expect(isAmbiguousSubmitError(httpError(401))).toBe(false);
  });
});

describe('findSubmittedTransaction', () => {
  it('returns null immediately when no hash is given (no lookup attempted)', async () => {
    const transactionImpl = vi.fn();
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, '');
    expect(result).toBeNull();
    expect(transactionImpl).not.toHaveBeenCalled();
  });

  it('returns the record as soon as Horizon confirms the hash', async () => {
    const record = { hash: 'abc123' };
    const transactionImpl = vi.fn().mockResolvedValue(record);
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, 'abc123', { attempts: 5, delayMs: 1 });
    expect(result).toBe(record);
    expect(transactionImpl).toHaveBeenCalledTimes(1);
  });

  it('retries on 404 (not yet visible) and eventually finds the transaction', async () => {
    const record = { hash: 'abc123' };
    const transactionImpl = vi.fn()
      .mockRejectedValueOnce(httpError(404))
      .mockRejectedValueOnce(httpError(404))
      .mockResolvedValueOnce(record);
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, 'abc123', { attempts: 5, delayMs: 1 });
    expect(result).toBe(record);
    expect(transactionImpl).toHaveBeenCalledTimes(3);
  });

  it('does not throw on a non-404 lookup error and keeps retrying', async () => {
    const record = { hash: 'abc123' };
    const transactionImpl = vi.fn()
      .mockRejectedValueOnce(httpError(500))
      .mockResolvedValueOnce(record);
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, 'abc123', { attempts: 5, delayMs: 1 });
    expect(result).toBe(record);
  });

  it('F5: ignores a 200 answer without the searched hash and keeps looking', async () => {
    const transactionImpl = vi.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ hash: 'ffff00', successful: true })
      .mockResolvedValueOnce({ hash: 'ABC123', successful: true });
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, 'abc123', { attempts: 5, delayMs: 1 });
    expect(result).toEqual({ hash: 'ABC123', successful: true });
    expect(transactionImpl).toHaveBeenCalledTimes(3);
    // Gegenprobe: nur fremde Antworten -> nichts gefunden
    const only = fakeServer({ transactionImpl: vi.fn().mockResolvedValue({ hash: 'ffff00', successful: true }) });
    expect(await findSubmittedTransaction(only, 'abc123', { attempts: 2, delayMs: 1 })).toBeNull();
  });

  it('gives up and returns null after exhausting all attempts', async () => {
    const transactionImpl = vi.fn().mockRejectedValue(httpError(404));
    const server = fakeServer({ transactionImpl });
    const result = await findSubmittedTransaction(server, 'abc123', { attempts: 3, delayMs: 1 });
    expect(result).toBeNull();
    expect(transactionImpl).toHaveBeenCalledTimes(3);
  });
});

describe('submitTransactionSafely', () => {
  it('returns the Horizon response directly on a clean submit', async () => {
    const submitted = { hash: 'ab'.repeat(32), successful: true };
    const submitImpl = vi.fn().mockResolvedValue(submitted);
    const server = fakeServer({ submitImpl });
    const result = await submitTransactionSafely(server, fakeTx('ab'.repeat(32)));
    expect(result).toBe(submitted);
  });

  it('rethrows a definite (non-ambiguous) failure without attempting a lookup', async () => {
    const definiteError = httpError(400, { transaction: 'tx_bad_seq' });
    const transactionImpl = vi.fn();
    const submitImpl = vi.fn().mockRejectedValue(definiteError);
    const server = fakeServer({ transactionImpl, submitImpl });
    await expect(submitTransactionSafely(server, fakeTx('abc123'))).rejects.toBe(definiteError);
    expect(transactionImpl).not.toHaveBeenCalled();
  });

  it('resolves with the confirmed record when an ambiguous failure turns out to have succeeded', async () => {
    const confirmed = { hash: 'abc123', successful: true };
    const submitImpl = vi.fn().mockRejectedValue(httpError(504));
    const transactionImpl = vi.fn().mockResolvedValue(confirmed);
    const server = fakeServer({ transactionImpl, submitImpl });
    const result = await submitTransactionSafely(server, fakeTx('abc123'));
    expect(result).toBe(confirmed);
  });

  it('throws AmbiguousSubmitResultError (not the original error) when the outcome cannot be confirmed either way', async () => {
    // findSubmittedTransaction's default retry schedule (8 attempts x 1500ms)
    // runs inside submitTransactionSafely with no way to override it from the
    // outside, so fake timers stand in for the ~10s of real waiting.
    vi.useFakeTimers();
    try {
      const originalErr = httpError(504);
      const submitImpl = vi.fn().mockRejectedValue(originalErr);
      const transactionImpl = vi.fn().mockRejectedValue(httpError(404));
      const server = fakeServer({ transactionImpl, submitImpl });

      const resultPromise = submitTransactionSafely(server, fakeTx('abc123'));
      const assertion = expect(resultPromise).rejects.toBeInstanceOf(AmbiguousSubmitResultError);
      await vi.advanceTimersByTimeAsync(8 * 1500);
      await assertion;

      const caught = await resultPromise.catch((e) => e);
      expect(caught.hash).toBe('abc123');
      expect(caught.cause).toBe(originalErr);
    } finally {
      vi.useRealTimers();
    }
  });
});

// result_xdr-Werte aus echten xdr.TransactionResult-Objekten erzeugt (txFailed / txBadSeq).
const RESULT_XDR_TX_FAILED = 'AAAAAAAAAGT/////AAAAAAAAAAA=';
const RESULT_XDR_TX_BAD_SEQ = 'AAAAAAAAAGT////7AAAAAA==';

describe('fehlgeschlagene Transaktion im Ledger nach mehrdeutigem Submit', () => {
  it('wirft SubmittedTransactionFailedError statt Erfolg zu melden', async () => {
    const record = { hash: 'abc123', successful: false, result_xdr: RESULT_XDR_TX_FAILED };
    const server = fakeServer({
      submitImpl: vi.fn().mockRejectedValue(httpError(504)),
      transactionImpl: vi.fn().mockResolvedValue(record),
    });
    const err = await submitTransactionSafely(server, fakeTx('abc123')).catch((e) => e);
    expect(err).toBeInstanceOf(SubmittedTransactionFailedError);
    expect(err).not.toBeInstanceOf(AmbiguousSubmitResultError);
    expect(err.hash).toBe('abc123');
    expect(err.response.data.extras.result_codes.transaction).toBe('tx_failed');
    expect(isAmbiguousSubmitError(err)).toBe(false);
  });

  it('F5: ohne eindeutiges successful kein Erfolg, sondern unklar', async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer({
        submitImpl: vi.fn().mockRejectedValue(httpError(504)),
        transactionImpl: vi.fn().mockResolvedValue({ hash: 'abc123' }),
      });
      const p = submitTransactionSafely(server, fakeTx('abc123')).catch((e) => e);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await p).toBeInstanceOf(AmbiguousSubmitResultError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('meldet weiterhin Erfolg, wenn successful true ist', async () => {
    const record = { hash: 'abc123', successful: true };
    const server = fakeServer({
      submitImpl: vi.fn().mockRejectedValue(httpError(504)),
      transactionImpl: vi.fn().mockResolvedValue(record),
    });
    await expect(submitTransactionSafely(server, fakeTx('abc123'))).resolves.toBe(record);
  });
});

describe('txResultCodeFromXdr', () => {
  it('uebersetzt den Ergebniscode in die Horizon-Schreibweise', () => {
    expect(txResultCodeFromXdr(RESULT_XDR_TX_FAILED)).toBe('tx_failed');
    expect(txResultCodeFromXdr(RESULT_XDR_TX_BAD_SEQ)).toBe('tx_bad_seq');
  });

  it('faellt bei unlesbarem XDR auf tx_failed zurueck', () => {
    expect(txResultCodeFromXdr('kaputt')).toBe('tx_failed');
    expect(txResultCodeFromXdr(undefined)).toBe('tx_failed');
  });
});

describe('Diagnose bei unklarem Ausgang', () => {
  it('haengt Request-Daten und das Ergebnis jeder Nachfrage an, ohne Body oder XDR', async () => {
    vi.useFakeTimers();
    try {
      const hash = 'ab'.repeat(32);
      const results = [httpError(404), new TypeError('Failed to fetch'), httpError(503)];
      let n = 0;
      const server = {
        ...fakeServer({
          transactionImpl: () => Promise.reject(results[Math.min(n++, results.length - 1)] ?? httpError(404)),
          submitImpl: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
        }),
        serverURL: new URL('https://horizon.stellar.org/?secret=x'),
      };
      const promise = submitTransactionSafely(server, { ...fakeTx(hash), toXDR: () => 'AAAAXDR' });
      const caught = promise.catch((e) => e);
      await vi.runAllTimersAsync();
      const err = await caught;
      expect(err).toBeInstanceOf(AmbiguousSubmitResultError);
      const { request, lookups } = err.diagnostics;
      expect(request).toMatchObject({
        method: 'POST',
        url: 'https://horizon.stellar.org/transactions',
        error: { name: 'TypeError', message: 'Failed to fetch', status: null, readable: false },
      });
      expect(Number.isNaN(Date.parse(request.at))).toBe(false);
      expect(request.durationMs).toBeGreaterThanOrEqual(0);
      expect(lookups).toHaveLength(8);
      expect(lookups.slice(0, 3).map((l) => l.result)).toEqual(['notFound', 'network', 'status']);
      expect(lookups[2].status).toBe(503);
      expect(JSON.stringify(err.diagnostics)).not.toContain('AAAAXDR');
      expect(JSON.stringify(err.diagnostics)).not.toContain('secret=x');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Gegenprobe: gefunden ergibt keinen unklaren Ausgang und das Verhalten bleibt gleich', async () => {
    const hash = 'cd'.repeat(32);
    const server = fakeServer({
      transactionImpl: () => Promise.resolve({ hash, successful: true }),
      submitImpl: vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    });
    await expect(submitTransactionSafely(server, fakeTx(hash))).resolves.toMatchObject({ hash });
    const lookups = [];
    await findSubmittedTransaction(server, hash, { lookups, delayMs: 0 });
    expect(lookups).toEqual([expect.objectContaining({ result: 'found' })]);
  });
});

// Fee-Bump (N2/F6): Horizon fuehrt fuer Fee-Bumps die Objekte inner_transaction und
// fee_bump_transaction (Typen des SDK: TransactionResponse). Welcher Hash oben steht, haengt
// vom abgefragten Hash ab; beide Formen muessen als Treffer zaehlen, angezeigt wird unser Hash.
// result_xdr: Ergebnis der aeusseren Transaktion, txFeeBumpInnerFailed mit innerem txFailed
// (Operation payment underfunded), erzeugt mit xdr.TransactionResult des SDK.
const RESULT_XDR_FEE_BUMP_INNER_FAILED = 'AAAAAAAAAMj////zq6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6sAAAAAAAAAZP////8AAAABAAAAAAAAAAH////+AAAAAAAAAAA=';
describe('Fee-Bump einer anderen Partei um unsere Transaktion (F6)', () => {
  const ours = 'ab'.repeat(32);
  const outer = 'cd'.repeat(32);
  const innerForm = { hash: ours, successful: true, inner_transaction: { hash: ours }, fee_bump_transaction: { hash: outer } };
  const outerForm = { hash: outer, id: outer, successful: true, inner_transaction: { hash: ours }, fee_bump_transaction: { hash: outer } };

  it.each([['innerer Hash oben', innerForm], ['aeusserer Hash oben', outerForm]])('findSubmittedTransaction findet den Datensatz (%s)', async (_n, record) => {
    const server = fakeServer({ transactionImpl: vi.fn().mockResolvedValue(record) });
    await expect(findSubmittedTransaction(server, ours, { attempts: 1 })).resolves.toBe(record);
  });

  it.each([['innerer Hash oben', innerForm], ['aeusserer Hash oben', outerForm]])('Erfolg zeigt unseren Hash, der Fee-Bump-Hash steht zusaetzlich da (%s)', async (_n, record) => {
    const server = fakeServer({ submitImpl: vi.fn().mockRejectedValue(httpError(504)), transactionImpl: vi.fn().mockResolvedValue(record) });
    const res = await submitTransactionSafely(server, fakeTx(ours));
    expect(res.hash).toBe(ours);
    expect(res.feeBumpHash).toBe(outer);
  });

  it('Gegenprobe: fremde innere Transaktion zaehlt nicht', async () => {
    const server = fakeServer({ transactionImpl: vi.fn().mockResolvedValue({ hash: outer, successful: true, inner_transaction: { hash: 'ef'.repeat(32) } }) });
    await expect(findSubmittedTransaction(server, ours, { attempts: 1 })).resolves.toBeNull();
  });

  it('innere Transaktion im Ledger fehlgeschlagen: Fehlercode der inneren Transaktion, Fee-Bump-Hash dabei', async () => {
    expect(txResultCodeFromXdr(RESULT_XDR_FEE_BUMP_INNER_FAILED)).toBe('tx_failed');
    const record = { ...outerForm, successful: false, result_xdr: RESULT_XDR_FEE_BUMP_INNER_FAILED };
    const server = fakeServer({ submitImpl: vi.fn().mockRejectedValue(httpError(504)), transactionImpl: vi.fn().mockResolvedValue(record) });
    const err = await submitTransactionSafely(server, fakeTx(ours)).catch((e) => e);
    expect(err).toBeInstanceOf(SubmittedTransactionFailedError);
    expect(err.hash).toBe(ours);
    expect(err.feeBumpHash).toBe(outer);
    expect(err.response.data.extras.result_codes.transaction).toBe('tx_failed');
  });
});

// Gemeinsame Horizon-Antworten für Browser, Node und PHP (F-10, SKM-03 und SKM-20).
describe('isAmbiguousSubmitError: gemeinsame Fixture mit den Backends (F-10)', async () => {
  const fs = await import('node:fs');
  const { cases, expectedHash } = JSON.parse(fs.readFileSync(new URL('../../../../../test/assets/submit-classification.json', import.meta.url), 'utf8'));
  it.each(cases.filter(c => c.status >= 200 && c.status < 300))('SKM-03: $name', async (c) => {
    const post = vi.fn().mockResolvedValue(c.data);
    const server = fakeServer({ submitImpl: post });
    const result = submitTransactionSafely(server, fakeTx(expectedHash), { skipMemoRequiredCheck: true });
    if (c.unclear) {
      await expect(result).rejects.toMatchObject({ name: 'AmbiguousSubmitResultError', hash: expectedHash });
    } else {
      await expect(result).resolves.toMatchObject({ hash: expectedHash });
    }
    expect(post).toHaveBeenCalledTimes(1);
  });

  // Review SF-8: 2xx mit fehlendem oder fremdem Hash traegt eine eigene Ursache, nicht Netzwerkfehler.
  it('SF-8: 2xx mit fremdem Hash nennt die Ursache und den empfangenen Hash', async () => {
    const other = (expectedHash[0] === 'e' ? 'f' : 'e') + expectedHash.slice(1);
    const server = fakeServer({ submitImpl: vi.fn().mockResolvedValue({ hash: other, successful: true }) });
    const err = await submitTransactionSafely(server, fakeTx(expectedHash), { skipMemoRequiredCheck: true }).catch((e) => e);
    expect(err).toMatchObject({ name: 'AmbiguousSubmitResultError', hash: expectedHash });
    expect(err.cause).toMatchObject({ name: 'UnverifiedSubmitResponseError', receivedHash: other });
    const missing = await submitTransactionSafely(fakeServer({ submitImpl: vi.fn().mockResolvedValue({ successful: true }) }), fakeTx(expectedHash), { skipMemoRequiredCheck: true }).catch((e) => e);
    expect(missing.cause).toMatchObject({ name: 'UnverifiedSubmitResponseError', receivedHash: '' });
  });

  const errorCases = cases.filter((c) => !(typeof c.status === 'number' && c.status >= 200 && c.status < 300));
  const errorFor = (c) => (c.status === null
    ? new Error('socket hang up')
    : Object.assign(new Error(`status ${c.status}`), { response: { status: c.status, data: c.data } }));

  it('Fixture hat Fehlerfaelle', () => expect(errorCases.length).toBeGreaterThanOrEqual(20));

  it.each(errorCases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(isAmbiguousSubmitError(errorFor(c))).toBe(c.unclear);
  });

  // Die Aenderung darf nur eindeutig zu unklar machen, nie umgekehrt: Wo die alte Regel unklar sagte,
  // sagt die neue es auch. Alte Regel wortgleich (Stand vor F-10).
  const oldRule = (err) => {
    const extras = err?.response?.data?.extras;
    if (extras?.result_codes) return false;
    const status = err?.response?.status;
    return !status || status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
  };
  it('nie weniger unklar als vorher (kein Fall wechselt von unklar zu abgelehnt)', () => {
    const more = [];
    for (const c of errorCases) {
      const err = errorFor(c);
      if (oldRule(err)) expect(isAmbiguousSubmitError(err), c.name).toBe(true);
      else if (isAmbiguousSubmitError(err)) more.push(c.name);
    }
    expect(more.length).toBeGreaterThan(0);
  });
});
