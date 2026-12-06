import { act, renderHook } from '@testing-library/react';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import useLiquidityAction from '../useLiquidityAction.js';
import { resetServerNetworkCalls, serverNetworkCalls } from '../../../../test/horizonMock.js';
import { resetAccountSendGuardMemory } from '../../../../utils/submitGuard/accountSendGuard.js';

const hoisted = vi.hoisted(() => ({ submit: vi.fn(), remember: vi.fn(), finish: null }));
vi.mock('../../../../utils/multisig/unsignedTx.js', async (importOriginal) => {
  const orig = await importOriginal();
  return { ...orig, finishUnsignedTx: (...args) => (hoisted.finish ? hoisted.finish(...args) : orig.finishUnsignedTx(...args)) };
});
vi.mock('../../../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  rememberAfterSuccess: (...args) => hoisted.remember(...args),
}));

vi.mock('../../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: async () => { throw new Error('offline'); },
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => { throw new Error('offline'); } }) }),
    feeStats: async () => { throw new Error('offline'); },
    root: async () => ({ network_passphrase: Networks.PUBLIC }),
  }),
}));

vi.mock('../../../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: (...args) => hoisted.submit(...args),
}));

const owner = Keypair.random();
// Stabile Referenz wie bei useTranslation, sonst laedt der Hook bei jedem Render neu.
const t = (key) => key;
const hookProps = { publicKey: owner.publicKey(), network: 'PUBLIC', poolId: 'a'.repeat(64), operationType: 'liquidityPoolDeposit', t };

function buildTx() {
  return new TransactionBuilder(new Account(owner.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.PUBLIC })
    .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
    .setTimeout(60)
    .build();
}

describe('useLiquidityAction send', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.submit.mockResolvedValue({ hash: 'first' });
    hoisted.remember.mockReset();
    hoisted.remember.mockResolvedValue(true);
  });

  it('merkt die Keys nach erfolgreichem Senden mit dem Haken aus dem Dialog, im Netz des Dialogs', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    expect(result.current.modalProps.network).toBe('PUBLIC');
    expect(result.current.modalProps.accountId).toBe(owner.publicKey());
    act(() => { result.current.begin({}, async () => ({ tx: buildTx() })); });
    const collected = [{ keypair: owner }];
    await act(async () => { await result.current.modalProps.onConfirm(collected, true); });
    expect(hoisted.remember).toHaveBeenCalledWith(owner.publicKey(), collected, true, 'PUBLIC', expect.any(Number));
  });

  it('Gegenprobe: eindeutig abgelehnt, nichts gemerkt', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    hoisted.submit.mockRejectedValueOnce(Object.assign(new Error('rejected'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } }));
    act(() => { result.current.begin({}, async () => ({ tx: buildTx() })); });
    await act(async () => { await result.current.modalProps.onConfirm([{ keypair: owner }], true); });
    expect(hoisted.remember).not.toHaveBeenCalled();
  });

  it('sendet bei zwei gleichzeitigen Bestaetigungen (Doppelklick) genau einmal: work laeuft nur einmal, nur eine Transaktion wird signiert', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    const txs = [];
    const work = vi.fn(async () => {
      const tx = buildTx();
      txs.push(tx);
      return { tx };
    });
    act(() => { result.current.begin({}, work); });
    await act(async () => {
      await Promise.all([
        result.current.modalProps.onConfirm([{ keypair: owner }]),
        result.current.modalProps.onConfirm([{ keypair: owner }]),
      ]);
    });

    expect(work).toHaveBeenCalledTimes(1);
    expect(hoisted.submit).toHaveBeenCalledTimes(1);
    expect(txs).toHaveLength(1);
    expect(txs[0].signatures).toHaveLength(1);
    expect(result.current.result).toEqual({ hash: 'first' });
  });

  it('erlaubt nach einem eindeutigen Fehlschlag einen neuen Ablauf mit genau einem Senden', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    hoisted.submit.mockRejectedValueOnce(Object.assign(new Error('rejected'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } }));
    const work = async () => ({ tx: buildTx() });
    act(() => { result.current.begin({}, work); });
    await act(async () => { await result.current.modalProps.onConfirm([{ keypair: owner }]); });
    expect(result.current.modalProps.errorMessage).toBeTruthy();
    // Eindeutig abgelehnt: keine Sperre, der Eintrag ist zurueckgenommen.
    expect(result.current.blocked).toBe(false);

    // Erneuter Versuch nach einem eindeutigen Fehlschlag: eigener Ablauf, eigenes Senden
    await act(async () => { await result.current.modalProps.onConfirm([{ keypair: owner }]); });
    expect(hoisted.submit).toHaveBeenCalledTimes(2);
    expect(result.current.result).toEqual({ hash: 'first' });
  });
});

