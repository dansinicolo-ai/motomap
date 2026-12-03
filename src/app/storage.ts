// Archiviazione locale. Tutto resta sul dispositivo; niente cookie, niente server.
// Lo storico è disattivato di default e si attiva solo con una scelta esplicita.
import type { VehicleProfile } from '../engine';

const K = { profile: 'motomap.profile', settings: 'motomap.settings', places: 'motomap.places', history: 'motomap.history' };

export interface Settings { historyEnabled: boolean; voice: boolean; theme: 'auto' | 'dark' | 'light'; disclaimerAccepted: boolean; detailedMap: boolean }
export interface Place { name: string; c: [number, number] }

const DEFAULTS: Settings = { historyEnabled: false, voice: true, theme: 'auto', disclaimerAccepted: false, detailedMap: false };

function read<T>(k: string, fallback: T): T {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function write(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage non disponibile: l'app funziona lo stesso */ } }

export const store = {
  profile: () => read<VehicleProfile | null>(K.profile, null),
  saveProfile: (p: VehicleProfile) => write(K.profile, { ...p, plate: p.plate?.trim() ? p.plate.trim().toUpperCase() : undefined }),
  settings: () => ({ ...DEFAULTS, ...read<Partial<Settings>>(K.settings, {}) }),
  saveSettings: (s: Settings) => { write(K.settings, s); if (!s.historyEnabled) { try { localStorage.removeItem(K.history); } catch { /* */ } } },
  favorites: () => read<Place[]>(K.places, []),
  saveFavorites: (p: Place[]) => write(K.places, p),
  history: () => read<Place[]>(K.history, []),
  addHistory(p: Place) {
    if (!store.settings().historyEnabled) return; // nessuna memorizzazione senza scelta esplicita
    write(K.history, [p, ...store.history().filter(x => x.name !== p.name)].slice(0, 10));
  },
  /** Cancella tutti i dati dell'app da questo dispositivo. */
  deleteAll() { try { Object.values(K).forEach(k => localStorage.removeItem(k)); } catch { /* */ } },
};
