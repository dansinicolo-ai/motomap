// Web Worker: costruisce il grafo e calcola i percorsi fuori dal thread dell'interfaccia.
// Riceve la posizione dal thread principale; nessun dato esce dal dispositivo.
import { buildGraph, EdgeEvaluator, prepareZones, route, ZONE_LABEL, type CuratedRule, type Graph, type OsmExtract, type RouteRequest, type VehicleProfile, type Zone } from '../engine';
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

let g: Graph | null = null;
let curated: CuratedRule[] = [];

type Msg =
  | { id: number; type: 'init'; base: string }
  | { id: number; type: 'route'; req: Omit<RouteRequest, 'departAt'> & { departAt: string } }
  | { id: number; type: 'zones'; vehicle: VehicleProfile; at: string }
  | { id: number; type: 'detour'; edges: number[]; progress: number };

async function init(base: string) {
  const [osm, zones, rules, sources] = await Promise.all(
    ['milano.osm.json', 'zones-milano.json', 'rules-milano.json', 'sources.json'].map(f => fetch(`${base}data/${f}`).then(r => r.json())),
  );
  curated = (rules as { rules: CuratedRule[] }).rules;
  g = buildGraph(osm as OsmExtract, prepareZones((zones as { zones: Zone[] }).zones));
  // Strade per la mappa (GeoJSON) e indice dei nomi per la ricerca locale
  const roads: GeoJSON.Feature[] = [];
  const names = new Map<string, [number, number]>();
  // una linea per via (segmenti consecutivi della stessa via uniti): molti meno oggetti per la mappa
  let cur: number[][] | null = null, curWay = -1, curEnd = -1;
  for (let s = 0; s < g.segA.length; s++) {
    const wi = g.segWay[s], w = g.ways[wi];
    const a = g.coords[g.segA[s]], b = g.coords[g.segB[s]];
    if (cur && wi === curWay && g.segA[s] === curEnd) cur.push([b[1], b[0]]);
    else {
      cur = [[a[1], a[0]], [b[1], b[0]]]; curWay = wi;
      roads.push({ type: 'Feature', properties: { hw: w.tags.highway, name: w.name }, geometry: { type: 'LineString', coordinates: cur } });
    }
    curEnd = g.segB[s];
    if (w.name && !names.has(w.name)) names.set(w.name, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  const zoneList = g.zones.map(z => ({
    id: z.id, type: z.type, label: `${ZONE_LABEL[z.type]}${z.type.startsWith('AREA') ? '' : ' ' + z.name}`, ordinanza: z.ordinanza, deroghe: z.deroghe, note: z.note,
    permitBased: readDeroghe(z.deroghe).permitBased, geometry: z.geometry,
  }));
  return {
    meta: (osm as OsmExtract).meta, sources, rules: curated,
    roads: { type: 'FeatureCollection', features: roads } as GeoJSON.FeatureCollection,
    streets: [...names.entries()].map(([name, c]) => ({ name, c })).sort((x, y) => x.name.localeCompare(y.name, 'it')),
    zones: zoneList,
  };
}

self.onmessage = async (ev: MessageEvent<Msg>) => {
  const m = ev.data;
  try {
    if (m.type === 'init') { postMessage({ id: m.id, ok: true, data: await init(m.base) }); return; }
    if (!g) throw new Error('Dati non ancora caricati');
    if (m.type === 'route') {
      const r = route(g, { ...m.req, departAt: new Date(m.req.departAt) }, { curated });
      postMessage({ id: m.id, ok: true, data: r });
    } else if (m.type === 'detour') {
      postMessage({ id: m.id, ok: true, data: detour(g, m.edges, m.progress) });
    } else if (m.type === 'zones') {
      const ev2 = new EdgeEvaluator(g, m.vehicle, curated);
      const d = new Date(m.at);
      postMessage({ id: m.id, ok: true, data: g.zones.map((z, i) => ({ id: z.id, ...ev2.zone(i, d) })) });
    }
  } catch (e) {
    postMessage({ id: m.id, ok: false, error: String((e as Error).message ?? e) });
  }
};
