import { act, renderHook } from '@testing-library/react';
import useIssuerHomeDomains from '../useIssuerHomeDomains.js';
import { ERROR_TTL_MS, clearIssuerHomeDomainCache } from '../stellar/issuerHomeDomains.js';

const hoisted = vi.hoisted(() => ({ loadAccount: vi.fn() }));
vi.mock('../stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServerForNetwork: () => ({ loadAccount: (id) => hoisted.loadAccount(id) }),
}));

const A = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const B = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

describe('useIssuerHomeDomains', () => {
  beforeEach(() => { clearIssuerHomeDomainCache(); hoisted.loadAccount.mockReset(); });
  afterEach(() => vi.useRealTimers());

  // Review HD-6
  it('nach einem Fehler: kein dauerhaftes wird geladen, neuer Versuch nach ERROR_TTL_MS, auch bei neuer Listen-Referenz', async () => {
    vi.useFakeTimers();
    hoisted.loadAccount.mockRejectedValueOnce(new Error('429')).mockResolvedValue({ home_domain: 'a.org' });
    const { result, rerender } = renderHook(({ list }) => useIssuerHomeDomains(list, 'PUBLIC', true), { initialProps: { list: [A] } });
    await act(flush);
    expect(result.current.failed).toBe(1);
    expect(result.current.pending).toBe(0);
    await act(async () => { vi.advanceTimersByTime(ERROR_TTL_MS / 2); await flush(); });
    rerender({ list: [A] }); // neue Referenz, gleicher Inhalt
    expect(result.current.pending).toBe(0);
    expect(hoisted.loadAccount).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(ERROR_TTL_MS); await flush(); });
    expect(hoisted.loadAccount).toHaveBeenCalledTimes(2);
    expect(result.current.domains).toEqual({ [A]: 'a.org' });
    expect(result.current.failed).toBe(0);
  });

  // Review HD-10
  it('hoechstens maxIssuers Abfragen, der Rest zaehlt als nicht geprueft', async () => {
    hoisted.loadAccount.mockResolvedValue({ home_domain: 'x.org' });
    const { result } = renderHook(() => useIssuerHomeDomains([A, B], 'PUBLIC', true, { maxIssuers: 1 }));
    await act(flush);
    expect(hoisted.loadAccount).toHaveBeenCalledTimes(1);
    expect(result.current.notChecked).toBe(1);
    expect(result.current.domains).toEqual({ [A]: 'x.org' });
  });

  it('Gegenprobe: ohne enabled keine Abfrage', async () => {
    renderHook(() => useIssuerHomeDomains([A], 'PUBLIC', false));
    await act(flush);
    expect(hoisted.loadAccount).not.toHaveBeenCalled();
  });
});
