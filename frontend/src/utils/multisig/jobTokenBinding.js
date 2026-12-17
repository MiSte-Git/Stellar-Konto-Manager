// Review SGG-3: Ein Zugriffstoken aus einem Ergebnisdialog (Anlage oder Merge) gilt nur in der Sperr-Epoche und fuer
// das Konto, in denen der Vorgang begann. Eine Sitzungssperre oder ein Kontowechsel seitdem entwertet die Kopie im
// Dialog, auch wenn die Antwort erst danach eintrifft. Die Fakten des Dialogs (Job-ID, Hash, Status) bleiben; ohne
// gueltiges Token meldet sich das Job-Detail per Challenge an. Gleiche Regel wie das Prop-Token im Detail (SGF-2).
import { getLockEpoch } from '../sessionSecrets.js';
import { parseAccessToken } from './jobResponse.js';

/**
 * Felder fuer den Dialog: accessToken nur, wenn seit lockEpoch keine Sperre war und das Konto noch account ist.
 * @param {string} token Token aus der Antwort
 * @param {{ lockEpoch: number, account: string, currentAccount?: string }} ctx
 */
export function bindJobToken(token, { lockEpoch, account, currentAccount = account }) {
  const valid = parseAccessToken(token);
  const usable = !!valid && !!account && lockEpoch === getLockEpoch() && currentAccount === account;
  return { accessToken: usable ? valid : '', tokenLockEpoch: lockEpoch, tokenAccount: account || '' };
}

/** Das Token eines Dialogs, wenn es fuer das aktuelle Konto und die aktuelle Sperr-Epoche noch gilt, sonst ''. */
export function usableJobToken(holder, currentAccount) {
  const valid = parseAccessToken(holder?.accessToken);
  if (!valid) return '';
  if (holder.tokenLockEpoch !== getLockEpoch()) return '';
  if (!holder.tokenAccount || holder.tokenAccount !== currentAccount) return '';
  return valid;
}

/** Dialog ohne Token (Fakten bleiben). */
export function withoutJobToken(holder) {
  return holder && holder.accessToken ? { ...holder, accessToken: '' } : holder;
}
