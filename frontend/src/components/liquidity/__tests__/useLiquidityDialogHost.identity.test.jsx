import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import useLiquidityDialogHost from '../useLiquidityDialogHost.jsx';
import { setIdentityWriteState } from '../../../utils/identityWriteGuard.js';

// Identitaetsmodus (Buendel 3, 27.11.): Einzahlen, Abheben und Pool-Trustline entfernen signieren
// vom Basiskonto, deshalb oeffnet kein Dialog, sondern der Hinweis zum Wechsel.
const G = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const POOL = 'a'.repeat(64);
const wrapper = ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
const renderHost = () => renderHook(() => useLiquidityDialogHost({ publicKey: G, network: 'TESTNET', hasAccount: true }), { wrapper });

describe('useLiquidityDialogHost im Identitaetsmodus', () => {
  const request = vi.fn();
  beforeEach(() => { request.mockReset(); window.localStorage.clear(); });
  afterEach(() => setIdentityWriteState(false, null));

  it('Einzahlen, Abheben und Entfernen oeffnen keinen Dialog, der Hinweis wird angefordert', () => {
    setIdentityWriteState(true, request);
    const { result } = renderHost();
    act(() => { result.current.openDeposit(POOL); });
    act(() => { result.current.openWithdraw(POOL); });
    act(() => { result.current.openRemoveTrust(POOL); });
    expect(result.current.open).toBe(false);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('Gegenprobe: ohne Identitaetsmodus oeffnet Einzahlen den Dialog', () => {
    const { result } = renderHost();
    act(() => { result.current.openDeposit(POOL); });
    expect(result.current.open).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });
});
