// Ersetzt die DNS-Abfragen von ssrfSafeLookup (services/ssrfGuard.js) fuer Tests: resolve4 und resolve6 am
// Prototyp von dns.promises.Resolver. Je Familie ('a', 'aaaa') ein Verhalten:
//   Array mit Adressen  -> Antwort
//   'hang'              -> antwortet nie (der Timer in resolveFamilies bricht ab)
//   Fehlercode (String) -> Fehler mit diesem code, z. B. ENOTFOUND, ENODATA, ETIMEOUT, ESERVFAIL
// spec kann auch eine Funktion (family, host) => Verhalten sein. Rueckgabe: Liste der Aufrufe [family, host].
const dns = require('dns');

function behave(value) {
  if (Array.isArray(value)) return Promise.resolve(value);
  if (value === 'hang') return new Promise(() => {});
  return Promise.reject(Object.assign(new Error(String(value)), { code: String(value) }));
}

function mockResolver(t, spec) {
  const calls = [];
  const make = (family) => function mockedResolve(host) {
    calls.push([family, host]);
    return behave(typeof spec === 'function' ? spec(family, host) : spec[family]);
  };
  t.mock.method(dns.promises.Resolver.prototype, 'resolve4', make('a'));
  t.mock.method(dns.promises.Resolver.prototype, 'resolve6', make('aaaa'));
  return calls;
}

// Verhalten fuer ein Ergebnis je Abfrage aus test/assets/dns-responses.json (Teil flows).
function behaviorForFlowResult(result) {
  if (result.status === 'ok') return result.addresses.length ? result.addresses : 'ENODATA';
  if (result.status === 'nxdomain') return 'ENOTFOUND';
  if (result.status === 'timeout') return 'ETIMEOUT';
  return 'ESERVFAIL';
}

module.exports = { mockResolver, behaviorForFlowResult };
