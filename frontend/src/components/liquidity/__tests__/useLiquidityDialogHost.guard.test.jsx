import React from 'react';
import { act, render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import i18n from '../../../i18n.js';
import useLiquidityDialogHost from '../useLiquidityDialogHost.jsx';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

// AB-11: Der Dialog ist hier ein Platzhalter, der die Rueckmeldungen an die Seite festhaelt. Wie der echte Dialog
// meldet er beim Abbau busy false; ein noch laufender Ablauf meldet sich ueber onDetachedChange.
// Der Platzhalter benutzt den echten useLiquidityAction (Review B1-5): so laeuft der Zaehler im Host mit dem
// Abbau des echten Hooks zusammen. Horizon und Senden sind gemockt.
const hoisted = vi.hoisted(() => ({ props: null, action: null, submit: vi.fn() }));
vi.mock('../../../utils/stellar/stellarUtils.js', async (importOriginal) => (await import('../../../test/horizonMock.js')).withNetworkServer({
  ...(await importOriginal()),
  getHorizonServer: () => ({
    loadAccount: async () => { throw new Error('offline'); },
    liquidityPools: () => ({ liquidityPoolId: () => ({ call: async () => { throw new Error('offline'); } }) }),
    feeStats: async () => { throw new Error('offline'); },
    root: async () => ({ network_passphrase: Networks.TESTNET }),
  }),
}));
vi.mock('../../../utils/stellar/submitTransactionSafely.js', async (importOriginal) => ({
  ...(await importOriginal()),
  submitTransactionSafely: (...args) => hoisted.submit(...args),
}));
vi.mock('../../../utils/sessionSecrets.js', async (importOriginal) => ({
  ...(await importOriginal()),
  rememberAfterSuccess: async () => true,
}));
vi.mock('../DepositDialog.jsx', async () => {
  const { useEffect } = await import('react');
  const { default: useLiquidityAction } = await import('../hooks/useLiquidityAction.js');
  const t = (key) => key;
  return {
    default: function DepositDialogStub(props) {
      hoisted.props = props;
      hoisted.action = useLiquidityAction({
        publicKey: props.publicKey, network: props.network, poolId: props.poolId, operationType: 'liquidityPoolDeposit', t,
        onBackgroundResult: props.onBackgroundResult, onDetachedChange: props.onDetachedChange, sendGuard: props.sendGuard,
      });
      const { processing } = hoisted.action;
      useEffect(() => { props.onBusyChange?.(processing); }, [processing]); // eslint-disable-line react-hooks/exhaustive-deps
      useEffect(() => () => props.onBusyChange?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    },
  };
});

const OWNER = Keypair.random();
const G1 = OWNER.publicKey();
const G2 = Keypair.random().publicKey();
const POOL = 'a'.repeat(64);

let host;
function Host({ publicKey }) {
  host = useLiquidityDialogHost({ publicKey, network: 'TESTNET', hasAccount: true });
  return <>{host.background}{host.dialogs}</>;
}
const buildTx = () => new TransactionBuilder(new Account(G1, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
  .setTimeout(60)
  .build();
const renderHost = (publicKey) => render(<I18nextProvider i18n={i18n}><Host publicKey={publicKey} /></I18nextProvider>);

describe('useLiquidityDialogHost: Waechter bei Konto- oder Netzwechsel (AB-11)', () => {
  beforeEach(() => {
    hoisted.props = null;
    hoisted.action = null;
    hoisted.submit.mockReset();
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
  });

  it('mit dem echten Hook: Wechsel waehrend des Sendens haelt den Waechter bis zum Ergebnis auf der Seite', async () => {
    let resolveSubmit;
    hoisted.submit.mockImplementation(() => new Promise((resolve) => { resolveSubmit = resolve; }));
    const view = renderHost(G1);
    act(() => { host.openDeposit(POOL); });
    act(() => { hoisted.action.begin({}, async () => ({ tx: buildTx() })); });
    let confirm;
    act(() => { confirm = hoisted.action.modalProps.onConfirm([{ keypair: OWNER }]); });
    await vi.waitFor(() => expect(hoisted.submit).toHaveBeenCalledTimes(1));
    expect(hasNavigationGuard()).toBe(true);

    view.rerender(<I18nextProvider i18n={i18n}><Host publicKey={G2} /></I18nextProvider>);
    expect(host.open).toBe(false);
    expect(hasNavigationGuard()).toBe(true);

    await act(async () => { resolveSubmit({ hash: 'late' }); await confirm; });
    expect(hasNavigationGuard()).toBe(false);
    expect(document.body.textContent).toContain('late');
    view.unmount();
  });

  it('zaehlt mehrere abgehaengte Ablaeufe: Waechter erst nach dem letzten frei', () => {
    const view = renderHost(G1);
    act(() => { host.openDeposit(POOL); });
    const { onDetachedChange } = hoisted.props;
    act(() => { onDetachedChange(true); onDetachedChange(true); });
    expect(hasNavigationGuard()).toBe(true);
    act(() => { onDetachedChange(false); });
    expect(hasNavigationGuard()).toBe(true);
    act(() => { onDetachedChange(false); });
    expect(hasNavigationGuard()).toBe(false);
    // nie unter 0: ein weiteres false aendert nichts, ein neues true greift wieder
    act(() => { onDetachedChange(false); onDetachedChange(true); });
    expect(hasNavigationGuard()).toBe(true);
    view.unmount();
  });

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