describe('useLiquidityAction: Abbau waehrend eines Ablaufs (AB-11)', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.remember.mockReset();
    hoisted.remember.mockResolvedValue(true);
  });

  it('meldet einen beim Abbau laufenden Submit als abgehaengt, bis das Ergebnis im Hintergrund angekommen ist', async () => {
    let resolveSubmit;
    hoisted.submit.mockImplementation(() => new Promise((resolve) => { resolveSubmit = resolve; }));
    const onDetachedChange = vi.fn();
    const onBackgroundResult = vi.fn();
    const { result, unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange, onBackgroundResult }));
    act(() => { result.current.begin({}, async () => ({ tx: buildTx() })); });
    let confirm;
    act(() => { confirm = result.current.modalProps.onConfirm([{ keypair: owner }]); });
    await vi.waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));

    unmount();
    expect(onDetachedChange.mock.calls).toEqual([[true]]);

    await act(async () => { resolveSubmit({ hash: 'late' }); await confirm; });
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', hash: 'late' }));
    expect(onDetachedChange.mock.calls).toEqual([[true], [false]]);
    // Ergebnis vor der Freigabe: der Waechter faellt erst weg, wenn die Seite das Ergebnis hat.
    expect(onBackgroundResult.mock.invocationCallOrder[0]).toBeLessThan(onDetachedChange.mock.invocationCallOrder[1]);
  });

  it('Gegenprobe: Abbau ohne laufenden Ablauf meldet nichts', () => {
    const onDetachedChange = vi.fn();
    const { unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange }));
    unmount();
    expect(onDetachedChange).not.toHaveBeenCalled();
  });

  it('meldet einen Ablauf, der beim Abbau noch nicht sendet, nicht als abgehaengt (B1-2)', async () => {
    let resolveWork;
    const onDetachedChange = vi.fn();
    const { result, unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange }));
    act(() => { result.current.begin({}, () => new Promise((resolve) => { resolveWork = resolve; })); });
    let confirm;
    act(() => { confirm = result.current.modalProps.onConfirm([{ keypair: owner }]); });
    await vi.waitFor(() => expect(resolveWork).toBeTypeOf('function'));

    unmount();
    // work() merkt den Abbau (alive) und liefert null: nichts gesendet, kein Ergebnis, kein Waechter.
    await act(async () => { resolveWork(null); await confirm; });
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(onDetachedChange).not.toHaveBeenCalled();
  });

  it('meldet auch einen Fehler beim abgehaengten Senden vor der Freigabe', async () => {
    let rejectSubmit;
    hoisted.submit.mockImplementation(() => new Promise((_, reject) => { rejectSubmit = reject; }));
    const onDetachedChange = vi.fn();
    const onBackgroundResult = vi.fn();
    const { result, unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange, onBackgroundResult }));
    act(() => { result.current.begin({}, async () => ({ tx: buildTx() })); });
    let confirm;
    act(() => { confirm = result.current.modalProps.onConfirm([{ keypair: owner }]); });
    await vi.waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => {
      rejectSubmit(Object.assign(new Error('rejected'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } } }));
      await confirm;
    });
    expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(onDetachedChange.mock.calls).toEqual([[true], [false]]);
    expect(onBackgroundResult.mock.invocationCallOrder[0]).toBeLessThan(onDetachedChange.mock.invocationCallOrder[1]);
  });

  describe('Job und XDR-Export', () => {
    afterEach(() => { hoisted.finish = null; });

    it('Job: Abbau waehrend des Anlegens haelt den Waechter bis jobCreated im Hintergrund', async () => {
      let resolveFinish;
      hoisted.finish = vi.fn(() => new Promise((resolve) => { resolveFinish = resolve; }));
      const onDetachedChange = vi.fn();
      const onBackgroundResult = vi.fn();
      const { result, unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange, onBackgroundResult }));
      let run;
      act(() => { run = result.current.prepareJob(async () => ({ tx: buildTx(), items: [] })); });
      await vi.waitFor(() => expect(hoisted.finish).toHaveBeenCalledTimes(1));
      unmount();
      expect(onDetachedChange.mock.calls).toEqual([[true]]);
      await act(async () => { resolveFinish({ id: 'job1', hash: 'h1' }); await run; });
      expect(onBackgroundResult).toHaveBeenCalledWith(expect.objectContaining({ type: 'jobCreated', jobId: 'job1' }));
      expect(onDetachedChange.mock.calls).toEqual([[true], [false]]);
    });

    it('XDR-Export: Abbau waehrend des Bauens meldet nichts, es entsteht nichts', async () => {
      let resolveWork;
      hoisted.finish = vi.fn(async () => ({ xdr: 'x', hash: 'h' }));
      const onDetachedChange = vi.fn();
      const { result, unmount } = renderHook(() => useLiquidityAction({ ...hookProps, onDetachedChange }));
      let run;
      act(() => { run = result.current.exportXdr(() => new Promise((resolve) => { resolveWork = resolve; })); });
      await vi.waitFor(() => expect(resolveWork).toBeTypeOf('function'));
      unmount();
      await act(async () => { resolveWork({ tx: buildTx(), items: [] }); await run; });
      expect(hoisted.finish).not.toHaveBeenCalled();
      expect(onDetachedChange).not.toHaveBeenCalled();
    });
  });
});

