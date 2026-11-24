import { act, renderHook, waitFor } from '@testing-library/react';
import usePoolTrustlineUsage from '../usePoolTrustlineUsage.js';

const hoisted = vi.hoisted(() => ({ loadAccount: vi.fn() }));
vi.mock('../../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: (url) => ({
    loadAccount: (id) => hoisted.loadAccount(id, url),
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => { throw new Error('unused'); } }) }),
  }),
}));

const PK = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const PK2 = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

describe('usePoolTrustlineUsage (LP Stufe 3, Review TO-5)', () => {
  beforeEach(() => hoisted.loadAccount.mockReset());

  it('nach Konto- oder Netzwechsel sofort loading, nie der alte Stand; spaete Antworten verworfen', async () => {
    hoisted.loadAccount.mockResolvedValueOnce({ balances: [] });
    // Jeden Render mitschreiben: auch der erste Render nach dem Wechsel (vor dem Effekt) darf nie 'ready' sein.
    const renders = [];
    const { result, rerender } = renderHook(({ pk, net }) => {
      const usage = usePoolTrustlineUsage(pk, net);
      renders.push({ key: `${net}:${pk}`, status: usage.status });
      return usage;
    }, { initialProps: { pk: PK, net: 'PUBLIC' } });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const readyFor = (key) => renders.filter((r) => r.key === key && r.status === 'ready').length;

    const late = deferred();
    hoisted.loadAccount.mockImplementationOnce(() => late.promise);
    rerender({ pk: PK2, net: 'PUBLIC' });
    // im selben Render, ohne auf einen Effekt zu warten
    expect(result.current.status).toBe('loading');

    const late2 = deferred();
    hoisted.loadAccount.mockImplementationOnce(() => late2.promise);
    rerender({ pk: PK2, net: 'TESTNET' });
    expect(result.current.status).toBe('loading');
    // Antwort fuer das vorige Netz kommt spaet: bleibt verworfen
    await act(async () => { late.resolve({ balances: [] }); });
    expect(result.current.status).toBe('loading');
    // vor der Antwort fuer das jeweilige Konto und Netz kein einziger Render mit 'ready'
    expect(readyFor(`PUBLIC:${PK2}`)).toBe(0);
    expect(readyFor(`TESTNET:${PK2}`)).toBe(0);
    await act(async () => { late2.resolve({ balances: [] }); });
    expect(result.current.status).toBe('ready');
  });

  it('Ladefehler ergibt error, reload laedt neu; ohne Konto idle', async () => {
    hoisted.loadAccount.mockRejectedValueOnce(new Error('offline'));
    const { result, rerender } = renderHook(({ pk }) => usePoolTrustlineUsage(pk, 'PUBLIC'), { initialProps: { pk: PK } });
    await waitFor(() => expect(result.current.status).toBe('error'));
    hoisted.loadAccount.mockResolvedValueOnce({ balances: [] });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    rerender({ pk: '' });
    expect(result.current.status).toBe('idle');
  });
});
