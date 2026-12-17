import { act, screen, waitFor } from '@testing-library/react';

// Review SGF-2: Das ueber Zum Job (openMultisigJob) uebergebene Zugriffstoken erreicht das Detail als Prop aus main.jsx.
// Eine Sitzungssperre entzieht es dort, nicht nur in der Map der Navigation. Detail-Dialog ist eine Attrappe.
const TOKEN = 'A'.repeat(43);

vi.mock('../pages/MultisigJobList.jsx', () => ({ default: () => <div data-testid="stub-job-list" /> }));
vi.mock('../components/multisig/JobDetailDialog.jsx', () => ({
  default: ({ jobId, accessToken }) => <div data-testid="stub-job-detail" data-job={jobId} data-token={accessToken || ''} />,
}));
vi.mock('../utils/stellar/stellarUtils.js', async (importOriginal) => {
  const orig = await importOriginal();
  return (await import('../test/horizonMock.js')).withNetworkServer({
    ...orig,
    getHorizonServer: (...args) => {
      const server = orig.getHorizonServer(...args);
      server.ledgers = () => ({ order: () => ({ limit: () => ({ call: async () => ({ records: [] }) }) }) });
      return server;
    },
  });
});

vi.setConfig({ testTimeout: 45000 });

describe('main.jsx: Navigationstoken des Job-Details (SGF-2)', () => {
  it('Zum Job uebergibt das Token, die Sperre entzieht es der Prop', async () => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NET_INIT', '1');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    window.history.replaceState({}, '', '/multisig/jobs');
    document.body.innerHTML = '<div id="root"></div>';
    vi.resetModules();
    await act(async () => { await import('../main.jsx'); });
    await screen.findByTestId('stub-job-list', {}, { timeout: 20000 });
    const { openMultisigJob } = await import('../components/multisig/multisigNavigation.js');
    act(() => { openMultisigJob('job-a', TOKEN); });
    await waitFor(() => expect(screen.getByTestId('stub-job-detail')).toHaveAttribute('data-token', TOKEN));
    const { clearAllSessionSecrets } = await import('../utils/sessionSecrets.js');
    act(() => { clearAllSessionSecrets(); });
    await waitFor(() => expect(screen.getByTestId('stub-job-detail')).toHaveAttribute('data-token', ''));
    expect(screen.getByTestId('stub-job-detail')).toHaveAttribute('data-job', 'job-a');
  });
});
