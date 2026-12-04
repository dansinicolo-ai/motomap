// Router Motomap: A* su archi diretti, dipendente dal tempo.
// Regola d'oro: un tratto vietato al veicolo all'ora in cui ci si arriva NON entra nella ricerca.
// I tratti incerti costano molto (si evitano quando esiste un'alternativa) e vengono sempre segnalati;
// la modalità "alternativo" li esclude del tutto, insieme ai tratti consentiti solo per deroga.
import { area } from './area';
import { edgeBearing, edgeFrom, edgeTo, nearestNode, type Graph } from './graph';
import { haversine, turnAngle } from './geo';
import { osmAccess } from './osm-access';
import type { Decision, LatLon, Reason, Status, VehicleProfile } from './types';
import { legalClasses, maxSpeedKmh } from './vehicle';
import { combine, evaluateZone, readHours, ZONE_LABEL, type CuratedRule } from './zones';

export type Mode = 'fastest' | 'simplest' | 'alternative';
export const MODE_LABEL: Record<Mode, string> = { fastest: 'Più veloce', simplest: 'Più semplice', alternative: 'Alternativo' };

/** Velocità medie urbane stimate (km/h). NON è traffico in tempo reale. */
const SPEED: Record<string, number> = {
  motorway: 80, motorway_link: 45, trunk: 50, trunk_link: 35, primary: 30, primary_link: 25, secondary: 27, secondary_link: 22,
  tertiary: 24, tertiary_link: 20, unclassified: 20, residential: 18, living_street: 10, service: 12, pedestrian: 10, track: 10, busway: 25, road: 15,
};

export interface Maneuver {
  type: 'depart' | 'straight' | 'slight-right' | 'right' | 'sharp-right' | 'slight-left' | 'left' | 'sharp-left' | 'arrive';
  street: string;
  /** distanza dalla partenza in metri */
  at: number;
  location: LatLon;
}

export interface ZoneCrossing { zoneId: string; zoneLabel: string; at: number; location: LatLon; status: Status; reasons: Reason[] }

export interface Route {
  ok: true;
  mode: Mode;
  coords: LatLon[];
  /** distanza cumulata per vertice di coords */
  cum: number[];
  distance: number; // m
  duration: number; // s (senza penalità)
  departAt: string;
  arriveAt: string;
  maneuvers: Maneuver[];
  /** Ragioni rilevanti incontrate: divieti evitati non compaiono qui, compaiono deroghe e incertezze attraversate. */
  notices: Reason[];
  uncertainMeters: number;
  zoneCrossings: ZoneCrossing[];
  snap: { originMeters: number; destinationMeters: number };
  edges: number[];
  /** stato di ogni arco del percorso (per colorare i tratti incerti) */
  edgeStatus: Status[];
}

export interface NoRoute {
  ok: false;
  mode: Mode;
  message: string;
  /** Regole che bloccano (dal percorso ottenuto ignorando le zone) */
  blocking: Reason[];
  /** Primo orario (entro 7 giorni) in cui il percorso diventa possibile, se trovato. */
  allowedFrom?: string;
}

export interface RouteRequest {
  from: LatLon;
  to: LatLon;
  vehicle: VehicleProfile;
  departAt: Date;
  mode: Mode;
}

export interface RouterOptions { curated: CuratedRule[] }

/** Stato di un arco diretto per il veicolo all'istante d, con cache a intervalli di 5 minuti. */
export class EdgeEvaluator {
  private cache = new Map<string, Decision>();
  private zoneCache = new Map<string, Decision>();
  /** ignoreZone: zone da ignorare (per spiegare perché non esiste un percorso). */
  constructor(private g: Graph, private v: VehicleProfile, private curated: CuratedRule[], private ignoreZone: (zi: number) => boolean = () => false) {}

