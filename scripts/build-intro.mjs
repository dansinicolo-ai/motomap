// Costruisce public/data/intro-milano.bin: geometria leggera per l'apertura 3D.
// Solo estetica: NON è usata dal motore di navigazione.
//   - strade (da public/data/milano.osm.json, © OpenStreetMap contributors, ODbL)
//   - perimetro di Area C (da public/data/zones-milano.json, Comune di Milano/AMAT, CC BY)
//   - edifici, se presenti in data/raw/osm-milano-centro-buildings.json (© OSM, ODbL).
//     Altezza: tag height, altrimenti building:levels × 3,3 m, altrimenti 18 m (stima per il centro).
//
// Formato (little-endian):
//   u32[8] header: magic 0x4D4D3344, nSeg, nRing, nBVert, nBIdx, 0, 0, 0
//   i16[nSeg*4]   segmenti stradali x1,y1,x2,y2 in metri dal centro mappa (x est, y nord)
//   u8[nSeg]      classe (0 primaria … 4 pedonale), poi padding a 2 byte
//   i16[nRing*2]  anello Area C
//   i16[nBVert*4] vertici edifici x,y,z(dm),distanza dal Duomo (m)
//   u32[nBIdx]    triangoli (allineati a 4 byte)
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import earcut from 'earcut';

const CENTER = [45.4655, 9.19];          // centro iniziale della mappa (main.ts)
const DUOMO = [45.46416, 9.19199];
const KX = 111320 * Math.cos(CENTER[0] * Math.PI / 180), KY = 110574;
const P = (lat, lon) => [(lon - CENTER[1]) * KX, (lat - CENTER[0]) * KY];
const D = P(...DUOMO);
const CLS = { primary: 0, trunk: 0, primary_link: 0, secondary: 1, secondary_link: 1, tertiary: 2, tertiary_link: 2, unclassified: 3, residential: 3, living_street: 3, pedestrian: 4 };
const clamp16 = v => Math.max(-32767, Math.min(32767, Math.round(v)));

const osm = JSON.parse(await readFile('public/data/milano.osm.json', 'utf8'));
const segs = [], cls = [];
for (const w of osm.ways) {
  const c = CLS[w.tags.highway];
  if (c == null) continue;
  for (let i = 1; i < w.nodes.length; i++) {
    const a = osm.nodes[w.nodes[i - 1]], b = osm.nodes[w.nodes[i]];
    if (!a || !b) continue;
    const [x1, y1] = P(...a), [x2, y2] = P(...b);
    if (Math.hypot((x1 + x2) / 2 - D[0], (y1 + y2) / 2 - D[1]) > 3800) continue; // solo il centro: l'apertura resta leggera
    segs.push(clamp16(x1), clamp16(y1), clamp16(x2), clamp16(y2)); cls.push(c);
  }
}

const zones = JSON.parse(await readFile('public/data/zones-milano.json', 'utf8')).zones;
const areaC = zones.find(z => z.type === 'AREA_C');
let ring = [];
if (areaC) {
  // poligono più grande, anello esterno; la geometria è [lon, lat]
  const outer = areaC.geometry.map(p => p[0]).sort((a, b) => b.length - a.length)[0];
  ring = simplify(outer.map(([lon, lat]) => P(lat, lon)), 4).flat().map(clamp16);
}

// Edifici
const bv = [], bi = [];
let nBuildings = 0, heightTagged = 0;
const RAW = 'data/raw/osm-milano-centro-buildings.json';
if (existsSync(RAW)) {
  const els = JSON.parse(await readFile(RAW, 'utf8')).elements;
  for (const e of els) {
    if (e.type !== 'way' || !e.geometry || e.geometry.length < 4) continue;
    let pts = e.geometry.map(g => P(g.lat, g.lon));
    if (dist2(pts[0], pts[pts.length - 1]) < 0.01) pts.pop();
    pts = simplify(pts, 1.2);
    if (pts.length < 3) continue;
    const area = Math.abs(signedArea(pts));
    if (area < 40) continue;
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const dd = Math.hypot(cx - D[0], cy - D[1]);
    if (dd > 2400) continue;
    let h = parseFloat(e.tags?.height);
    if (Number.isFinite(h)) heightTagged++;
    else { const l = parseFloat(e.tags?.['building:levels']); if (Number.isFinite(l)) { h = l * 3.3; heightTagged++; } else h = 18; }
    h = Math.max(4, Math.min(h, 240));
    if (e.tags?.building === 'cathedral' || e.tags?.name === 'Duomo di Milano') h = Math.max(h, 45);
    if (signedArea(pts) < 0) pts.reverse();
    const base = bv.length / 4, n = pts.length, z = Math.round(h * 10), w = Math.round(dd);
    // vertici: n in basso, n in alto (tetto)
    for (const [x, y] of pts) bv.push(clamp16(x), clamp16(y), 0, w);
    for (const [x, y] of pts) bv.push(clamp16(x), clamp16(y), z, w);
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; bi.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i); }
    const roof = earcut(pts.flat());
    for (const k of roof) bi.push(base + n + k);
    nBuildings++;
  }
}

const nSeg = cls.length, nRing = ring.length / 2, nBVert = bv.length / 4, nBIdx = bi.length;
const clsBytes = nSeg + (nSeg % 2);
let size = 32 + nSeg * 8 + clsBytes + nRing * 4 + nBVert * 8;
const pad = (4 - (size % 4)) % 4; size += pad + nBIdx * 4;
const buf = Buffer.alloc(size);
let o = 0;
for (const v of [0x4D4D3344, nSeg, nRing, nBVert, nBIdx, 0, 0, 0]) { buf.writeUInt32LE(v, o); o += 4; }
for (const v of segs) { buf.writeInt16LE(v, o); o += 2; }
for (const v of cls) buf.writeUInt8(v, o++);
o += nSeg % 2;
for (const v of ring) { buf.writeInt16LE(v, o); o += 2; }
for (const v of bv) { buf.writeInt16LE(v, o); o += 2; }
o += pad;
for (const v of bi) { buf.writeUInt32LE(v, o); o += 4; }
await writeFile('public/data/intro-milano.bin', buf);
console.log(`intro-milano.bin: ${nSeg} segmenti, Area C ${nRing} punti, ${nBuildings} edifici (${heightTagged} con altezza da OSM), ${(size / 1024).toFixed(0)} KB`);

function dist2(a, b) { return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; }
function signedArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
// Douglas-Peucker
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    for (let i = a + 1; i < b; i++) { const d = segDist(pts[i], pts[a], pts[b]); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
