// Accesso a una strada secondo i tag OpenStreetMap, per classe di veicolo e direzione.
// I tag OSM sono dati della community: le ragioni prodotte qui hanno affidabilità "secondary".
import { evalCondition, splitConditional } from './opening-hours';
import type { Decision, LegalClass, Reason, Status } from './types';
import { area } from './area';

export type Tags = Record<string, string>;
export type Dir = 'fwd' | 'bwd';

const CLASS_KEY: Record<LegalClass, string> = { moped: 'moped', motorcycle: 'motorcycle', car: 'motorcar' };
const CLASS_LABEL: Record<LegalClass, string> = { moped: 'ciclomotori', motorcycle: 'motocicli', car: 'auto' };

/** Tipi di strada mai percorribili da veicoli a motore, salvo tag espliciti. */
export const NON_MOTOR_HIGHWAYS = new Set([
  'footway', 'cycleway', 'path', 'steps', 'pedestrian', 'platform', 'corridor', 'elevator',
  'construction', 'busway', 'bridleway', 'proposed', 'raceway', 'bus_guideway', 'escape', 'via_ferrata',
]);
const HW_LABEL: Record<string, string> = {
  pedestrian: 'area pedonale', footway: 'marciapiede o percorso pedonale', cycleway: 'pista ciclabile',
  busway: 'corsia riservata ai bus', steps: 'scalinata', path: 'sentiero', construction: 'strada in costruzione',
};

function valueStatus(v: string): Status | null {
  if (['yes', 'designated', 'permissive', 'official'].includes(v)) return 'allow';
  if (v === 'destination') return 'uncertain';
  if (['no', 'private', 'agricultural', 'forestry', 'delivery', 'permit', 'customers', 'discouraged', 'use_sidepath'].includes(v))
    return v === 'discouraged' ? 'allow' : 'deny';
  return null;
}

const SRC = ['osm'];

export function osmAccess(tags: Tags, cls: LegalClass, dir: Dir, when: Date): Decision {
  const reasons: Reason[] = [];
  const hw = tags.highway ?? '';
  const keys = ['access', 'vehicle', 'motor_vehicle', CLASS_KEY[cls]];
  const dirSuffix = dir === 'fwd' ? ':forward' : ':backward';

  let status: Status = 'allow';
  let because = '';
  if (NON_MOTOR_HIGHWAYS.has(hw)) { status = 'deny'; because = `${HW_LABEL[hw] ?? hw} (highway=${hw})`; }
  if (cls === 'moped' && (hw === 'motorway' || hw === 'motorway_link' || tags.motorroad === 'yes')) {
    status = 'deny';
    because = area().country === 'IT' ? 'autostrada o strada extraurbana principale: vietata ai ciclomotori (art. 175 CdS)'
      : 'autostrada o superstrada: esclusa per i ciclomotori per prudenza (vietata nella quasi totalità dei paesi; regole locali non verificate)';
  }

  let decidedBy = '';
  for (const k of keys) {
    for (const key of [k, k + dirSuffix]) {
      const v = tags[key];
      const s = v ? valueStatus(v) : null;
      if (s) { status = s; decidedBy = `${key}=${v}`; }
    }
  }
  if (decidedBy) because = decidedBy;

  // Condizioni temporali (access:conditional, moped:conditional, …)
  let uncertainCond: string | null = null;
  for (const k of keys) {
    for (const key of [k + ':conditional', k + dirSuffix + ':conditional']) {
      const v = tags[key];
      if (!v) continue;
      for (const { value, cond } of splitConditional(v)) {
        const s = valueStatus(value);
        if (!s) continue;
        const active = evalCondition(cond, when);
        if (active === true) { status = s; because = `${key}: ${value} @ (${cond})`; uncertainCond = null; }
        else if (active === 'unknown' && s !== status) uncertainCond = `${key}=${v}`;
      }
    }
  }

  if (status === 'deny') {
    // "generic" = divieto da access/vehicle/motor_vehicle, non specifico per la classe né dal tipo di strada:
    // se una fonte ufficiale concede una deroga alla classe, il conflitto va dichiarato (vedi router).
    const generic = /^(access|vehicle|motor_vehicle)(:forward|:backward)?[=:]/.test(because);
    reasons.push({ status, ruleId: generic ? 'osm-access-generic' : 'osm-access', text: `Vietato ai ${CLASS_LABEL[cls]}: ${because}`, confidence: 'secondary', sourceIds: SRC });
  } else if (status === 'uncertain') {
    reasons.push({ status, ruleId: 'osm-access', text: `Accesso consentito solo a destinazione (${because})`, confidence: 'secondary', sourceIds: SRC });
  } else if (NON_MOTOR_HIGHWAYS.has(hw) || (decidedBy && decidedBy.startsWith(CLASS_KEY[cls]))) {
    // Caso interessante: strada vietata in generale ma aperta a questa classe
    reasons.push({ status, ruleId: 'osm-access', text: `Consentito ai ${CLASS_LABEL[cls]} (${because})`, confidence: 'secondary', sourceIds: SRC });
  }
  if (uncertainCond && status !== 'uncertain') {
    status = 'uncertain';
    reasons.push({ status, ruleId: 'osm-conditional', text: `Condizione non interpretabile automaticamente: ${uncertainCond}`, confidence: 'uncertain', sourceIds: SRC });
  }

  // Senso unico
  const ow = onewayFor(tags, cls, when);
  if (ow.value === 'unknown') {
    if (status === 'allow') status = 'uncertain';
    reasons.push({ status: 'uncertain', ruleId: 'osm-oneway', text: `Senso di marcia non determinabile (${ow.tag})`, confidence: 'uncertain', sourceIds: SRC });
  } else if ((ow.value === 'fwd' && dir === 'bwd') || (ow.value === 'bwd' && dir === 'fwd')) {
    status = 'deny';
    reasons.push({ status: 'deny', ruleId: 'osm-oneway', text: `Senso unico (${ow.tag})`, confidence: 'secondary', sourceIds: SRC });
  }
  return { status, reasons };
}

function onewayFor(tags: Tags, cls: LegalClass, when: Date): { value: 'both' | 'fwd' | 'bwd' | 'unknown'; tag: string } {
  const map = (v: string | undefined): 'both' | 'fwd' | 'bwd' | 'unknown' | null => {
    if (v == null) return null;
    if (['yes', '1', 'true'].includes(v)) return 'fwd';
    if (v === '-1' || v === 'reverse') return 'bwd';
    if (['no', 'false', '0'].includes(v)) return 'both';
    if (['reversible', 'alternating'].includes(v)) return 'unknown';
    return null;
  };
  let value: 'both' | 'fwd' | 'bwd' | 'unknown' = 'both', tag = '';
  if (['roundabout', 'circular'].includes(tags.junction ?? '')) { value = 'fwd'; tag = `junction=${tags.junction}`; }
  for (const key of ['oneway', 'oneway:motor_vehicle', `oneway:${CLASS_KEY[cls]}`]) {
    const m = map(tags[key]);
    if (m) { value = m; tag = `${key}=${tags[key]}`; }
  }
  const cond = tags['oneway:conditional'];
  if (cond) {
    for (const { value: v, cond: c } of splitConditional(cond)) {
      const m = map(v);
      if (!m) continue;
      const a = evalCondition(c, when);
      if (a === true) { value = m; tag = `oneway:conditional=${cond}`; }
      else if (a === 'unknown' && m !== value) { value = 'unknown'; tag = `oneway:conditional=${cond}`; }
    }
  }
  return { value, tag };
}