  decide(e: number, d: Date): Decision {
    const bucket = Math.floor(d.getTime() / 300e3);
    const s = e >> 1, w = this.g.segWay[s];
    const key = `${w}|${e & 1}|${this.g.segZones[s].join(',')}|${bucket}`; // la cache è per istanza
    const hit = this.cache.get(key);
    if (hit) return hit;
    const tags = this.g.ways[w].tags;
    const dir = (e & 1) === 0 ? 'fwd' : 'bwd';
    // Classe incerta (es. scooter elettrico senza omologazione): valuta tutte; se divergono, incerto.
    const per = legalClasses(this.v).map(c => osmAccess(tags, c, dir, d));
    let osm: Decision;
    if (per.length === 1 || per.every(p => p.status === per[0].status)) osm = per[0];
    else osm = { status: 'uncertain', reasons: [{ status: 'uncertain', ruleId: 'class-unknown', text: 'Le regole cambiano tra ciclomotori e motocicli: indica la categoria del veicolo', confidence: 'uncertain', sourceIds: ['osm'] }, ...per.flatMap(p => p.reasons)] };
    const reasons = [...osm.reasons];
    for (const zi of this.g.segZones[s]) if (!this.ignoreZone(zi)) reasons.push(...this.zone(zi, d, bucket).reasons);
    const out = combine(reasons);
    if (osm.status === 'deny') out.status = 'deny';
    // Conflitto tra fonti: OSM vieta in modo generico, il dataset ufficiale concede una deroga a questa classe.
    const osmDeny = osm.reasons.filter(r => r.status === 'deny');
    const officialExempt = reasons.find(r => r.status === 'allow' && r.confidence === 'official-dataset');
    if (out.status === 'deny' && officialExempt && osmDeny.length && osmDeny.every(r => r.ruleId === 'osm-access-generic')
      && !reasons.some(r => r.status === 'deny' && !r.ruleId.startsWith('osm-'))) {
      out.status = 'uncertain';
      out.reasons = [...out.reasons, { status: 'uncertain', ruleId: 'conflict-osm-official', text: `Fonti in disaccordo: ${officialExempt.text.toLowerCase()}, ma OpenStreetMap indica un divieto generico (${osmDeny.map(r => r.text.split(': ').pop()).join(', ')})`, confidence: 'uncertain', sourceIds: [...officialExempt.sourceIds, 'osm'] }];
    }
    else if (osm.status === 'uncertain' && out.status === 'allow') out.status = 'uncertain';
    this.cache.set(key, out);
    return out;
  }

  zone(zi: number, d: Date, bucket = Math.floor(d.getTime() / 300e3)): Decision {
    const key = `${zi}|${bucket}`;
    let r = this.zoneCache.get(key);
    if (!r) { r = evaluateZone(this.g.zones[zi], this.curated, this.v, d); this.zoneCache.set(key, r); }
    return r;
  }
}

function speedMs(tags: Record<string, string>, v: VehicleProfile): number {
  let kmh = SPEED[tags.highway] ?? 15;
  const raw = tags.maxspeed ?? '';
  // In OSM un numero senza unità è in km/h; "30 mph" va convertito (Regno Unito, Stati Uniti, …)
  const ms = Number.parseFloat(raw) * (/mph/.test(raw) ? 1.609 : 1);
  if (Number.isFinite(ms)) kmh = Math.min(kmh, ms * 0.85);
  kmh = Math.min(kmh, maxSpeedKmh(v));
  return kmh / 3.6;
}

function turnTime(angle0: number): number {
  // con la circolazione a sinistra è la svolta a destra ad attraversare il flusso opposto
  const angle = area().leftHand ? -angle0 : angle0;
  const a = Math.abs(angle);
  if (a < 30) return 0;
  if (angle > 0) return a > 135 ? 12 : 5; // destra
  return a > 135 ? 15 : 9; // sinistra (attraversa il flusso opposto)
}

function turnAllowed(g: Graph, inE: number, outE: number, cls: string[]): boolean {
  const via = edgeTo(g, inE);
  const list = g.turnRestr.get(`${g.segWay[inE >> 1]}|${via}`);
  if (!list) return true;
  const toWay = g.segWay[outE >> 1];
  for (const r of list) {
    if (cls.every(c => r.except.includes(c === 'car' ? 'motorcar' : c))) continue;
    if (r.no.has(toWay)) return false;
    if (r.only != null && r.only !== toWay) return false;
  }
  return true;
}

class Heap {
  private k: number[] = []; private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v; k.push(key); v.push(val);
    let i = k.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop(): number {
    const k = this.k, v = this.v, top = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m;
      }
    }
    return top;
  }
}

