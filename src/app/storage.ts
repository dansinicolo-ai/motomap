// Archiviazione locale con profili separati. Tutto resta sul dispositivo: niente cookie, niente server, niente account online.
//
// Profili: più persone possono usare Motomap sullo stesso telefono, ognuna con garage, percorsi, preferiti e
// impostazioni propri. Un profilo può essere protetto da un PIN: in quel caso i suoi dati sono cifrati
// (AES-GCM 256, chiave derivata dal PIN con PBKDF2-SHA256, 600.000 iterazioni, sale casuale per profilo) e
// senza PIN non si leggono, nemmeno da un altro profilo. Il PIN non viene mai salvato. Se lo si dimentica,
// i dati di quel profilo non sono recuperabili (si può solo eliminare il profilo).
//
// Si salvano per profilo: veicoli del garage, impostazioni e consensi, preferiti, percorsi salvati, ultime destinazioni
// (disattivabili), ultima vista della mappa. "Cancella tutti i miei dati" toglie tutto da questo dispositivo.
import type { Mode, VehicleProfile } from '../engine';

export interface Settings {
  historyEnabled: boolean; voice: boolean; theme: 'auto' | 'dark' | 'light'; disclaimerAccepted: boolean; detailedMap: boolean;
  /** Consenso a scaricare le strade da OpenStreetMap (Overpass) fuori dai pacchetti città. */
  osmDownload: boolean;
  /** Consenso a inviare il testo della ricerca a Photon (komoot) per cercare indirizzi in tutto il mondo. */
  worldSearch: boolean;
  /** Ricorda l'ultima zona della mappa all'apertura. */
  rememberView: boolean;
  v?: number;
}
export interface Place { name: string; c: [number, number] }
export interface Garage { active: number; vehicles: VehicleProfile[] }
/** Un percorso salvato: si ricalcola sempre quando lo riapri (regole e orari cambiano). */
export interface SavedRoute { id: string; name: string; from: Place | null; to: Place; mode: Mode; savedAt: string; lastKm: number; lastMin: number }
export interface View { center: [number, number]; zoom: number }

interface ProfileData { garage: Garage; settings: Settings; places: Place[]; history: Place[]; routes: SavedRoute[]; view?: View }
export interface ProfileMeta {
  id: string; name: string; createdAt: string;
  /** Presente se il profilo è protetto da PIN. */
  lock?: { salt: string; iter: number };
  /** Tentativi di PIN sbagliati e attesa obbligatoria (contro i tentativi a raffica). */
  failed?: number; waitUntil?: number;
}

// Le ultime destinazioni sono attive di default (scelta del titolare del prodotto). I servizi esterni no: servono consensi espliciti.
const DEFAULTS: Settings = { historyEnabled: true, voice: true, theme: 'auto', disclaimerAccepted: false, detailedMap: false, osmDownload: false, worldSearch: false, rememberView: true, v: 3 };
const emptyData = (): ProfileData => ({ garage: { active: 0, vehicles: [] }, settings: { ...DEFAULTS }, places: [], history: [], routes: [] });

const K = { profiles: 'motomap.profiles', active: 'motomap.activeProfile', data: (id: string) => `motomap.p.${id}` };
const LEGACY = { profile: 'motomap.profile', garage: 'motomap.garage', settings: 'motomap.settings', places: 'motomap.places', history: 'motomap.history', routes: 'motomap.routes' };
export const PIN_MIN = 6;
const PBKDF2_ITER = 600_000;

function readRaw<T>(k: string, fallback: T): T {
  try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function writeRaw(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage non disponibile o pieno: l'app funziona lo stesso */ } }
function removeRaw(k: string) { try { localStorage.removeItem(k); } catch { /* */ } }

/* ---------------- Cifratura (Web Crypto) ---------------- */
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pin: string, salt: string, iter: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(key: CryptoKey, data: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data))));
  return { enc: 1, iv: b64(iv), ct: b64(ct) };
}
async function decrypt(key: CryptoKey, box: { iv: string; ct: string }): Promise<unknown> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

