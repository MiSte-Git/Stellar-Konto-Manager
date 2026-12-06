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

/**
 * @param {object} opts
 * @param {string} opts.filePath
 * @param {() => object[]} opts.getItems   aktuelle Liste (Speicher)
 * @param {(items: object[]) => void} opts.setItems   ersetzt den Speicher, nur nach erfolgreichem Schreiben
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
        const result = mutator(getItems().slice()) || {};
        if (!Array.isArray(result.items)) return { ok: true, value: result.value };
        const items = result.items.map(sanitize);
        await write({ items });
        setItems(items);
        return { ok: true, value: result.value };
      });
    } catch (e) {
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

module.exports = { createMultisigJobStore, replaceJobById };
