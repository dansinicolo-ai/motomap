// Copertura mondiale: celle OSM a richiesta, zone da OpenStreetMap, contesto dell'area (fuso, festivi).
// Usa una cella reale di Firenze scaricata da Overpass con la query dell'app (test/fixtures/tiles, workflow fetch-test-tiles).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGraph, evaluateZone, localTime, MILANO_CONTEXT, prepareZones, route, setArea, type VehicleProfile } from '../src/engine';
import { evalOpeningHours } from '../src/engine/opening-hours';
import { corridorTiles, MAX_TILES, mergeTiles, overpassQuery, parseOverpass, tileOf } from '../src/engine/osm-tiles';

const scooter: VehicleProfile = { kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '4T', euro: 4, homologation: null, permits: [] };
const FIRENZE = { country: 'IT', tz: 'Europe/Rome', calendar: 'IT', leftHand: false };
afterEach(() => setArea(MILANO_CONTEXT));

describe('celle a richiesta', () => {
  it('il corridoio copre partenza e arrivo, e i percorsi troppo lunghi superano il limite', () => {
    const k = corridorTiles([43.7701, 11.2683], [43.7731, 11.2560]);
    expect(k.length).toBeGreaterThan(0);
    expect(k.length).toBeLessThanOrEqual(9);
    expect(corridorTiles([45.46, 9.19], [43.77, 11.25]).length).toBeGreaterThan(MAX_TILES); // Milano → Firenze
  });
  it('la query chiede strade, divieti di svolta e zone; le celle sono fisse e non rivelano il punto esatto', () => {
    const q = overpassQuery(tileOf([43.7712, 11.2542]));
    expect(q).toContain('rel["type"="restriction"]');
    expect(q).toContain('limited_traffic_zone');
    expect(q).toContain('43.75,11.25,43.8,11.3');
    expect(tileOf([43.7712, 11.2542])).toEqual(tileOf([43.7999, 11.2501]));
  });
  it('rifiuta risposte non valide e scarta dati malformati', () => {
    expect(() => parseOverpass('0_0', { foo: 1 })).toThrow();
    const t = parseOverpass('0_0', { elements: [{ type: 'node', id: 1, lat: 'x', lon: 2 }, { type: 'node', id: 2, lat: 91, lon: 0 }, { type: 'way', id: 3, nodes: [1, 'a'], tags: { highway: 'primary' } }] });
    expect(Object.keys(t.nodes)).toHaveLength(0);
    expect(t.ways).toHaveLength(0);
  });
});

describe('Firenze, cella reale da OpenStreetMap', () => {
  const tile = parseOverpass('875_225', JSON.parse(gunzipSync(readFileSync('test/fixtures/tiles/875_225.json.gz')).toString()));
  const { extract, zones } = mergeTiles([tile, tile]); // la stessa cella due volte: niente doppioni
  it('legge strade e ZTL; le way di confine senza regole non duplicano le zone', () => {
    expect(extract.ways.length).toBe(tile.ways.length);
    const names = zones.map(z => z.name);
    expect(names).toContain('ZTL Settore A');
    expect(zones.filter(z => z.type === 'OSM_LTZ').every(z => z.tags?.['vehicle:conditional'])).toBe(true);
  });
  setArea(FIRENZE);
  const g = buildGraph(extract, prepareZones(zones));
  setArea(MILANO_CONTEXT);
  const VIALE: [number, number] = [43.769649, 11.270276], LIBERTA: [number, number] = [43.7865, 11.2595], DUOMO: [number, number] = [43.7731, 11.2560];
  const go = (from: [number, number], to: [number, number], iso: string) => { setArea(FIRENZE); return route(g, { from, to, vehicle: scooter, departAt: new Date(iso), mode: 'fastest' }, { curated: [] }); };
  const A = zones.find(z => z.name === 'ZTL Settore A')!;
  const zoneAt = (iso: string) => { setArea(FIRENZE); return evaluateZone(A, [], scooter, new Date(iso)).status; };

  it('ZTL Settore A: orari letti dal tag vehicle:conditional, festivi del calendario italiano', () => {
    expect(zoneAt('2026-12-07T10:00:00+01:00')).toBe('deny'); // lunedì
    expect(zoneAt('2026-12-07T21:00:00+01:00')).toBe('allow');
    expect(zoneAt('2026-12-12T17:00:00+01:00')).toBe('allow'); // sabato dopo le 16
    expect(zoneAt('2026-12-13T21:00:00+01:00')).toBe('deny'); // domenica: tutto il giorno secondo OSM
    expect(zoneAt('2026-12-08T21:00:00+01:00')).toBe('deny'); // Immacolata (festivo)
  });
  it('percorso sui viali, nei due sensi', () => {
    const r = go(VIALE, LIBERTA, '2026-12-07T10:00:00+01:00');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.distance).toBeLessThan(6000);
    expect(go(LIBERTA, VIALE, '2026-12-07T10:00:00+01:00').ok).toBe(true);
  });
  it('Duomo in centro storico chiuso ai veicoli: ci si ferma al punto raggiungibile più vicino, il resto a piedi', () => {
    const r = go(VIALE, DUOMO, '2026-12-07T10:00:00+01:00');
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.snap.destinationMeters).toBeGreaterThan(40); expect(r.snap.destinationMeters).toBeLessThanOrEqual(1500); }
  });
  it('la zona a basse emissioni senza regole leggibili è incerta, mai indovinata', () => {
    const lez = zones.find(z => z.type === 'OSM_LEZ')!;
    const d = evaluateZone(lez, [], scooter, new Date('2026-12-07T10:00:00+01:00'));
    expect(d.status).toBe('uncertain');
    expect(d.reasons[0].confidence).toBe('uncertain');
  });
});

describe('contesto dell\'area', () => {
  it('gli orari si leggono nel fuso del posto', () => {
    setArea({ country: 'GB', tz: 'Europe/London', calendar: null, leftHand: true });
    expect(localTime(new Date('2026-12-07T10:00:00Z')).minutes).toBe(600);
    setArea(MILANO_CONTEXT);
    expect(localTime(new Date('2026-12-07T10:00:00Z')).minutes).toBe(660);
  });
  it('se le regole citano i festivi e non conosciamo il calendario del paese, l\'esito è incerto', () => {
    const d = new Date('2026-12-07T10:00:00Z');
    expect(evalOpeningHours('Mo-Fr 08:00-18:00; PH off', d, null)).toBe('unknown');
    expect(evalOpeningHours('Mo-Fr 08:00-18:00', d, null)).toBe(true);
  });
});
