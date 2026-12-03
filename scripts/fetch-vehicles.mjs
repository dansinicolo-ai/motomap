// Catalogo modelli (scooter, moto, ciclomotori) da Wikidata, con miniature da Wikimedia Commons.
// Gira in CI (GitHub Actions): l'ambiente di sviluppo non raggiunge questi host.
// Output in data/raw/vehicles/:
//   catalog.json          modelli: nome, marca, tipo, anni, cilindrata se nota, miniatura, credito della foto
//   sheet-NN.webp         miniature impacchettate in fogli 10×10 (96×72 px ciascuna)
//   FETCH_LOG.txt
// Licenze: dati Wikidata CC0; ogni foto ha la sua licenza (salvata in catalog.json e mostrata nell'app).
import { writeFile, mkdir } from 'node:fs/promises';
import * as require_fs from 'node:fs';
import sharp from 'sharp';

const OUT = 'data/raw/vehicles';
await mkdir(OUT, { recursive: true });
const UA = { 'User-Agent': 'MotomapDataBot/0.1 (open data pipeline; contact via github.com/dansinicolo-ai)' };
const log = [];
process.on('exit', () => { try { require_fs.writeFileSync(`${OUT}/FETCH_LOG.txt`, log.join('\n') + '\n'); } catch { /* */ } });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, opts = {}, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) } });
      log.push(`${new Date().toISOString()} ${r.status} ${url.slice(0, 160)}`);
      if (r.status === 429 || r.status >= 500) { const ra = Number(r.headers.get('retry-after')) || 0; await sleep(Math.max(ra * 1000, 3000 * (i + 1))); continue; }
      if (!r.ok) throw new Error(`${r.status}`);
      return r;
    } catch (e) { log.push(`ERR ${e.message} ${url.slice(0, 160)}`); await sleep(1500 * (i + 1)); }
  }
  throw new Error('fallito: ' + url.slice(0, 160));
}

// 1) Classi radice risolte per etichetta (registrate nel log per verifica)
async function qid(label) {
  await sleep(800);
  let j;
  try { j = await (await get(`https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&type=item&limit=5&search=${encodeURIComponent(label)}`)).json(); } catch (e) { log.push(`ERR classe ${label}: ${e.message}`); return null; }
  log.push(`classe "${label}": ${j.search.map(s => `${s.id} ${s.label} — ${s.description ?? ''}`).join(' | ')}`);
  return j.search.find(s => s.label.toLowerCase() === label.toLowerCase())?.id ?? j.search[0]?.id;
}
const roots = {
  moto: [await qid('motorcycle'), await qid('motorcycle model'), await qid('sport bike'), await qid('cruiser'), await qid('dual-sport motorcycle'), await qid('naked bike'), await qid('touring motorcycle')],
  scooter: [await qid('motor scooter'), await qid('scooter model'), await qid('maxi scooter')],
  ciclomotore: [await qid('moped')],
}.valueOf();
for (const k of Object.keys(roots)) roots[k] = [...new Set(roots[k].filter(Boolean))];
log.push('radici: ' + JSON.stringify(roots));

