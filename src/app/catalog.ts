// Catalogo modelli (Wikidata, CC0) con miniature da Wikimedia Commons impacchettate in fogli.
// Caricato solo quando apri la scelta del modello. Nessuna richiesta a server esterni:
// foto e dati sono inclusi nell'app (cartella vehicles/), con il credito di ogni foto.

export interface CatalogModel {
  id: string; name: string; brand: string | null; kind: 'scooter' | 'moto' | 'ciclomotore';
  from: number | null; to: number | null; cc: number | null;
  img?: { s: number; i: number };
  credit?: { author: string; license: string; url: string };
}
export interface Catalog { meta: { fetchedAt: string; tile: { w: number; h: number; cols: number } }; models: CatalogModel[]; _norm?: string[] }

let cache: Promise<Catalog | null> | null = null;
export function loadCatalog(base: string): Promise<Catalog | null> {
  cache ??= fetch(new URL('vehicles/catalog.json', base)).then(r => (r.ok ? r.json() : null)).then((c: Catalog | null) => {
    if (c) c._norm = c.models.map(m => norm(`${m.brand ?? ''} ${m.name}`));
    return c;
  }).catch(() => null);
  return cache;
}

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function searchCatalog(c: Catalog, q: string, limit: number): CatalogModel[] {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const out: { m: CatalogModel; k: number }[] = [];
  c.models.forEach((m, i) => {
    const x = c._norm![i];
    if (!words.every(w => x.includes(w))) return;
    const k = words.reduce((a, w) => a + (new RegExp(`(^| )${w}`).test(x) ? 2 : 0), 0) + (m.img ? 1 : 0) - x.length / 200;
    out.push({ m, k });
  });
  return out.sort((a, b) => b.k - a.k).slice(0, limit).map(o => o.m);
}

export const kindLabel = (k: CatalogModel['kind']) => ({ scooter: 'Scooter', moto: 'Moto', ciclomotore: 'Ciclomotore' }[k]);

/** Miniatura 64×48 (o 28×21 "mini") ritagliata dal foglio; segnaposto se il modello non ha foto. */
export function thumbHtml(base: string, img?: { s: number; i: number }, size: 'std' | 'mini' = 'std'): string {
  const W = size === 'mini' ? 28 : 64, H = size === 'mini' ? 21 : 48, COLS = 10;
  if (!img) return `<span class="thumb ${size}" aria-hidden="true"><svg viewBox="0 0 24 24" class="ico"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17h6l3-7h3M9 10h4"/></svg></span>`;
  const url = new URL(`vehicles/sheet-${String(img.s).padStart(2, '0')}.webp`, base).href;
  const x = (img.i % COLS) * W, y = Math.floor(img.i / COLS) * H;
  return `<span class="thumb ${size}" aria-hidden="true" style="background-image:url('${url}');background-size:${COLS * W}px auto;background-position:-${x}px -${y}px"></span>`;
}
