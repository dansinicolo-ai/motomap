// Scarica i dati grezzi necessari all'MVP da fonti pubbliche.
// Gira in CI (GitHub Actions) perché l'ambiente di sviluppo non raggiunge questi host.
// Output: data/raw/*  (OSM: © OpenStreetMap contributors, ODbL)
import { writeFile, mkdir } from 'node:fs/promises';

const OUT = 'data/raw';
await mkdir(OUT, { recursive: true });
const log = [];
const ua = { 'User-Agent': 'motomap-mvp-data-pipeline/0.1 (github.com/dansinicolo-ai/motomap)' };

async function get(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...ua, ...(opts.headers || {}) } });
  log.push(`${new Date().toISOString()} ${r.status} ${url}`);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
}

// 1) Catalogo open data del Comune di Milano (CKAN)
const ckan = 'https://dati.comune.milano.it/api/3/action/package_search';
const found = {};
for (const q of ['area c', 'area b', 'ztl', 'zona traffico limitato', 'varchi', 'corsie preferenziali', 'sensi unici']) {
  try {
    const j = await (await get(`${ckan}?rows=50&q=${encodeURIComponent(q)}`)).json();
    for (const p of j.result.results) {
      found[p.name] = {
        title: p.title, name: p.name, license: p.license_title, modified: p.metadata_modified,
        url: `https://dati.comune.milano.it/dataset/${p.name}`,
        resources: p.resources.map(r => ({ name: r.name, format: r.format, url: r.url, modified: r.last_modified || r.created })),
      };
    }
  } catch (e) { log.push(`ERR ckan ${q}: ${e.message}`); }
}
await writeFile(`${OUT}/milano-ckan-catalog.json`, JSON.stringify(found, null, 2));

// Scarica le risorse GeoJSON/JSON/ZIP dei dataset rilevanti
// Solo geometrie e regole: niente serie storiche degli ingressi (pesanti e non utili al routing)
const relevant = Object.values(found).filter(p => /aree pedonali|ztl|varchi/i.test(p.title) && !/accessi|ingressi/i.test(p.title));
await mkdir(`${OUT}/milano`, { recursive: true });
for (const p of relevant) {
  for (const r of p.resources) {
    if (!/geojson|json|zip|shp|kml|csv/i.test(r.format || r.url)) continue;
    try {
      const buf = Buffer.from(await (await get(r.url)).arrayBuffer());
      if (buf.length > 30e6) { log.push(`SKIP too big ${r.url}`); continue; }
      const ext = (r.url.split('?')[0].split('.').pop() || 'bin').slice(0, 8);
      await writeFile(`${OUT}/milano/${p.name}__${(r.name || 'res').replace(/[^\w.-]+/g, '_').slice(0, 60)}.${ext}`, buf);
    } catch (e) { log.push(`ERR res ${r.url}: ${e.message}`); }
  }
}

// 2) OpenStreetMap via Overpass: rete stradale di tutto il Comune di Milano (riquadro con margine)
const bbox = '45.3860,9.0400,45.5370,9.2790';
const overpass = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const queries = {
  'osm-milano-centro-roads.json': `[out:json][timeout:600][maxsize:1073741824];(way["highway"]["highway"!~"^(footway|cycleway|path|steps|corridor|bridleway|proposed|platform|elevator|via_ferrata)$"](${bbox}););out body;>;out skel qt;`,
  'osm-milano-centro-turn-restrictions.json': `[out:json][timeout:180];(relation["type"="restriction"](${bbox}););out body;`,
  // edifici del centro (solo per l'animazione 3D d'apertura: forma e altezza, nessun dato personale)
  'osm-milano-centro-buildings.json': `[out:json][timeout:240][maxsize:536870912];(way["building"](45.4520,9.1700,45.4780,9.2080););out tags geom qt;`,
  'osm-milano-zones.json': `[out:json][timeout:180];area["name"="Milano"]["admin_level"="8"]->.m;(relation["boundary"~"low_emission_zone|limited_traffic_zone"](area.m);way["boundary"~"low_emission_zone|limited_traffic_zone"](area.m););out body;>;out skel qt;`,
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const [file, q] of Object.entries(queries)) {
  let ok = false;
  for (let attempt = 0; attempt < 3 && !ok; attempt++) {
    for (const ep of overpass) {
      try {
        const t = await (await get(ep, { method: 'POST', body: new URLSearchParams({ data: q }) })).text();
        const j = JSON.parse(t); // Overpass a volte risponde 200 con una pagina di errore HTML
        if (!Array.isArray(j.elements) || j.remark?.includes('error')) throw new Error('risposta Overpass non valida: ' + (j.remark ?? ''));
        await writeFile(`${OUT}/${file}`, t); ok = true; break;
      } catch (e) { log.push(`ERR overpass ${file} @ ${ep}: ${e.message}`); }
    }
    if (!ok) await sleep(20000 * (attempt + 1));
  }
  // In caso di errore resta il file della snapshot precedente (non lo sovrascriviamo)
  if (!ok) log.push(`FAILED ${file} (mantenuta la versione precedente se presente)`);
}
await writeFile(`${OUT}/FETCH_LOG.txt`, log.join('\n') + '\n');
console.log(log.join('\n'));
