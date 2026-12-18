import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import MultisigHeaderBadge from '../MultisigHeaderBadge.jsx';

// Multisig-Abzeichen im Kopf: Regel A (signerRules.js), nur fuer Kontodaten desselben Kontos und Netzes.
const A = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const B = 'GBTL47RTFR5EKMZSXWOQU735WBK7LRPPDIDK3JTNTCZZ7NUBBRDTVSK2';
const th = (low, med, high) => ({ low_threshold: low, med_threshold: med, high_threshold: high });
const meta = (over = {}) => ({
  publicKey: A, network: 'PUBLIC',
  signers: [{ key: A, weight: 1 }, { key: B, weight: 1 }, { key: 'GC', weight: 1 }],
  thresholds: th(1, 2, 2), ...over,
});
const show = (props) => render(
  <I18nextProvider i18n={i18n}>
    <MultisigHeaderBadge publicKey={A} network="PUBLIC" onOpen={() => {}} {...props} />
  </I18nextProvider>
);
const badge = () => screen.queryByTestId('header-multisig-badge');

describe('MultisigHeaderBadge', () => {
  it('zeigt Multisig mit Anzahl der Signer und die Schwellen als Hinweis', () => {
    show({ meta: meta() });
    expect(badge()).toHaveTextContent(i18n.t('common:accountMode.multisig', { count: 3 }));
    const hint = i18n.t('common:accountMode.multisigHint', { low: 1, med: 2, high: 2 });
    expect(badge()).toHaveAttribute('title', hint);
    expect(badge()).toHaveTextContent(hint);
  });

  it('zaehlt nur Signer mit Gewicht, Regel A entscheidet (High-Schwelle 2 bei einem Signer)', () => {
    show({ meta: meta({ signers: [{ key: A, weight: 2 }, { key: B, weight: 0 }], thresholds: th(0, 0, 2) }) });
    expect(badge()).toHaveTextContent(i18n.t('common:accountMode.multisig', { count: 1 }));
  });

  it('Klick oeffnet Multisig verwalten', () => {
    const onOpen = vi.fn();
    show({ meta: meta(), onOpen });
    fireEvent.click(badge());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ein Signer, Schwellen 1', meta({ signers: [{ key: A, weight: 1 }], thresholds: th(1, 1, 1) })],
    ['anderes Konto', meta({ publicKey: B })],
    ['anderes Netz', meta({ network: 'TESTNET' })],
    ['ohne Signer', meta({ signers: undefined })],
    ['ohne Schwellen', meta({ thresholds: undefined })],
    ['ohne Daten', null],
  ])('kein Abzeichen: %s', (_n, m) => {
    show({ meta: m });
    expect(badge()).toBeNull();
  });
});