describe('useLiquidityAction: Netz des Ablaufs', () => {
  beforeEach(() => {
    hoisted.submit.mockReset();
    hoisted.submit.mockResolvedValue({ hash: 'h' });
    resetServerNetworkCalls();
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
  });
  afterEach(() => window.localStorage.removeItem('SKM_NETWORK'));

  it('erzeugt den Server mit dem Netz des Dialogs und signiert nicht nach einem Wechsel in einem anderen Tab', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    const tx = buildTx();
    act(() => {
      result.current.begin({}, async () => {
        // work() laedt frisch; waehrenddessen wechselt ein anderer Tab das Netz.
        window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
        return { tx };
      });
    });
    await act(async () => { await result.current.modalProps.onConfirm([{ keypair: owner }]); });

    expect(serverNetworkCalls.length).toBeGreaterThan(0);
    expect(serverNetworkCalls.every((n) => n === 'PUBLIC')).toBe(true);
    expect(hoisted.submit).not.toHaveBeenCalled();
    expect(tx.signatures).toHaveLength(0);
    expect(result.current.modalProps.errorMessage).toBe('createAccount:networkChanged.funderAborted');
  });

  it('legt nach einem Wechsel in einem anderen Tab keinen Job an', async () => {
    const { result } = renderHook(() => useLiquidityAction(hookProps));
    await act(async () => {
      await result.current.prepareJob(async () => {
        window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
        return { tx: buildTx(), items: [] };
      });
    });
    expect(result.current.jobCreated).toBe(false);
    expect(result.current.jobError).toBe('createAccount:networkChanged.funderAborted');
  });
});


// Der Sendeschutz speichert einen unklaren Ausgang pro Konto: kein Zustand zwischen den Tests.
beforeEach(() => {
  Object.keys(window.localStorage).filter((k) => k.startsWith('skm_')).forEach((k) => window.localStorage.removeItem(k));
  resetAccountSendGuardMemory();
});
