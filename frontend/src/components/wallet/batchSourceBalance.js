// Kontostand eines Senders in der Sammelzahlung (nur Anzeige, Wunsch 03.12.): Guthaben im Asset der
// Zeile und frei verfuegbares XLM (Saldo minus Verkaufsauftraege minus Reserve, wie Liquidity und
// Zahlung senden). Massgeblich bleibt die Pruefung vor dem Senden mit frisch geladenem Konto.
import { availableXlmStroops } from '../../utils/stellar/liquidityChecks.js';

// Stroops (BigInt) als Dezimaltext mit 7 Stellen, Nullen am Ende entfernt; negativ wird 0.
export function stroopsText(stroops) {
  const v = stroops > 0n ? stroops : 0n;
  const int = v / 10000000n;
  const frac = (v % 10000000n).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : `${int}`;
}

// Dezimaltext in Stroops (BigInt); unlesbar 0.
function toStroopsBig(v) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(v ?? '').trim());
  if (!m) return 0n;
  return BigInt(m[1]) * 10000000n + BigInt((m[2] || '').padEnd(7, '0'));
}

/**
 * { xlm, xlmAvailable, token } fuer die Anzeige. token: null bei XLM, sonst { code, balance, available }
 * (available = Guthaben minus Verkaufsauftraege, wie die Pruefung), { code, issuer: true } fuer den
 * Aussteller selbst (keine Trustline noetig, Review SZ-4) oder { code, missing: true } ohne Trustline.
 * Ohne Konto null.
 */
export function sourceBalanceInfo(account, assetKey) {
  if (!account || !Array.isArray(account.balances)) return null;
  const native = account.balances.find((b) => b.asset_type === 'native');
  const info = { xlm: String(native?.balance ?? '0'), xlmAvailable: stroopsText(availableXlmStroops(account)), token: null };
  const key = String(assetKey || 'XLM');
  if (key !== 'XLM') {
    const [code, issuer] = key.split(':');
    const self = String(account.account_id || account.id || '');
    if (issuer && issuer === self) {
      info.token = { code, issuer: true };
      return info;
    }
    const line = account.balances.find((b) => b.asset_code === code && b.asset_issuer === issuer
      && (b.asset_type === 'credit_alphanum4' || b.asset_type === 'credit_alphanum12'));
    if (!line) {
      info.token = { code, missing: true };
    } else {
      const liabilities = toStroopsBig(line.selling_liabilities);
      info.token = {
        code,
        balance: String(line.balance),
        available: liabilities > 0n ? stroopsText(toStroopsBig(line.balance) - liabilities) : null,
      };
    }
  }
  return info;
}