interface SearchResult { edges: number[]; duration: number }

function search(g: Graph, ev: EdgeEvaluator, req: RouteRequest, start: number, goal: number, mode: Mode): SearchResult | null {
  const v = req.vehicle, t0 = req.departAt.getTime();
  const cls = legalClasses(v);
  const goalC = g.coords[goal];
  const vmax = Math.max(...Object.values(SPEED).map(x => Math.min(x, maxSpeedKmh(v)))) / 3.6;
  const E = g.segA.length * 2;
  const cost = new Float64Array(E).fill(Infinity);
  const time = new Float64Array(E);
  const prev = new Int32Array(E).fill(-1);
  const closed = new Uint8Array(E);
  const heap = new Heap();

  const usable = (e: number, at: number): number | null => {
    const d = ev.decide(e, new Date(t0 + at * 1000));
    if (d.status === 'deny') return null;
    if (d.status === 'uncertain') return mode === 'alternative' ? null : 1;
    if (mode === 'alternative' && d.reasons.some(r => r.status === 'allow')) return null; // niente deroghe
    return 0;
  };
  const edgeCost = (e: number, at: number): [number, number] | null => {
    const u = usable(e, at);
    if (u === null) return null;
    const s = e >> 1;
    const tt = g.segLen[s] / speedMs(g.ways[g.segWay[s]].tags, v);
    return [tt + (u ? tt * 5 + 90 : 0), tt];
  };

  for (const e of g.out[start]) {
    const c = edgeCost(e, 0);
    if (!c) continue;
    cost[e] = c[0]; time[e] = c[1];
    heap.push(c[0] + haversine(g.coords[edgeTo(g, e)], goalC) / vmax, e);
  }
  while (heap.size) {
    const e = heap.pop();
    if (closed[e]) continue;
    closed[e] = 1;
    const n = edgeTo(g, e);
    if (n === goal) {
      const edges: number[] = [];
      for (let x = e; x >= 0; x = prev[x]) edges.push(x);
      return { edges: edges.reverse(), duration: time[e] };
    }
    const inB = edgeBearing(g, e);
    for (const f of g.out[n]) {
      if ((f >> 1) === (e >> 1)) continue; // niente inversione a U sullo stesso tratto
      if (closed[f]) continue;
      if (!turnAllowed(g, e, f, cls)) continue;
      const c = edgeCost(f, time[e]);
      if (!c) continue;
      const ang = turnAngle(inB, edgeBearing(g, f));
      let turn = g.degree[n] > 2 ? turnTime(ang) : 0;
      let extra = 0;
      if (mode === 'simplest' && g.degree[n] > 2 && Math.abs(ang) > 45) extra += 25 + (g.degree[n] >= 4 ? 15 : 0);
      if (g.degree[n] <= 2) turn = 0;
      const nc = cost[e] + c[0] + turn + extra;
      if (nc < cost[f]) {
        cost[f] = nc; time[f] = time[e] + c[1] + turn; prev[f] = e;
        heap.push(nc + haversine(g.coords[edgeTo(g, f)], goalC) / vmax, f);
      }
    }
  }
  return null;
}

function maneuverType(a: number): Maneuver['type'] {
  const x = Math.abs(a);
  const side = a > 0 ? 'right' : 'left';
  if (x < 25) return 'straight';
  if (x < 60) return `slight-${side}` as Maneuver['type'];
  if (x < 140) return side as Maneuver['type'];
  return `sharp-${side}` as Maneuver['type'];
}

