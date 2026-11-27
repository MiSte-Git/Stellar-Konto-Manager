import { blockIfIdentityMode, isIdentityWriteBlocked, setIdentityWriteState } from '../identityWriteGuard.js';

describe('identityWriteGuard', () => {
  afterEach(() => setIdentityWriteState(false, null));

  it('aktiv: sperrt und fordert den Hinweis an', () => {
    const request = vi.fn();
    setIdentityWriteState(true, request);
    expect(blockIfIdentityMode()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('Gegenprobe: inaktiv sperrt nicht und fordert nichts an', () => {
    const request = vi.fn();
    setIdentityWriteState(false, request);
    expect(blockIfIdentityMode()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('Zustand folgt dem letzten Aufruf', () => {
    setIdentityWriteState(true, () => {});
    expect(isIdentityWriteBlocked()).toBe(true);
    setIdentityWriteState(false, null);
    expect(isIdentityWriteBlocked()).toBe(false);
  });
});
