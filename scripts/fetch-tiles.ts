// Scarica alcune celle reali da Overpass con la stessa query dell'app e le salva come fixture per i test.
// Uso (in GitHub Actions, il container di sviluppo non raggiunge Overpass): npx tsx scripts/fetch-tiles.ts
import { mkdir, writeFile } from 'node:fs/promises';
import { overpassQuery, tileKey, tileOf } from '../src/engine/osm-tiles';
import type { LatLon } from '../src/engine/types';

const PLACES: [string, LatLon][] = [
  ['roma-centro', [41.9005, 12.4823]],
  ['parigi-centro', [48.8566, 2.3522]],
  ['londra-centro', [51.5101, -0.1340]],
  ['milano-navigli', [45.4520, 9.1760]],
  ['firenze-centro', [43.7712, 11.2542]],
];
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

await mkdir('data/fixtures/tiles', { recursive: true });
const log: string[] = [];
for (const [name, p] of PLACES) {
  const t = tileOf(p), key = tileKey(t);
  let ok = false;
  for (const url of ENDPOINTS) {
    const t0 = Date.now();
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(t) }), headers: { 'User-Agent': 'motomap-ci (github.com/dansinicolo-ai/motomap)' } });
      const txt = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${txt.slice(0, 200)}`);
      const j = JSON.parse(txt);
      const count = (ty: string) => j.elements.filter((e: { type: string }) => e.type === ty).length;
      await writeFile(`data/fixtures/tiles/${key}.json`, txt);
      log.push(`${name} ${key} ${url} ${(txt.length / 1e6).toFixed(1)} MB ${Date.now() - t0} ms nodes=${count('node')} ways=${count('way')} rels=${count('relation')}`);
      ok = true; break;
    } catch (e) { log.push(`${name} ${key} ${url} ERRORE ${(e as Error).message}`); }
  }
  if (!ok) log.push(`${name}: nessun endpoint ha risposto`);
  await new Promise(r => setTimeout(r, 3000)); // rispetto della policy d'uso di Overpass
}
await writeFile('data/fixtures/tiles/FETCH_LOG.txt', log.join('\n') + '\n');
console.log(log.join('\n'));
