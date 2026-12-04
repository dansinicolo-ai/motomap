// Dati stradali "a richiesta" per qualsiasi area del mondo.
// Il mondo è diviso in celle fisse di 0,05° (circa 5,5 × 4 km alle nostre latitudini). Per un percorso si scaricano
// da OpenStreetMap (Overpass API) solo le celle lungo il tragitto. Effetti utili:
//  - scalabilità: nessun dataset mondiale da preparare; ogni cella si scarica una volta e resta in cache sul dispositivo;
//  - privacy: al server arriva solo l'indice della cella (un'area di qualche km), mai la posizione esatta o la destinazione.
import { haversine } from './geo';
import type { OsmExtract } from './graph';
import type { Tags } from './osm-access';
import type { LatLon } from './types';
import type { Zone } from './zones';

export const TILE_DEG = 0.05;
/** Oltre questo numero di celle il percorso è troppo lungo per essere scaricato al volo (≈ 40 km in linea d'aria). */
export const MAX_TILES = 28;
/** Margine attorno alla linea partenza-arrivo entro cui cercare strade (le strade vere non vanno dritte). */
const CORRIDOR_M = 2500;

export interface TileId { y: number; x: number }
export const tileKey = (t: TileId) => `${t.y}_${t.x}`;
export const parseTileKey = (k: string): TileId => { const [y, x] = k.split('_').map(Number); return { y, x }; };
export const tileOf = (p: LatLon): TileId => ({ y: Math.floor(p[0] / TILE_DEG), x: Math.floor(p[1] / TILE_DEG) });
/** [sud, ovest, nord, est] */
export function tileBBox(t: TileId): [number, number, number, number] {
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return [r(t.y * TILE_DEG), r(t.x * TILE_DEG), r((t.y + 1) * TILE_DEG), r((t.x + 1) * TILE_DEG)];
}

/** Celle che coprono il corridoio tra due punti (inclusi i dintorni di partenza e arrivo). */
export function corridorTiles(a: LatLon, b: LatLon): string[] {
  const keys = new Set<string>();
  const d = haversine(a, b);
  const steps = Math.max(1, Math.ceil(d / 1000));
  for (let i = 0; i <= steps; i++) {
    const p: LatLon = [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps];
    const dLat = CORRIDOR_M / 111_320, dLon = CORRIDOR_M / (111_320 * Math.max(0.2, Math.cos((p[0] * Math.PI) / 180)));
    const t0 = tileOf([p[0] - dLat, p[1] - dLon]), t1 = tileOf([p[0] + dLat, p[1] + dLon]);
    for (let y = t0.y; y <= t1.y; y++) for (let x = t0.x; x <= t1.x; x++) keys.add(tileKey({ y, x }));
  }
  return [...keys].sort();
}

const HW_EXCLUDED = 'footway|cycleway|path|steps|platform|corridor|elevator|bridleway|proposed|raceway|via_ferrata|construction|abandoned|razed|planned|bus_stop';

/** Query Overpass per una cella: strade percorribili, divieti di svolta, ZTL e zone a basse emissioni mappate in OSM. */
export function overpassQuery(t: TileId): string {
  const [s, w, n, e] = tileBBox(t);
  const bb = `${s},${w},${n},${e}`;
  return `[out:json][timeout:90][maxsize:134217728];
way["highway"]["highway"!~"^(${HW_EXCLUDED})$"]["area"!="yes"](${bb})->.r;
.r out body;
.r >;
out skel qt;
rel["type"="restriction"](${bb});
out body;
(way["boundary"~"^(limited_traffic_zone|low_emission_zone)$"](${bb});rel["boundary"~"^(limited_traffic_zone|low_emission_zone)$"](${bb}););
out geom;`;
}

/** Cella compatta, come la conserviamo in cache. */
export interface TileData {
  key: string;
  fetchedAt: string;
  osmBase: string;
  nodes: Record<string, [number, number]>;
  ways: { id: number; tags: Tags; nodes: number[] }[];
  restrictions: { id: number; tags: Tags; from: number; via: number; to: number }[];
  zones: Zone[];
}

const KEEP_TAG = /^(highway|name|ref|junction|maxspeed|motorroad|area|oneway(:.*)?|access(:.*)?|vehicle(:.*)?|motor_vehicle(:.*)?|motorcycle(:.*)?|moped(:.*)?|motorcar(:.*)?|psv|bus|lanes)$/;
const ZONE_TAG = /^(boundary|name|description|note|opening_hours|access(:.*)?|vehicle(:.*)?|motor_vehicle(:.*)?|motorcycle(:.*)?|moped(:.*)?|motorcar(:.*)?|website|source|start_date|end_date)$/;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');

function cleanTags(t: unknown, keep: RegExp): Tags {
  const out: Tags = {};
  if (!t || typeof t !== 'object') return out;
  for (const [k, v] of Object.entries(t as Record<string, unknown>)) if (keep.test(k) && typeof v === 'string') out[k] = v.slice(0, 500);
  return out;
}

interface OvElement { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string>; nodes?: number[]; members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[]; geometry?: { lat: number; lon: number }[] }

/**
 * Converte la risposta Overpass in una cella compatta. I dati arrivano da un server esterno: si valida tutto
 * (tipi, numeri finiti, lunghezza dei testi) e si tengono solo i tag che il motore usa.
 */
