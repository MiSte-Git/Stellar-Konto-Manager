// Serializes writes to a shared JSON file across concurrent requests (finding
// #10), parity with the flock()-based locking already used for the same
// multisig_jobs.json shape in api/multisig.php (C3/C7). Without this, two
// overlapping writeFile() calls to the same path can resolve out of order and
// let an older in-memory snapshot silently overwrite a newer one on disk.
//
// Node itself has no flock() binding in core `fs`, so this uses proper-lockfile
// (a well-established advisory file-locking package) for the cross-process
// guarantee, plus a temp-file + rename for the same atomic-write guarantee
// PHP's saveJobs() already has (a crash mid-write can never leave a partial/
// corrupted file for the next reader).
const fs = require('fs/promises');
const crypto = require('crypto');
const lockfile = require('proper-lockfile');

// In-process queue (per file path): the actual race in this single-process
// deployment is async interleaving between requests, not genuine multi-process
// contention, so this alone already fully serializes writes - cheaply and
// without ever touching the file lock's retry budget under normal load. The
// file lock below is kept as defense-in-depth for a hypothetical second
// process (e.g. a future clustered/PM2 deployment).
const writeQueues = new Map();

async function withWriteQueue(filePath, task) {
  const previous = writeQueues.get(filePath) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  writeQueues.set(filePath, next);
  try {
    return await next;
  } finally {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath);
  }
}

// Review Buendel 2, N2-2: Speicher und Platte duerfen nie auseinanderlaufen. Deshalb gilt:
// - Fehlt die Datei, wird vor dem Lock nur eine leere Huelle angelegt (flag wx, proper-lockfile braucht eine
//   vorhandene Datei). Die echten Daten kommen nur ueber Temp-Datei und rename unter dem Lock auf die Platte.
//   Vorher schrieb diese Stelle die Daten selbst ohne Lock; scheiterte danach der Lock, stand die Aenderung auf der
//   Platte, gemeldet wurde ein Fehler. Eine leere Datei lesen loadMultisigDb und loadBugDb wie eine fehlende.
// - Ein Fehler von release() nach erfolgreichem rename wird geloggt, nicht geworfen: Die Daten stehen dann schon auf
//   der Platte. Vorher meldete das Schreiben einen Fehler, der Aufrufer liess den Speicher auf dem alten Stand.
//   Scheitert das Schreiben selbst, geht dessen Fehler an den Aufrufer, ein Fehler von release() verdeckt ihn nicht.
async function writeJsonFileLockedInner(filePath, data) {
  try {
    await fs.writeFile(filePath, '', { encoding: 'utf8', flag: 'wx' });
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
  }
  const release = await lockfile.lock(filePath, {
    retries: { retries: 10, minTimeout: 50, maxTimeout: 500 },
    stale: 10_000,
  });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (e) {
    await fs.unlink(tmpPath).catch(() => {});
    throw e;
  } finally {
    try {
      await release();
    } catch (e) {
      console.error('jsonstore.release.failed', filePath, e?.code || e?.message || e);
    }
  }
}

function writeJsonFileLocked(filePath, data) {
  return withWriteQueue(filePath, () => writeJsonFileLockedInner(filePath, data));
}

/**
 * Lesen-Aendern-Schreiben in der Schreibwarteschlange (Buendel 2, B3-2): `task` laeuft, wenn alle frueheren
 * Schreibvorgaenge dieser Datei fertig sind, und bekommt `write(data)` (schreibt ohne sich erneut einzureihen).
 * Dadurch sieht `task` immer den Stand nach dem letzten erfolgreichen Schreiben, und kein anderer Schreiber
 * kommt dazwischen. `task` darf nie selbst writeJsonFileLocked oder updateJsonFileLocked aufrufen (Deadlock)
 * und soll nicht auf Netz warten, die Warteschlange steht sonst still.
 */
function updateJsonFileLocked(filePath, task) {
  return withWriteQueue(filePath, () => task((data) => writeJsonFileLockedInner(filePath, data)));
}

module.exports = { writeJsonFileLocked, updateJsonFileLocked };
