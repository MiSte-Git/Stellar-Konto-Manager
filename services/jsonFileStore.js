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

// Bei Jobs umfasst der Lock auch das Lesen im Mutator. realpath: false erlaubt
// den ersten Lock, bevor es eine Jobdatei gibt.
async function withFileLock(filePath, realpath, task) {
  const release = await lockfile.lock(filePath, {
    realpath,
    retries: { retries: 10, minTimeout: 50, maxTimeout: 500 },
    stale: 10_000,
  });
  try {
    return await task();
  } finally {
    try {
      await release();
    } catch (e) {
      console.error('jsonstore.release.failed', filePath, e?.code || e?.message || e);
    }
  }
}

async function writeAtomically(filePath, data) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmpPath, filePath);
  } catch (e) {
    await fs.unlink(tmpPath).catch(() => {});
    throw e;
  }
}

function writeJsonFileLocked(filePath, data) {
  return withWriteQueue(filePath, async () => {
    // Vollständiger Ersatz ohne Lesen unter dem Lock. Der Lock folgt dem realen Pfad.
    try {
      await fs.writeFile(filePath, '', { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
    }
    return withFileLock(filePath, true, () => writeAtomically(filePath, data));
  });
}

// task liest den aktuellen Bestand unter demselben Lock, unter dem write ihn ersetzt.
function updateJsonFileLocked(filePath, task) {
  return withWriteQueue(filePath, () => withFileLock(filePath, false, () =>
    task((data) => writeAtomically(filePath, data))));
}

module.exports = { writeJsonFileLocked, updateJsonFileLocked };
