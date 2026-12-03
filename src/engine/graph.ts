// Grafo stradale costruito da un estratto OSM compatto (vedi scripts/build-data.mjs).
import { bearing, distanceToBoundary, haversine, inBBox, inMultiPolygon, pointToSegment } from './geo';
import { NON_MOTOR_HIGHWAYS, type Tags } from './osm-access';
import type { LatLon } from './types';
import type { Zone } from './zones';

export interface OsmExtract {
  meta: { source: string; license: string; bbox: number[]; extractedAt: string };
  /** id nodo OSM → [lat, lon] */
  nodes: Record<string, [number, number]>;
  ways: { id: number; tags: Tags; nodes: number[] }[];
  restrictions?: { id: number; tags: Tags; from: number; via: number; to: number }[];
}

/** Tipi di strada esclusi dal grafo: non saranno mai percorribili da un veicolo a motore. */
const SKIP = new Set(['footway', 'cycleway', 'path', 'steps', 'platform', 'corridor', 'elevator', 'bridleway', 'proposed', 'raceway', 'via_ferrata']);

export interface Graph {
  coords: LatLon[]; // per nodo interno
  osmNodeId: number[];
  ways: { id: number; tags: Tags; name: string }[];
  /** segmento s collega segA[s] → segB[s] lungo la way segWay[s] */
  segA: Int32Array; segB: Int32Array; segWay: Int32Array; segLen: Float64Array;
  /** zone che contengono il segmento */
  segZones: number[][];
  /** adiacenza: per nodo, archi diretti uscenti (id = seg*2 + 0 avanti / +1 indietro) */
  out: number[][];
  zones: Zone[];
  /** "fromWay|viaNode" → divieti e obblighi di svolta */
  turnRestr: Map<string, { no: Set<number>; only: number | null; except: string; tags: Tags }[]>;
  degree: Uint8Array;
}

export const edgeFrom = (g: Graph, e: number) => ((e & 1) === 0 ? g.segA[e >> 1] : g.segB[e >> 1]);
export const edgeTo = (g: Graph, e: number) => ((e & 1) === 0 ? g.segB[e >> 1] : g.segA[e >> 1]);
export const edgeBearing = (g: Graph, e: number) => bearing(g.coords[edgeFrom(g, e)], g.coords[edgeTo(g, e)]);

/** Le zone grandi (Area B/C) si applicano solo ai segmenti ad almeno 12 m dal perimetro:
 *  le strade che formano il confine (es. la Cerchia dei Bastioni) restano fuori. */
const PERIMETER_MARGIN_M = 12;