/* ---------------- Validazione (dati importati o letti dal dispositivo) ---------------- */
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isLatLon = (c: unknown): c is [number, number] => Array.isArray(c) && c.length === 2 && c.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(c[0] as number) <= 90 && Math.abs(c[1] as number) <= 180;
const cleanStr = (s: unknown, max = 200) => (typeof s === 'string' ? s.slice(0, max) : '');
const cleanPlace = (p: unknown): Place | null => (isObj(p) && isLatLon(p.c) ? { name: cleanStr(p.name) || 'Luogo', c: [p.c[0], p.c[1]] } : null);
function sanitize(raw: unknown): ProfileData {
  const d = emptyData();
  if (!isObj(raw)) return d;
  if (isObj(raw.garage) && Array.isArray(raw.garage.vehicles)) {
    d.garage.vehicles = (raw.garage.vehicles as unknown[]).filter(isObj).slice(0, 50) as unknown as VehicleProfile[];
    d.garage.active = Math.min(Math.max(0, Number(raw.garage.active) || 0), Math.max(0, d.garage.vehicles.length - 1));
  }
  if (isObj(raw.settings)) {
    for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) if (typeof raw.settings[k] === typeof DEFAULTS[k]) (d.settings as unknown as Record<string, unknown>)[k] = raw.settings[k];
  }
  const places = (x: unknown, max: number) => (Array.isArray(x) ? x.map(cleanPlace).filter((p): p is Place => !!p).slice(0, max) : []);
  d.places = places(raw.places, 200);
  d.history = places(raw.history, 15);
  if (Array.isArray(raw.routes)) d.routes = (raw.routes as unknown[]).filter(isObj).map(r => ({
    id: cleanStr(r.id, 40) || String(Math.random()), name: cleanStr(r.name), from: cleanPlace(r.from), to: cleanPlace(r.to)!, mode: (['fastest', 'simplest', 'alternative'].includes(r.mode as string) ? r.mode : 'fastest') as Mode,
    savedAt: cleanStr(r.savedAt, 40), lastKm: Number(r.lastKm) || 0, lastMin: Number(r.lastMin) || 0,
  })).filter(r => r.to).slice(0, 50);
  if (isObj(raw.view) && isLatLon(raw.view.center) && typeof raw.view.zoom === 'number') d.view = { center: raw.view.center, zoom: raw.view.zoom };
  return d;
}

/* ---------------- Profili ---------------- */
let cur: { meta: ProfileMeta; data: ProfileData; key: CryptoKey | null } | null = null;
let writing: Promise<void> = Promise.resolve();

const newId = () => b64(crypto.getRandomValues(new Uint8Array(9))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]!));
const metas = () => readRaw<ProfileMeta[]>(K.profiles, []);
const saveMetas = (m: ProfileMeta[]) => writeRaw(K.profiles, m);
function updateMeta(id: string, patch: Partial<ProfileMeta> | null) {
  const all = metas();
  const i = all.findIndex(x => x.id === id);
  if (i < 0) return;
  if (patch === null) all.splice(i, 1); else all[i] = { ...all[i], ...patch };
  saveMetas(all);
}

function persist() {
  if (!cur) return;
  const { meta, data, key } = cur;
  if (!key) { writeRaw(K.data(meta.id), data); return; }
  const snapshot = JSON.parse(JSON.stringify(data));
  writing = writing.then(async () => writeRaw(K.data(meta.id), await encrypt(key, snapshot))).catch(() => undefined);
}

/** Migrazione dalla versione senza profili: i dati esistenti diventano il primo profilo. */
function migrate() {
  if (metas().length) return;
  const legacySettings = readRaw<Partial<Settings> | null>(LEGACY.settings, null);
  const legacyGarage = readRaw<Garage | null>(LEGACY.garage, null);
  const legacyProfile = readRaw<VehicleProfile | null>(LEGACY.profile, null);
  const hasLegacy = legacySettings || legacyGarage || legacyProfile;
  const meta: ProfileMeta = { id: newId(), name: 'Profilo 1', createdAt: new Date().toISOString() };
  const data = hasLegacy ? sanitize({
    garage: legacyGarage?.vehicles?.length ? legacyGarage : { active: 0, vehicles: legacyProfile ? [legacyProfile] : [] },
    settings: { ...DEFAULTS, ...(legacySettings ?? {}), historyEnabled: true, v: 3 },
    places: readRaw(LEGACY.places, []), history: readRaw(LEGACY.history, []), routes: readRaw(LEGACY.routes, []),
  }) : emptyData();
  saveMetas([meta]);
  writeRaw(K.data(meta.id), data);
  writeRaw(K.active, meta.id);
  Object.values(LEGACY).forEach(removeRaw);
}

