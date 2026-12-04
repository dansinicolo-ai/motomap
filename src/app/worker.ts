// Web Worker: carica i dati delle aree, costruisce i grafi e calcola i percorsi fuori dal thread dell'interfaccia.
// La posizione resta qui: verso OpenStreetMap (Overpass) partono solo gli indici delle celle di ~5 km da scaricare,
// e solo dopo il consenso dell'utente. Le celle scaricate restano in cache su questo dispositivo.
import { buildGraph, evaluateZone, prepareZones, route, setArea, withArea, ZONE_LABEL, type AreaContext, type CuratedRule, type Graph, type LatLon, type OsmExtract, type RouteRequest, type VehicleProfile, type Zone } from '../engine';
import { corridorTiles, MAX_TILES, mergeTiles, overpassQuery, parseOverpass, parseTileKey, tileBBox, type TileData } from '../engine/osm-tiles';
import { inBBox, type BBox } from '../engine/geo';
import tzlookup from '@photostructure/tz-lookup';
import { iso1A2Code, driveSide } from '@rapideditor/country-coder';
import * as tileCache from './tile-cache';
import { readDeroghe } from '../engine/zones';
import { edgeBearing, edgeTo } from '../engine/graph';
import { haversine, turnAngle } from '../engine/geo';

/** Solo per la SIMULAZIONE: il pilota imbocca una traversa invece di seguire il percorso e la segue per ~150 m. */
function detour(g: Graph, edges: number[], progress: number): [number, number][] {
  const onRoute = new Set(edges.map(e => e >> 1));
  const routePts = edges.map(e => g.coords[edgeTo(g, e)]);
  const farFromRoute = (p: [number, number]) => routePts.every(q => haversine(p, q) > 60);
  let acc = 0;
  for (let i = 0; i < edges.length - 1; i++) {
    acc += g.segLen[edges[i] >> 1];
    if (acc < progress + 40) continue;
    const cur = edges[i];
    const side = g.out[edgeTo(g, cur)].filter(f => !onRoute.has(f >> 1) && Math.abs(turnAngle(edgeBearing(g, cur), edgeBearing(g, f))) > 50 && Math.abs(turnAngle(edgeBearing(g, cur), edgeBearing(g, f))) < 130);
    for (const f0 of side) {
      const pts: [number, number][] = [];
      let e = f0, len = 0;
      while (len < 160) {
        pts.push(g.coords[edgeTo(g, e)]);
        len += g.segLen[e >> 1];
        const nx = g.out[edgeTo(g, e)].filter(f => (f >> 1) !== (e >> 1));
        if (!nx.length) break;
        const prevE = e;
        e = nx.sort((a, b) => Math.abs(turnAngle(edgeBearing(g, prevE), edgeBearing(g, a))) - Math.abs(turnAngle(edgeBearing(g, prevE), edgeBearing(g, b))))[0];
      }
      if (pts.length >= 2 && farFromRoute(pts[pts.length - 1])) {
        // punti intermedi ogni ~8 m per una simulazione fluida
        const dense: [number, number][] = [g.coords[edgeTo(g, cur)]];
        for (const q of pts) { const p0 = dense[dense.length - 1]; const n = Math.max(1, Math.round(haversine(p0, q) / 8)); for (let k = 1; k <= n; k++) dense.push([p0[0] + (q[0] - p0[0]) * k / n, p0[1] + (q[1] - p0[1]) * k / n]); }
        return dense;
      }
    }
  }
  return [];
}


/* ------------------------------------------------------------------ */
/* Aree: pacchetti città (dati preparati) e aree scaricate a richiesta */
/* ------------------------------------------------------------------ */

interface PackDef { id: string; name: string; bbox: BBox; ctx: AreaContext; files: { osm: string; zones: string; rules: string }; attribution: string }
interface ZoneInfo { id: string; type: string; label: string; ordinanza: string | null; deroghe: string | null; note: string | null; permitBased: boolean; geometry: number[][][][]; source: string }
interface Region { id: string; kind: 'pack' | 'live'; name: string; ctx: AreaContext; graph: Graph; curated: CuratedRule[]; meta: OsmExtract['meta']; zoneIds: string[] }
/** Pezzo di mappa da mostrare: strade e nomi di una cella o di un pacchetto. */
interface MapPiece { key: string; roads: GeoJSON.Feature[]; streets: { name: string; c: LatLon }[] }
export interface RegionPayload { regionId: string; name: string; kind: 'pack' | 'live'; ctx: AreaContext; meta: OsmExtract['meta']; pieces: MapPiece[]; zones: ZoneInfo[]; attribution: string }

