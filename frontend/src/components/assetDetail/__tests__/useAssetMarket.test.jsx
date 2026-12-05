// useAssetMarket mit Gegenwert (LP-Graph, Review LG-5, LG-6): Sperre ohne seriesOnly, fail-closed bei ungueltigem
// Asset, ein neues counter-Objekt mit gleichem Inhalt laedt nicht neu.
import { renderHook, waitFor } from '@testing-library/react';
import { Keypair } from '@stellar/stellar-sdk';
import useAssetMarket from '../useAssetMarket.js';
import { clearAggregationCache } from '../../../utils/stellar/assetMarket.js';

const hoisted = vi.hoisted(() => ({ agg: vi.fn() }));
vi.mock('../../../utils/stellar/stellarUtils.js', async (orig) => ({
  ...(await orig()),
  getHorizonServerForNetwork: () => ({
    serverURL: { toString: () => 'https://horizon.test' },
    tradeAggregation: (base, counter) => {
      const b = { limit: () => b, order: () => b, call: () => hoisted.agg(base, counter) };
      return b;
    },
  }),
}));

const ISSUER = Keypair.random().publicKey();
const ISSUER2 = Keypair.random().publicKey();

beforeEach(() => {
  clearAggregationCache();
  hoisted.agg.mockReset().mockResolvedValue({ records: [{ timestamp: String(Date.now() - 3600000), close: '1.1', counter_volume: '2' }] });
});

describe('useAssetMarket mit Gegenwert', () => {
  it('fragt mit dem Gegenwert; ein neues counter-Objekt mit gleichem Inhalt laedt nicht neu', async () => {
    const { result, rerender } = renderHook((p) => useAssetMarket(p), {
      initialProps: { code: 'EURC', issuer: ISSUER, network: 'PUBLIC', enabled: true, seriesOnly: true, counter: { code: 'USDC', issuer: ISSUER2 } },
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(hoisted.agg).toHaveBeenCalledTimes(1);
    expect(hoisted.agg.mock.calls[0][1].getCode()).toBe('USDC');
    rerender({ code: 'EURC', issuer: ISSUER, network: 'PUBLIC', enabled: true, seriesOnly: true, counter: { code: 'USDC', issuer: ISSUER2 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.agg).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);
  });

  it('ohne seriesOnly bleibt ein Gegenwert gesperrt (Orderbuch und Pfade rechnen in XLM)', async () => {
    const { result } = renderHook(() => useAssetMarket({ code: 'EURC', issuer: ISSUER, network: 'PUBLIC', enabled: true, counter: { code: 'USDC', issuer: ISSUER2 } }));
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.agg).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ loading: false, data: null, error: false });
  });

  it('ungueltiges Asset: nicht verfuegbar statt still leer (fail-closed)', async () => {
    const { result } = renderHook(() => useAssetMarket({ code: 'EURC', issuer: 'kaputt', network: 'PUBLIC', enabled: true, seriesOnly: true }));
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.data).toBeNull();
    expect(hoisted.agg).not.toHaveBeenCalled();
  });

  it('Gegenprobe: nicht freigegeben (enabled false) bleibt leer ohne Fehler', async () => {
    const { result } = renderHook(() => useAssetMarket({ code: 'EURC', issuer: 'kaputt', network: 'PUBLIC', enabled: false, seriesOnly: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.error).toBe(false);
  });
});
