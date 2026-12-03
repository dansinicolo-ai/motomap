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

// 1) Classi (QID verificati per etichetta il 2026-12-03, vedi FETCH_LOG)
//    Q23866334 motorcycle model · Q23867828 scooter model · Q193234 motor scooter · Q201783 moped
//    Q1339146 sport motorcycle · Q1141969 cruiser (moto) · Q2036147 dual-sport · Q1964027 naked · Q1338206 touring
const KIND_OF = { Q23867828: 'scooter', Q193234: 'scooter', Q201783: 'ciclomotore' };
const ROOTS = ['Q23866334', 'Q23867828', 'Q193234', 'Q201783', 'Q1339146', 'Q1141969', 'Q2036147', 'Q1964027', 'Q1338206', 'Q34493'];
const roots = { all: ROOTS };

// 2) SPARQL leggere: solo istanze dirette (P31) di ciascuna classe, con foto. Etichette in it/en.
const models = new Map();
const rank = { moto: 0, scooter: 1, ciclomotore: 2 };
for (const root of ROOTS) {
  const q = `SELECT ?item ?itemLabel ?makerLabel ?image ?start ?end (GROUP_CONCAT(DISTINCT STRAFTER(STR(?sub), "entity/"); separator=",") AS ?subs) WHERE {
    ?item wdt:P31 wd:${root} ; wdt:P18 ?image .
    OPTIONAL { ?item wdt:P176 ?maker }
    OPTIONAL { ?item wdt:P571 ?start }
    OPTIONAL { ?item wdt:P2669 ?end }
    OPTIONAL { ?item wdt:P279 ?sub }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "it,en". ?item rdfs:label ?itemLabel . ?maker rdfs:label ?makerLabel . }
  } GROUP BY ?item ?itemLabel ?makerLabel ?image ?start ?end LIMIT 8000`;
  try {
    const j = await (await get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q), { headers: { Accept: 'application/sparql-results+json' } })).json();
    log.push(`${root}: ${j.results.bindings.length} righe`);
    for (const b of j.results.bindings) {
      const id = b.item.value.split('/').pop();
      const name = b.itemLabel?.value;
      if (!name || /^Q\d+$/.test(name)) continue;
      const subs = (b.subs?.value ?? '').split(',');
      const kind = KIND_OF[root] ?? subs.map(x => KIND_OF[x]).find(Boolean) ?? 'moto';
      const prev = models.get(id);
      if (prev && rank[prev.kind] >= rank[kind]) continue;
      models.set(id, {
        id, name, brand: b.makerLabel?.value && !/^Q\d+$/.test(b.makerLabel.value) ? b.makerLabel.value : null, kind,
        from: b.start ? Number(b.start.value.slice(0, 4)) : null, to: b.end ? Number(b.end.value.slice(0, 4)) : null, cc: null,
        file: decodeURIComponent(b.image.value.split('/').pop()),
      });
    }
  } catch (e) { log.push(`ERR sparql ${root}: ${e.message}`); }
  await sleep(2000);
}
// cilindrata dal nome quando è scritta nel nome del modello (es. "Honda SH 125"): è un indizio, l'utente la conferma
for (const m of models.values()) { const mm = m.name.match(/\b(50|80|100|110|125|150|155|160|200|250|300|350|400|450|500|550|600|650|700|750|800|850|900|950|1000|1100|1200|1250|1300)\b/); if (mm) m.cc = Number(mm[1]); }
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
