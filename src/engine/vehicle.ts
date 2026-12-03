import type { LegalClass, VehicleProfile } from './types';

/**
 * Classe giuridica del veicolo. Restituisce più classi quando il profilo non basta a deciderla
 * (es. scooter elettrico senza categoria di omologazione): il motore valuta allora tutte le classi
 * possibili e, se danno esiti diversi, marca il tratto come incerto. Non indoviniamo mai.
 */
export function legalClasses(v: VehicleProfile): LegalClass[] {
  if (v.kind === 'auto' || v.homologation === 'M1') return ['car'];
  if (v.homologation === 'L1e') return ['moped'];
  if (v.homologation === 'L3e' || v.homologation === 'L5e') return ['motorcycle'];
  if (v.kind === 'ciclomotore') return ['moped'];
  if (v.kind === 'moto') return ['motorcycle'];
  // scooter: dipende dalla cilindrata (ciclomotore fino a 50 cc)
  if (v.propulsion !== 'elettrico' && v.displacementCc != null) return v.displacementCc <= 50 ? ['moped'] : ['motorcycle'];
  return ['moped', 'motorcycle'];
}

/** Velocità massima di progetto usata per limitare le stime di percorrenza (km/h). */
export function maxSpeedKmh(v: VehicleProfile): number {
  const c = legalClasses(v);
  if (c.length === 1 && c[0] === 'moped') return 45; // art. 52 CdS: ciclomotori max 45 km/h
  return 130;
}

export function describeVehicle(v: VehicleProfile): string {
  const kind = { ciclomotore: 'Ciclomotore', scooter: 'Scooter', moto: 'Moto', auto: 'Auto' }[v.kind];
  const parts = [kind];
  if (v.displacementCc) parts.push(`${v.displacementCc} cc`);
  parts.push(v.propulsion);
  if (v.propulsion !== 'elettrico') {
    if (v.stroke) parts.push(v.stroke === '2T' ? '2 tempi' : '4 tempi');
    parts.push(v.euro == null ? 'Euro ?' : `Euro ${v.euro}`);
  }
  return parts.join(' · ');
}

export function validateProfile(v: VehicleProfile): string[] {
  const errs: string[] = [];
  if (v.euro != null && (v.euro < 0 || v.euro > 5 || !Number.isInteger(v.euro))) errs.push('Classe Euro non valida (0–5).');
  if (v.displacementCc != null && (v.displacementCc <= 0 || v.displacementCc > 3000)) errs.push('Cilindrata non valida.');
  if (v.kind === 'ciclomotore' && v.displacementCc != null && v.displacementCc > 50) errs.push('Un ciclomotore ha al massimo 50 cc.');
  if (v.plate && !/^[A-Z0-9]{5,8}$/i.test(v.plate.replace(/\s/g, ''))) errs.push('Targa in formato non riconosciuto.');
  return errs;
}
