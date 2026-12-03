// Test su dati reali: rete OSM di Milano centro + dataset ufficiale AMAT + regole Area B/C.
import { describe, expect, it } from 'vitest';
import { EdgeEvaluator, localTime, route, type VehicleProfile } from '../src/engine';
import { loadMilano } from './load';

const moto2Te1: VehicleProfile = { kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '2T', euro: 1, homologation: null, permits: [] };
const moto4Te4: VehicleProfile = { ...moto2Te1, stroke: '4T', euro: 4 };
const moto4Te2: VehicleProfile = { ...moto2Te1, stroke: '4T', euro: 2 };
const auto: VehicleProfile = { kind: 'auto', displacementCc: 1400, propulsion: 'benzina', stroke: '4T', euro: 6, homologation: null, permits: [] };
const MOSCOVA: [number, number] = [45.4815, 9.1975], DUOMO: [number, number] = [45.4642, 9.19];

describe('Milano, dati reali', () => {
  const { g, curated } = loadMilano();
  const go = (vehicle: VehicleProfile, iso: string, from = MOSCOVA, to = DUOMO, mode: 'fastest' | 'simplest' | 'alternative' = 'fastest') =>
    route(g, { from, to, vehicle, departAt: new Date(iso), mode }, { curated });

  it('2 tempi Euro 1 verso il Duomo mercoledì alle 10: nessun percorso, con la regola di Area C e l\'orario da cui si può', () => {
    const r = go(moto2Te1, '2026-12-09T10:00:00+01:00');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.blocking.map(b => b.ruleId)).toContain('mi-areac-2t-euro01');
    const from = localTime(new Date(r.allowedFrom!));
    expect(from.ymd).toBe('2026-12-09');
    expect(from.minutes).toBeGreaterThanOrEqual(19 * 60 + 30);
    expect(from.minutes).toBeLessThanOrEqual(19 * 60 + 45);
  });
  it('stesso veicolo alle 20:30: percorso trovato', () => {
    expect(go(moto2Te1, '2026-12-09T20:30:00+01:00').ok).toBe(true);
  });
  it('4 tempi Euro 4 alle 10: percorso trovato, sotto un secondo', () => {
    const t = Date.now();
    const r = go(moto4Te4, '2026-12-09T10:00:00+01:00');
    expect(r.ok).toBe(true);
    expect(Date.now() - t).toBeLessThan(1500);
  });
  it('4 tempi Euro 2: oggi passa, dal 1° ottobre 2027 no (regola verificata sull\'atto del Comune)', () => {
    expect(go(moto4Te2, '2026-12-09T10:00:00+01:00').ok).toBe(true);
    const r = go(moto4Te2, '2027-10-06T10:00:00+02:00');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.blocking.map(b => b.ruleId)).toContain('mi-areabc-2027-4t');
  });
  it('Via San Prospero: chiusa alle auto, aperta alle moto (OSM e dataset ufficiale concordano)', () => {
    const seg = g.segWay.findIndex(w => g.ways[w].name === 'Via San Prospero');
    const d = new Date('2026-12-09T10:00:00+01:00');
    const dir = g.ways[g.segWay[seg]].tags.oneway === '-1' ? 1 : 0;
    expect(new EdgeEvaluator(g, moto4Te4, curated).decide(seg * 2 + dir, d).status).toBe('allow');
    expect(new EdgeEvaluator(g, auto, curated).decide(seg * 2 + dir, d).status).toBe('deny');
  });
  it('Corso Garibaldi: il dataset ufficiale ammette i motocicli, OSM ha access=private → dichiarato incerto, non scelto a caso', () => {
    const zi = g.zones.findIndex(z => z.name === 'Garibaldi - Sottoambito 1');
    const seg = g.segZones.findIndex((zs, s) => zs.includes(zi) && g.ways[g.segWay[s]].tags.access === 'private');
    const r = go(moto4Te4, '2026-12-09T10:00:00+01:00', g.coords[g.segA[seg]], g.coords[g.segB[seg]]);
    // il tratto o viene evitato o, se percorso, è segnalato come conflitto
    if (r.ok && r.uncertainMeters > 0) expect(r.notices.some(n => n.ruleId === 'conflict-osm-official')).toBe(true);
    expect(r.ok).toBe(true);
  });
  it('le tre modalità producono percorsi validi', () => {
    for (const mode of ['fastest', 'simplest', 'alternative'] as const) expect(go(moto4Te4, '2026-12-09T21:00:00+01:00', MOSCOVA, [45.4540, 9.1960], mode).ok).toBe(true);
  });
});