export const profiles = {
  list: (): ProfileMeta[] => { migrate(); return metas(); },
  /** Id del profilo aperto per ultimo su questo dispositivo. */
  lastActiveId: (): string | null => readRaw<string | null>(K.active, null),
  current: (): ProfileMeta | null => cur?.meta ?? null,
  isOpen: () => !!cur,
  /** Apre un profilo. Per i profili con PIN, lancia un errore se il PIN è sbagliato o se bisogna attendere. */
  async open(id: string, pin?: string): Promise<void> {
    const meta = metas().find(m => m.id === id);
    if (!meta) throw new Error('Profilo non trovato');
    if (!meta.lock) { cur = { meta, data: sanitize(readRaw(K.data(id), null)), key: null }; writeRaw(K.active, id); return; }
    const wait = (meta.waitUntil ?? 0) - Date.now();
    if (wait > 0) throw new Error(`Troppi tentativi: riprova tra ${Math.ceil(wait / 1000)} secondi.`);
    if (!pin) throw new Error('Serve il PIN');
    const key = await deriveKey(pin, meta.lock.salt, meta.lock.iter);
    try {
      const box = readRaw<{ iv: string; ct: string } | null>(K.data(id), null);
      const data = box ? sanitize(await decrypt(key, box)) : emptyData();
      updateMeta(id, { failed: 0, waitUntil: 0 });
      cur = { meta: { ...meta, failed: 0, waitUntil: 0 }, data, key };
      writeRaw(K.active, id);
    } catch {
      const failed = (meta.failed ?? 0) + 1;
      // dal 5° errore: attesa crescente (30 s, 60 s, 120 s, … fino a 1 ora)
      const waitUntil = failed >= 5 ? Date.now() + Math.min(3600, 30 * 2 ** (failed - 5)) * 1000 : 0;
      updateMeta(id, { failed, waitUntil });
      throw new Error(failed >= 5 ? 'PIN sbagliato. Per sicurezza devi attendere prima di riprovare.' : 'PIN sbagliato.');
    }
  },
  async create(name: string, pin?: string, data?: unknown): Promise<ProfileMeta> {
    const meta: ProfileMeta = { id: newId(), name: cleanStr(name, 40).trim() || `Profilo ${metas().length + 1}`, createdAt: new Date().toISOString() };
    saveMetas([...metas(), meta]);
    cur = { meta, data: data ? sanitize(data) : emptyData(), key: null };
    writeRaw(K.active, meta.id);
    if (pin) await profiles.setPin(pin); else persist();
    return meta;
  },
  /** Chiude il profilo: i dati spariscono dalla memoria dell'app (quelli con PIN restano cifrati sul dispositivo). */
  async close() { await writing; cur = null; removeRaw(K.active); },
  rename(name: string) { if (!cur) return; const n = cleanStr(name, 40).trim(); if (!n) return; cur.meta.name = n; updateMeta(cur.meta.id, { name: n }); },
  /** Imposta, cambia o toglie (pin = null) il PIN del profilo aperto. */
  async setPin(pin: string | null) {
    if (!cur) return;
    if (pin !== null && pin.length < PIN_MIN) throw new Error(`Il PIN deve avere almeno ${PIN_MIN} caratteri.`);
    await writing;
    if (pin === null) { cur.key = null; cur.meta.lock = undefined; updateMeta(cur.meta.id, { lock: undefined }); persist(); return; }
    const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    cur.key = await deriveKey(pin, salt, PBKDF2_ITER);
    cur.meta.lock = { salt, iter: PBKDF2_ITER };
    updateMeta(cur.meta.id, { lock: cur.meta.lock, failed: 0, waitUntil: 0 });
    persist();
    await writing;
  },
  /** Elimina un profilo e tutti i suoi dati da questo dispositivo. */
  async remove(id: string) {
    if (cur?.meta.id === id) { await writing; cur = null; removeRaw(K.active); }
    updateMeta(id, null); removeRaw(K.data(id));
  },
  /** Esporta i dati del profilo aperto (portabilità, art. 20 GDPR). Il file NON è cifrato: va custodito. */
  exportJson(): string {
    if (!cur) throw new Error('Nessun profilo aperto');
    return JSON.stringify({ app: 'motomap', format: 1, exportedAt: new Date().toISOString(), profile: { name: cur.meta.name }, data: cur.data }, null, 2);
  },
  /** Importa un file di esportazione come nuovo profilo. */
  async importJson(text: string, pin?: string): Promise<ProfileMeta> {
    if (text.length > 5e6) throw new Error('File troppo grande.');
    let j: unknown;
    try { j = JSON.parse(text); } catch { throw new Error('Il file non è un\'esportazione di Motomap.'); }
    if (!isObj(j) || j.app !== 'motomap' || j.format !== 1 || !isObj(j.data)) throw new Error('Il file non è un\'esportazione di Motomap.');
    const name = isObj(j.profile) ? cleanStr(j.profile.name, 40) : '';
    return profiles.create(`${name || 'Profilo'} (importato)`, pin, j.data);
  },
};

