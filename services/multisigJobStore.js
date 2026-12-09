'use strict';

// Aenderungen der Multisig-Jobliste als Mutator (Buendel 2, B3-2, B3-3). Gleich wie withJobsLock in
// api/multisig.php: lesen, aendern, schreiben ohne dass ein anderer Schreiber dazwischenkommt, und der Speicher
// gilt erst, wenn die Datei geschrieben ist.
//
// Vorher aenderte jeder Weg die Liste im Speicher, speicherte und setzte bei einem Fehler Teile zurueck. Damit
// schrieb ein paralleles Speichern die halbe Aenderung eines anderen Weges mit auf die Platte (B3-2), und der
// Rollback stellte ein veraendertes Objekt wieder her oder aenderte die Reihenfolge (B3-3).
//
// `update(filePath, task)` fuehrt task in der Schreibwarteschlange aus (services/jsonFileStore.js,
// updateJsonFileLocked) und reicht ihm `write(data)`. Es ist austauschbar, damit Tests einen Schreibfehler an
// einer bestimmten Stelle ausloesen koennen.

class JobReadError extends Error {}

// Auch bei einer sonst optionalen Statusaktualisierung muss die Route einen
// Lesefehler melden. Schreibfehler behalten das bestehende Ergebnis { ok: false }.
async function readForMutation(getItems) {
  try {
    return await getItems();
  } catch (cause) {
    throw new JobReadError('multisigdb.load.failed', { cause });
  }
}

/**
 * @param {object} opts
 * @param {string} opts.filePath
 * @param {() => object[]|Promise<object[]>} opts.getItems   aktuelle Liste unter Dateilock laden
 * @param {(items: object[]) => void} [opts.setItems]   ersetzt einen optionalen Speicher, nur nach erfolgreichem Schreiben
 * @param {(job: object) => object} opts.sanitize   Bereinigung je Job beim Schreiben (idempotent)
 * @param {(filePath: string, task: Function) => Promise<any>} opts.update
 * @param {() => Promise<void>} [opts.prepare]   z. B. Datenordner anlegen
 * @param {(msg: string, e: unknown) => void} [opts.log]
 */
function createMultisigJobStore({ filePath, getItems, setItems, sanitize, update, prepare, log = () => {} }) {
  /**
   * mutator(items) ist synchron, bekommt eine Kopie der Liste und liefert { items, value }. Fehlt items, wird
   * nichts geschrieben (value geht trotzdem zurueck). Der Mutator aendert nie das Objekt eines Jobs, er ersetzt es.
   * Rueckgabe { ok: true, value } oder { ok: false }; bei { ok: false } sind Speicher und Datei unveraendert.
   */
  async function updateJobs(mutator) {
    try {
      if (prepare) await prepare();
      return await update(filePath, async (write) => {
        const current = await readForMutation(getItems);
        const result = mutator(current.slice()) || {};
        if (!Array.isArray(result.items)) return { ok: true, value: result.value };
        const items = result.items.map(sanitize);
        await write({ items });
        setItems?.(items);
        return { ok: true, value: result.value };
      });
    } catch (e) {
      if (e instanceof JobReadError) throw e;
      log('multisigdb.save.failed', e);
      return { ok: false };
    }
  }
  return { updateJobs };
}

/** Ersetzt den Job mit dieser id in einer Kopie der Liste; null, wenn es ihn nicht (mehr) gibt. */
function replaceJobById(items, id, next) {
  return items.some((j) => j.id === id) ? items.map((j) => (j.id === id ? next : j)) : null;
}

/**
 * Review Buendel 2, N2-4: Ersetzt den Job nur, wenn sein gespeicherter Status noch dem beim Lesen gleicht. Merge und
 * Ablehnen lesen den Job vor dem Warten auf Horizon; der Job-Lock schuetzt vor anderen Wegen auf demselben Job, aber
 * nicht vor dem Waechter (expireStalePendingJobs), den jedes Anlegen und jeder Merge ueber alle Jobs laufen laesst.
 * Ohne den Vergleich ueberschrieb der Mutator ein inzwischen gespeichertes expired mit dem alten Stand. Gleich wie
 * api/multisig.php, wo Merge und Ablehnen unter dem Dateilock auf frisch gelesenem Stand entscheiden.
 * Ergebnis: { items, current } (ersetzt), { missing: true } oder { conflict: <aktueller Status>, current }.
 */
function replaceJobIfUnchanged(items, id, readStatus, next) {
  const current = items.find((j) => j.id === id);
  if (!current) return { missing: true };
  if (current.status !== readStatus) return { conflict: current.status, current };
  return { items: items.map((j) => (j.id === id ? next : j)), current };
}

module.exports = { createMultisigJobStore, replaceJobById, replaceJobIfUnchanged };
