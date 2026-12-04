// Zone (Area B, Area C, ZTL, aree pedonali, divieti di transito, corsie riservate) e loro regole.
// Due tipi di regole:
//  1. regole redatte a mano con fonte (data/rules/*.json), es. divieti ambientali Area B/C;
//  2. regole ricavate dal dataset ufficiale AMAT/Comune di Milano "Aree pedonali e ZTL",
//     interpretando in modo PRUDENTE il testo libero delle deroghe. Ogni interpretazione
//     è riportata testualmente all'utente e nel report di revisione.
import { bboxOf, type BBox, type MultiPolygon } from './geo';
import { isActive, needsUnknownHolidays, parseOpeningHours } from './opening-hours';
import type { Confidence, Decision, LegalClass, Propulsion, Reason, Status, Stroke, VehicleProfile } from './types';
import { legalClasses } from './vehicle';
import { osmAccess } from './osm-access';
import { localTime } from './time';

export type ZoneType = 'AREA_C' | 'AREA_B' | 'ZTL' | 'AP' | 'DT' | 'DA' | 'OSM_LTZ' | 'OSM_LEZ';
export const ZONE_LABEL: Record<ZoneType, string> = {
  AREA_C: 'Area C', AREA_B: 'Area B', ZTL: 'ZTL', AP: 'Area pedonale', DT: 'Divieto di transito', DA: 'Corsia riservata',
  OSM_LTZ: 'Zona a traffico limitato', OSM_LEZ: 'Zona a basse emissioni',
};

export interface Zone {
  id: string;
  type: ZoneType;
  name: string;
  geometry: MultiPolygon;
  ordinanza: string | null;
  deroghe: string | null;
  note: string | null;
  validFrom: string | null; // YYYY-MM-DD
  validTo: string | null;
  sourceId: string; // fonte della geometria e delle deroghe
  bbox?: BBox;
  /** Solo per le zone lette da OpenStreetMap (boundary=limited_traffic_zone / low_emission_zone): i tag originali. */
  tags?: Record<string, string>;
}

export interface VehicleMatch {
  classes?: LegalClass[];
  propulsion?: Propulsion[];
  stroke?: Stroke[];
  euroMin?: number;
  euroMax?: number;
}

/** Regola redatta a mano, con fonte. */
export interface CuratedRule {
  id: string;
  zoneTypes: ZoneType[];
  effect: 'deny';
  vehicles: VehicleMatch;
  schedule: string | null; // sintassi opening_hours; null = sempre
  validFrom: string | null;
  validTo: string | null;
  confidence: Confidence;
  sourceIds: string[];
  text: string;
  note?: string;
}

/* ------------------------------------------------------------------ */
/* Interpretazione delle deroghe AMAT                                  */
/* ------------------------------------------------------------------ */