export function parseOverpass(key: string, json: unknown, now = new Date()): TileData {
  const j = json as { elements?: unknown; osm3s?: { timestamp_osm_base?: unknown } };
  if (!j || !Array.isArray(j.elements)) throw new Error('Risposta di OpenStreetMap non valida');
  const nodes: TileData['nodes'] = {};
  const ways: TileData['ways'] = [];
  const restrictions: TileData['restrictions'] = [];
  const zones: Zone[] = [];
  // Le way che fanno da confine a una relazione-zona spesso ripetono il tag boundary senza le regole: si tiene solo la relazione.
  const memberOfZone = new Set<number>();
  for (const e of j.elements as OvElement[]) {
    if (e?.type === 'relation' && /^(limited_traffic_zone|low_emission_zone)$/.test(e.tags?.boundary ?? '') && Array.isArray(e.members))
      for (const m of e.members) if (m.type === 'way' && num(m.ref)) memberOfZone.add(m.ref);
  }
  for (const e of j.elements as OvElement[]) {
    if (!e || typeof e !== 'object' || !num(e.id)) continue;
    if (e.type === 'node' && num(e.lat) && num(e.lon) && Math.abs(e.lat) <= 90 && Math.abs(e.lon) <= 180) { nodes[e.id] = [r6(e.lat), r6(e.lon)]; continue; }
    const boundary = e.tags?.boundary;
    if ((boundary === 'limited_traffic_zone' || boundary === 'low_emission_zone') && (e.type === 'way' || e.type === 'relation')) {
      if (e.type === 'way' && memberOfZone.has(e.id)) continue;
      const geometry = e.type === 'way' ? ringsFromWays([e.geometry ?? []]) : ringsFromWays((e.members ?? []).filter(m => m.type === 'way' && m.role !== 'inner').map(m => m.geometry ?? []));
      if (!geometry.length) continue;
      const tags = cleanTags(e.tags, ZONE_TAG);
      zones.push({
        id: `osm-${e.type[0]}${e.id}`, type: boundary === 'low_emission_zone' ? 'OSM_LEZ' : 'OSM_LTZ', name: str(tags.name, 120).replace(/^ZTL:\s*/i, ''),
        geometry: geometry.map(r => [r]), ordinanza: null, deroghe: null, note: tags.description ?? tags.note ?? null,
        validFrom: /^\d{4}-\d{2}-\d{2}$/.test(tags.start_date ?? '') ? tags.start_date : null, validTo: /^\d{4}-\d{2}-\d{2}$/.test(tags.end_date ?? '') ? tags.end_date : null,
        sourceId: 'osm', tags,
      });
      continue;
    }
    if (e.type === 'way' && e.tags?.highway && Array.isArray(e.nodes) && e.nodes.length >= 2 && e.nodes.every(num)) {
      ways.push({ id: e.id, tags: cleanTags(e.tags, KEEP_TAG), nodes: e.nodes });
      continue;
    }
    if (e.type === 'relation' && e.tags?.type === 'restriction' && Array.isArray(e.members)) {
      const m = (role: string) => e.members!.find(x => x.role === role);
      const from = m('from'), via = m('via'), to = m('to');
      if (!from || !via || !to || from.type !== 'way' || to.type !== 'way' || via.type !== 'node') continue;
      restrictions.push({ id: e.id, tags: cleanTags(e.tags, /^(type|restriction(:.*)?|except|day_on|day_off|hour_on|hour_off)$/), from: from.ref, via: via.ref, to: to.ref });
    }
  }
  return { key, fetchedAt: now.toISOString(), osmBase: str(j.osm3s?.timestamp_osm_base, 40) || 'sconosciuta', nodes, ways, restrictions, zones };
}

/** Unisce tratti di confine (anche spezzati in più way) in anelli chiusi [lon, lat]. I buchi (inner) si ignorano: zona un po' più grande, per prudenza. */
function ringsFromWays(parts: { lat: number; lon: number }[][]): [number, number][][] {
  const segs = parts.map(p => p.filter(q => num(q?.lat) && num(q?.lon)).map(q => [r6(q.lon), r6(q.lat)] as [number, number])).filter(p => p.length >= 2);
  const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
  const rings: [number, number][][] = [];
  while (segs.length) {
    let ring = segs.shift()!;
    let grown = true;
    while (!same(ring[0], ring[ring.length - 1]) && grown) {
      grown = false;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i], end = ring[ring.length - 1];
        if (same(s[0], end)) ring = ring.concat(s.slice(1));
        else if (same(s[s.length - 1], end)) ring = ring.concat([...s].reverse().slice(1));
        else continue;
        segs.splice(i, 1); grown = true; break;
      }
    }
    if (ring.length >= 4 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

/** Unisce più celle in un estratto unico per il grafo (le strade a cavallo di due celle compaiono una volta sola). */
export function mergeTiles(tiles: TileData[]): { extract: OsmExtract; zones: Zone[] } {
  const nodes: OsmExtract['nodes'] = {};
  const ways = new Map<number, OsmExtract['ways'][number]>();
  const restr = new Map<number, NonNullable<OsmExtract['restrictions']>[number]>();
  const zones = new Map<string, Zone>();
  let s = 90, w = 180, n = -90, e = -180, base = '';
  for (const t of tiles) {
    Object.assign(nodes, t.nodes);
    for (const x of t.ways) ways.set(x.id, x);
    for (const r of t.restrictions) restr.set(r.id, r);
    for (const z of t.zones) zones.set(z.id, z);
    const [a, b, c, d] = tileBBox(parseTileKey(t.key));
    s = Math.min(s, a); w = Math.min(w, b); n = Math.max(n, c); e = Math.max(e, d);
    if (!base || t.osmBase < base) base = t.osmBase;
  }
  return {
    extract: { meta: { source: 'OpenStreetMap (Overpass API), scaricato a richiesta', license: 'ODbL 1.0 – © OpenStreetMap contributors', bbox: [s, w, n, e], extractedAt: base || 'sconosciuta' }, nodes, ways: [...ways.values()], restrictions: [...restr.values()] },
    zones: [...zones.values()],
  };
}
