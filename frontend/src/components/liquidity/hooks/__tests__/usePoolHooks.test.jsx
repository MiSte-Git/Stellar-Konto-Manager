import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import usePoolPosition from '../usePoolPosition.js';
import usePoolFeeStats from '../usePoolFeeStats.js';
import { clearPoolStatsCache } from '../../../../utils/stellar/poolStats.js';
import { normalizeNativePool } from '../../../../utils/stellar/liquidityPools.js';

const hoisted = vi.hoisted(() => ({ accountCall: vi.fn(), tradesCall: vi.fn() }));

vi.mock('../../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: (url) => ({
    serverURL: { toString: () => url },
    root: async () => ({ history_latest_ledger_closed_at: new Date().toISOString() }),
    accounts: () => ({ accountId: (id) => ({ call: () => hoisted.accountCall(id, url) }) }),
    trades: () => {
      const b = { forLiquidityPool: () => b, order: () => b, limit: () => b, cursor: () => b, call: () => hoisted.tradesCall(url) };
      return b;
    },
  }),
}));

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const PK2 = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const USDC_ISSUER = PK2;
const POOL_ID = 'a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088';
const pool = normalizeNativePool({
  id: POOL_ID, fee_bp: 30, total_shares: '100.0000000', total_trustlines: '1',
  reserves: [{ asset: 'native', amount: '1000.0000000' }, { asset: `USDC:${USDC_ISSUER}`, amount: '200.0000000' }],
});
const shares = (balance) => ({ balances: [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: POOL_ID, balance }] });
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

describe('usePoolPosition', () => {
  beforeEach(() => hoisted.accountCall.mockReset());

  it('zeigt nach einem Kontowechsel sofort laedt, nie die Position des alten Kontos, und verwirft die spaete Antwort', async () => {
    hoisted.accountCall.mockResolvedValueOnce(shares('25.0000000'));
    const { result, rerender } = renderHook(({ pk }) => usePoolPosition(pk, 'PUBLIC', POOL_ID), { initialProps: { pk: PK } });
    await waitFor(() => expect(result.current.status).toBe('found'));
    const late = deferred();
    hoisted.accountCall.mockImplementationOnce(() => late.promise);
    rerender({ pk: PK2 });
    expect(result.current).toMatchObject({ status: 'loading', balance: null });
    hoisted.accountCall.mockResolvedValue(shares('7.0000000'));
    rerender({ pk: PK });
    await waitFor(() => expect(result.current.balance?.balance).toBe('7.0000000'));
    await act(async () => { late.resolve(shares('99.0000000')); });
    expect(result.current.balance.balance).toBe('7.0000000');
  });

  it('ohne Konto none, ohne Trustline noTrustline, unbekanntes Konto accountNotFound', async () => {
    const { result, rerender } = renderHook(({ pk }) => usePoolPosition(pk, 'PUBLIC', POOL_ID), { initialProps: { pk: '' } });
    expect(result.current.status).toBe('none');
    hoisted.accountCall.mockResolvedValueOnce({ balances: [] });
    rerender({ pk: PK });
    await waitFor(() => expect(result.current.status).toBe('noTrustline'));
    hoisted.accountCall.mockRejectedValueOnce(Object.assign(new Error('nf'), { response: { status: 404 } }));
    rerender({ pk: PK2 });
    await waitFor(() => expect(result.current.status).toBe('accountNotFound'));
  });
});

describe('usePoolFeeStats', () => {
  beforeEach(() => {
    clearPoolStatsCache();
    hoisted.tradesCall.mockReset();
    hoisted.tradesCall.mockResolvedValue({ records: [] });
  });

  it('zeigt nach einem Netzwechsel sofort laedt, nie den alten Stand', async () => {
    const { result, rerender } = renderHook(({ net }) => usePoolFeeStats(net, pool), { initialProps: { net: 'PUBLIC' } });
    await waitFor(() => expect(result.current.status).toBe('done'));
    hoisted.tradesCall.mockImplementation(() => new Promise(() => {}));
    rerender({ net: 'TESTNET' });
    expect(result.current).toMatchObject({ status: 'loading', periods: [], at: null });
  });

  it('laedt unter StrictMode nur einmal und liefert ein Ergebnis', async () => {
    const wrapper = ({ children }) => <React.StrictMode>{children}</React.StrictMode>;
    const { result } = renderHook(() => usePoolFeeStats('PUBLIC', pool), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('done'));
    // eine leere Seite beendet den Verlauf; der Doppelaufruf teilt den Lauf
    expect(hoisted.tradesCall).toHaveBeenCalledTimes(1);
    expect(result.current.clock).toBe('ledger');
  });

  it('verwirft die Antwort nach dem Unmount', async () => {
    const page = deferred();
    hoisted.tradesCall.mockImplementationOnce(() => page.promise);
    const { result, unmount } = renderHook(() => usePoolFeeStats('PUBLIC', pool));
    expect(result.current.status).toBe('loading');
    unmount();
    await act(async () => { page.resolve({ records: [] }); });
    // letzter gerenderter Stand bleibt, kein Setzen nach dem Unmount
    expect(result.current.status).toBe('loading');
    expect(result.current.periods).toEqual([]);
  });
});
