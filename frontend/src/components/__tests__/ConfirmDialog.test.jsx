import React from 'react';
import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n.js';
import { useConfirmDialog } from '../useConfirmDialog.jsx';

function Host({ onResult, options = {} }) {
  const { confirm, dialog } = useConfirmDialog();
  return (
    <div>
      <button type="button" onClick={async () => onResult(await confirm({ message: 'Wirklich?', ...options }))}>go</button>
      {dialog}
    </div>
  );
}

const setup = (options) => {
  const results = [];
  render(<I18nextProvider i18n={i18n}><Host onResult={(v) => results.push(v)} options={options} /></I18nextProvider>);
  return results;
};

describe('ConfirmDialog', () => {
  it('Ja liefert true, Abbrechen, X und Escape liefern false', async () => {
    const results = setup();
    for (const action of [
      () => fireEvent.click(screen.getByTestId('confirm-dialog-ok')),
      () => fireEvent.click(screen.getByTestId('confirm-dialog-cancel')),
      () => fireEvent.click(screen.getByTestId('confirm-dialog-x')),
      () => fireEvent.keyDown(window, { key: 'Escape' }),
    ]) {
      await act(async () => { fireEvent.click(screen.getByText('go')); });
      expect(screen.getByTestId('confirm-dialog').textContent).toContain('Wirklich?');
      await act(async () => { action(); });
      expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    }
    expect(results).toEqual([true, false, false, false]);
  });

  it('Anfangsfokus: harmlos auf Ja, bei danger oder risky auf Abbrechen (Enter loest dort nichts aus)', async () => {
    for (const [options, expected] of [[{}, 'confirm-dialog-ok'], [{ danger: true }, 'confirm-dialog-cancel'], [{ risky: true }, 'confirm-dialog-cancel']]) {
      const results = setup(options);
      await act(async () => { fireEvent.click(screen.getAllByText('go').at(-1)); });
      expect(document.activeElement).toBe(screen.getByTestId(expected));
      await act(async () => { fireEvent.click(screen.getByTestId('confirm-dialog-cancel')); });
      expect(results).toEqual([false]);
    }
  });

  it('Rolle dialog mit Titel', async () => {
    setup();
    await act(async () => { fireEvent.click(screen.getByText('go')); });
    expect(screen.getByRole('dialog', { name: 'Aktion bestätigen' })).toBeInTheDocument();
  });

  it('DA-5: ein neuer confirm() ersetzt den offenen Dialog mit neuem Fokus (harmlos, dann danger)', async () => {
    const results = [];
    function Host2() {
      const { confirm, dialog } = useConfirmDialog();
      return (
        <div>
          <button type="button" onClick={async () => results.push(await confirm({ message: 'harmlos' }))}>a</button>
          <button type="button" onClick={async () => results.push(await confirm({ message: 'gefaehrlich', danger: true }))}>b</button>
          {dialog}
        </div>
      );
    }
    render(<I18nextProvider i18n={i18n}><Host2 /></I18nextProvider>);
    await act(async () => { fireEvent.click(screen.getByText('a')); });
    expect(document.activeElement).toBe(screen.getByTestId('confirm-dialog-ok'));
    await act(async () => { fireEvent.click(screen.getByText('b')); });
    expect(screen.getByTestId('confirm-dialog').textContent).toContain('gefaehrlich');
    expect(document.activeElement).toBe(screen.getByTestId('confirm-dialog-cancel'));
    expect(results).toEqual([false]);
  });
});
