// Costruisce i dati statici dell'MVP a partire dai dati grezzi in data/raw
// (scaricati dalla GitHub Action "fetch-raw-data", branch data-snapshots).
//   public/data/milano.osm.json  rete stradale compatta (© OpenStreetMap contributors, ODbL)
//   public/data/zones-milano.json       zone dal dataset ufficiale AMAT/Comune di Milano (CC BY)
//   public/data/rules-milano.json       regole redatte a mano (data/rules)
//   public/data/sources.json            fonti
//   docs/revisione-zone.md              come il motore interpreta ogni zona (da revisionare a mano)
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const RAW = 'data/raw';
const KEEP_TAG = /^(highway|name|ref|junction|maxspeed|motorroad|area|oneway(:.*)?|access(:.*)?|vehicle(:.*)?|motor_vehicle(:.*)?|motorcycle(:.*)?|moped(:.*)?|motorcar(:.*)?|psv|bus|lanes)$/;
const SKIP_HW = new Set(['footway', 'cycleway', 'path', 'steps', 'platform', 'corridor', 'elevator', 'bridleway', 'proposed', 'raceway', 'via_ferrata']);
const r6 = x => Math.round(x * 1e6) / 1e6;

await mkdir('public/data', { recursive: true });
await mkdir('docs', { recursive: true });

// 1) Strade
const osm = JSON.parse(await readFile(`${RAW}/osm-milano-centro-roads.json`, 'utf8'));
const nodeCoord = new Map();
for (const e of osm.elements) if (e.type === 'node') nodeCoord.set(e.id, [r6(e.lat), r6(e.lon)]);
const ways = [];
const used = new Set();
for (const e of osm.elements) {
  if (e.type !== 'way' || !e.tags?.highway || SKIP_HW.has(e.tags.highway) || e.tags.area === 'yes') continue;
  const tags = Object.fromEntries(Object.entries(e.tags).filter(([k]) => KEEP_TAG.test(k)));
  ways.push({ id: e.id, tags, nodes: e.nodes });
  e.nodes.forEach(n => used.add(n));
}
const nodes = {};
for (const n of used) if (nodeCoord.has(n)) nodes[n] = nodeCoord.get(n);

let restrictions = [];
const rPath = `${RAW}/osm-milano-centro-turn-restrictions.json`;
try {
  const rr = JSON.parse(await readFile(rPath, 'utf8'));
  for (const e of rr.elements) {
    if (e.type !== 'relation') continue;
    const m = role => e.members.find(x => x.role === role);
    const from = m('from'), via = m('via'), to = m('to');
    if (!from || !via || !to || from.type !== 'way' || to.type !== 'way' || via.type !== 'node') continue; // via-way non supportato nell'MVP
    restrictions.push({ id: e.id, tags: e.tags, from: from.ref, via: via.ref, to: to.ref });
  }
} catch { console.warn('ATTENZIONE: divieti di svolta OSM non disponibili, il grafo non li applicherà'); }

const extract = {
  meta: { source: 'OpenStreetMap (Overpass API)', license: 'ODbL 1.0 – © OpenStreetMap contributors', bbox: [45.386, 9.04, 45.537, 9.279], extractedAt: osm.osm3s?.timestamp_osm_base ?? 'sconosciuta', turnRestrictions: restrictions.length },
  nodes, ways, restrictions,
};
await writeFile('public/data/milano.osm.json', JSON.stringify(extract));

// 2) Zone AMAT
const ds = JSON.parse(await readFile(`${RAW}/milano/ds51_trafficotrasporti_aree_pedonali_ztl__ds51_disciplina_aree.geojson.geojson`, 'utf8'));
const [minLat, minLon, maxLat, maxLon] = extract.meta.bbox;
const ymd = s => (s ? s.slice(0, 10) : null);
const zones = [];
for (const f of ds.features) {
  const p = f.properties, g = f.geometry;
  if (!g) continue;
  const mp = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  const pts = mp.flat(2);
  const inside = pts.some(([lon, lat]) => lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon);
  if (!inside && !['AREA_B', 'AREA_C'].includes(p.tipo)) continue;
  zones.push({
    id: `amat-${p.id_amat}`, type: p.tipo, name: p.nome, geometry: mp.map(poly => poly.map(ring => ring.map(([x, y]) => [r6(x), r6(y)]))),
    ordinanza: p.ordinanza, deroghe: p.deroghe, note: p.note, validFrom: ymd(p.val_inizio), validTo: ymd(p.val_fine) === '2050-01-01' ? null : ymd(p.val_fine),
    sourceId: 'amat-ds51',
  });
}
await writeFile('public/data/zones-milano.json', JSON.stringify({ meta: { source: 'amat-ds51', note: 'Geometrie e deroghe dal dataset ufficiale; interpretazione automatica prudente, vedi docs/revisione-zone.md' }, zones }));
await writeFile('public/data/rules-milano.json', await readFile('data/rules/milano-areas.json'));
await writeFile('public/data/sources.json', await readFile('data/sources.json'));

console.log(`strade: ${ways.length} vie, ${Object.keys(nodes).length} nodi, ${restrictions.length} divieti di svolta; zone: ${zones.length}`);

// Catalogo veicoli (Wikidata + Commons), se presente nella snapshot
import { cp } from 'node:fs/promises';
if (existsSync(`${RAW}/vehicles/catalog.json`)) {
  await mkdir('public/vehicles', { recursive: true });
  await cp(`${RAW}/vehicles`, 'public/vehicles', { recursive: true, filter: f => !f.endsWith('FETCH_LOG.txt') });
  const cat = JSON.parse(await readFile('public/vehicles/catalog.json', 'utf8'));
  console.log(`catalogo veicoli: ${cat.models.length} modelli`);
}
