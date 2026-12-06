// Loeschen mehrerer Jobs: Das Backend erlaubt 20 Challenges je Minute und IP. Bei 429 wartet die Liste die
// gemeldete Zeit ab (Retry-After, begrenzt) und versucht denselben Job erneut. Meldet der Server fuer einen Job
// mehrmals hintereinander 429, hoert sie auf, statt endlos zu warten.
export const DELETE_RATE_WAIT_DEFAULT_S = 60;
export const DELETE_RATE_WAIT_MAX_S = 120;
export const DELETE_RATE_WAITS_PER_JOB = 3;

export function deleteRetryWaitSeconds(err) {
  const ra = Number(err?.retryAfter);
  if (!Number.isFinite(ra) || ra <= 0) return DELETE_RATE_WAIT_DEFAULT_S;
  return Math.min(DELETE_RATE_WAIT_MAX_S, Math.max(1, Math.ceil(ra)));
}

// Wartet seconds Sekunden und meldet die Restzeit je Sekunde (onTick). false, wenn signal vorher abbricht.
export function waitWithCountdown(seconds, signal, onTick) {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    let left = seconds;
    onTick(left);
    const timer = setInterval(() => {
      left -= 1;
      if (left <= 0) { finish(true); return; }
      onTick(left);
    }, 1000);
    function finish(done) {
      clearInterval(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(done);
    }
    function onAbort() { finish(false); }
    signal.addEventListener('abort', onAbort);
  });
}
