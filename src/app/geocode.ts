// Ricerca di indirizzi in tutto il mondo con Photon (komoot, dati OpenStreetMap). Si usa SOLO con il consenso dell'utente.
// Inviamo il testo digitato e il centro della mappa arrotondato a 0,1° (~10 km) per ordinare i risultati vicini.
// Nessun cookie, nessun referrer, nessuna posizione GPS. La risposta è validata prima dell'uso.
import type { LatLon } from '../engine';

export interface GeoHit { name: string; sub: string; c: LatLon }
const ENDPOINT = 'https://photon.komoot.io/api/';

export async function searchWorld(q: string, near: LatLon): Promise<GeoHit[]> {
  const text = q.trim().slice(0, 120);
  if (text.length < 3) return [];
  const u = new URL(ENDPOINT);
  u.searchParams.set('q', text);
  u.searchParams.set('limit', '8');
  u.searchParams.set('lat', near[0].toFixed(1));
  u.searchParams.set('lon', near[1].toFixed(1));
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const r = await fetch(u, { signal: ctrl.signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json() as { features?: unknown[] };
    return (Array.isArray(j.features) ? j.features : []).flatMap(f => {
      const ff = f as { geometry?: { coordinates?: unknown[] }; properties?: Record<string, unknown> };
      const [lon, lat] = (ff.geometry?.coordinates ?? []) as number[];
      if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      const p = ff.properties ?? {};
      const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string).slice(0, 120) : '');
      const street = [s('street'), s('housenumber')].filter(Boolean).join(' ');
      const name = s('name') || street || s('city');
      if (!name) return [];
      const sub = [s('name') && street ? street : '', s('postcode'), s('city') || s('county'), s('country')].filter(Boolean).join(', ');
      return [{ name, sub, c: [lat, lon] as LatLon }];
    });
  } finally { clearTimeout(t); }
}