export type Exemption = 'exempt' | 'not-exempt' | 'ambiguous';
export interface DerogheReading {
  moped: Exemption;
  motorcycle: Exemption;
  car: Exemption;
  permitBased: boolean;
  /** Frase che ha deciso, per mostrarla all'utente. */
  evidence: string;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

export function readDeroghe(deroghe: string | null): DerogheReading {
  const t = norm(deroghe ?? '');
  // refusi presenti nel dataset ufficiale: "cilomotori", "ciclomotri", "motocili", "motori e ciclomotri"
  const moped = /cic?l?omot|ciclomotr|cilomot/.test(t);
  const motoExplicit = /motocic|motocil|motoveicol/.test(t);
  const motoGeneric = /\bmoto\b|cicli-moto|motori e ciclomot/.test(t);
  const motoOnlyTaxiLane = /solo taxi/.test(t) && /\bmoto\b/.test(t); // es. "moto (solo taxi nella carreggiata est)"
  const car = /autoveicol|autovettur/.test(t) && !/contrassegno/.test(t);
  const permitBased = /resident|autorizzat|domiciliat|propriet|box|posto auto|contrassegno/.test(t);
  return {
    motorcycle: motoExplicit || motoGeneric ? (motoOnlyTaxiLane ? 'ambiguous' : 'exempt') : 'not-exempt',
    // "moto" generico non dice se i ciclomotori sono inclusi: lo dichiariamo ambiguo
    moped: moped ? 'exempt' : motoGeneric ? 'ambiguous' : 'not-exempt',
    car: car ? 'exempt' : 'not-exempt',
    permitBased,
    evidence: deroghe ? `deroghe: "${deroghe.trim()}"` : 'nessuna deroga indicata',
  };
}

/** Orari ricavati dal campo note. null = sempre attiva (nessun orario indicato); 'unparsed' = testo non interpretabile. */
export function readHours(note: string | null): { schedule: string | null; status: 'none' | 'parsed' | 'unparsed' | 'event' } {
  if (!note) return { schedule: null, status: 'none' };
  const t = norm(note);
  if (/manifestazion|eventi/.test(t)) return { schedule: null, status: 'event' };
  const ranges = [...t.matchAll(/dalle (?:ore )?(\d{1,2})(?:[:.](\d{2}))? alle (?:ore )?(\d{1,2})(?:[:.](\d{2}))?/g)];
  const dayWords = /\b(lun|mart|merc|giov|ven|sab|dom)\w*|\blu-|\bve-|feriali|festivi/.test(t.replace('tutti i giorni', ''));
  if (ranges.length && !dayWords) {
    const hm = (h: string, m?: string) => `${h.padStart(2, '0')}:${m ?? '00'}`;
    return { schedule: ranges.map(r => `${hm(r[1], r[2])}-${hm(r[3], r[4])}`).join(','), status: 'parsed' };
  }
  if (/attiv|vietat|dalle|alle/.test(t)) return { schedule: null, status: 'unparsed' };
  return { schedule: null, status: 'none' }; // note non orarie (es. "PILOMAT", "3 TELECAMERE")
}

/* ------------------------------------------------------------------ */
/* Valutazione                                                          */
/* ------------------------------------------------------------------ */

type Tri = true | false | 'unknown';

export function matchVehicle(m: VehicleMatch, v: VehicleProfile): { match: Tri; missing: string[] } {
  const missing: string[] = [];
  const res: Tri[] = [];
  if (m.classes) {
    const cs = legalClasses(v);
    const n = cs.filter(c => m.classes!.includes(c)).length;
    res.push(n === cs.length ? true : n === 0 ? false : 'unknown');
    if (n > 0 && n < cs.length) missing.push('categoria (ciclomotore o motociclo)');
  }
  if (m.propulsion) {
    if (m.propulsion.includes(v.propulsion)) res.push(true);
    else if (v.propulsion === 'ibrido' && m.propulsion.includes('benzina')) { res.push('unknown'); missing.push('tipo di motore ibrido'); }
    else res.push(false);
  }
  if (m.stroke) {
    if (v.propulsion === 'elettrico' || v.propulsion === 'diesel') res.push(false);
    else if (v.stroke == null) { res.push('unknown'); missing.push('motore 2 o 4 tempi'); }
    else res.push(m.stroke.includes(v.stroke));
  }
  if (m.euroMin != null || m.euroMax != null) {
    if (v.euro == null) { res.push('unknown'); missing.push('classe Euro'); }
    else res.push(v.euro >= (m.euroMin ?? 0) && v.euro <= (m.euroMax ?? 99));
  }
  if (res.includes(false)) return { match: false, missing: [] };
  if (res.includes('unknown')) return { match: 'unknown', missing };
  return { match: true, missing: [] };
}

const BOUNDARY_MIN = 10;

function ymdOf(d: Date): string {
  return localTime(d).ymd; // nel fuso dell'area
}
function inValidity(from: string | null, to: string | null, d: Date): boolean {
  const ymd = ymdOf(d);
  return (!from || ymd >= from) && (!to || ymd < to);
}

/** Stato della fascia oraria con margine di ±10 minuti: vicino a un cambio diventa incerto. */
function scheduleState(schedule: string | null, d: Date): { active: Tri; nearSwitch: boolean } {
  if (!schedule) return { active: true, nearSwitch: false };
  const rules = parseOpeningHours(schedule);
  if (!rules || needsUnknownHolidays(rules)) return { active: 'unknown', nearSwitch: false };
  const now = isActive(rules, d);
  const before = isActive(rules, new Date(d.getTime() - BOUNDARY_MIN * 60e3));
  const after = isActive(rules, new Date(d.getTime() + BOUNDARY_MIN * 60e3));
  return { active: now, nearSwitch: before !== now || after !== now };
}

const CLASS_LABEL: Record<LegalClass, string> = { moped: 'ciclomotori', motorcycle: 'motocicli', car: 'auto' };

/** Regole della zona per veicolo e istante. Il risultato elenca sempre perché. */
export function evaluateZone(z: Zone, curated: CuratedRule[], v: VehicleProfile, d: Date): Decision {
  const reasons: Reason[] = [];
  if (!inValidity(z.validFrom, z.validTo, d)) return { status: 'allow', reasons };
  const label = `${ZONE_LABEL[z.type]} ${z.type.startsWith('AREA') ? '' : z.name}`.trim();

  if (z.type === 'OSM_LTZ' || z.type === 'OSM_LEZ') return evaluateOsmZone(z, v, d, label);

  if (z.type === 'AREA_B' || z.type === 'AREA_C') {
    for (const r of curated) {
      if (!r.zoneTypes.includes(z.type) || !inValidity(r.validFrom, r.validTo, d)) continue;
      const { match, missing } = matchVehicle(r.vehicles, v);
      if (match === false) continue;
      const sch = scheduleState(r.schedule, d);
      if (sch.active === false && !sch.nearSwitch) continue;
      let status: Status = 'deny';
      const assumptions: string[] = [];
      if (match === 'unknown') { status = 'uncertain'; assumptions.push(`Dipende da: ${missing.join(', ')} (non indicato nel profilo)`); }
      if (sch.active === 'unknown') { status = 'uncertain'; assumptions.push('Orario non interpretabile'); }
      if (sch.nearSwitch) { status = 'uncertain'; assumptions.push(`A meno di ${BOUNDARY_MIN} minuti dall'inizio o dalla fine della fascia oraria`); }
      if (r.confidence === 'uncertain') status = 'uncertain';
      reasons.push({ status, ruleId: r.id, zoneId: z.id, text: `${label}: ${r.text}`, confidence: r.confidence, sourceIds: r.sourceIds, assumptions });
    }
    return combine(reasons);
  }

  // Zone dal dataset AMAT
  const read = readDeroghe(z.deroghe);
  const hours = readHours(z.note);
  const classes = legalClasses(v);
  const perClass = classes.map(c => read[c]);
  const assumptions: string[] = [];
  const ord = z.ordinanza ? ` (ordinanza ${z.ordinanza})` : '';

  if (perClass.every(e => e === 'exempt')) {
    reasons.push({ status: 'allow', ruleId: z.id, zoneId: z.id, text: `${label}: consentita ai ${classes.map(c => CLASS_LABEL[c]).join('/')} per deroga${ord}`, confidence: 'official-dataset', sourceIds: [z.sourceId], assumptions: [read.evidence] });
    return { status: 'allow', reasons };
  }
  if (read.permitBased && v.permits.includes(z.id)) {
    reasons.push({ status: 'allow', ruleId: z.id, zoneId: z.id, text: `${label}: accesso con la tua autorizzazione${ord}`, confidence: 'official-dataset', sourceIds: [z.sourceId], assumptions: [read.evidence, 'Autorizzazione dichiarata da te nel profilo'] });
    return { status: 'allow', reasons };
  }

  let active: Tri = true;
  if (hours.status === 'parsed') {
    const s = scheduleState(hours.schedule, d);
    if (s.active === false && !s.nearSwitch) return { status: 'allow', reasons };
    active = s.nearSwitch ? 'unknown' : s.active;
    if (s.nearSwitch) assumptions.push(`A meno di ${BOUNDARY_MIN} minuti dall'inizio o dalla fine della fascia oraria`);
  } else if (hours.status === 'unparsed') {
    assumptions.push(`Orari indicati in un testo non interpretabile ("${z.note}"): considerata attiva per prudenza`);
  } else if (hours.status === 'event') {
    active = 'unknown';
    assumptions.push(`Attiva solo in occasione di eventi ("${z.note}"): non sappiamo se oggi lo è`);
  } else {
    assumptions.push('Il dataset non indica orari: considerata sempre attiva');
  }

  const ambiguous = perClass.includes('ambiguous') || (perClass.includes('exempt') && perClass.includes('not-exempt'));
  const status: Status = ambiguous || active === 'unknown' ? 'uncertain' : 'deny';
  if (ambiguous) assumptions.push('Il testo delle deroghe non permette di stabilire se il tuo veicolo è incluso');
  const verb = status === 'deny' ? 'vietata' : 'possibile divieto';
  reasons.push({ status, ruleId: z.id, zoneId: z.id, text: `${label}: ${verb} ai ${classes.map(c => CLASS_LABEL[c]).join('/')}${ord}`, confidence: ambiguous ? 'uncertain' : 'official-dataset', sourceIds: [z.sourceId], assumptions: [read.evidence, ...assumptions] });
  return { status, reasons };
}

/**
 * Zone mappate in OpenStreetMap, usate fuori dalle città con dati ufficiali.
 * Fonte secondaria: i tag di accesso (motor_vehicle, motorcycle, moped, anche :conditional) si leggono come per le strade.
 * Se mancano tag di accesso o gli orari sono solo nel testo, NON indoviniamo: la zona è incerta (ZTL) o
 * incerta per mancanza di regole sulle emissioni (LEZ).
 */
function evaluateOsmZone(z: Zone, v: VehicleProfile, d: Date, label: string): Decision {
  const tags = z.tags ?? {};
  const classes = legalClasses(v);
  const accessKeys = ['access', 'vehicle', 'motor_vehicle', 'motorcycle', 'moped'];
  const hasAccess = Object.keys(tags).some(k => accessKeys.includes(k.split(':')[0]));
  const textual = [tags.description, tags.note, tags.opening_hours].filter(Boolean).join(' ');
  const src = ['osm'];
  if (z.type === 'OSM_LEZ' && !Object.keys(tags).some(k => /^(motorcycle|moped)(:conditional)?$/.test(k))) {
    return combine([{ status: 'uncertain', ruleId: z.id, zoneId: z.id, text: `${label}: regole sulle emissioni non presenti nei nostri dati`, confidence: 'uncertain', sourceIds: src,
      assumptions: ['Le zone a basse emissioni cambiano regole per classe Euro e tipo di motore: verifica sul sito del comune', ...(textual ? [`Testo in OpenStreetMap: "${textual.slice(0, 300)}"`] : [])] }]);
  }
  if (!hasAccess) {
    return combine([{ status: 'uncertain', ruleId: z.id, zoneId: z.id, text: `${label}: accesso per il tuo veicolo non indicato`, confidence: 'uncertain', sourceIds: src,
      assumptions: ['OpenStreetMap segna la zona ma non dice chi può entrare', ...(textual ? [`Testo in OpenStreetMap: "${textual.slice(0, 300)}"`] : [])] }]);
  }
  // Valuta con la stessa logica delle strade, una classe alla volta; se le classi divergono il risultato è incerto.
  const per = classes.map(c => osmAccess({ ...tags, highway: 'zone' }, c, 'fwd', d));
  let status: Status = per.every(p => p.status === per[0].status) ? per[0].status : 'uncertain';
  const assumptions: string[] = [];
  const hasCond = Object.keys(tags).some(k => k.endsWith(':conditional'));
  if (status === 'deny' && !hasCond && /\d{1,2}[.:]\d{2}|\bore\b|\bhours?\b|\bdalle\b/i.test(textual)) {
    assumptions.push(`Gli orari compaiono solo nel testo ("${textual.slice(0, 200)}"): considerata sempre attiva per prudenza`);
  }
  if (status === 'allow' && !per.some(p => p.reasons.length)) return { status: 'allow', reasons: [] };
  const verb = status === 'deny' ? 'vietata' : status === 'uncertain' ? 'possibile divieto' : 'consentita';
  return combine([{ status, ruleId: z.id, zoneId: z.id, text: `${label}: ${verb} ai ${classes.map(c => CLASS_LABEL[c]).join('/')}`, confidence: status === 'uncertain' ? 'uncertain' : 'secondary', sourceIds: src,
    assumptions: [...per.flatMap(p => p.reasons.map(r => r.text)), ...assumptions] }]);
}

export function combine(reasons: Reason[]): Decision {
  let status: Status = 'allow';
  for (const r of reasons) {
    if (r.status === 'deny') status = 'deny';
    else if (r.status === 'uncertain' && status === 'allow') status = 'uncertain';
  }
  return { status, reasons };
}

export function prepareZones(zones: Zone[]): Zone[] {
  for (const z of zones) z.bbox = bboxOf(z.geometry);
  return zones;
}
