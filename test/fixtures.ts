// Mini-città sintetica 4x4 (isolati da ~100 m) per test deterministici.
// La via diretta da A (riga 0, col 0) a B (riga 0, col 3) passa per il tratto H0b,
// il cui stato cambia da test a test; la deviazione passa per la riga 1 (+200 m).
import { buildGraph, prepareZones, type CuratedRule, type OsmExtract, type VehicleProfile, type Zone } from '../src/engine';

const LAT0 = 45.46, LON0 = 9.19, DLAT = 0.0009, DLON = 0.00128;
export const id = (r: number, c: number) => 100 + r * 10 + c;
export const ll = (r: number, c: number): [number, number] => [LAT0 + r * DLAT, LON0 + c * DLON];
export const A = ll(0, 0), B = ll(0, 3);

export function city(h0bTags: Record<string, string> = { highway: 'residential' }) {
  const nodes: OsmExtract['nodes'] = {};
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) nodes[id(r, c)] = ll(r, c);
  const ways: OsmExtract['ways'] = [];
  let w = 1;
  ways.push({ id: w++, tags: { highway: 'residential', name: 'Via Alfa' }, nodes: [id(0, 0), id(0, 1)] });
  ways.push({ id: w++, tags: { name: 'Via Beta', ...h0bTags }, nodes: [id(0, 1), id(0, 2)] });
  ways.push({ id: w++, tags: { highway: 'residential', name: 'Via Gamma' }, nodes: [id(0, 2), id(0, 3)] });
  for (let r = 1; r < 4; r++) ways.push({ id: w++, tags: { highway: 'residential', name: `Via Riga ${r}` }, nodes: [0, 1, 2, 3].map(c => id(r, c)) });
  for (let c = 0; c < 4; c++) ways.push({ id: w++, tags: { highway: 'residential', name: `Via Colonna ${c}` }, nodes: [0, 1, 2, 3].map(r => id(r, c)) });
  return { meta: { source: 'test', license: 'test', bbox: [], extractedAt: 'test' }, nodes, ways } as OsmExtract;
}

/** Quadrato di ±40 m attorno al centro del tratto H0b (Via Beta). */
export function zoneOnBeta(z: Partial<Zone> & Pick<Zone, 'type'>): Zone {
  const [la1, lo1] = ll(0, 1), [la2, lo2] = ll(0, 2);
  const cla = (la1 + la2) / 2, clo = (lo1 + lo2) / 2, d = 0.00036, e = 0.0005;
  return {
    id: 'z-test', name: 'Test', geometry: [[[[clo - e, cla - d], [clo + e, cla - d], [clo + e, cla + d], [clo - e, cla + d], [clo - e, cla - d]]]],
    ordinanza: '1/2026', deroghe: null, note: null, validFrom: null, validTo: null, sourceId: 'amat-ds51', ...z,
  };
}

export function graphWith(tags?: Record<string, string>, zones: Zone[] = []) {
  return buildGraph(city(tags), prepareZones(zones));
}

export const moto4T: VehicleProfile = { kind: 'moto', displacementCc: 300, propulsion: 'benzina', stroke: '4T', euro: 5, homologation: null, permits: [] };
export const moto2Te1: VehicleProfile = { kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '2T', euro: 1, homologation: null, permits: [] };
export const ciclomotore: VehicleProfile = { kind: 'ciclomotore', displacementCc: 50, propulsion: 'benzina', stroke: '4T', euro: 5, homologation: null, permits: [] };
export const auto: VehicleProfile = { kind: 'auto', displacementCc: 1400, propulsion: 'benzina', stroke: '4T', euro: 6, homologation: null, permits: [] };
export const elettrico: VehicleProfile = { kind: 'scooter', displacementCc: null, propulsion: 'elettrico', stroke: null, euro: null, homologation: 'L3e', permits: [] };

export const areaCRule: CuratedRule = {
  id: 'test-areac-2t', zoneTypes: ['AREA_C'], effect: 'deny',
  vehicles: { classes: ['moped', 'motorcycle'], propulsion: ['benzina', 'ibrido'], stroke: ['2T'], euroMax: 1 },
  schedule: 'Mo-Fr 07:30-19:30; PH off', validFrom: null, validTo: null, confidence: 'secondary', sourceIds: ['missionline-2026-08-25'],
  text: 'vietata a 2 tempi Euro 0-1',
};

/** Mercoledì 9 dicembre 2026, ora di Milano. */
export const wed = (hm: string) => new Date(`2026-12-09T${hm}:00+01:00`);
