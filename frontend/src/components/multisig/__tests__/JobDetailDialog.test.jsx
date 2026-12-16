// B2c, Review DE-6: Sperre des Job-Detail-Dialogs (ohne main.jsx). MultisigJobDetail ist ersetzt durch eine Attrappe,
// die den Busy-Stand meldet und optional den alten Secret-Key-Dialog (Overlay fixed inset-0) darueber zeigt.
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n.js';
import JobDetailDialog from '../JobDetailDialog.jsx';
import { STALL_RELEASE_MS } from '../../ui/useStallRelease.js';
import { hasNavigationGuard } from '../../../utils/navigationGuard.js';

const hoisted = vi.hoisted(() => ({ props: null }));
vi.mock('../../../pages/MultisigJobDetail.jsx', () => ({
  default: function FakeDetail(props) {
    hoisted.props = props;
    const [legacy, setLegacy] = React.useState(false);
    return (
      <div>
        <button type="button" onClick={() => props.onBusyChange(true)}>busy</button>
        <button type="button" onClick={() => props.onBusyChange(false)}>idle</button>
        <button type="button" onClick={() => setLegacy(true)}>legacy</button>
        {legacy && <div className="fixed inset-0 z-50" data-testid="legacy-secret">Secret</div>}
      </div>
    );
  },
}));

const renderDialog = (onClose) => render(
  <I18nextProvider i18n={i18n}>
    <JobDetailDialog jobId="job-1" accessToken="tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" currentPublicKey="G" listJob={null} onClose={onClose} />
  </I18nextProvider>,
);
const esc = () => fireEvent.keyDown(window, { key: 'Escape' });

afterEach(() => vi.useRealTimers());

describe('JobDetailDialog', () => {
  it('ohne Vorgang: X, Escape und Schliessen schliessen; Props gehen an das Detail', async () => {
    const onClose = vi.fn();
    renderDialog(onClose);
    await screen.findByText('busy');
    expect(hoisted.props).toMatchObject({ jobId: 'job-1', accessToken: 'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', currentPublicKey: 'G' });
    esc();
    fireEvent.click(screen.getByTestId('dialog-x'));
    fireEvent.click(screen.getByTestId('dialog-actions').querySelector('button'));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('waehrend eines Vorgangs gesperrt; nach STALL_RELEASE_MS Hinweis und schliessbar; nach Ende sofort frei', async () => {
    const onClose = vi.fn();
    renderDialog(onClose);
    const busyBtn = await screen.findByText('busy');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(hasNavigationGuard()).toBe(false);
    fireEvent.click(busyBtn);
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    // Buendel 5 Teil A (Review DE-5): Browser-Zurueck fragt waehrend des Vorgangs nach
    expect(hasNavigationGuard()).toBe(true);
    esc();
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(STALL_RELEASE_MS - 1); });
    expect(screen.getByTestId('dialog-x')).toHaveAttribute('aria-disabled', 'true');
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByTestId('job-detail-stalled').textContent).toBe(i18n.t('multisig:detail.stalledClose'));
    expect(screen.getByTestId('dialog-x')).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByText('idle'));
    expect(screen.queryByTestId('job-detail-stalled')).toBeNull();
    expect(hasNavigationGuard()).toBe(false);
    esc();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('alter Secret-Key-Dialog darueber (Widerruf): Escape schliesst den Dialog nicht', async () => {
    const onClose = vi.fn();
    renderDialog(onClose);
    fireEvent.click(await screen.findByText('legacy'));
    expect(screen.getByTestId('legacy-secret')).toBeInTheDocument();
    esc();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// Review SGE-3: Der Listenstand geht nur an das Detail, wenn er zur angezeigten Job-ID gehoert.
describe('JobDetailDialog: Listenstand (SGE-3)', () => {
  const renderWith = (listJob) => render(
    <I18nextProvider i18n={i18n}>
      <JobDetailDialog jobId="job-1" accessToken={null} currentPublicKey="G" listJob={listJob} onClose={() => {}} />
    </I18nextProvider>,
  );
  it('gibt den Stand desselben Jobs weiter', async () => {
    const entry = { id: 'job-1', status: 'expired' };
    renderWith(entry);
    await screen.findByText('busy');
    expect(hoisted.props.listJob).toBe(entry);
  });
  it('verwirft den Stand eines anderen Jobs', async () => {
    renderWith({ id: 'job-2', status: 'expired' });
    await screen.findByText('busy');
    expect(hoisted.props.listJob).toBeNull();
  });
});
