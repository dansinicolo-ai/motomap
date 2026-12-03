import { describe, expect, it } from 'vitest';
import { evalOpeningHours } from '../src/engine/opening-hours';
import { readDeroghe, readHours } from '../src/engine/zones';
import { isHoliday } from '../src/engine/holidays';
import { legalClasses } from '../src/engine/vehicle';
import { osmAccess } from '../src/engine/osm-access';

const at = (iso: string) => new Date(iso);

describe('orari (sintassi opening_hours)', () => {
  it('Mo-Fr 07:30-19:30; PH off', () => {
    const e = 'Mo-Fr 07:30-19:30; PH off';
    expect(evalOpeningHours(e, at('2026-12-09T10:00:00+01:00'))).toBe(true);
    expect(evalOpeningHours(e, at('2026-12-09T19:30:00+01:00'))).toBe(false);
    expect(evalOpeningHours(e, at('2026-12-09T07:29:00+01:00'))).toBe(false);
    expect(evalOpeningHours(e, at('2026-12-12T10:00:00+01:00'))).toBe(false); // sabato
    expect(evalOpeningHours(e, at('2026-12-08T10:00:00+01:00'))).toBe(false); // Immacolata
    expect(evalOpeningHours(e, at('2026-07-15T10:00:00+02:00'))).toBe(true); // ora legale
  });
  it('fascia che scavalca la mezzanotte', () => {
    expect(evalOpeningHours('20:00-07:00', at('2026-12-09T23:00:00+01:00'))).toBe(true);
    expect(evalOpeningHours('20:00-07:00', at('2026-12-10T06:59:00+01:00'))).toBe(true);
    expect(evalOpeningHours('20:00-07:00', at('2026-12-10T07:00:00+01:00'))).toBe(false);
  });
  it('mesi', () => {
    const e = 'Oct-Apr 22:00-06:30; May-Sep 23:30-06:30';
    expect(evalOpeningHours(e, at('2026-12-09T22:30:00+01:00'))).toBe(true);
    expect(evalOpeningHours(e, at('2026-07-09T22:30:00+02:00'))).toBe(false);
  });
  it('sintassi sconosciuta → unknown, mai indovinata', () => {
    expect(evalOpeningHours('sunrise-sunset', at('2026-12-09T10:00:00+01:00'))).toBe('unknown');
  });
});

describe('festività', () => {
  it('Pasquetta 2027, Sant\'Ambrogio, 4 ottobre dal 2026', () => {
    expect(isHoliday('2027-03-29')).toBe(true);
    expect(isHoliday('2026-12-07')).toBe(true);
    expect(isHoliday('2026-10-04')).toBe(true);
    expect(isHoliday('2026-12-09')).toBe(false);
  });
});

describe('lettura prudente delle deroghe del dataset AMAT', () => {
  it.each([
    ['residenti, velocipedi, motocicli, taxi', 'exempt', 'not-exempt'],
    ['tram, bus, taxi, ciclomotor, motocicli, autorizzati', 'exempt', 'exempt'],
    ['taxi, cicli, moto, autorizzati', 'exempt', 'ambiguous'],
    ['velocipedi, altri veicoli autorizzati', 'not-exempt', 'not-exempt'],
    ['tram e autobus, … velocipedi, cilomotori e motocili, autorizzati', 'exempt', 'exempt'],
    ['bus, taxi, cicli, moto (solo taxi nella carreggiata est)', 'ambiguous', 'ambiguous'],
  ])('%s', (txt, moto, moped) => {
    const r = readDeroghe(txt);
    expect(r.motorcycle).toBe(moto);
    expect(r.moped).toBe(moped);
  });
  it('orari dal campo note', () => {
    expect(readHours('attivo tutti i giorni dalle dalle 20:00 alle 07:00')).toEqual({ schedule: '20:00-07:00', status: 'parsed' });
    expect(readHours('attiva dalle 7.30 alle 9.30 e dalle 17.30 alle 21.30').schedule).toBe('07:30-09:30,17:30-21:30');
    expect(readHours('attivo Lu-Gi 20:00/02:00 Ve-Lu 19:00/03:00').status).toBe('unparsed');
    expect(readHours('attiva nei giorni in cui si svolgono manifestazioni sportive').status).toBe('event');
    expect(readHours('c/s 8-11 / 3 TELECAMERE').status).toBe('none');
  });
});

describe('profilo veicolo', () => {
  it('scooter: ciclomotore fino a 50 cc; elettrico senza omologazione → classe incerta', () => {
    expect(legalClasses({ kind: 'scooter', displacementCc: 50, propulsion: 'benzina', stroke: '4T', euro: 5, homologation: null, permits: [] })).toEqual(['moped']);
    expect(legalClasses({ kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '4T', euro: 5, homologation: null, permits: [] })).toEqual(['motorcycle']);
    expect(legalClasses({ kind: 'scooter', displacementCc: null, propulsion: 'elettrico', stroke: null, euro: null, homologation: null, permits: [] })).toEqual(['moped', 'motorcycle']);
  });
});

describe('accessi OSM', () => {
  const d = at('2026-12-09T10:00:00+01:00');
  it('oneway:moped=no permette il controsenso ai ciclomotori ma non alle moto', () => {
    const t = { highway: 'residential', oneway: 'yes', 'oneway:moped': 'no' };
    expect(osmAccess(t, 'moped', 'bwd', d).status).toBe('allow');
    expect(osmAccess(t, 'motorcycle', 'bwd', d).status).toBe('deny');
  });
  it('autostrada vietata ai ciclomotori', () => {
    expect(osmAccess({ highway: 'motorway' }, 'moped', 'fwd', d).status).toBe('deny');
  });
  it('condizione non temporale → incerto', () => {
    expect(osmAccess({ highway: 'residential', 'motorcycle:conditional': 'no @ (emissions < euro_3)' }, 'motorcycle', 'fwd', d).status).toBe('uncertain');
  });
});
