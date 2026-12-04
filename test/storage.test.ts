// Profili separati sul dispositivo, PIN e cifratura, esportazione/importazione, migrazione dalla versione senza profili.
import { beforeEach, describe, expect, it } from 'vitest';

class MemStorage {
  m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
const ls = new MemStorage();
Object.assign(globalThis, { localStorage: ls, sessionStorage: new MemStorage() });
const { profiles, store } = await import('../src/app/storage');

import type { VehicleProfile } from '../src/engine';
const scooter: VehicleProfile = { kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '4T', euro: 4, homologation: null, permits: [], plate: 'ab123cd' };

describe('profili sul dispositivo', () => {
  beforeEach(async () => { await profiles.close().catch(() => undefined); store.deleteAll(); ls.clear(); });

  it('migra i dati della versione senza profili nel primo profilo', async () => {
    ls.setItem('motomap.garage', JSON.stringify({ active: 0, vehicles: [scooter] }));
    ls.setItem('motomap.routes', JSON.stringify([{ id: '1', name: 'Casa', from: null, to: { name: 'Casa', c: [45.46, 9.19] }, mode: 'fastest', savedAt: '2026-12-01', lastKm: 3, lastMin: 9 }]));
    const list = profiles.list();
    expect(list).toHaveLength(1);
    await profiles.open(list[0].id);
    expect(store.profile()?.kind).toBe('scooter');
    expect(store.routes()[0].name).toBe('Casa');
    expect(ls.getItem('motomap.garage')).toBeNull();
  });

  it("due profili non vedono i dati l'uno dell'altro", async () => {
    const a = await profiles.create('Anna');
    store.saveProfile({ ...scooter });
    await profiles.create('Bruno');
    expect(store.profile()).toBeNull();
    await profiles.open(a.id);
    expect(store.profile()?.kind).toBe('scooter');
  });

  it('con il PIN i dati sono cifrati, il PIN sbagliato non apre e dopo 5 errori bisogna attendere', async () => {
    const p = await profiles.create('Carla', '246810');
    store.saveProfile({ ...scooter, plate: 'ZZ999ZZ' });
    store.saveRoute({ id: 'x', name: 'Ufficio segreto', from: null, to: { name: 'Ufficio segreto', c: [45.47, 9.2] }, mode: 'fastest', savedAt: '2026-12-04', lastKm: 1, lastMin: 4 });
    await profiles.close();
    const raw = ls.getItem(`motomap.p.${p.id}`)!;
    expect(raw).not.toContain('ZZ999ZZ');
    expect(raw).not.toContain('Ufficio');
    expect(raw).toContain('"enc":1');
    await expect(profiles.open(p.id)).rejects.toThrow('PIN');
    await expect(profiles.open(p.id, '000000')).rejects.toThrow('PIN sbagliato');
    await profiles.open(p.id, '246810');
    expect(store.profile()?.plate).toBe('ZZ999ZZ');
    expect(store.routes()[0].name).toBe('Ufficio segreto');
    await profiles.close();
    for (let i = 0; i < 5; i++) await profiles.open(p.id, '111111').catch(() => undefined);
    await expect(profiles.open(p.id, '246810')).rejects.toThrow('riprova tra');
  }, 60_000);

  it('PIN troppo corto rifiutato; togliere il PIN rende i dati di nuovo leggibili', async () => {
    await profiles.create('Dario');
    await expect(profiles.setPin('123')).rejects.toThrow('almeno');
    await profiles.setPin('13579135');
    await profiles.setPin(null);
    store.saveProfile({ ...scooter, plate: 'QQ111QQ' });
    expect(ls.getItem(`motomap.p.${profiles.current()!.id}`)).toContain('QQ111QQ');
  }, 30_000);

  it('esportazione e importazione (portabilità), con validazione del file', async () => {
    await profiles.create('Elena');
    store.saveProfile({ ...scooter });
    store.saveFavorites([{ name: 'Palestra', c: [45.48, 9.21] }]);
    const json = profiles.exportJson();
    await expect(profiles.importJson('{"app":"altro"}')).rejects.toThrow();
    await expect(profiles.importJson('non json')).rejects.toThrow();
    const evil = JSON.parse(json); evil.data.places.push({ name: '<img src=x onerror=alert(1)>', c: [999, 0] }); evil.data.extra = 'x'.repeat(10);
    const m = await profiles.importJson(JSON.stringify(evil));
    expect(m.name).toBe('Elena (importato)');
    expect(store.favorites()).toEqual([{ name: 'Palestra', c: [45.48, 9.21] }]); // coordinate non valide scartate
  });

  it('"Cancella tutti i dati" rimuove ogni profilo', async () => {
    await profiles.create('Franco', '12345678');
    await profiles.create('Gina');
    store.deleteAll();
    expect([...ls.m.keys()].filter(k => k.startsWith('motomap.'))).toEqual([]);
  }, 30_000);
});
