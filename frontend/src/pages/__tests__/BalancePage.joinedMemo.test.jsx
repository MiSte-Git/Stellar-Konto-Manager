import React from 'react';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';

// Buendel 3 (rec.transaction.memo): Das stellar-sdk liefert bei join('transactions') eine Lazy-Funktion in
// `transaction` und die Daten in `transaction_attr`. Vorher las der Kontoverlauf nur op.transaction.memo,
// lud jedes Memo einzeln nach und davon nur die ersten 50: aeltere Zahlungen hatten kein Memo.
const ME = 'GATHPDLDMA5UAHHUUBFAQNW7B3573IUMEGPZGXMT25CNUPY4BOYFAV7F';
const FRIEND = 'GD5KJP276E7CZT43PAI5KAEXCUDZMFFMV4X5AGFKBR7Q7IAZZ5BXZVKM';
const hoisted = vi.hoisted(() => ({ txCalls: 0 }));

const records = Array.from({ length: 60 }, (_, i) => ({
  id: String(i + 1),
  paging_token: String(i + 1),
  type: 'payment',
  from: FRIEND,
  to: ME,
  amount: '10',
  asset_type: 'native',
  transaction_hash: String(i).padStart(64, 'a'),
  created_at: new Date(Date.UTC(2026, 9, 1) - i * 60000).toISOString(),
  transaction: () => Promise.resolve({}),
  transaction_attr: i === 0 ? { memo_type: 'none' } : { memo_type: 'text', memo: `Memo-${i}` },
}));

vi.mock('../../utils/stellar/stellarUtils.js', async () => {
  const chain = { forAccount: () => chain, order: () => chain, limit: () => chain, join: () => chain, call: async () => ({ records, next: null }) };
  return (await import('../../test/horizonMock.js')).withNetworkServer({
    getHorizonServer: () => ({
      loadAccount: async () => ({ balances: [] }),
      payments: () => chain,
      transactions: () => ({ transaction: () => ({ call: async () => { hoisted.txCalls += 1; return { memo: 'nachgeladen' }; } }) }),
    }),
    extractMuxedIdFromAddress: () => '',
  });
});

vi.mock('../../utils/useSettings.js', () => ({ useSettings: () => ({ decimalsMode: 'auto', explorers: [], defaultExplorerKey: '' }) }));

import BalancePage from '../BalancePage.jsx';

describe('Kontoverlauf liest eingebettete Memos (transaction_attr)', () => {
  beforeAll(async () => { await i18n.changeLanguage('de'); });
  beforeEach(() => { window.localStorage.clear(); hoisted.txCalls = 0; });

  it('zeigt auch das Memo der 60. Zahlung, ohne einzelne Transaktionen nachzuladen', async () => {
    render(<I18nextProvider i18n={i18n}><BalancePage publicKey={ME} /></I18nextProvider>);
    expect(await screen.findByText('Memo-1')).toBeInTheDocument();
    expect(screen.getByText('Memo-59')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(hoisted.txCalls).toBe(0);
    expect(screen.queryByText('nachgeladen')).toBeNull();
  });
});