function buildRoute(g: Graph, ev: EdgeEvaluator, req: RouteRequest, res: SearchResult, snap: Route['snap']): Route {
  const coords: LatLon[] = [g.coords[edgeFrom(g, res.edges[0])]];
  const cum = [0];
  const notices = new Map<string, Reason>();
  const maneuvers: Maneuver[] = [];
  const crossings: ZoneCrossing[] = [];
  let dist = 0, t = 0, uncertainMeters = 0;
  let prevZones = new Set<number>();
  const edgeStatus: Status[] = [];
  const firstName = g.ways[g.segWay[res.edges[0] >> 1]].name;
  maneuvers.push({ type: 'depart', street: firstName, at: 0, location: coords[0] });
  const t0 = req.departAt.getTime();
  res.edges.forEach((e, i) => {
    const s = e >> 1;
    const way = g.ways[g.segWay[s]];
    const at = new Date(t0 + t * 1000);
    const d = ev.decide(e, at);
    edgeStatus.push(d.status);
    if (d.status === 'uncertain') uncertainMeters += g.segLen[s];
    for (const r of d.reasons) if (r.status !== 'deny') notices.set(`${r.ruleId}|${r.text}`, r);
    const zs = new Set(g.segZones[s]);
    for (const zi of zs) if (!prevZones.has(zi)) {
      const z = g.zones[zi], zd = ev.zone(zi, at);
      crossings.push({ zoneId: z.id, zoneLabel: `${ZONE_LABEL[z.type]}${z.type.startsWith('AREA') ? '' : ' ' + z.name}`, at: dist, location: g.coords[edgeFrom(g, e)], status: zd.status, reasons: zd.reasons });
    }
    prevZones = zs;
    if (i > 0) {
      const pe = res.edges[i - 1];
      const ang = turnAngle(edgeBearing(g, pe), edgeBearing(g, e));
      const prevName = g.ways[g.segWay[pe >> 1]].name;
      const n = edgeFrom(g, e);
      if ((g.degree[n] > 2 && Math.abs(ang) >= 25) || (way.name && prevName && way.name !== prevName && g.degree[n] > 2)) {
        maneuvers.push({ type: maneuverType(ang), street: way.name, at: dist, location: g.coords[n] });
      }
    }
    dist += g.segLen[s];
    t += g.segLen[s] / speedMs(way.tags, req.vehicle);
    coords.push(g.coords[edgeTo(g, e)]);
    cum.push(dist);
  });
  maneuvers.push({ type: 'arrive', street: '', at: dist, location: coords[coords.length - 1] });
  // fonde manovre ravvicinate sulla stessa strada
  const merged = maneuvers.filter((m, i) => i === 0 || m.type === 'arrive' || m.at - maneuvers[i - 1].at > 8 || m.type !== 'straight');
  return {
    ok: true, mode: req.mode, coords, cum, distance: dist, duration: res.duration,
    departAt: req.departAt.toISOString(), arriveAt: new Date(t0 + res.duration * 1000).toISOString(),
    maneuvers: merged, notices: [...notices.values()], uncertainMeters, zoneCrossings: crossings, snap, edges: res.edges, edgeStatus,
  };
}

/** Nodo più vicino a `to` tra quelli raggiungibili da `start` con archi consentiti (visita in ampiezza, max 200.000 nodi). */
function nearestReachable(g: Graph, ev: EdgeEvaluator, start: number, to: LatLon, d: Date, mode: Mode): { node: number; dist: number } | null {
  const seen = new Uint8Array(g.coords.length);
  const q = [start]; seen[start] = 1;
  let best = -1, bd = Infinity;
  for (let i = 0; i < q.length && i < 200_000; i++) {
    const n = q[i];
    const dd = haversine(g.coords[n], to);
    if (dd < bd) { bd = dd; best = n; }
    for (const e of g.out[n]) {
      const st = ev.decide(e, d).status;
      if (st === 'deny' || (mode === 'alternative' && st === 'uncertain')) continue;
      const m = edgeTo(g, e);
      if (!seen[m]) { seen[m] = 1; q.push(m); }
    }
  }
  return best < 0 ? null : { node: best, dist: bd };
}

