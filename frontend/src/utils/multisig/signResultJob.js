// Signieren aus dem Ergebnisdialog: Der Dialog kennt den Job aus der Backend-Antwort.
// Geprueft wird gegen expectedJob, also Konto, Netz und Hash der lokal gebauten Transaktion,
// damit ein vom Server getauschtes XDR nicht signiert wird.
import { mergeSignedXdr } from '../multisigApi.js';
import { parseAccessToken } from './jobResponse.js';
import { decodeJobTransaction, verifyJobTransaction } from './verifyJobTransaction.js';
import { attachSignatures, toCollectedSigner } from '../signers/signTransaction.js';

export const JOB_INTEGRITY_ERROR = 'job_integrity';
// Review SGC-8: ohne gueltiges Zugriffstoken weder signieren noch mergen (vor der Signatur, nichts wird gesendet).
export const JOB_ACCESS_ERROR = 'job_access_missing';

export async function signAndMergeResultJob({ jobToSign, keypairs, clientCollected, signers }) {
  const accessToken = parseAccessToken(jobToSign?.accessToken);
  if (!accessToken) throw Object.assign(new Error(JOB_ACCESS_ERROR), { code: JOB_ACCESS_ERROR });
  const job = { ...jobToSign.expectedJob, txXdrCurrent: jobToSign.xdr };
  const tx = decodeJobTransaction(job);
  if (!verifyJobTransaction(job, tx).ok) {
    throw Object.assign(new Error(JOB_INTEGRITY_ERROR), { code: JOB_INTEGRITY_ERROR });
  }
  // K3: Signierfehler werfen statt still ein unsigniertes XDR zu mergen.
  attachSignatures(tx, (Array.isArray(keypairs) ? keypairs : []).map((kp) => toCollectedSigner(kp)));
  return mergeSignedXdr({
    jobId: jobToSign.jobId,
    signedXdr: tx.toXDR(),
    clientCollected,
    signers,
    accessToken,
  });
}
