// Nur fuer Tests (Review Buendel 2, N2-8): laesst in server.js jedes Schreiben der Jobdatei scheitern, dessen Daten
// SKM_TEST_FAIL_WRITE_MARKER enthalten, nach einer kurzen Verzoegerung (damit parallele Requests sich ueberlappen). Alle
// anderen Schreibvorgaenge laufen normal. So laesst sich ein Speicherfehler genau eines Weges ausloesen, waehrend ein
// anderer gelingt (B3-2). Wird per `node --require` vor server.js geladen, nie im Produktionscode. server.js uebernimmt
// die Funktionen beim Laden; dieser Hook ersetzt sie vorher im Modulobjekt (beide, damit eine Gegenprobe mit dem
// frueheren server.js, der writeJsonFileLocked nutzte, dieselbe Bedingung hat).
const store = require('../../services/jsonFileStore.js');

const marker = process.env.SKM_TEST_FAIL_WRITE_MARKER;
if (marker) {
  const original = store.updateJsonFileLocked;
  store.updateJsonFileLocked = (filePath, task) => original(filePath, (write) => task(async (data) => {
    if (JSON.stringify(data).includes(marker)) {
      await new Promise((r) => setTimeout(r, 300));
      throw new Error('test_injected_write_failure');
    }
    return write(data);
  }));
  const originalWrite = store.writeJsonFileLocked;
  store.writeJsonFileLocked = async (filePath, data) => {
    if (JSON.stringify(data).includes(marker)) {
      await new Promise((r) => setTimeout(r, 300));
      throw new Error('test_injected_write_failure');
    }
    return originalWrite(filePath, data);
  };
}
