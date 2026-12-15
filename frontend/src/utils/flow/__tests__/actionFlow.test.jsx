import React from 'react';
import { act, render } from '@testing-library/react';
import { startFlow, useActionFlow, isFlowInvalidError } from '../actionFlow.js';
import { getNetworkEpoch, setGlobalNetwork } from '../../globalNetwork.js';
import { clearAllSessionSecrets } from '../../sessionSecrets.js';

const storageEvent = (oldValue, newValue, key = 'SKM_NETWORK') => act(() => {
  window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
});

beforeEach(() => { window.localStorage.setItem('SKM_NETWORK', 'TESTNET'); getNetworkEpoch(); });
afterEach(() => { window.localStorage.setItem('SKM_NETWORK', 'TESTNET'); });

describe('Netzepoche', () => {
  it('steigt bei Wechsel hin und zurueck in einem anderen Tab, obwohl der Endstand gleich ist', () => {
    const before = getNetworkEpoch();
    storageEvent('TESTNET', 'PUBLIC');
    storageEvent('PUBLIC', 'TESTNET');
    expect(getNetworkEpoch()).toBeGreaterThan(before);
  });
  it('steigt beim Wechsel im eigenen Tab und bei geaendertem Speicher ohne Ereignis', () => {
    const a = getNetworkEpoch();
    act(() => { setGlobalNetwork('PUBLIC'); });
    const b = getNetworkEpoch();
    expect(b).toBeGreaterThan(a);
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(getNetworkEpoch()).toBeGreaterThan(b);
  });
  it('steigt bei einem Ereignis mit abweichendem Detail (fail-closed)', () => {
    const a = getNetworkEpoch();
    act(() => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' })); });
    expect(getNetworkEpoch()).toBeGreaterThan(a);
  });
  it('Gegenprobe: andere Schluessel und gleiche Werte aendern nichts', () => {
    const a = getNetworkEpoch();
    storageEvent('1', '2', 'SKM_XLM_PRICE');
    storageEvent('TESTNET', 'TESTNET');
    act(() => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'TESTNET' })); });
    expect(getNetworkEpoch()).toBe(a);
  });
});

describe('startFlow', () => {
  it('bleibt gueltig ohne Aenderung', () => {
    let account = 'A';
    const flow = startFlow({ sources: { account: () => account, selection: () => [{ id: 'b', h: 'x' }] } });
    expect(flow.valid()).toBe(true);
    expect(flow.isStale()).toBe(false);
  });
  it.each([
    ['Netzwechsel mit Rueckkehr', () => { storageEvent('TESTNET', 'PUBLIC'); storageEvent('PUBLIC', 'TESTNET'); }],
    ['Sperre', () => act(() => { clearAllSessionSecrets(); })],
    ['gespeichertes Netz ohne Ereignis', () => { window.localStorage.setItem('SKM_NETWORK', 'PUBLIC'); }],
  ])('wird ungueltig bei %s', (_n, change) => {
    const flow = startFlow();
    change();
    expect(flow.valid()).toBe(false);
  });
  it('bleibt ungueltig, auch wenn eine Quelle zurueckkehrt', () => {
    let account = 'A';
    const flow = startFlow({ sources: { account: () => account } });
    account = 'B';
    expect(flow.valid()).toBe(false);
    account = 'A';
    expect(flow.valid()).toBe(false);
  });
  it('vergleicht Listen nach Inhalt: gleiche neue Liste gueltig, andere Auswahl ungueltig', () => {
    let sel = [{ id: 'b', txHash: 'h-b', status: 'expired' }];
    const flow = startFlow({ sources: { selection: () => sel } });
    sel = [{ id: 'b', txHash: 'h-b', status: 'expired' }];
    expect(flow.valid()).toBe(true);
    sel = [{ id: 'a', txHash: 'h-a', status: 'expired' }];
    expect(flow.valid()).toBe(false);
  });
  it('assertValid wirft einen erkennbaren Fehler, dispose entwertet', () => {
    const flow = startFlow();
    flow.dispose();
    expect(() => flow.assertValid()).toThrow();
    try { flow.assertValid(); } catch (e) { expect(isFlowInvalidError(e)).toBe(true); }
  });
});

describe('useActionFlow', () => {
  function Host({ api }) {
    api.current = useActionFlow();
    return <span data-testid="busy">{String(api.current.busy)}</span>;
  }
  it('hoechstens ein Ablauf; end gibt nur der laufende frei; busy folgt', () => {
    const api = { current: null };
    const view = render(<Host api={api} />);
    let first;
    act(() => { first = api.current.begin(); });
    expect(first).not.toBeNull();
    expect(view.getByTestId('busy').textContent).toBe('true');
    expect(api.current.begin()).toBeNull();
    act(() => { first.end(); });
    expect(view.getByTestId('busy').textContent).toBe('false');
    let second;
    act(() => { second = api.current.begin(); });
    expect(second).not.toBeNull();
    act(() => { first.end(); });
    expect(view.getByTestId('busy').textContent).toBe('true');
  });
  it('cancel und Aushaengen entwerten den laufenden Ablauf', () => {
    const api = { current: null };
    const view = render(<Host api={api} />);
    let flow;
    act(() => { flow = api.current.begin(); });
    act(() => { api.current.cancel(); });
    expect(flow.valid()).toBe(false);
    act(() => { flow.end(); });
    let other;
    act(() => { other = api.current.begin(); });
    view.unmount();
    expect(other.valid()).toBe(false);
  });
});
