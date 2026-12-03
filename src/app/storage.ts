// Archiviazione locale. Tutto resta sul dispositivo; niente cookie, niente server, niente account.
// Si salvano: i veicoli del garage, le impostazioni, i preferiti, i percorsi salvati e le ultime destinazioni.
// Le ultime destinazioni si possono disattivare dalle impostazioni; "Cancella tutti i miei dati" toglie tutto.
import type { Mode, VehicleProfile } from '../engine';

const K = {
  profile: 'motomap.profile', garage: 'motomap.garage', settings: 'motomap.settings', places: 'motomap.places',
  history: 'motomap.history', routes: 'motomap.routes',
};

export interface Settings { historyEnabled: boolean; voice: boolean; theme: 'auto' | 'dark' | 'light'; disclaimerAccepted: boolean; detailedMap: boolean; v?: number }
export interface Place { name: string; c: [number, number] }
export interface Garage { active: number; vehicles: VehicleProfile[] }
/** Un percorso salvato: si ricalcola sempre quando lo riapri (regole e orari cambiano). */
export interface SavedRoute { id: string; name: string; from: Place | null; to: Place; mode: Mode; savedAt: string; lastKm: number; lastMin: number }

// Dalla versione 2 le ultime destinazioni sono attive di default (richiesta del titolare del prodotto).
const DEFAULTS: Settings = { historyEnabled: true, voice: true, theme: 'auto', disclaimerAccepted: false, detailedMap: false, v: 2 };

function read<T>(k: string, fallback: T): T {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function write(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage non disponibile: l'app funziona lo stesso */ } }
const cleanPlate = (p: VehicleProfile): VehicleProfile => ({ ...p, plate: p.plate?.trim() ? p.plate.trim().toUpperCase() : undefined });

export const store = {
  garage(): Garage {
    const g = read<Garage | null>(K.garage, null);
    if (g?.vehicles?.length) return { active: Math.min(Math.max(0, g.active), g.vehicles.length - 1), vehicles: g.vehicles };
    const old = read<VehicleProfile | null>(K.profile, null); // migrazione dal profilo singolo
    return { active: 0, vehicles: old ? [old] : [] };
  },
  saveGarage(g: Garage) { write(K.garage, { active: g.active, vehicles: g.vehicles.map(cleanPlate) }); try { localStorage.removeItem(K.profile); } catch { /* */ } },
  profile(): VehicleProfile | null { const g = store.garage(); return g.vehicles[g.active] ?? null; },
  /** Salva il veicolo attivo (o lo aggiunge se il garage è vuoto). */
  saveProfile(p: VehicleProfile, asNew = false) {
    const g = store.garage();
    if (asNew || !g.vehicles.length) { g.vehicles.push(p); g.active = g.vehicles.length - 1; } else g.vehicles[g.active] = p;
    store.saveGarage(g);
  },
  settings(): Settings {
    const raw = read<Partial<Settings>>(K.settings, {});
    const s = { ...DEFAULTS, ...raw };
    if ((raw.v ?? 1) < 2) { s.historyEnabled = true; s.v = 2; }
    return s;
  },
  saveSettings: (s: Settings) => { write(K.settings, { ...s, v: 2 }); if (!s.historyEnabled) { try { localStorage.removeItem(K.history); } catch { /* */ } } },
  favorites: () => read<Place[]>(K.places, []),
  saveFavorites: (p: Place[]) => write(K.places, p),
  history: () => read<Place[]>(K.history, []),
  addHistory(p: Place) {
    if (!store.settings().historyEnabled) return;
    write(K.history, [p, ...store.history().filter(x => x.name !== p.name)].slice(0, 15));
  },
  routes: () => read<SavedRoute[]>(K.routes, []),
  saveRoute(r: SavedRoute) { write(K.routes, [r, ...store.routes().filter(x => x.id !== r.id && !(x.to.name === r.to.name && x.from?.name === r.from?.name && x.mode === r.mode))].slice(0, 50)); },
  deleteRoute(id: string) { write(K.routes, store.routes().filter(x => x.id !== id)); },
  /** Cancella tutti i dati dell'app da questo dispositivo. */
  deleteAll() { try { Object.values(K).forEach(k => localStorage.removeItem(k)); localStorage.removeItem('motomap.introSeen'); } catch { /* */ } },
};
