import React from 'react';
import { act, render } from '@testing-library/react';
import { assertFlowNetwork, installCrossTabNetworkSync, isFlowNetworkCurrent, NETWORK_CHANGED_CODE, setGlobalNetwork, useGlobalNetwork, networkFromEvent } from '../globalNetwork.js';

function Probe() {
  const [network] = useGlobalNetwork();
  return <span data-testid="net">{network}</span>;
}

describe('globalNetwork', () => {
  beforeEach(() => window.localStorage.clear());

  it('setGlobalNetwork schreibt SKM_NETWORK, SKM_HORIZON_URL und meldet den Wechsel', () => {
    const events = [];
    const listener = (e) => events.push(e.detail);
    window.addEventListener('stm-network-changed', listener);
    expect(setGlobalNetwork('TESTNET')).toBe('TESTNET');
    expect(window.localStorage.getItem('SKM_NETWORK')).toBe('TESTNET');
    expect(window.localStorage.getItem('SKM_HORIZON_URL')).toBe('https://horizon-testnet.stellar.org');
    expect(setGlobalNetwork('PUBLIC')).toBe('PUBLIC');
    expect(window.localStorage.getItem('SKM_NETWORK')).toBe('PUBLIC');
    expect(window.localStorage.getItem('SKM_HORIZON_URL')).toBeNull();
    window.removeEventListener('stm-network-changed', listener);
    expect(events).toEqual(['TESTNET', 'PUBLIC']);
  });

  it('unbekannte oder deaktivierte Netze ergeben PUBLIC', () => {
    expect(setGlobalNetwork('FUTURENET')).toBe('PUBLIC');
    expect(setGlobalNetwork('foo')).toBe('PUBLIC');
    expect(window.localStorage.getItem('SKM_NETWORK')).toBe('PUBLIC');
  });

  // Review SFX-10: Massgeblich ist der Speicher. Ein abweichendes Detail (Falschmeldung) aendert die Anzeige nicht.
  it('networkFromEvent liest immer SKM_NETWORK, nie das Detail', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(networkFromEvent({ detail: 'PUBLIC' })).toBe('TESTNET');
    expect(networkFromEvent({ detail: 'FUTURENET' })).toBe('TESTNET');
    expect(networkFromEvent({})).toBe('TESTNET');
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(networkFromEvent({ detail: 'TESTNET' })).toBe('PUBLIC');
  });

  it('SFX-10: Falschmeldung mit Detail PUBLIC laesst den Hook bei TESTNET, ein echter Wechsel danach gilt', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const { getByTestId } = render(<Probe />);
    await act(async () => { window.dispatchEvent(new CustomEvent('stm-network-changed', { detail: 'PUBLIC' })); });
    expect(getByTestId('net').textContent).toBe('TESTNET');
    await act(async () => { setGlobalNetwork('PUBLIC'); });
    expect(getByTestId('net').textContent).toBe('PUBLIC');
  });

  it('useGlobalNetwork folgt Wechseln per Event', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const { getByTestId } = render(<Probe />);
    expect(getByTestId('net').textContent).toBe('TESTNET');
    await act(async () => { setGlobalNetwork('PUBLIC'); });
    expect(getByTestId('net').textContent).toBe('PUBLIC');
  });

  it('Wechsel aus anderem Tab: ohne Bruecke kein Event, mit Bruecke ein normales stm-network-changed', async () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    const { getByTestId } = render(<Probe />);
    const events = [];
    const listener = (e) => events.push(e.detail);
    window.addEventListener('stm-network-changed', listener);

    // Ohne installierte Bruecke reagiert der Hook nicht selbst auf storage
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK' })); });
    expect(events).toEqual([]);
    expect(getByTestId('net').textContent).toBe('PUBLIC');

    const uninstall = installCrossTabNetworkSync();
    expect(installCrossTabNetworkSync()).toBe(uninstall); // nur einmal
    try {
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'SKM_NETWORK' })); });
      expect(events).toEqual(['TESTNET']);
      expect(getByTestId('net').textContent).toBe('TESTNET');
      // Andere Schluessel loesen nichts aus
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'recentWallets' })); });
      expect(events).toEqual(['TESTNET']);
      // localStorage.clear() im anderen Tab (key null): Standardnetz
      window.localStorage.clear();
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: null })); });
      expect(events).toEqual(['TESTNET', 'PUBLIC']);
    } finally {
      uninstall();
      window.removeEventListener('stm-network-changed', listener);
    }
  });
});

describe('Netz eines Ablaufs (isFlowNetworkCurrent, assertFlowNetwork)', () => {
  beforeEach(() => window.localStorage.clear());

  it('vergleicht mit dem gespeicherten Netz, Schreibweise egal', () => {
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    expect(isFlowNetworkCurrent('TESTNET')).toBe(true);
    expect(isFlowNetworkCurrent('testnet')).toBe(true);
    expect(isFlowNetworkCurrent('PUBLIC')).toBe(false);
    expect(isFlowNetworkCurrent('')).toBe(false);
  });

  it('wirft mit eigenem Code und dem uebergebenen Text, wenn das Netz gewechselt hat', () => {
    window.localStorage.setItem('SKM_NETWORK', 'PUBLIC');
    expect(() => assertFlowNetwork('PUBLIC')).not.toThrow();
    expect(() => assertFlowNetwork('TESTNET', 'eigener Text')).toThrow(expect.objectContaining({ code: NETWORK_CHANGED_CODE, message: 'eigener Text' }));
    expect(() => assertFlowNetwork('TESTNET')).toThrow('createAccount:networkChanged.funderAborted');
  });
});

// Review SFR-7: Scheitert das Schreiben, meldet setGlobalNetwork keinen Wechsel und gibt das gespeicherte Netz zurueck.
describe('setGlobalNetwork bei Schreibfehler', () => {
  it('kein Event, Rueckgabe ist das gespeicherte Netz', async () => {
    const { setGlobalNetwork } = await import('../globalNetwork.js');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    const events = [];
    const onChange = (e) => events.push(e.detail);
    window.addEventListener('stm-network-changed', onChange);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('QuotaExceededError'); });
    try {
      expect(setGlobalNetwork('PUBLIC')).toBe('TESTNET');
      expect(events).toEqual([]);
      expect(setGlobalNetwork('PUBLIC')).toBe('PUBLIC');
      expect(events).toEqual(['PUBLIC']);
    } finally {
      spy.mockRestore();
      window.removeEventListener('stm-network-changed', onChange);
      window.localStorage.removeItem('SKM_NETWORK');
    }
  });
});