// 2) SPARQL: modelli con foto e costruttore. Tipo dedotto dalla classe radice raggiunta.
const DISPLACEMENT = 'P1092'; // verificato sotto: se la proprietà non è "displacement" la scartiamo
const propCheck = await (await get(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=en&ids=${DISPLACEMENT}`)).json();
const dispLabel = propCheck.entities?.[DISPLACEMENT]?.labels?.en?.value ?? '';
log.push(`proprietà ${DISPLACEMENT}: ${dispLabel}`);
const useDisp = /displacement/i.test(dispLabel);

const models = new Map();
for (const [kind, ids] of Object.entries(roots)) {
  const q = `SELECT ?item ?itemLabel ?makerLabel ?image ?start ?end ${useDisp ? '?disp' : ''} WHERE {
    VALUES ?root { ${ids.map(i => 'wd:' + i).join(' ')} }
    { ?item wdt:P31/wdt:P279* ?root } UNION { ?item wdt:P279 ?root . FILTER NOT EXISTS { ?x wdt:P279 ?item } }
    ?item wdt:P18 ?image .
    OPTIONAL { ?item wdt:P176 ?maker }
    OPTIONAL { ?item wdt:P571 ?start }
    OPTIONAL { ?item wdt:P2669 ?end }
    ${useDisp ? `OPTIONAL { ?item p:${DISPLACEMENT}/psv:${DISPLACEMENT} [ wikibase:quantityAmount ?disp ; wikibase:quantityUnit wd:Q2329 ] }` : ''}
    SERVICE wikibase:label { bd:serviceParam wikibase:language "it,en". }
  } LIMIT 20000`;
  try {
    const j = await (await get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { headers: { Accept: 'application/sparql-results+json' } })).json();
    log.push(`${kind}: ${j.results.bindings.length} righe`);
    for (const b of j.results.bindings) {
      const id = b.item.value.split('/').pop();
      const name = b.itemLabel?.value;
      if (!name || /^Q\d+$/.test(name)) continue;
      const prev = models.get(id);
      // un modello raggiunto sia come moto sia come scooter resta scooter/ciclomotore (classe più specifica)
      const rank = { moto: 0, scooter: 1, ciclomotore: 2 };
      if (prev && rank[prev.kind] >= rank[kind]) continue;
      models.set(id, {
        id, name, brand: b.makerLabel?.value && !/^Q\d+$/.test(b.makerLabel.value) ? b.makerLabel.value : null, kind,
        from: b.start ? Number(b.start.value.slice(0, 4)) : null, to: b.end ? Number(b.end.value.slice(0, 4)) : null,
        cc: b.disp ? Math.round(Number(b.disp.value)) : null,
        file: decodeURIComponent(b.image.value.split('/').pop()),
      });
    }
  } catch (e) { log.push(`ERR sparql ${kind}: ${e.message}`); }
  await sleep(1500);
}
log.push(`modelli unici con foto: ${models.size}`);

// 3) Crediti delle foto (autore, licenza) dall'API di Commons, 50 alla volta
const list = [...models.values()].sort((a, b) => (a.brand ?? '~').localeCompare(b.brand ?? '~') || a.name.localeCompare(b.name));
for (let i = 0; i < list.length; i += 50) {
  const chunk = list.slice(i, i + 50);
  const titles = chunk.map(m => 'File:' + m.file).join('|');
  try {
    const j = await (await get(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=extmetadata|url&iiurlwidth=200&titles=${encodeURIComponent(titles)}`)).json();
    const byTitle = new Map();
    const norm = j.query.normalized ?? [];
    for (const p of Object.values(j.query.pages)) byTitle.set(p.title, p);
    for (const m of chunk) {
      let t = 'File:' + m.file; const n = norm.find(x => x.from === t); if (n) t = n.to;
      const ii = byTitle.get(t)?.imageinfo?.[0];
      if (!ii) continue;
      const md = ii.extmetadata ?? {};
      const strip = s => (s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
      m.thumbUrl = ii.thumburl;
      m.credit = { author: strip(md.Artist?.value) || 'sconosciuto', license: strip(md.LicenseShortName?.value) || 'vedi pagina', url: ii.descriptionurl };
    }
  } catch (e) { log.push(`ERR commons ${i}: ${e.message}`); }
  await sleep(300);
}

// 4) Miniature 96×72 su fondo scuro, in fogli 10×10
const W = 96, H = 72, PER = 100, COLS = 10;
const ok = list.filter(m => m.thumbUrl && m.credit && /^(CC|Public domain|PD|GFDL|Attribution|FAL)/i.test(m.credit.license));
log.push(`con licenza libera riconosciuta: ${ok.length}`);
const tiles = [];
let idx = 0;
async function worker() {
  while (idx < ok.length) {
    const m = ok[idx++];
    try {
      const buf = Buffer.from(await (await get(m.thumbUrl, {}, 2)).arrayBuffer());
      m._tile = await sharp(buf).resize(W, H, { fit: 'contain', background: '#202428' }).flatten({ background: '#202428' }).raw().toBuffer();
    } catch (e) { log.push(`ERR thumb ${m.id}: ${e.message}`); }
  }
}
await Promise.all([1, 2, 3, 4].map(worker));
const withTile = ok.filter(m => m._tile);
for (let s = 0; s * PER < withTile.length; s++) {
  const part = withTile.slice(s * PER, (s + 1) * PER);
  const composite = part.map((m, i) => ({ input: m._tile, raw: { width: W, height: H, channels: 3 }, left: (i % COLS) * W, top: Math.floor(i / COLS) * H }));
  const rows = Math.ceil(part.length / COLS);
  await sharp({ create: { width: COLS * W, height: rows * H, channels: 3, background: '#202428' } }).composite(composite).webp({ quality: 72 }).toFile(`${OUT}/sheet-${String(s).padStart(2, '0')}.webp`);
  part.forEach((m, i) => { m.img = { s, i }; });
}
const catalog = {
  meta: { source: 'Wikidata (CC0) e Wikimedia Commons (licenze per foto)', fetchedAt: new Date().toISOString(), tile: { w: W, h: H, cols: COLS }, roots },
  models: list.map(({ file, thumbUrl, _tile, ...m }) => m),
};
await writeFile(`${OUT}/catalog.json`, JSON.stringify(catalog));
log.push(`catalogo: ${catalog.models.length} modelli, ${withTile.length} con miniatura`);
await writeFile(`${OUT}/FETCH_LOG.txt`, log.join('\n') + '\n');
console.log(log.slice(-6).join('\n'));
