// Cache delle celle OSM scaricate, in IndexedDB su questo dispositivo. Nessun dato personale: solo strade e zone.
// Si svuota con "Cancella tutti i miei dati" o dalle impostazioni. Se IndexedDB non è disponibile, l'app funziona lo stesso.
import type { TileData } from '../engine/osm-tiles';

const DB = 'motomap-tiles', STORE = 'tiles';
let dbp: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  if (!dbp) dbp = new Promise(res => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
  return dbp;
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return db().then(d => d && new Promise<T | null>(res => {
    try { const q = fn(d.transaction(STORE, mode).objectStore(STORE)); q.onsuccess = () => res(q.result); q.onerror = () => res(null); } catch { res(null); }
  }));
}
export const get = (key: string) => tx<TileData | undefined>('readonly', s => s.get(key)).then(v => v ?? null);
export const put = (t: TileData) => tx('readwrite', s => s.put(t)).then(() => undefined);
export const clear = () => tx('readwrite', s => s.clear()).then(() => undefined);
