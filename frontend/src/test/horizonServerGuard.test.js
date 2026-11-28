// Netz-Konsistenz Teil 3 (28.11.): Mit bekanntem Netz immer getHorizonServerForNetwork(netz), nie
// getHorizonServer(horizonUrlFor(netz)). Waechter, damit der alte Weg nicht zurueckkommt.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function listSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['locales', '__tests__', 'test'].includes(entry.name)) continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(jsx?|tsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const files = listSourceFiles(srcDir).map((full) => ({ rel: path.relative(srcDir, full), text: fs.readFileSync(full, 'utf8') }));

describe('Horizon-Server mit bekanntem Netz', () => {
  it('kein getHorizonServer(horizonUrlFor(...)) im Quelltext', () => {
    const hits = files.filter(({ text }) => /getHorizonServer\(\s*horizonUrlFor\(/.test(text)).map(({ rel }) => rel);
    expect(hits).toEqual([]);
  });

  it('kein Vergleich mit VITE_HORIZON_URL mehr', () => {
    const hits = files.filter(({ text }) => /import\.meta\.env\.VITE_HORIZON_URL/.test(text)).map(({ rel }) => rel);
    expect(hits).toEqual([]);
  });

  it('Gegenprobe: das Muster wird erkannt', () => {
    expect(/getHorizonServer\(\s*horizonUrlFor\(/.test('const s = getHorizonServer(horizonUrlFor(network));')).toBe(true);
  });
});