export function buildGraph(x: OsmExtract, zones: Zone[]): Graph {
  const idx = new Map<number, number>();
  const coords: LatLon[] = [], osmNodeId: number[] = [];
  const node = (id: number) => {
    let i = idx.get(id);
    if (i === undefined) { i = coords.length; idx.set(id, i); coords.push(x.nodes[id]); osmNodeId.push(id); }
    return i;
  };
  const ways: Graph['ways'] = [];
  const A: number[] = [], B: number[] = [], W: number[] = [], L: number[] = [];
  for (const w of x.ways) {
    const hw = w.tags.highway;
    if (!hw || SKIP.has(hw) || w.tags.area === 'yes') continue;
    if (w.nodes.some(n => !x.nodes[n])) continue;
    const wi = ways.length;
    ways.push({ id: w.id, tags: w.tags, name: w.tags.name ?? w.tags.ref ?? '' });
    for (let k = 1; k < w.nodes.length; k++) {
      const a = node(w.nodes[k - 1]), b = node(w.nodes[k]);
      if (a === b) continue;
      A.push(a); B.push(b); W.push(wi); L.push(haversine(coords[a], coords[b]));
    }
  }
  const n = coords.length, S = A.length;
  const out: number[][] = Array.from({ length: n }, () => []);
  const degree = new Uint8Array(n);
  for (let s = 0; s < S; s++) {
    out[A[s]].push(s * 2); out[B[s]].push(s * 2 + 1);
    degree[A[s]]++; degree[B[s]]++;
  }

  // Zone per segmento, con indice a griglia
  const segZones: number[][] = Array.from({ length: S }, () => []);
  // griglia dei punti medi (~550 m): ogni zona guarda solo i segmenti delle celle che tocca
  const midLat = new Float64Array(S), midLon = new Float64Array(S);
  const CELL = 0.005, grid = new Map<number, number[]>();
  const cellKey = (la: number, lo: number) => Math.floor(la / CELL) * 100000 + Math.floor(lo / CELL);
  for (let s = 0; s < S; s++) {
    const a = coords[A[s]], b = coords[B[s]];
    midLat[s] = (a[0] + b[0]) / 2; midLon[s] = (a[1] + b[1]) / 2;
    const k = cellKey(midLat[s], midLon[s]);
    let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(s);
  }
  zones.forEach((z, zi) => {
    const bb = z.bbox!;
    const big = z.type === 'AREA_B' || z.type === 'AREA_C';
    const cand: number[] = [];
    for (let la = Math.floor(bb[0] / CELL); la <= Math.floor(bb[2] / CELL); la++)
      for (let lo = Math.floor(bb[1] / CELL); lo <= Math.floor(bb[3] / CELL); lo++) { const c = grid.get(la * 100000 + lo); if (c) for (const s of c) cand.push(s); }
    for (const s of cand) {
      const mid: LatLon = [midLat[s], midLon[s]];
      if (!inBBox(mid, bb) || !inMultiPolygon(mid, z.geometry)) continue;
      if (big && distanceToBoundary(mid, z.geometry, PERIMETER_MARGIN_M) < PERIMETER_MARGIN_M) continue;
      segZones[s].push(zi);
    }
  });

  const turnRestr: Graph['turnRestr'] = new Map();
  const wayIdx = new Map(ways.map((w, i) => [w.id, i]));
  for (const r of x.restrictions ?? []) {
    const fw = wayIdx.get(r.from), tw = wayIdx.get(r.to), via = idx.get(r.via);
    if (fw === undefined || tw === undefined || via === undefined) continue;
    const kind = r.tags.restriction ?? r.tags['restriction:motorcycle'] ?? r.tags['restriction:motorcar'] ?? '';
    const key = `${fw}|${via}`;
    const list = turnRestr.get(key) ?? [];
    list.push({ no: kind.startsWith('no_') ? new Set([tw]) : new Set(), only: kind.startsWith('only_') ? tw : null, except: r.tags.except ?? '', tags: r.tags });
    turnRestr.set(key, list);
  }

  return { coords, osmNodeId, ways, segA: Int32Array.from(A), segB: Int32Array.from(B), segWay: Int32Array.from(W), segLen: Float64Array.from(L), segZones, out, zones, turnRestr, degree };
}

/** Nodo più vicino che abbia almeno un arco percorribile (secondo il filtro dato). */
export function nearestNode(g: Graph, p: LatLon, nodeOk: (node: number) => boolean): { node: number; dist: number } | null {
  let best = -1, bd = Infinity;
  for (let s = 0; s < g.segA.length; s++) {
    const a = g.coords[g.segA[s]], b = g.coords[g.segB[s]];
    if (Math.abs(a[0] - p[0]) > 0.01 || Math.abs(a[1] - p[1]) > 0.015) continue;
    const { dist, t } = pointToSegment(p, a, b);
    if (dist >= bd) continue;
    const cand = t < 0.5 ? g.segA[s] : g.segB[s];
    if (!nodeOk(cand)) continue;
    bd = dist; best = cand;
  }
  if (best < 0) return null;
  return { node: best, dist: haversine(g.coords[best], p) };
}

export const isNonMotor = (hw: string) => NON_MOTOR_HIGHWAYS.has(hw);
