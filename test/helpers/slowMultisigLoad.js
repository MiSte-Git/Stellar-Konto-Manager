// Nur fuer Tests (Review Buendel 2, N2-3): verzoegert in server.js das Lesen der Jobdatei (MULTISIG_DB_PATH) beim
// Start um SKM_TEST_MULTISIG_LOAD_DELAY_MS. So trifft ein frueher Request sicher in das Laden. Wird per
// `node --require` vor server.js geladen, nie im Produktionscode. server.js ruft fs.readFile zur Laufzeit ueber das
// Modulobjekt von fs/promises auf, deshalb reicht es, die Eigenschaft zu ersetzen.
const fsp = require('fs/promises');
const path = require('path');

const delayMs = Number(process.env.SKM_TEST_MULTISIG_LOAD_DELAY_MS) || 0;
const target = process.env.MULTISIG_DB_PATH ? path.resolve(process.env.MULTISIG_DB_PATH) : null;
const original = fsp.readFile;
fsp.readFile = async function readFile(file, ...rest) {
  if (delayMs > 0 && target && typeof file === 'string' && path.resolve(file) === target) {
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return original.call(this, file, ...rest);
};
