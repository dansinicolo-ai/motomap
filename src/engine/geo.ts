import type { LatLon } from './types';

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: LatLon, b: LatLon): number {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Azimut in gradi (0 = nord, senso orario). */
export function bearing(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Differenza di direzione in (-180, 180]: positiva = svolta a destra. */
export function turnAngle(inBearing: number, outBearing: number): number {
  let d = outBearing - inBearing;
  while (d <= -180) d += 360;
  while (d > 180) d -= 360;
  return d;
}

// Proiezione locale equirettangolare: sufficiente su scala urbana.
function toXY(p: LatLon, lat0: number): [number, number] {
  return [rad(p[1]) * R * Math.cos(rad(lat0)), rad(p[0]) * R];
}

/** Distanza punto-segmento in metri e frazione t lungo il segmento. */
export function pointToSegment(p: LatLon, a: LatLon, b: LatLon): { dist: number; t: number } {
  const lat0 = p[0];
  const [px, py] = toXY(p, lat0), [ax, ay] = toXY(a, lat0), [bx, by] = toXY(b, lat0);
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return { dist: Math.hypot(px - cx, py - cy), t };
}

export type Ring = [number, number][]; // [lon, lat] come in GeoJSON
export type MultiPolygon = Ring[][];

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function inMultiPolygon(p: LatLon, mp: MultiPolygon): boolean {
  for (const poly of mp) {
    if (!inRing(p[1], p[0], poly[0])) continue;
    let hole = false;
    for (let h = 1; h < poly.length; h++) if (inRing(p[1], p[0], poly[h])) { hole = true; break; }
    if (!hole) return true;
  }
  return false;
}

/** Distanza (m) dal punto al bordo del multipoligono. */
export function distanceToBoundary(p: LatLon, mp: MultiPolygon, maxM = Infinity): number {
  // Con maxM finito, scarta in fretta i lati lontani (serve solo sapere se siamo entro maxM dal bordo).
  const dLat = maxM / 111000, dLon = maxM / 78000;
  let best = Infinity;
  for (const poly of mp) for (const ring of poly) for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
    if (Math.min(y1, y2) - dLat > p[0] || Math.max(y1, y2) + dLat < p[0] || Math.min(x1, x2) - dLon > p[1] || Math.max(x1, x2) + dLon < p[1]) continue;
    best = Math.min(best, pointToSegment(p, [y1, x1], [y2, x2]).dist);
  }
  return best;
}

export type BBox = [number, number, number, number]; // minLat, minLon, maxLat, maxLon
export function bboxOf(mp: MultiPolygon): BBox {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const poly of mp) for (const ring of poly) for (const [lon, lat] of ring) {
    a = Math.min(a, lat); b = Math.min(b, lon); c = Math.max(c, lat); d = Math.max(d, lon);
  }
  return [a, b, c, d];
}
export const inBBox = (p: LatLon, b: BBox) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
