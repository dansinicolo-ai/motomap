// Sessione di navigazione: avanzamento sul percorso, istruzioni, avvisi e rilevamento fuori percorso.
// Gira interamente sul dispositivo: la posizione non viene mai inviata altrove.
import { haversine, pointToSegment } from './geo';
import type { Maneuver, Route, ZoneCrossing } from './router';
import type { LatLon } from './types';

export interface Fix { pos: LatLon; time: number; accuracy?: number; speedMs?: number | null }

export interface NavState {
  progress: number; // m percorsi lungo il percorso
  remaining: number; // m
  remainingTime: number; // s
  eta: Date;
  speedKmh: number | null;
  offRouteMeters: number;
  needsReroute: boolean;
  next: Maneuver | null;
  nextIn: number; // m alla prossima manovra
  zoneAhead: (ZoneCrossing & { inMeters: number }) | null;
  arrived: boolean;
  /** Frasi da pronunciare ora (già filtrate: ognuna una sola volta). */
  speak: string[];
}

const OFF_ROUTE_M = 35;
const OFF_ROUTE_FIXES = 2;
const ZONE_ALERT_M = 300;

const TURN_IT: Record<Maneuver['type'], string> = {
  depart: 'Parti', straight: 'Prosegui dritto', 'slight-right': 'Tieni la destra', right: 'Gira a destra', 'sharp-right': 'Svolta stretta a destra',
  'slight-left': 'Tieni la sinistra', left: 'Gira a sinistra', 'sharp-left': 'Svolta stretta a sinistra', arrive: 'Sei arrivato',
};

export function maneuverText(m: Maneuver): string {
  if (m.type === 'arrive') return 'Arrivo a destinazione';
  return m.street ? `${TURN_IT[m.type]} in ${m.street}` : TURN_IT[m.type];
}

function roundDist(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(1).replace('.', ',')} chilometri`;
  if (m >= 100) return `${Math.round(m / 50) * 50} metri`;
  return `${Math.max(10, Math.round(m / 10) * 10)} metri`;
}

export class NavigationSession {
  private offCount = 0;
  private spoken = new Set<string>();
  private lastProgress = 0;
  constructor(public route: Route) {}

  /** Proietta la posizione sul percorso, preferendo il tratto vicino all'ultimo avanzamento. */
  private project(p: LatLon): { progress: number; dist: number } {
    const { coords, cum } = this.route;
    let best = { progress: 0, dist: Infinity };
    for (let i = 1; i < coords.length; i++) {
      if (cum[i] < this.lastProgress - 60) continue; // non si torna indietro sul percorso
      const { dist, t } = pointToSegment(p, coords[i - 1], coords[i]);
      const pr = cum[i - 1] + t * (cum[i] - cum[i - 1]);
      const score = dist + Math.max(0, pr - this.lastProgress - 400) * 0.05; // evita salti in avanti improbabili
      if (score < best.dist) best = { progress: pr, dist };
    }
    return best;
  }

  update(fix: Fix): NavState {
    const r = this.route;
    const { progress, dist } = this.project(fix.pos);
    const reliable = (fix.accuracy ?? 10) <= 50;
    if (dist > OFF_ROUTE_M && reliable) this.offCount++; else this.offCount = 0;
    const needsReroute = this.offCount >= OFF_ROUTE_FIXES;
    if (dist <= OFF_ROUTE_M) this.lastProgress = Math.max(this.lastProgress, progress);
    const prog = this.lastProgress;
    const remaining = Math.max(0, r.distance - prog);
    const remainingTime = r.distance ? r.duration * (remaining / r.distance) : 0;
    const next = r.maneuvers.find(m => m.at > prog + 5 && m.type !== 'depart') ?? null;
    const nextIn = next ? next.at - prog : 0;
    const zone = r.zoneCrossings.find(z => z.at > prog && z.at - prog <= ZONE_ALERT_M) ?? null;
    const arrived = remaining < 20 && haversine(fix.pos, r.coords[r.coords.length - 1]) < 40;

    const speak: string[] = [];
    const say = (key: string, text: string) => { if (!this.spoken.has(key)) { this.spoken.add(key); speak.push(text); } };
    if (needsReroute) say(`reroute-${fix.time}`, 'Ricalcolo il percorso');
    else if (arrived) say('arrive', 'Sei arrivato a destinazione');
    else {
      if (zone) {
        const what = zone.status === 'allow' ? 'consentito al tuo veicolo' : zone.status === 'uncertain' ? 'con regole incerte, guarda lo schermo da fermo' : 'vietato';
        say(`zone-${zone.zoneId}-${zone.at}`, `Tra ${roundDist(zone.at - prog)}: ${zone.zoneLabel}, accesso ${what}`);
      }
      if (next) {
        if (nextIn <= 220 && nextIn > 80) say(`far-${next.at}`, `Tra ${roundDist(nextIn)}, ${maneuverText(next).toLowerCase()}`);
        if (nextIn <= 60) say(`near-${next.at}`, maneuverText(next));
      }
    }
    const speedKmh = fix.speedMs != null && fix.speedMs >= 0 ? fix.speedMs * 3.6 : null;
    return {
      progress: prog, remaining, remainingTime, eta: new Date(fix.time + remainingTime * 1000), speedKmh,
      offRouteMeters: dist, needsReroute, next, nextIn, zoneAhead: zone ? { ...zone, inMeters: zone.at - prog } : null, arrived, speak,
    };
  }

  /** Dopo un ricalcolo: nuovo percorso, stato azzerato (le frasi già dette restano dette). */
  replace(route: Route) { this.route = route; this.offCount = 0; this.lastProgress = 0; }
}

/** Punto a distanza m lungo il percorso (usato dalla simulazione di guida). */
export function pointAt(route: Route, m: number): LatLon {
  const { coords, cum } = route;
  if (m <= 0) return coords[0];
  for (let i = 1; i < coords.length; i++) {
    if (cum[i] >= m) {
      const t = (m - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      return [coords[i - 1][0] + t * (coords[i][0] - coords[i - 1][0]), coords[i - 1][1] + t * (coords[i][1] - coords[i - 1][1])];
    }
  }
  return coords[coords.length - 1];
}
