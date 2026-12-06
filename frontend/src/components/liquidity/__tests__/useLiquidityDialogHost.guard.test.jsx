import React from 'react';
import { act, render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Keypair } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import useLiquidityDialogHost from '../useLiquidityDialogHost.jsx';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

// AB-11: Der Dialog ist hier ein Platzhalter, der die Rueckmeldungen an die Seite festhaelt. Wie der echte Dialog
// meldet er beim Abbau busy false; ein noch laufender Ablauf meldet sich ueber onDetachedChange.
const hoisted = vi.hoisted(() => ({ props: null }));
vi.mock('../DepositDialog.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    default: function DepositDialogStub(props) {
      hoisted.props = props;
      useEffect(() => () => props.onBusyChange?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
  };
});

const G1 = Keypair.random().publicKey();
const G2 = Keypair.random().publicKey();
const POOL = 'a'.repeat(64);

let host;
function Host({ publicKey }) {
  host = useLiquidityDialogHost({ publicKey, network: 'TESTNET', hasAccount: true });
  return host.dialogs;
}
const renderHost = (publicKey) => render(<I18nextProvider i18n={i18n}><Host publicKey={publicKey} /></I18nextProvider>);

describe('useLiquidityDialogHost: Waechter bei Konto- oder Netzwechsel (AB-11)', () => {
  beforeEach(() => { hoisted.props = null; window.localStorage.clear(); });

  it('haelt den Waechter nach dem Wechsel, solange der abgehaengte Ablauf laeuft', () => {
    const view = renderHost(G1);
    act(() => { host.openDeposit(POOL); });
    act(() => { hoisted.props.onBusyChange(true); });
    expect(hasNavigationGuard()).toBe(true);
    const { onDetachedChange } = hoisted.props;

    // Wechsel (nach der Rueckfrage): Dialog wird abgebaut, der Ablauf laeuft weiter.
    act(() => {
      onDetachedChange(true);
      view.rerender(<I18nextProvider i18n={i18n}><Host publicKey={G2} /></I18nextProvider>);
    });
    expect(host.open).toBe(false);
    expect(hasNavigationGuard()).toBe(true);

    // Ergebnis ist da: Waechter faellt weg.
    act(() => { onDetachedChange(false); });
    expect(hasNavigationGuard()).toBe(false);
    view.unmount();
  });

  it('Gegenprobe: ohne laufenden Ablauf faellt der Waechter mit dem Wechsel weg', () => {
    const view = renderHost(G1);
    act(() => { host.openDeposit(POOL); });
    act(() => { hoisted.props.onBusyChange(true); });
    expect(hasNavigationGuard()).toBe(true);
    view.rerender(<I18nextProvider i18n={i18n}><Host publicKey={G2} /></I18nextProvider>);
    expect(hasNavigationGuard()).toBe(false);
    view.unmount();
  });
});
