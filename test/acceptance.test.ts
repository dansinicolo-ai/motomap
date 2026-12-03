// Criteri di accettazione dell'MVP (sezione 12 della specifica), uno per blocco.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { evaluateZone, NavigationSession, pointAt, route, type Route, type CuratedRule } from '../src/engine';
import { A, B, areaCRule, auto, ciclomotore, elettrico, graphWith, ll, moto2Te1, moto4T, wed, zoneOnBeta } from './fixtures';

const opts = { curated: [areaCRule] };
const ok = (r: ReturnType<typeof route>): Route => { if (!r.ok) throw new Error(r.message); return r; };
const usesBeta = (r: Route) => r.maneuvers.some(m => m.street === 'Via Beta') || r.distance < 350;

describe('1. Il percorso dipende dal tipo di veicolo', () => {
  // Corsia riservata ai bus aperta a moto e ciclomotori, chiusa alle auto
  const g = graphWith({ highway: 'residential', access: 'no', psv: 'yes', motorcycle: 'yes', moped: 'yes' });
  it('la moto usa la corsia riservata aperta alle due ruote, l\'auto no', () => {
    const m = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    const c = ok(route(g, { from: A, to: B, vehicle: auto, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(m.distance).toBeLessThan(310);
    expect(c.distance).toBeGreaterThan(450);
    expect(m.notices.some(n => n.text.includes('Consentito ai motocicli'))).toBe(true);
  });
  it('una strada vietata ai ciclomotori ma non alle moto separa i due profili', () => {
    const g2 = graphWith({ highway: 'residential', moped: 'no' });
    expect(ok(route(g2, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
    expect(ok(route(g2, { from: A, to: B, vehicle: ciclomotore, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeGreaterThan(450);
  });
});

describe('2. Le strade vietate al veicolo vengono escluse', () => {
  it('area pedonale esclusa', () => {
    const g = graphWith({ highway: 'pedestrian' });
    const r = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(usesBeta(r)).toBe(false);
  });
  it('senso unico: si percorre solo nella direzione consentita', () => {
    const g = graphWith({ highway: 'residential', oneway: '-1' });
    expect(ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeGreaterThan(450);
    expect(ok(route(g, { from: B, to: A, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
  });
  it('ZTL dal dataset ufficiale: "motocicli" in deroga apre alle moto ma non ai ciclomotori né alle auto', () => {
    const z = zoneOnBeta({ type: 'ZTL', deroghe: 'residenti, velocipedi, motocicli, taxi' });
    const g = graphWith(undefined, [z]);
    expect(ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
    expect(ok(route(g, { from: A, to: B, vehicle: ciclomotore, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeGreaterThan(450);
    expect(ok(route(g, { from: A, to: B, vehicle: auto, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeGreaterThan(450);
    // con autorizzazione dichiarata (residente) il ciclomotore può entrare
    const conPermesso = { ...ciclomotore, permits: ['z-test'] };
    expect(ok(route(g, { from: A, to: B, vehicle: conPermesso, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
  });
});

describe('3. Le restrizioni orarie vengono considerate', () => {
  const g = graphWith(undefined, [zoneOnBeta({ type: 'AREA_C' })]);
  const go = (hm: string, day = wed) => route(g, { from: A, to: B, vehicle: moto2Te1, departAt: day(hm), mode: 'fastest' }, opts);
  it('Area C (mer 10:00): 2 tempi Euro 1 deve girare intorno', () => expect(ok(go('10:00')).distance).toBeGreaterThan(450));
  it('Area C (mer 20:30): fascia non attiva, passa', () => expect(ok(go('20:30')).distance).toBeLessThan(310));
  it('Area C (sabato 10:00): non attiva nel weekend', () => expect(ok(go('10:00', hm => new Date(`2026-12-12T${hm}:00+01:00`))).distance).toBeLessThan(310));
  it('Area C (8 dicembre, festivo): non attiva', () => expect(ok(go('10:00', hm => new Date(`2026-12-08T${hm}:00+01:00`))).distance).toBeLessThan(310));
  it('una 4 tempi Euro 5 passa anche alle 10:00', () => {
    expect(ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
  });
  it('la regola si valuta all\'ora di ARRIVO sul tratto: partendo alle 19:25 si arriva dopo le 19:30 ma entro il margine → incerto, evitato', () => {
    const r = ok(go('19:25'));
    expect(r.distance).toBeGreaterThan(450);
  });
  it('OSM motor_vehicle:conditional con fascia oraria', () => {
    const g2 = graphWith({ highway: 'residential', 'motor_vehicle:conditional': 'no @ (Mo-Fr 07:30-19:30)' });
    expect(ok(route(g2, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeGreaterThan(450);
    expect(ok(route(g2, { from: A, to: B, vehicle: moto4T, departAt: wed('21:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
  });
});

describe('4. Le regole sono basate su fonti verificabili', () => {
  const sources = JSON.parse(readFileSync('data/sources.json', 'utf8')) as { id: string; url: string; date: string; primary: boolean }[];
  const rules = (JSON.parse(readFileSync('data/rules/milano-areas.json', 'utf8')) as { rules: CuratedRule[] }).rules;
  const ids = new Set(sources.map(s => s.id));
  it('ogni fonte ha URL e data', () => sources.forEach(s => { expect(s.url).toMatch(/^https:\/\//); expect(s.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); }));
  it('ogni regola cita almeno una fonte esistente e un livello di affidabilità', () => {
    for (const r of rules) {
      expect(r.sourceIds.length).toBeGreaterThan(0);
      r.sourceIds.forEach(s => expect(ids.has(s)).toBe(true));
      expect(['verified', 'official-dataset', 'secondary', 'uncertain']).toContain(r.confidence);
    }
  });
  it('"verificato" solo se almeno una fonte è primaria', () => {
    for (const r of rules.filter(r => r.confidence === 'verified')) {
      expect(r.sourceIds.some(s => sources.find(x => x.id === s)?.primary)).toBe(true);
    }
  });
  it('ogni ragione prodotta dal motore cita fonti note', () => {
    const z = zoneOnBeta({ type: 'AREA_C' });
    const g = graphWith({ highway: 'residential', motorcycle: 'yes' }, [z]);
    const r = ok(route(g, { from: A, to: B, vehicle: moto2Te1, departAt: wed('20:30'), mode: 'fastest' }, opts));
    for (const n of r.notices) n.sourceIds.forEach(s => expect(ids.has(s) || s === 'osm').toBe(true));
  });
});

describe('5. Il più veloce è scelto solo tra i percorsi legali', () => {
  it('con il tratto diretto vietato, il percorso scelto è il più breve tra quelli legali e non usa il tratto vietato', () => {
    const g = graphWith({ highway: 'residential', motor_vehicle: 'no' });
    const r = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(usesBeta(r)).toBe(false);
    expect(r.distance).toBeGreaterThan(480); expect(r.distance).toBeLessThan(520); // deviazione minima: +200 m
  });
});

describe('6. Le informazioni non verificate vengono segnalate', () => {
  const z = zoneOnBeta({ type: 'AREA_C' });
  const g = graphWith(undefined, [z]);
  const nonSo = { ...moto2Te1, euro: null };
  it('classe Euro "non so": il tratto diventa incerto, viene evitato e segnalato se attraversato', () => {
    const r = ok(route(g, { from: A, to: B, vehicle: nonSo, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(r.distance).toBeGreaterThan(450); // c'è un'alternativa sicura: la usa
  });
  it('deroga ambigua ("moto" generico) per un ciclomotore: incerto, con la frase originale come prova', () => {
    const zz = zoneOnBeta({ type: 'ZTL', deroghe: 'taxi, cicli, moto, autorizzati' });
    const d = evaluateZone(zz, [], ciclomotore, wed('10:00'));
    expect(d.status).toBe('uncertain');
    expect(d.reasons[0].assumptions!.join(' ')).toContain('taxi, cicli, moto, autorizzati');
    expect(evaluateZone(zz, [], moto4T, wed('10:00')).status).toBe('allow');
  });
  it('un tratto incerto inevitabile viene percorso solo se non c\'è alternativa, ed è segnalato', () => {
    const zz = zoneOnBeta({ type: 'ZTL', deroghe: 'taxi, cicli, moto, autorizzati' });
    // tutte le altre strade a senso unico "sbagliato": l'unico modo per arrivare è Via Beta
    const g2 = graphWith(undefined, [zz]);
    for (const w of g2.ways) if (w.name !== 'Via Beta') w.tags.motor_vehicle = 'no';
    const r = ok(route(g2, { from: ll(0, 1), to: ll(0, 2), vehicle: ciclomotore, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(r.uncertainMeters).toBeGreaterThan(90);
    expect(r.notices.some(n => n.status === 'uncertain')).toBe(true);
    // e in modalità Alternativo non viene percorso
    expect(route(g2, { from: ll(0, 1), to: ll(0, 2), vehicle: ciclomotore, departAt: wed('10:00'), mode: 'alternative' }, opts).ok).toBe(false);
  });
  it('modalità Alternativo: esclude i tratti incerti e quelli consentiti solo per deroga', () => {
    const zz = zoneOnBeta({ type: 'ZTL', deroghe: 'residenti, motocicli' });
    const g2 = graphWith(undefined, [zz]);
    expect(ok(route(g2, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
    expect(ok(route(g2, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'alternative' }, opts)).distance).toBeGreaterThan(450);
  });
  it('scooter elettrico: nessun divieto ambientale', () => {
    expect(ok(route(g, { from: A, to: B, vehicle: elettrico, departAt: wed('10:00'), mode: 'fastest' }, opts)).distance).toBeLessThan(310);
  });
});

describe('7. Il ricalcolo funziona quando si cambia strada', () => {
  it('due posizioni consecutive a più di 35 m dal percorso chiedono il ricalcolo, che riparte dalla posizione attuale', () => {
    const g = graphWith();
    const r = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    const nav = new NavigationSession(r);
    expect(nav.update({ pos: pointAt(r, 50), time: 0 }).needsReroute).toBe(false);
    // il pilota svolta in Via Colonna 1 verso nord invece di proseguire
    const off1 = ll(0.5, 1), off2 = ll(0.7, 1);
    expect(nav.update({ pos: off1, time: 5000 }).needsReroute).toBe(false);
    const s = nav.update({ pos: off2, time: 7000 });
    expect(s.needsReroute).toBe(true);
    expect(s.speak).toContain('Ricalcolo il percorso');
    const r2 = ok(route(g, { from: off2, to: B, vehicle: moto4T, departAt: wed('10:01'), mode: 'fastest' }, opts));
    nav.replace(r2);
    expect(nav.update({ pos: off2, time: 8000 }).needsReroute).toBe(false);
  });
});

describe('8. I dati personali sono protetti', () => {
  it('il motore non fa chiamate di rete (la posizione resta sul dispositivo)', () => {
    for (const f of readdirSync('src/engine')) {
      const src = readFileSync(`src/engine/${f}`, 'utf8');
      expect(src).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|navigator\.geolocation/);
    }
  });
  it('la targa non influisce sul percorso', () => {
    const g = graphWith();
    const a = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    const b = ok(route(g, { from: A, to: B, vehicle: { ...moto4T, plate: 'AB12345' }, departAt: wed('10:00'), mode: 'fastest' }, opts));
    expect(b.edges).toEqual(a.edges);
    expect(JSON.stringify(b)).not.toContain('AB12345');
  });
});

describe('9. La navigazione funziona senza interazioni continue', () => {
  it('una guida simulata dalla partenza all\'arrivo produce istruzioni vocali e arriva da sola', () => {
    const g = graphWith({ highway: 'residential', motor_vehicle: 'no' });
    const r = ok(route(g, { from: A, to: B, vehicle: moto4T, departAt: wed('10:00'), mode: 'fastest' }, opts));
    const nav = new NavigationSession(r);
    const spoken: string[] = [];
    let arrived = false;
    for (let m = 0, t = 0; m <= r.distance + 10; m += 10, t += 1500) {
      const s = nav.update({ pos: pointAt(r, m), time: t, speedMs: 6.7 });
      spoken.push(...s.speak);
      expect(s.needsReroute).toBe(false);
      if (s.arrived) { arrived = true; break; }
    }
    expect(arrived).toBe(true);
    expect(spoken.some(x => /gira a (destra|sinistra)/i.test(x))).toBe(true);
    expect(spoken[spoken.length - 1]).toBe('Sei arrivato a destinazione');
    // ogni frase una sola volta
    expect(new Set(spoken).size).toBe(spoken.length);
  });
});