let base = '';
let packs: PackDef[] = [];
const regions = new Map<string, Region>();
const packData = new Map<string, { extract: OsmExtract; zones: Zone[]; curated: CuratedRule[] }>();
/** Tutte le zone note, con il contesto in cui valutarle. */
const zoneIndex = new Map<string, { zone: Zone; ctx: AreaContext; curated: CuratedRule[] }>();
const sentPieces = new Set<string>();
const memTiles = new Map<string, TileData>();
const liveOrder: string[] = [];

const getJson = (f: string) => fetch(`${base}data/${f}`).then(r => { if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`); return r.json(); });

function zoneInfo(z: Zone): ZoneInfo {
  return {
    id: z.id, type: z.type, label: `${ZONE_LABEL[z.type]}${z.type.startsWith('AREA') || !z.name ? '' : ' ' + z.name}`, ordinanza: z.ordinanza, deroghe: z.deroghe, note: z.note,
    permitBased: z.sourceId !== 'osm' && readDeroghe(z.deroghe).permitBased, geometry: z.geometry, source: z.sourceId,
  };
}

/** Strade come GeoJSON (una linea per via) e indice dei nomi per la ricerca locale. */
function mapPiece(key: string, x: Pick<OsmExtract, 'nodes' | 'ways'>, clip?: BBox): MapPiece {
  const roads: GeoJSON.Feature[] = [];
  const names = new Map<string, LatLon>();
  for (const w of x.ways) {
    const hw = w.tags.highway;
    if (!hw || w.tags.area === 'yes') continue;
    const pts = w.nodes.map(n => x.nodes[n]).filter(Boolean);
    if (pts.length < 2) continue;
    const mid = pts[Math.floor(pts.length / 2)];
    if (clip && !inBBox(mid, clip)) continue; // ogni via appartiene a una sola cella: niente doppioni sulla mappa
    roads.push({ type: 'Feature', properties: { hw, name: w.tags.name ?? '' }, geometry: { type: 'LineString', coordinates: pts.map(p => [p[1], p[0]]) } });
    const name = w.tags.name ?? w.tags.ref;
    if (name && !names.has(name)) names.set(name, mid);
  }
  return { key, roads, streets: [...names.entries()].map(([name, c]) => ({ name, c })) };
}

function contextAt(p: LatLon, pack?: PackDef): AreaContext {
  if (pack) return pack.ctx;
  let tz = 'UTC';
  try { tz = tzlookup(p[0], p[1]); } catch { /* coordinate non valide: UTC */ }
  const country = iso1A2Code([p[1], p[0]]);
  return { country, tz, calendar: country === 'IT' ? 'IT' : null, leftHand: driveSide([p[1], p[0]]) === 'left' };
}

function registerZones(zones: Zone[], ctx: AreaContext, curated: CuratedRule[]) {
  for (const z of zones) zoneIndex.set(z.id, { zone: z, ctx, curated });
}

async function loadPackData(p: PackDef) {
  let d = packData.get(p.id);
  if (!d) {
    const [osm, zones, rules] = await Promise.all([getJson(p.files.osm), getJson(p.files.zones), getJson(p.files.rules)]);
    d = { extract: osm as OsmExtract, zones: prepareZones((zones as { zones: Zone[] }).zones), curated: (rules as { rules: CuratedRule[] }).rules };
    packData.set(p.id, d);
  }
  return d;
}
async function loadPackZones(p: PackDef) {
  // Solo zone e regole (pochi KB): servono quando un percorso scaricato a richiesta attraversa la città del pacchetto.
  const [zones, rules] = await Promise.all([getJson(p.files.zones), getJson(p.files.rules)]);
  return { zones: prepareZones((zones as { zones: Zone[] }).zones), curated: (rules as { rules: CuratedRule[] }).rules };
}

async function ensurePack(p: PackDef): Promise<{ region: Region; payload: RegionPayload | null }> {
  const have = regions.get(p.id);
  if (have) return { region: have, payload: null };
  const d = await loadPackData(p);
  setArea(p.ctx);
  const graph = buildGraph(d.extract, d.zones);
  const region: Region = { id: p.id, kind: 'pack', name: p.name, ctx: p.ctx, graph, curated: d.curated, meta: d.extract.meta, zoneIds: d.zones.map(z => z.id) };
  regions.set(p.id, region);
  registerZones(d.zones, p.ctx, d.curated);
  const pieces = sentPieces.has(p.id) ? [] : [mapPiece(p.id, d.extract)];
  sentPieces.add(p.id);
  return { region, payload: { regionId: p.id, name: p.name, kind: 'pack', ctx: p.ctx, meta: d.extract.meta, pieces, zones: d.zones.map(zoneInfo), attribution: p.attribution } };
}

/* ---------------- Scaricamento delle celle ---------------- */
// Server pubblici Overpass: in ordine casuale per distribuire il carico; se uno è saturo si passa all'altro.
const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const MAX_BYTES = 120e6;
const TTL_DAYS = 30;

async function fetchTile(key: string): Promise<TileData> {
  let last: unknown;
  const order = Math.random() < 0.5 ? ENDPOINTS : [...ENDPOINTS].reverse();
  for (const url of [...order, ...order]) { // due giri: il secondo dopo una pausa
    if (last) await new Promise(r => setTimeout(r, 1500));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120_000);
    try {
      const r = await fetch(url, {
        method: 'POST', body: new URLSearchParams({ data: overpassQuery(parseTileKey(key)) }), signal: ctrl.signal,
        referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store',
      });
      if (r.status === 429 || r.status >= 500) throw new Error(`server occupato (HTTP ${r.status})`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const len = Number(r.headers.get('content-length') ?? 0);
      if (len > MAX_BYTES) throw new Error('risposta troppo grande');
      const txt = await r.text();
      if (txt.length > MAX_BYTES) throw new Error('risposta troppo grande');
      // Overpass risponde con una pagina XML/HTML quando è sovraccarico o la query scade
      if (!txt.startsWith('{')) throw new Error(/rate_limited|Too Many/i.test(txt) ? 'troppe richieste, riprova tra un minuto' : 'server occupato');
      return parseOverpass(key, JSON.parse(txt));
    } catch (e) { last = e; } finally { clearTimeout(timer); }
  }
  throw new Error(`Non riesco a scaricare le strade della zona da OpenStreetMap (${String((last as Error)?.message ?? last)}). Riprova tra poco.`);
}

async function getTiles(keys: string[], allowNetwork: boolean, onProgress: (done: number, total: number) => void): Promise<{ tiles: TileData[] } | { missing: number }> {
  const out: TileData[] = [];
  const stale: string[] = [], missing: string[] = [];
  for (const k of keys) {
    const t = memTiles.get(k) ?? (await tileCache.get(k));
    if (t) { memTiles.set(k, t); out.push(t); if (Date.now() - Date.parse(t.fetchedAt) > TTL_DAYS * 864e5) stale.push(k); }
    else missing.push(k);
  }
  if (missing.length && !allowNetwork) return { missing: missing.length };
  const todo = allowNetwork ? [...missing, ...stale] : [];
  let done = 0, next = 0;
  onProgress(0, todo.length);
  // due download in parallelo: è il limite di connessioni per IP dei server Overpass pubblici
  const run = async () => {
    while (next < todo.length) {
      const k = todo[next++];
      try {
        const t = await fetchTile(k);
        memTiles.set(k, t); await tileCache.put(t);
        const i = out.findIndex(x => x.key === k);
        if (i >= 0) out[i] = t; else out.push(t);
      } catch (e) { if (!stale.includes(k)) throw e; /* cella vecchia ma utilizzabile */ }
      onProgress(++done, todo.length);
    }
  };
  await Promise.all([run(), run()]);
  return { tiles: out };
}

/** Prepara l'area per un percorso: pacchetto città se partenza e arrivo ci stanno dentro, altrimenti celle OSM. */
async function prepare(from: LatLon, to: LatLon, allowNetwork: boolean, id: number) {
  const pack = packs.find(p => inBBox(from, p.bbox) && inBBox(to, p.bbox));
  if (pack) { const { region, payload } = await ensurePack(pack); return { regionId: region.id, ctx: region.ctx, payload }; }

  const keys = corridorTiles(from, to);
  if (keys.length > MAX_TILES) return { tooFar: true, maxKm: 40 };
  const liveId = `live:${keys.join(',')}`;
  const have = regions.get(liveId);
  if (have) return { regionId: liveId, ctx: have.ctx, payload: null };

  const got = await getTiles(keys, allowNetwork, (done, total) => postMessage({ id, progress: { done, total } }));
  if ('missing' in got) return { needsConsent: true, tiles: got.missing };
  const { extract, zones: osmZones } = mergeTiles(got.tiles);
  const mid: LatLon = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  // Pacchetti città toccati dal corridoio: le loro zone ufficiali sostituiscono quelle OSM nel loro riquadro.
  const bb = extract.meta.bbox as BBox;
  const touched = packs.filter(p => p.bbox[0] < bb[2] && p.bbox[2] > bb[0] && p.bbox[1] < bb[3] && p.bbox[3] > bb[1]);
  let zones = prepareZones(osmZones);
  let curated: CuratedRule[] = [];
  const packCtx = touched.find(p => inBBox(from, p.bbox) || inBBox(to, p.bbox));
  for (const p of touched) {
    const pz = packData.get(p.id) ?? (await loadPackZones(p));
    zones = zones.filter(z => !inBBox([(z.bbox![0] + z.bbox![2]) / 2, (z.bbox![1] + z.bbox![3]) / 2], p.bbox));
    zones.push(...pz.zones);
    curated = curated.concat(pz.curated);
    registerZones(pz.zones, p.ctx, pz.curated);
  }
  const ctx = packCtx ? { ...contextAt(mid), calendar: packCtx.ctx.calendar } : contextAt(mid);
  setArea(ctx);
  const graph = buildGraph(extract, zones);
  const region: Region = { id: liveId, kind: 'live', name: 'Area scaricata', ctx, graph, curated, meta: extract.meta, zoneIds: zones.map(z => z.id) };
  regions.set(liveId, region);
  registerZones(osmZones, ctx, []);
  // in memoria teniamo al massimo 3 aree scaricate (i dati restano comunque nella cache del dispositivo)
  liveOrder.push(liveId);
  while (liveOrder.length > 3) regions.delete(liveOrder.shift()!);
  const pieces: MapPiece[] = [];
  for (const t of got.tiles) {
    if (sentPieces.has(t.key)) continue;
    sentPieces.add(t.key);
    pieces.push(mapPiece(t.key, t, tileBBox(parseTileKey(t.key))));
  }
  return { regionId: liveId, ctx, payload: { regionId: liveId, name: region.name, kind: 'live', ctx, meta: extract.meta, pieces, zones: zones.map(zoneInfo), attribution: touched.map(p => p.attribution).join(' · ') } as RegionPayload };
}

function regionOf(id: string): Region {
  const r = regions.get(id);
  if (!r) throw new Error('Area non più in memoria: ricalcola il percorso');
  setArea(r.ctx);
  return r;
}

type Msg =
  | { id: number; type: 'init'; base: string; loadPacks: string[] }
  | { id: number; type: 'prepare'; from: LatLon; to: LatLon; allowNetwork: boolean }
  | { id: number; type: 'route'; regionId: string; req: Omit<RouteRequest, 'departAt'> & { departAt: string } }
  | { id: number; type: 'zones'; vehicle: VehicleProfile; at: string }
  | { id: number; type: 'detour'; regionId: string; edges: number[]; progress: number }
  | { id: number; type: 'clearCache' };

async function init(b: string, loadPacks: string[]) {
  base = b;
  const [reg, sources] = await Promise.all([getJson('regions.json'), getJson('sources.json')]);
  packs = (reg as { packs: PackDef[] }).packs;
  const payloads: RegionPayload[] = [];
  for (const id of loadPacks) { const p = packs.find(x => x.id === id); if (p) { const r = await ensurePack(p); if (r.payload) payloads.push(r.payload); } }
  return { packs: packs.map(p => ({ id: p.id, name: p.name, bbox: p.bbox, ctx: p.ctx })), sources, payloads };
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    let data: unknown;
    if (m.type === 'init') data = await init(m.base, m.loadPacks);
    else if (m.type === 'prepare') data = await prepare(m.from, m.to, m.allowNetwork, m.id);
    else if (m.type === 'route') { const r = regionOf(m.regionId); data = route(r.graph, { ...m.req, departAt: new Date(m.req.departAt) }, { curated: r.curated }); }
    else if (m.type === 'detour') data = detour(regionOf(m.regionId).graph, m.edges, m.progress);
    else if (m.type === 'zones') {
      const d = new Date(m.at);
      data = [...zoneIndex.values()].map(({ zone, ctx, curated }) => ({ id: zone.id, ...withArea(ctx, () => evaluateZone(zone, curated, m.vehicle, d)) }));
    } else if (m.type === 'clearCache') { memTiles.clear(); await tileCache.clear(); data = true; }
    postMessage({ id: m.id, ok: true, data });
  } catch (e) {
    postMessage({ id: m.id, ok: false, error: String((e as Error).message ?? e) });
  }
};