const D = () => { if (!cur) throw new Error('Nessun profilo aperto'); return cur.data; };
const cleanPlate = (p: VehicleProfile): VehicleProfile => ({ ...p, plate: p.plate?.trim() ? p.plate.trim().toUpperCase() : undefined });

/** Dati del profilo aperto (stessa interfaccia di prima dei profili). */
export const store = {
  garage(): Garage { const g = D().garage; return { active: g.active, vehicles: [...g.vehicles] }; },
  saveGarage(g: Garage) { D().garage = { active: Math.min(Math.max(0, g.active), Math.max(0, g.vehicles.length - 1)), vehicles: g.vehicles.map(cleanPlate) }; persist(); },
  profile(): VehicleProfile | null { const g = D().garage; return g.vehicles[g.active] ?? null; },
  /** Salva il veicolo attivo (o lo aggiunge se il garage è vuoto). */
  saveProfile(p: VehicleProfile, asNew = false) {
    const g = store.garage();
    if (asNew || !g.vehicles.length) { g.vehicles.push(p); g.active = g.vehicles.length - 1; } else g.vehicles[g.active] = p;
    store.saveGarage(g);
  },
  settings: (): Settings => ({ ...D().settings }),
  saveSettings(s: Settings) { const d = D(); d.settings = { ...s, v: 3 }; if (!s.historyEnabled) d.history = []; persist(); },
  favorites: () => [...D().places],
  saveFavorites: (p: Place[]) => { D().places = p; persist(); },
  history: () => [...D().history],
  addHistory(p: Place) {
    const d = D();
    if (!d.settings.historyEnabled) return;
    d.history = [p, ...d.history.filter(x => x.name !== p.name)].slice(0, 15); persist();
  },
  routes: () => [...D().routes],
  saveRoute(r: SavedRoute) { const d = D(); d.routes = [r, ...d.routes.filter(x => x.id !== r.id && !(x.to.name === r.to.name && x.from?.name === r.from?.name && x.mode === r.mode))].slice(0, 50); persist(); },
  deleteRoute(id: string) { const d = D(); d.routes = d.routes.filter(x => x.id !== id); persist(); },
  view: (): View | null => (cur?.data.settings.rememberView ? cur.data.view ?? null : null),
  saveView(v: View) { if (!cur || !cur.data.settings.rememberView) return; cur.data.view = { center: [Math.round(v.center[0] * 1e4) / 1e4, Math.round(v.center[1] * 1e4) / 1e4], zoom: Math.round(v.zoom * 10) / 10 }; persist(); },
  /** Cancella TUTTI i dati dell'app da questo dispositivo: tutti i profili, impostazioni, cache. */
  deleteAll() {
    cur = null;
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith('motomap.')) keys.push(k); }
      keys.forEach(removeRaw);
      sessionStorage.clear();
    } catch { /* */ }
  },
};
