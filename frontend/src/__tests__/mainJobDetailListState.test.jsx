import { act, fireEvent, screen, waitFor } from '@testing-library/react';

// Review SGE-3: main.jsx haelt den Stand aus der Jobliste als ein Objekt mit Job-ID. Browser-Zurueck oder -Vorwaerts auf
// einen anderen Job verwirft ihn, damit das Detail nie den Status (etwa abgelaufen mit Rat zur Neuanlage) eines anderen
// Jobs zeigt. Liste und Detail-Dialog sind Attrappen; geprueft wird nur der Zustand in main.jsx.
const ENTRY_A = { id: 'job-a', status: 'submit_unclear' };
const ENTRY_B = { id: 'job-b', status: 'expired', ledgerCheckPending: false, ledgerCheckedAt: '2026-12-16T10:00:00.000Z' };

vi.mock('../pages/MultisigJobList.jsx', () => ({
  default: ({ onOpenDetail }) => (
    <div data-testid="stub-job-list">
      <button type="button" onClick={() => onOpenDetail('job-a', ENTRY_A)}>open-a</button>
      <button type="button" onClick={() => onOpenDetail('job-b', ENTRY_B)}>open-b</button>
    </div>
  ),
}));
vi.mock('../components/multisig/JobDetailDialog.jsx', () => ({
  default: ({ jobId, listJob, onClose }) => (
    <div data-testid="stub-job-detail" data-job={jobId} data-list-id={listJob ? listJob.id : ''} data-list-status={listJob ? listJob.status : ''}>
      <button type="button" onClick={onClose}>close-detail</button>
    </div>
  ),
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

const detail = () => screen.queryByTestId('stub-job-detail');
const historyStep = async (fn) => {
  const before = window.location.pathname;
  await act(async () => { fn(); });
  await waitFor(() => expect(window.location.pathname).not.toBe(before));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

describe('main.jsx: Listenstand des Job-Details (SGE-3)', () => {
  it('Browser-Zurueck zu Job A zeigt nicht den Stand von Job B; Vorwaerts zu B auch nicht mehr', async () => {
    window.localStorage.clear();
    window.localStorage.setItem('SKM_NET_INIT', '1');
    window.localStorage.setItem('SKM_NETWORK', 'TESTNET');
    window.history.replaceState({}, '', '/multisig/jobs');
    document.body.innerHTML = '<div id="root"></div>';
    vi.resetModules();
    await act(async () => { await import('../main.jsx'); });
    await screen.findByTestId('stub-job-list', {}, { timeout: 20000 });

    fireEvent.click(screen.getByRole('button', { name: 'open-a' }));
    await waitFor(() => expect(detail()).toHaveAttribute('data-job', 'job-a'));
    expect(detail()).toHaveAttribute('data-list-status', 'submit_unclear');
    expect(window.location.pathname).toBe('/multisig/jobs/job-a');

    fireEvent.click(screen.getByRole('button', { name: 'close-detail' }));
    await waitFor(() => expect(detail()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'open-b' }));
    await waitFor(() => expect(detail()).toHaveAttribute('data-job', 'job-b'));
    expect(detail()).toHaveAttribute('data-list-status', 'expired');
    expect(window.location.pathname).toBe('/multisig/jobs/job-b');

    // Zurueck zur Liste: Detail zu, Stand von B verworfen.
    await historyStep(() => window.history.back());
    expect(window.location.pathname).toBe('/multisig/jobs');
    expect(detail()).toBeNull();
    // Noch einmal zurueck zu A: Detail von A ohne Listenstand (vorher: Status abgelaufen von B).
    await historyStep(() => window.history.back());
    expect(window.location.pathname).toBe('/multisig/jobs/job-a');
    expect(detail()).toHaveAttribute('data-job', 'job-a');
    expect(detail()).toHaveAttribute('data-list-id', '');
    expect(detail()).toHaveAttribute('data-list-status', '');

    // Vorwaerts ueber die Liste zu B: auch dort kein alter Listenstand mehr.
    await historyStep(() => window.history.forward());
    await historyStep(() => window.history.forward());
    expect(window.location.pathname).toBe('/multisig/jobs/job-b');
    expect(detail()).toHaveAttribute('data-job', 'job-b');
    expect(detail()).toHaveAttribute('data-list-status', '');
  });
});
