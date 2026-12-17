// Review SGF-11: Gemeinsame Regel fuer Job-IDs bei Anlage, Navigation, Pfad und Vermerk. Eine ID gilt nur, wenn sie
// unveraendert verwendbar ist: Text aus 1 bis 64 Zeichen A-Z, a-z, 0-9, _ und -, und kein Secret Key. Das deckt die
// IDs beider Server ab (Node crypto.randomUUID bzw. Rueckfall Base36-Hex mit Bindestrich, PHP 24 Hex-Zeichen).
// Alles andere (Leerzeichen am Rand, Trenner, Steuerzeichen, zu lang, keine Zeichenkette) wird wie eine fehlende ID
// behandelt.
import { containsSecretKey } from '../secretKeyDetection.js';

const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Die ID unveraendert, wenn sie gilt, sonst ''. */
export function parseJobId(value) {
  if (typeof value !== 'string' || !JOB_ID_RE.test(value)) return '';
  return containsSecretKey(value) ? '' : value;
}
