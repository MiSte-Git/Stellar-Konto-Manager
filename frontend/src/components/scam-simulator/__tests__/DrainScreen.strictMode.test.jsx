import React from 'react';
import { act, render } from '@testing-library/react';
import DrainScreen from '../DrainScreen.jsx';

// StrictMode (Dev) startet den Ablauf-Effekt zweimal. Es darf nur ein Ablauf laufen,
// sonst zaehlen zwei Animationen dieselben Salden herunter (27.11.).
describe('DrainScreen unter StrictMode', () => {
  let frames;
  beforeEach(() => {
    vi.useFakeTimers();
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length; });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('startet nur einen Ablauf', async () => {
    render(
      <React.StrictMode>
        <DrainScreen demoTokens={{ xlm: '100', usdc: '50' }} onComplete={() => {}} />
      </React.StrictMode>,
    );
    // Schritt 0 wartet 1 s, danach beginnt der Countdown fuer USDC mit einem Frame je Ablauf
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(frames.length).toBe(1);
  });
});