export function route(g: Graph, req: RouteRequest, opts: RouterOptions): Route | NoRoute {
  const ev = new EdgeEvaluator(g, req.vehicle, opts.curated);
  const d0 = req.departAt;
  const okOut = (n: number) => g.out[n].some(e => ev.decide(e, d0).status !== 'deny');
  const okIn = (n: number) => g.out[n].some(e => ev.decide(e ^ 1, d0).status !== 'deny');
  // Aggancio: confrontiamo il punto percorribile più vicino con e senza le regole delle zone.
  // Se le zone costringono ad agganciarsi lontano, partenza o arrivo sono in una zona vietata.
  // Zone con regole a tempo (Area B/C, ZTL con orari): ignorandole capiamo se il blocco è solo orario.
  const timed = (zi: number) => { const z = g.zones[zi]; return z.type === 'AREA_B' || z.type === 'AREA_C' || (z.sourceId === 'osm' ? Object.keys(z.tags ?? {}).some(k => k.endsWith(':conditional')) : readHours(z.note).status === 'parsed'); };
  const relaxed = new EdgeEvaluator(g, req.vehicle, opts.curated, timed);
  const rOut = (n: number) => g.out[n].some(e => relaxed.decide(e, d0).status !== 'deny');
  const rIn = (n: number) => g.out[n].some(e => relaxed.decide(e ^ 1, d0).status !== 'deny');
  const s0 = nearestNode(g, req.from, rOut), t0 = nearestNode(g, req.to, rIn);
  if (!s0 || !t0) return { ok: false, mode: req.mode, message: 'Partenza o arrivo fuori dall\'area caricata.', blocking: [] };
  const s = nearestNode(g, req.from, okOut);
  const t = nearestNode(g, req.to, okIn);
  const SNAP_TOLERANCE = 60;
  const blockedEnds = !s || !t || s.dist - s0.dist > SNAP_TOLERANCE || t.dist - t0.dist > SNAP_TOLERANCE;
  const res = !blockedEnds ? search(g, ev, req, s!.node, t!.node, req.mode) : null;
  if (res) return buildRoute(g, ev, req, res, { originMeters: s!.dist, destinationMeters: t!.dist });

  // Nessun percorso legale: cerchiamo il perché, rifacendo la ricerca senza le regole delle zone.
  const r2 = search(g, relaxed, req, s0.node, t0.node, 'fastest');
  const blocking = new Map<string, Reason>();
  if (r2) for (const e of r2.edges) for (const zi of g.segZones[e >> 1]) {
    if (!timed(zi)) continue;
    for (const r of ev.zone(zi, d0).reasons) if (r.status === 'deny' || (req.mode === 'alternative' && r.status !== 'allow')) blocking.set(r.ruleId, r);
  }
  let allowedFrom: string | undefined;
  if (blocking.size && r2) {
    // Primo istante (passi di 15 minuti, max 7 giorni) in cui nessuna zona sul percorso "rilassato" vieta più.
    const zonesOnPath = [...new Set(r2.edges.flatMap(e => g.segZones[e >> 1]))].filter(timed);
    const q0 = Math.floor(d0.getTime() / 900e3) * 900e3; // allineato ai quarti d'ora
    for (let k = 1; k <= 7 * 96; k++) {
      const d = new Date(q0 + k * 15 * 60e3);
      const evk = new EdgeEvaluator(g, req.vehicle, opts.curated);
      if (zonesOnPath.every(zi => evk.zone(zi, d).status !== 'deny' && !evk.zone(zi, d).reasons.some(r => r.status === 'uncertain' && r.assumptions?.some(a => a.includes('minuti'))))) { allowedFrom = d.toISOString(); break; }
    }
  }
  // Arrivo dentro un'area chiusa ai veicoli segnata strada per strada (centri storici, vie con "solo autorizzati"),
  // senza una zona a orario che lo spieghi: ci fermiamo al punto raggiungibile più vicino (entro 1,5 km), il resto a piedi.
  if (!blocking.size && s) {
    const near = nearestReachable(g, ev, s.node, req.to, d0, req.mode);
    if (near && near.dist <= 1500) {
      const r3 = near.node === s.node ? null : search(g, ev, req, s.node, near.node, req.mode);
      if (r3) return buildRoute(g, ev, req, r3, { originMeters: s.dist, destinationMeters: near.dist });
    }
  }
  const msg = blocking.size
    ? 'Nessun percorso consentito al tuo veicolo in questo orario: partenza o arrivo sono in una zona vietata.'
    : req.mode === 'alternative'
      ? 'Nessun percorso che eviti tutte le zone incerte o soggette a deroga.'
      : 'Nessun percorso consentito trovato con i dati disponibili.';
  return { ok: false, mode: req.mode, message: msg, blocking: [...blocking.values()], allowedFrom };
}
