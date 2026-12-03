import maplibregl, { type GeoJSONSource, type Map as MLMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '@fontsource-variable/inter';
import '@fontsource-variable/unbounded';
import './style.css';
import { startIntro } from './intro';
import { describeVehicle, fmtHM, localTime, MODE_LABEL, maneuverText, NavigationSession, pointAt, validateProfile, type Confidence, type CuratedRule, type Decision, type LatLon, type Mode, type NoRoute, type Reason, type Route, type VehicleProfile } from '../engine';
import type { Maneuver } from '../engine/router';
import { store, type Settings, type SavedRoute } from './storage';
import { loadCatalog, searchCatalog, thumbHtml, kindLabel, type CatalogModel } from './catalog';

/* ---------------- Worker ---------------- */
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
let seq = 0;
const pending = new Map<number, (v: { ok: boolean; data?: unknown; error?: string }) => void>();
worker.onmessage = (e: MessageEvent) => { pending.get(e.data.id)?.(e.data); pending.delete(e.data.id); };
function call<T>(msg: Record<string, unknown>): Promise<T> {
  const id = ++seq;
  return new Promise((res, rej) => { pending.set(id, r => (r.ok ? res(r.data as T) : rej(new Error(r.error)))); worker.postMessage({ ...msg, id }); });
}

interface Source { id: string; publisher: string; title: string; url: string; date: string; retrieved: string; primary: boolean }
interface ZoneInfo { id: string; type: string; label: string; ordinanza: string | null; deroghe: string | null; note: string | null; permitBased: boolean; geometry: number[][][][] }
interface InitData { meta: { license: string; extractedAt: string; bbox: number[] }; sources: Source[]; rules: CuratedRule[]; roads: GeoJSON.FeatureCollection; streets: { name: string; c: LatLon }[]; zones: ZoneInfo[] }

/* ---------------- Stato ---------------- */
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
let data: InitData;
let settings: Settings = store.settings();
let profile: VehicleProfile | null = store.profile();
let origin: { c: LatLon; label: string; gps: boolean } | null = null;
let dest: { c: LatLon; label: string } | null = null;
let departure: Date | null = null; // null = adesso
let routes: Partial<Record<Mode, Route | NoRoute>> = {};
let mode: Mode = 'fastest';
let nav: { session: NavigationSession; sim: boolean; watch?: number; timer?: number; simM: number; detour?: LatLon[]; rerouting: boolean; wake?: WakeLockSentinel } | null = null;
let lastFix: LatLon | null = null;
const DEFAULT_ORIGIN: LatLon = [45.4806, 9.1875]; // Porta Garibaldi (demo, se il GPS non è disponibile)

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(m / 10) * 10} m`);
const fmtMin = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;
const fmtTime = (d: Date) => fmtHM(localTime(d).minutes);
const DAYS = ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
const fmtWhen = (d: Date) => { const t = localTime(d); return `${DAYS[t.weekday]} ${t.ymd.slice(8)}/${t.ymd.slice(5, 7)}/${t.ymd.slice(0, 4)} ${fmtHM(t.minutes)}`; };
const CONF: Record<Confidence, string> = { verified: 'Verificato', 'official-dataset': 'Dato ufficiale', secondary: 'Fonte secondaria', uncertain: 'Incerto' };
/* Ogni stato ha una forma diversa, non solo un colore (WCAG 1.4.1) */
const STATUS_ICON: Record<'deny' | 'uncertain' | 'allow', string> = {
  deny: '<svg class="sicon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="var(--state-deny)" stroke-width="2.4"/><path d="M5 10h10" stroke="var(--state-deny)" stroke-width="2.6" stroke-linecap="round"/></svg>',
  uncertain: '<svg class="sicon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2 19 18H1z" fill="var(--state-uncertain)"/><path d="M10 8v4.5M10 15.2v.3" stroke="#090A0C" stroke-width="2.2" stroke-linecap="round"/></svg>',
  allow: '<svg class="sicon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" fill="none" stroke="var(--state-allow)" stroke-width="2.4"/><path d="m6 10.3 2.7 2.7L14.2 7.5" fill="none" stroke="var(--state-allow)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const STATUS_WORD = { deny: 'Vietato', uncertain: 'Incerto', allow: 'Consentito' };

function toast(msg: string, ms = 3500) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout((t as unknown as { _t: number })._t); (t as unknown as { _t: number })._t = window.setTimeout(() => (t.hidden = true), ms); }
function applyTheme() { delete document.documentElement.dataset.theme; /* identità unica: dark premium */ }
function css(v: string) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }

/* ---------------- Mappa ---------------- */
let map: MLMap;
const markers: Record<string, maplibregl.Marker> = {};

function mapStyle(detailed: boolean): maplibregl.StyleSpecification | string {
  if (detailed) return 'https://tiles.openfreemap.org/styles/dark';
  return { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': css('--map-bg') } }] };
}

function addLayers() {
  map.addSource('roads', { type: 'geojson', data: data.roads, attribution: '© OpenStreetMap contributors (ODbL) · Zone: Comune di Milano/AMAT (CC BY)' });
  if (!settings.detailedMap) {
    map.addLayer({ id: 'roads', type: 'line', source: 'roads', paint: {
      'line-color': ['match', ['get', 'hw'], ['primary', 'secondary', 'trunk'], css('--road-main'), ['tertiary', 'unclassified'], css('--road-major'), css('--road-minor')],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['match', ['get', 'hw'], ['primary', 'secondary'], 2, 0.6], 17, ['match', ['get', 'hw'], ['primary', 'secondary'], 14, ['tertiary'], 10, 6]],
    }, layout: { 'line-cap': 'round', 'line-join': 'round' } });
  }
  map.addImage('hatch-deny', hatch(css('--state-deny')), { pixelRatio: 2 });
  map.addSource('zones', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const notB: maplibregl.FilterSpecification = ['!=', ['get', 'type'], 'AREA_B'];
  const width: maplibregl.DataDrivenPropertyValueSpecification<number> = ['case', ['==', ['get', 'type'], 'AREA_C'], 3, ['==', ['get', 'type'], 'AREA_B'], 2.5, 1.4];
  // stato = colore + motivo: vietata tratteggio diagonale, incerta bordo a trattini, consentita per deroga bordo a puntini
  map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', filter: notB, paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['match', ['get', 'status'], 'deny', 0.1, 'uncertain', 0.1, 0.04] } });
  map.addLayer({ id: 'zones-hatch', type: 'fill', source: 'zones', filter: ['all', notB, ['==', ['get', 'status'], 'deny']], paint: { 'fill-pattern': 'hatch-deny', 'fill-opacity': 0.5 } });
  map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', filter: ['any', ['==', ['get', 'status'], 'deny'], ['==', ['get', 'kind'], 'none']], paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-opacity': ['match', ['get', 'kind'], 'none', 0.55, 1] } });
  map.addLayer({ id: 'zones-line-uncertain', type: 'line', source: 'zones', filter: ['==', ['get', 'status'], 'uncertain'], paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-dasharray': [3, 2] } });
  map.addLayer({ id: 'zones-line-allow', type: 'line', source: 'zones', filter: ['==', ['get', 'kind'], 'exempt'], paint: { 'line-color': ['get', 'color'], 'line-width': width, 'line-dasharray': [0.6, 1.6] }, layout: { 'line-cap': 'round' } });
  map.addSource('routes', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const round: maplibregl.LineLayerSpecification['layout'] = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'routes-alt', type: 'line', source: 'routes', filter: ['!', ['get', 'sel']], paint: { 'line-color': css('--route-alt'), 'line-width': 5, 'line-opacity': 0.8 }, layout: round });
  map.addLayer({ id: 'routes-casing', type: 'line', source: 'routes', filter: ['get', 'sel'], paint: { 'line-color': css('--route-casing'), 'line-width': 12, 'line-opacity-transition': { duration: 300, delay: 0 } }, layout: round });
  map.addLayer({ id: 'routes-sel', type: 'line', source: 'routes', filter: ['all', ['get', 'sel'], ['!=', ['get', 'st'], 'uncertain']], paint: { 'line-color': css('--route'), 'line-width': 8, 'line-opacity-transition': { duration: 300, delay: 0 } }, layout: round });
  // tratti incerti: giallo e a trattini, riconoscibili anche senza distinguere i colori
  map.addLayer({ id: 'routes-uncertain', type: 'line', source: 'routes', filter: ['all', ['get', 'sel'], ['==', ['get', 'st'], 'uncertain']], paint: { 'line-color': css('--state-uncertain'), 'line-width': 7, 'line-dasharray': [1.4, 0.9], 'line-opacity-transition': { duration: 300, delay: 0 } } });
  map.addSource('route-reveal', { type: 'geojson', lineMetrics: true, data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'route-reveal', type: 'line', source: 'route-reveal', paint: { 'line-width': 7, 'line-gradient': revealGradient(0) }, layout: round });
  map.on('click', 'zones-fill', e => { if (!nav) showZone(String(e.features?.[0]?.properties?.id)); });
}

function hatch(color: string): ImageData {
  const n = 16, c = document.createElement('canvas'); c.width = c.height = n;
  const x = c.getContext('2d')!; x.strokeStyle = color; x.lineWidth = 2.2;
  for (const o of [-n, 0, n]) { x.beginPath(); x.moveTo(o, n); x.lineTo(o + n, 0); x.stroke(); }
  return x.getImageData(0, 0, n, n);
}

/* Il percorso appena calcolato si "disegna" dalla partenza all'arrivo (0,8 s), poi resta fermo.
   Nessun effetto in navigazione: lì conta solo la leggibilità. */
let revealRaf = 0;
function revealGradient(p: number): maplibregl.ExpressionSpecification {
  const red = css('--route') || '#C51F32';
  if (p <= 0) return ['interpolate', ['linear'], ['line-progress'], 0, 'rgba(0,0,0,0)', 1, 'rgba(0,0,0,0)'];
  if (p >= 1) return ['interpolate', ['linear'], ['line-progress'], 0, red, 1, red];
  return ['step', ['line-progress'], red, p, 'rgba(0,0,0,0)'];
}
function setSelectedOpacity(o: number) { for (const id of ['routes-casing', 'routes-sel', 'routes-uncertain']) map.setPaintProperty(id, 'line-opacity', o); }
function revealRoute(coords: LatLon[] | null) {
  cancelAnimationFrame(revealRaf);
  const src = map.getSource('route-reveal') as GeoJSONSource | undefined;
  if (!src) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!coords || nav || reduce) { src.setData({ type: 'FeatureCollection', features: [] }); setSelectedOpacity(1); return; }
  src.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords.map(c => [c[1], c[0]]) } });
  setSelectedOpacity(0);
  const t0 = performance.now(), dur = 800;
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    map.setPaintProperty('route-reveal', 'line-gradient', revealGradient(e));
    if (k < 1) revealRaf = requestAnimationFrame(step);
    else { setSelectedOpacity(1); setTimeout(() => src.setData({ type: 'FeatureCollection', features: [] }), 320); }
  };
  revealRaf = requestAnimationFrame(step);
}

const START_VIEW = { center: [9.19, 45.4655] as [number, number], zoom: 13.6 }; // anche l'apertura 3D atterra qui
function initMap() {
  const [a, b, c, d] = data.meta.bbox;
  map = new maplibregl.Map({ container: 'map', style: mapStyle(settings.detailedMap), center: START_VIEW.center, zoom: START_VIEW.zoom, attributionControl: { compact: true }, maxBounds: [[b - 0.02, a - 0.015], [d + 0.02, c + 0.015]], pitchWithRotate: false, dragRotate: false, fadeDuration: 0 });
  map.on('load', () => { addLayers(); refreshZones(); });
  map.on('click', e => {
    if (nav) return;
    if (map.queryRenderedFeatures(e.point, { layers: ['zones-fill'] }).length && !dest) return;
    const c: LatLon = [e.lngLat.lat, e.lngLat.lng];
    setDest(c, nearestStreet(c));
  });
}

function setMarker(key: string, c: LatLon | null, cls: string, html = '') {
  if (!c) { markers[key]?.remove(); delete markers[key]; return; }
  if (!markers[key]) { const el = document.createElement('div'); el.className = cls; el.innerHTML = html; markers[key] = new maplibregl.Marker({ element: el }).setLngLat([c[1], c[0]]).addTo(map); }
  else markers[key].setLngLat([c[1], c[0]]);
}

/* Stato delle zone per il veicolo, ora (o all'orario di partenza scelto) */
async function refreshZones() {
  if (!profile || !map?.getSource('zones')) return;
  const at = departure ?? new Date();
  const st = await call<({ id: string } & Decision)[]>({ type: 'zones', vehicle: profile, at: at.toISOString() });
  const byId = new Map(st.map(s => [s.id, s]));
  const features: GeoJSON.Feature[] = data.zones.map(z => {
    const s = byId.get(z.id)!;
    const exempt = s.status === 'allow' && s.reasons.some(r => r.status === 'allow');
    const color = s.status === 'deny' ? css('--state-deny') : s.status === 'uncertain' ? css('--state-uncertain') : exempt ? css('--state-allow') : css('--state-none');
    const kind = s.status === 'allow' ? (exempt ? 'exempt' : 'none') : s.status;
    return { type: 'Feature', properties: { id: z.id, type: z.type, color, status: s.status, kind }, geometry: { type: 'MultiPolygon', coordinates: z.geometry } };
  });
  (map.getSource('zones') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  const counts = { deny: 0, uncertain: 0 };
  st.forEach(s => { if (s.status !== 'allow') counts[s.status]++; });
  $('legend').innerHTML = `<b>Zone per il tuo veicolo</b><div class="small muted">${esc(fmtWhen(at))}</div>
    <div><span class="sw deny"></span>Vietata ora (${counts.deny})</div>
    <div><span class="sw uncertain"></span>Incerta, a trattini (${counts.uncertain})</div>
    <div><span class="sw allow"></span>Consentita per deroga, a puntini</div>
    <div><span class="sw none"></span>Nessuna regola per te ora</div>
    <div><span class="sw route"></span>Percorso</div>
    <div><span class="sw route-uncertain"></span>Tratto da verificare</div>
    <div class="small muted">Tocca una zona per regole e fonti. Area C e Area B hanno il bordo più spesso.</div>`;
}

function nearestStreet(c: LatLon): string {
  let best = 'Punto sulla mappa', bd = Infinity;
  for (const s of data.streets) { const d = (s.c[0] - c[0]) ** 2 + ((s.c[1] - c[1]) * 0.7) ** 2; if (d < bd) { bd = d; best = s.name; } }
  return bd < 2e-6 ? `Vicino a ${best}` : 'Punto sulla mappa';
}

/* ---------------- Ricerca locale (nessuna richiesta a servizi esterni) ---------------- */
function norm(s: string) { return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
function search(q: string) {
  const ul = $('results');
  const n = norm(q.trim());
  if (n.length < 2) { ul.hidden = true; ul.innerHTML = ''; return; }
  const words = n.split(/\s+/);
  const score = (name: string) => { const x = norm(name); if (!words.every(w => x.includes(w))) return -1; return words.reduce((acc, w) => acc + (new RegExp(`(^|[\\s'])${w}`).test(x) ? 2 : 0), 0) - x.length / 100; };
  const hits = data.streets.map(s => ({ s, k: score(s.name) })).filter(h => h.k >= 0).sort((a, b) => b.k - a.k).slice(0, 8).map(h => h.s);
  const favs = store.favorites().filter(f => norm(f.name).includes(n));
  const items = [...favs.map(f => ({ name: f.name, c: f.c, fav: true })), ...hits.map(h => ({ ...h, fav: false }))];
  ul.innerHTML = items.length ? items.map((h, i) => `<li role="option" data-i="${i}">${h.fav ? '★ ' : ''}${esc(h.name)}<small>${h.fav ? 'Preferito' : 'Milano'}</small></li>`).join('')
    : `<li class="muted">Nessuna via trovata nell'area coperta (Comune di Milano).</li>`;
  ul.hidden = false;
  ul.querySelectorAll('li[data-i]').forEach(li => li.addEventListener('click', () => {
    const h = items[Number((li as HTMLElement).dataset.i)];
    ul.hidden = true; ($('q') as HTMLInputElement).value = h.name; ($('q') as HTMLInputElement).blur();
    setDest(h.c, h.name);
  }));
}

/* Percorsi salvati, preferiti e ultime destinazioni (tutto sul dispositivo) */
function showSaved() {
  const rs = store.routes(), f = store.favorites(), h = store.history();
  type Item = { label: string; sub: string; go: () => void };
  const items: Item[] = [
    ...rs.map(r => ({ label: r.name, sub: `Percorso salvato · ${MODE_LABEL[r.mode]} · ${r.from ? 'da ' + r.from.name : 'dalla tua posizione'} · ultima volta ${r.lastKm.toFixed(1).replace('.', ',')} km`, go: () => openSavedRoute(r) })),
    ...f.map(x => ({ label: x.name, sub: 'Preferito', go: () => setDest(x.c, x.name) })),
    ...h.filter(x => !rs.some(r => r.to.name === x.name)).map(x => ({ label: x.name, sub: 'Recente', go: () => setDest(x.c, x.name) })),
  ];
  if (!items.length) return;
  const ul = $('results');
  ul.innerHTML = items.map((x, i) => `<li data-j="${i}">${esc(x.label)}<small>${esc(x.sub)}</small></li>`).join('');
  ul.hidden = false;
  ul.querySelectorAll<HTMLElement>('li').forEach(li => li.onclick = () => { ul.hidden = true; ($('q') as HTMLInputElement).blur(); items[Number(li.dataset.j)].go(); });
}
async function openSavedRoute(r: SavedRoute) {
  mode = r.mode;
  if (r.from) { origin = { c: r.from.c, label: r.from.name, gps: false }; setMarker('origin', origin.c, 'marker-origin'); }
  else origin = null; // ricalcola dalla posizione attuale
  await setDest(r.to.c, r.to.name);
}

/* ---------------- Percorso ---------------- */
function inCoverage(c: LatLon) { const [a, b, cc, d] = data.meta.bbox; return c[0] >= a && c[0] <= cc && c[1] >= b && c[1] <= d; }
function gpsFix(timeout = 8000): Promise<LatLon | null> {
  if (!('geolocation' in navigator)) return Promise.resolve(null);
  return new Promise(res => navigator.geolocation.getCurrentPosition(p => res([p.coords.latitude, p.coords.longitude]), () => res(null), { enableHighAccuracy: true, timeout, maximumAge: 15000 }));
}
/** Partenza: la tua posizione se il GPS risponde ed è nell'area coperta, altrimenti una partenza di prova dichiarata. */
async function ensureOrigin(): Promise<void> {
  if (origin) return;
  const fix = await gpsFix();
  if (fix && inCoverage(fix)) { origin = { c: fix, label: 'La tua posizione', gps: true }; }
  else {
    origin = { c: DEFAULT_ORIGIN, label: 'Porta Garibaldi (partenza di prova)', gps: false };
    toast(fix ? 'Sei fuori dall\'area coperta: uso una partenza di prova.' : 'Posizione non disponibile: uso una partenza di prova.');
  }
  setMarker('origin', origin.c, 'marker-origin');
}

async function setDest(c: LatLon, label: string) {
  dest = { c, label };
  setMarker('dest', c, 'marker-dest');
  await ensureOrigin();
  await computeRoutes();
}

async function computeRoutes() {
  if (!profile || !origin || !dest) return;
  $('sheet').innerHTML = `<div class="grab"></div><p class="muted">Calcolo i percorsi consentiti al tuo veicolo…</p>`;
  const at = (departure ?? new Date()).toISOString();
  const modes: Mode[] = ['fastest', 'simplest', 'alternative'];
  const res = await Promise.all(modes.map(m => call<Route | NoRoute>({ type: 'route', req: { from: origin!.c, to: dest!.c, vehicle: profile, departAt: at, mode: m } })));
  routes = Object.fromEntries(modes.map((m, i) => [m, res[i]]));
  if (!routes[mode]?.ok) mode = modes.find(m => routes[m]?.ok) ?? 'fastest';
  drawRoutes();
  renderRouteSheet();
  const r = routes[mode];
  if (r?.ok) fit(r.coords);
}

function drawRoutes(animate = true) {
  const feats: GeoJSON.Feature[] = [];
  for (const m of ['fastest', 'simplest', 'alternative'] as Mode[]) {
    const r = routes[m];
    if (!r?.ok) continue;
    if (m !== mode) { feats.push({ type: 'Feature', properties: { sel: false }, geometry: { type: 'LineString', coordinates: r.coords.map(c => [c[1], c[0]]) } }); continue; }
    // tratto selezionato, spezzato per stato (incerto = arancione)
    let start = 0;
    for (let i = 1; i <= r.edgeStatus.length; i++) {
      if (i === r.edgeStatus.length || r.edgeStatus[i] !== r.edgeStatus[start]) {
        feats.push({ type: 'Feature', properties: { sel: true, st: r.edgeStatus[start] }, geometry: { type: 'LineString', coordinates: r.coords.slice(start, i + 1).map(c => [c[1], c[0]]) } });
        start = i;
      }
    }
  }
  feats.sort((a, b) => Number(a.properties!.sel) - Number(b.properties!.sel));
  (map.getSource('routes') as GeoJSONSource)?.setData({ type: 'FeatureCollection', features: feats });
  const sel = routes[mode];
  if (animate) revealRoute(sel?.ok ? sel.coords : null);
}

function fit(coords: LatLon[]) {
  const b = new maplibregl.LngLatBounds();
  coords.forEach(c => b.extend([c[1], c[0]]));
  const sheetH = $('sheet').offsetHeight;
  map.fitBounds(b, { padding: { top: 150, bottom: sheetH + 30, left: 40, right: 90 }, duration: 0, maxZoom: 16.5 });
}

function sourceLinks(ids: string[]) {
  return ids.map(id => { const s = data.sources.find(x => x.id === id); return s ? `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.publisher)}</a>: ${esc(s.title)} (${esc(s.date)})${s.primary ? '' : ' · fonte secondaria'}</li>` : `<li>${esc(id)}</li>`; }).join('');
}

function reasonHtml(r: Reason, blocked = false) {
  const st = blocked ? 'deny' : r.status;
  const extra = [...(r.assumptions ?? []).map(a => `<li>${esc(a)}</li>`), sourceLinks(r.sourceIds)].join('');
  return `<details class="notice${blocked ? ' blocked' : ''}"><summary>${STATUS_ICON[st]}<span><span class="sr">${STATUS_WORD[st]}: </span>${esc(r.text)} <span class="badge b-${r.confidence}">${CONF[r.confidence]}</span></span></summary><ul>${extra}</ul></details>`;
}

function renderRouteSheet() {
  const sheet = $('sheet');
  const tabs = (['fastest', 'simplest', 'alternative'] as Mode[]).map(m => {
    const r = routes[m];
    const body = r?.ok ? `<b>${fmtMin(r.duration)}</b><span>${fmtDist(r.distance)}${r.uncertainMeters > 0 ? ' · <span class="warn-flag" aria-label="con tratti incerti">⚠</span>' : ''}</span>` : `<b>Non disponibile</b><span>&nbsp;</span>`;
    return `<button class="mode${r?.ok ? '' : ' na'}" data-m="${m}" aria-pressed="${m === mode}"><span>${MODE_LABEL[m]}</span>${body}</button>`;
  }).join('');
  const r = routes[mode];
  const at = departure ?? new Date();
  let body = '';
  if (r?.ok) {
    const uncertain = r.notices.filter(n => n.status === 'uncertain');
    const allowed = r.notices.filter(n => n.status === 'allow');
    body += `<p class="muted small">Arrivo ${fmtTime(new Date(r.arriveAt))} · tempi stimati su velocità medie urbane, senza traffico in tempo reale</p>`;
    if (r.uncertainMeters > 0) body += `<p><b class="uncertain-line">⚠ ${fmtDist(r.uncertainMeters)} su tratti con regole incerte</b> (a trattini gialli sulla mappa). <span class="small muted">Non abbiamo una fonte che dimostri se il tuo veicolo può passare. Prova "Alternativo" o verifica la segnaletica.</span></p>`;
    if (r.snap.destinationMeters > 40) body += `<p class="small">🚶 Ultimi ${fmtDist(r.snap.destinationMeters)} a piedi: la destinazione non è raggiungibile con il veicolo.</p>`;
    if (uncertain.length) body += `<h3 class="small muted">Da verificare</h3>${uncertain.map(n => reasonHtml(n)).join('')}`;
    if (allowed.length) body += `<h3 class="small muted">Passaggi consentiti al tuo veicolo (ma non a tutti)</h3>${allowed.map(n => reasonHtml(n)).join('')}`;
    if (!uncertain.length && !allowed.length) body += `<p class="small muted">Nessuna regola speciale sul percorso per il tuo veicolo a quest'ora.</p>`;
  } else if (r) {
    body += `<p><b>${esc(r.message)}</b></p>${r.blocking.map(b => reasonHtml(b, true)).join('')}`;
    if (r.allowedFrom) body += `<p>Accesso possibile da <b>${esc(fmtWhen(new Date(r.allowedFrom)))}</b>.</p><button class="btn ghost" id="use-allowed">Calcola per quell'orario</button>`;
  }
  sheet.innerHTML = `<div class="grab"></div>
    <div class="row" style="justify-content:space-between"><div style="min-width:0"><h2 style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(dest!.label)}</h2>
    <div class="small muted">Da: ${esc(origin!.label)}</div></div><button class="iconbtn" id="close-route" aria-label="Chiudi">✕</button></div>
    <div class="when small"><span class="muted">Partenza</span><input type="datetime-local" id="dep" value="${toLocalInput(at)}" /><button class="btn ghost" id="dep-now" style="min-height:44px">Adesso</button></div>
    <div class="modes">${tabs}</div>${body}
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="fav" aria-label="Salva questo percorso" title="Salva percorso"><svg class="ico" viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg></button><button class="btn primary" id="go" ${r?.ok ? '' : 'disabled'}>Avvia</button></div>
    <button class="btn ghost" id="sim" style="width:100%;margin-top:8px" ${r?.ok ? '' : 'disabled'}>Simula la guida (senza GPS)</button>`;
  document.documentElement.style.setProperty('--sheet-h', `${sheet.offsetHeight}px`);
  sheet.querySelectorAll<HTMLButtonElement>('.mode').forEach(b => b.onclick = () => { mode = b.dataset.m as Mode; drawRoutes(); renderRouteSheet(); });
  $('close-route').onclick = clearRoute;
  $('go').onclick = () => startNav(false);
  $('sim').onclick = () => startNav(true);
  $('fav').onclick = () => {
    if (!r?.ok) return;
    store.saveRoute({ id: String(Date.now()), name: dest!.label, from: origin!.gps ? null : { name: origin!.label, c: origin!.c }, to: { name: dest!.label, c: dest!.c }, mode, savedAt: new Date().toISOString(), lastKm: r.distance / 1000, lastMin: Math.round(r.duration / 60) });
    toast('Percorso salvato su questo telefono. Lo ritrovi toccando la ricerca.');
  };
  ($('dep') as HTMLInputElement).onchange = e => { const v = (e.target as HTMLInputElement).value; departure = v ? fromLocalInput(v) : null; refreshZones(); computeRoutes(); };
  $('dep-now').onclick = () => { departure = null; refreshZones(); computeRoutes(); };
  const ua = document.getElementById('use-allowed');
  if (ua && r && !r.ok && r.allowedFrom) ua.onclick = () => { departure = new Date(r.allowedFrom!); refreshZones(); computeRoutes(); };
}

function toLocalInput(d: Date) { const t = localTime(d); return `${t.ymd}T${fmtHM(t.minutes)}`; }
function fromLocalInput(v: string): Date {
  // interpreta l'orario come ora di Milano
  const guess = new Date(`${v}:00Z`);
  const t = localTime(guess);
  const diff = (Date.parse(`${t.ymd}T${fmtHM(t.minutes)}:00Z`) - guess.getTime()) / 60000;
  return new Date(guess.getTime() - diff * 60000);
}

function clearRoute() {
  dest = null; routes = {}; setMarker('dest', null, ''); $('sheet').innerHTML = '';
  document.documentElement.style.setProperty('--sheet-h', '0px');
  (map.getSource('routes') as GeoJSONSource)?.setData({ type: 'FeatureCollection', features: [] });
  ($('q') as HTMLInputElement).value = '';
}

/* ---------------- Navigazione ---------------- */
const ARROWS: Record<string, string> = {
  straight: '<path d="M32 56V10M18 24l14-14 14 14"/>', right: '<path d="M16 56V30a8 8 0 0 1 8-8h26M40 12l10 10-10 10"/>', left: '<path d="M48 56V30a8 8 0 0 0-8-8H14M24 12L14 22l10 10"/>',
  'slight-right': '<path d="M22 56V36l22-22M30 12h14v14"/>', 'slight-left': '<path d="M42 56V36L20 14M34 12H20v14"/>',
  'sharp-right': '<path d="M18 10v30a10 10 0 0 0 20 0V20M30 28l8-8 8 8"/>', 'sharp-left': '<path d="M46 10v30a10 10 0 0 1-20 0V20M18 28l8-8 8 8"/>',
  arrive: '<circle cx="32" cy="26" r="10"/><path d="M32 36v20"/>', depart: '<path d="M32 56V10M18 24l14-14 14 14"/>',
};
function speak(t: string) {
  if (!settings.voice || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(t); u.lang = 'it-IT'; u.rate = 1.02; speechSynthesis.speak(u);
}

async function startNav(sim: boolean) {
  const r = routes[mode];
  if (!r?.ok) return;
  if (!sim && !('geolocation' in navigator)) { toast('GPS non disponibile su questo dispositivo: usa la simulazione.'); return; }
  nav = { session: new NavigationSession(r), sim, simM: 0, rerouting: false };
  $('sheet').hidden = true; $('topbar').hidden = true; $('fabs').hidden = true; $('legend').hidden = true;
  $('nav').hidden = false; $('nav-sim').hidden = !sim; $('nav-detour').hidden = !sim;
  $('app').classList.add('navigating'); revealRoute(null);
  updateVoiceBtn();
  try { nav.wake = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<WakeLockSentinel> } }).wakeLock?.request('screen'); } catch { /* opzionale */ }
  map.easeTo({ zoom: 17, duration: 0 });
  if (sim) {
    nav.timer = window.setInterval(simTick, 1000);
  } else {
    // Permesso di posizione richiesto solo ora, alla partenza della navigazione.
    nav.watch = navigator.geolocation.watchPosition(p => onFix([p.coords.latitude, p.coords.longitude], p.coords.accuracy, p.coords.speed),
      e => toast(`Posizione non disponibile (${e.message}). Puoi usare la simulazione.`), { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 });
  }
}

const SIM_SPEED = 8.3; // m/s ≈ 30 km/h, velocità urbana prudente
function simTick() {
  if (!nav) return;
  if (nav.detour?.length) { const p = nav.detour.shift()!; onFix(p, 5, SIM_SPEED); return; }
  if (!Number.isFinite(nav.simM)) return; // in attesa del ricalcolo
  nav.simM += SIM_SPEED;
  onFix(pointAt(nav.session.route, nav.simM), 5, SIM_SPEED);
}

async function onFix(pos: LatLon, accuracy: number, speedMs: number | null) {
  if (!nav) return;
  lastFix = pos;
  const s = nav.session.update({ pos, time: Date.now(), accuracy, speedMs });
  s.speak.forEach(speak);
  setMarker('me', pos, 'marker-me', '<svg viewBox="0 0 28 28"><circle cx="14" cy="14" r="12" fill="#090A0C" stroke="#F2F3F4" stroke-width="2.5"/><path d="M14 6.5 20 20l-6-3.2L8 20z" fill="#F04452"/></svg>');
  map.easeTo({ center: [pos[1], pos[0]], duration: nav.sim ? 900 : 500, easing: t => t });
  renderNav(s.next, s.nextIn, s.remaining, s.remainingTime, s.eta, s.speedKmh, s.zoneAhead);
  if (s.arrived) { setTimeout(() => stopNav('Sei arrivato.'), 2500); return; }
  if (s.needsReroute && !nav.rerouting) {
    nav.rerouting = true;
    $('nav-street').textContent = 'Ricalcolo il percorso…';
    const r = await call<Route | NoRoute>({ type: 'route', req: { from: pos, to: dest!.c, vehicle: profile!, departAt: new Date().toISOString(), mode } });
    if (!nav) return;
    if (r.ok) { nav.session.replace(r); routes = { [mode]: r }; drawRoutes(); nav.simM = 0; nav.detour = undefined; toast(`Percorso ricalcolato: ${fmtDist(r.distance)}, ${fmtMin(r.duration)}`); (window as unknown as { __reroutes: number }).__reroutes = ((window as unknown as { __reroutes: number }).__reroutes ?? 0) + 1; }
    else speak('Non trovo un percorso consentito da qui');
    nav.rerouting = false;
  }
}

function renderNav(next: Maneuver | null, nextIn: number, remaining: number, remTime: number, eta: Date, speed: number | null, zone: { zoneLabel: string; status: string; inMeters: number } | null) {
  const type = next?.type ?? 'straight';
  $('nav-arrow').innerHTML = `<svg viewBox="0 0 64 64">${ARROWS[type] ?? ARROWS.straight}</svg>`;
  $('nav-dist').textContent = next ? fmtDist(nextIn) : '';
  $('nav-street').textContent = next ? maneuverText(next) : 'Prosegui';
  $('nav-eta').textContent = fmtTime(eta);
  $('nav-rem').textContent = fmtDist(remaining);
  $('nav-min').textContent = String(Math.max(1, Math.round(remTime / 60)));
  $('nav-speed').textContent = speed != null ? String(Math.round(speed)) : '--';
  const al = $('nav-alert');
  if (zone) {
    al.hidden = false; al.className = `nav-alert ${zone.status}`;
    al.innerHTML = `${STATUS_ICON[zone.status as 'deny' | 'uncertain' | 'allow']}<span>${esc(zone.zoneLabel)} tra ${fmtDist(zone.inMeters)}: ${zone.status === 'allow' ? 'consentita al tuo veicolo' : zone.status === 'uncertain' ? 'regole incerte' : 'vietata'}</span>`;
  } else al.hidden = true;
}

function updateVoiceBtn() { $('nav-voice').textContent = settings.voice ? '🔊 Voce' : '🔇 Muto'; }

function stopNav(msg?: string) {
  if (!nav) return;
  if (nav.watch != null) navigator.geolocation.clearWatch(nav.watch);
  if (nav.timer) clearInterval(nav.timer);
  nav.wake?.release().catch(() => undefined);
  nav = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  setMarker('me', null, '');
  $('nav').hidden = true; $('sheet').hidden = false; $('topbar').hidden = false; $('fabs').hidden = false;
  $('app').classList.remove('navigating');
  if (msg) toast(msg);
  if (dest) { store.addHistory({ name: dest.label, c: dest.c }); computeRoutes(); }
}

/* ---------------- Profilo, impostazioni, fonti ---------------- */
function seg(name: string, options: [string, string][], value: string) {
  return `<div class="seg" data-name="${name}">${options.map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === value}">${l}</button>`).join('')}</div>`;
}

function openProfile(first = false, asNew = false) {
  const p: VehicleProfile = (!asNew && profile) ? profile : { kind: 'scooter', displacementCc: 125, propulsion: 'benzina', stroke: '4T', euro: null, homologation: null, permits: [] };
  let model = p.model;
  const permitZones = data.zones.filter(z => z.permitBased);
  $('modal-card').innerHTML = `
    <h1>${first ? 'Benvenuto in Moto<em>map</em>' : asNew ? 'Nuovo veicolo' : 'Il tuo veicolo'}</h1>
    <p class="muted">Calcoliamo solo percorsi consentiti a <b>questo</b> veicolo. Se non conosci un dato scegli "Non so": non lo indoviniamo, segnaliamo le regole che ne dipendono come incerte.</p>
    <h3>Modello</h3>
    <div id="model-picked" class="model-picked"></div>
    <div class="field"><label for="msearch">Cerca il tuo modello</label><input id="msearch" type="search" autocomplete="off" placeholder="es. Honda SH 125, Vespa, Piaggio Liberty" /></div>
    <ul id="mresults" class="mresults" hidden></ul>
    <p class="small muted" id="mnote">Il modello serve a riconoscere il tuo mezzo: tipo e cilindrata si compilano da soli se noti. Classe Euro e motore vanno controllati sul libretto, perché lo stesso modello cambia negli anni.</p>
    <div class="field"><label for="nick">Nome nel garage (facoltativo)</label><input id="nick" autocomplete="off" value="${esc(p.nickname ?? '')}" placeholder="es. Lo scooter di tutti i giorni" /></div>
    <h3>Tipo</h3>${seg('kind', [['scooter', 'Scooter'], ['ciclomotore', 'Ciclomotore'], ['moto', 'Moto']], p.kind)}
    <div class="field"><label for="cc">Cilindrata (cc)</label><input id="cc" type="number" inputmode="numeric" min="1" max="3000" value="${p.displacementCc ?? ''}" placeholder="es. 125" /></div>
    <h3>Alimentazione</h3>${seg('propulsion', [['benzina', 'Benzina'], ['elettrico', 'Elettrico'], ['ibrido', 'Ibrido'], ['diesel', 'Diesel']], p.propulsion)}
    <h3>Motore</h3>${seg('stroke', [['4T', '4 tempi'], ['2T', '2 tempi'], ['', 'Non so']], p.stroke ?? '')}
    <h3>Classe Euro</h3>${seg('euro', [['0', '0'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['', 'Non so']], p.euro == null ? '' : String(p.euro))}
    <p class="small muted">La trovi sulla carta di circolazione (campo V.9).</p>
    <h3>Categoria di omologazione (facoltativa)</h3>${seg('homologation', [['L1e', 'L1e ciclomotore'], ['L3e', 'L3e moto'], ['', 'Non so']], p.homologation ?? '')}
    <div class="field"><label for="plate">Targa (facoltativa)</label><input id="plate" autocomplete="off" value="${esc(p.plate ?? '')}" placeholder="Non serve per navigare" />
    <span class="small muted">Resta solo su questo dispositivo e non viene usata per calcolare i percorsi.</span></div>
    <h3>Autorizzazioni ZTL</h3>
    <p class="small muted">Spunta solo le zone per cui hai davvero un'autorizzazione (residente, box, permesso). Dichiarazione tua: l'app non la verifica.</p>
    <div class="permits">${permitZones.map(z => `<label class="check"><input type="checkbox" value="${z.id}" ${p.permits.includes(z.id) ? 'checked' : ''}/> <span>${esc(z.label)}<br><span class="small muted">${esc(z.deroghe ?? '')}</span></span></label>`).join('')}</div>
    ${first ? `<h3>Prima di partire</h3><p class="small">Motomap è un aiuto alla guida, non un parere legale: la segnaletica sul posto prevale sempre. Le regole hanno una fonte e un livello di affidabilità; quando non sappiamo, lo diciamo. I tuoi dati restano su questo dispositivo.</p>` : ''}
    <p class="small" id="perr" role="alert" style="color:var(--text-signal)"></p>
    <button class="btn primary" id="psave">${first ? 'Accetto, inizia' : 'Salva'}</button>
    ${first ? '' : '<button class="btn ghost" id="pclose" style="width:100%;margin-top:8px">Annulla</button>'}`;
  const card = $('modal-card');
  card.querySelectorAll<HTMLElement>('.seg').forEach(s => s.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.onclick = () => { s.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); }));
  const val = (n: string) => card.querySelector<HTMLButtonElement>(`.seg[data-name="${n}"] button[aria-pressed="true"]`)?.dataset.v ?? '';
  $('psave').onclick = () => {
    const cc = ($('cc') as HTMLInputElement).value;
    const np: VehicleProfile = {
      kind: val('kind') as VehicleProfile['kind'], displacementCc: cc ? Number(cc) : null, propulsion: val('propulsion') as VehicleProfile['propulsion'],
      stroke: (val('stroke') || null) as VehicleProfile['stroke'], euro: val('euro') === '' ? null : Number(val('euro')), homologation: (val('homologation') || null) as VehicleProfile['homologation'],
      permits: [...card.querySelectorAll<HTMLInputElement>('.permits input:checked')].map(i => i.value), plate: ($('plate') as HTMLInputElement).value || undefined,
      model, nickname: ($('nick') as HTMLInputElement).value.trim() || undefined,
    };
    const errs = validateProfile(np);
    if (errs.length) { $('perr').textContent = errs.join(' '); return; }
    profile = np; store.saveProfile(np, asNew);
    if (first) { settings.disclaimerAccepted = true; store.saveSettings(settings); }
    $('modal').hidden = true; renderChip(); refreshZones(); if (dest) computeRoutes();
  };
  document.getElementById('pclose')?.addEventListener('click', () => ($('modal').hidden = true));
  // scelta del modello dal catalogo
  const setSeg = (n: string, v: string) => card.querySelectorAll<HTMLButtonElement>(`.seg[data-name="${n}"] button`).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
  const renderPicked = () => {
    $('model-picked').innerHTML = model ? `<div class="vrow selected">${thumbHtml(base(), model.img)}<span><b>${esc(model.name)}</b><small>${esc(model.brand ?? '')}</small>${model.credit ? `<small class="credit">Foto: <a href="${esc(model.credit.url)}" target="_blank" rel="noopener noreferrer">${esc(model.credit.author)}</a>, ${esc(model.credit.license)} · dati Wikidata</small>` : ''}</span><button class="iconbtn" id="mclear" aria-label="Togli modello">✕</button></div>` : '';
    document.getElementById('mclear')?.addEventListener('click', () => { model = undefined; renderPicked(); });
  };
  renderPicked();
  const ms = $('msearch') as HTMLInputElement, mr = $('mresults');
  let found: CatalogModel[] = [];
  ms.oninput = async () => {
    const cat = await loadCatalog(base());
    if (!cat) { mr.hidden = false; mr.innerHTML = '<li class="muted">Catalogo non disponibile su questa versione: compila i campi qui sotto.</li>'; return; }
    found = searchCatalog(cat, ms.value, 30);
    mr.hidden = !ms.value.trim();
    mr.innerHTML = found.length ? found.map((m, i) => `<li data-i="${i}" class="vrow">${thumbHtml(base(), m.img)}<span><b>${esc(m.name)}</b><small>${esc([m.brand, kindLabel(m.kind), m.cc ? m.cc + ' cc' : '', m.from ? (m.to ? `${m.from}–${m.to}` : `dal ${m.from}`) : ''].filter(Boolean).join(' · '))}</small></span></li>`).join('')
      : '<li class="muted">Nessun modello trovato. Puoi compilare i campi a mano.</li>';
    mr.querySelectorAll<HTMLElement>('li[data-i]').forEach(li => li.onclick = () => {
      const m = found[Number(li.dataset.i)];
      model = { id: m.id, name: m.name, brand: m.brand, img: m.img, credit: m.credit };
      setSeg('kind', m.kind);
      if (m.cc) ($('cc') as HTMLInputElement).value = String(m.cc);
      if (m.kind === 'ciclomotore') setSeg('homologation', 'L1e');
      ms.value = ''; mr.hidden = true; renderPicked();
    });
  };
  $('modal').hidden = false;
}

/* Garage: più veicoli, uno attivo */
function openGarage() {
  const g = store.garage();
  $('modal-card').innerHTML = `<h1>Il mio garage</h1>
    <p class="muted">Il percorso si calcola per il veicolo attivo. Tutto resta su questo telefono.</p>
    <ul class="garage">${g.vehicles.map((v, i) => `<li class="vrow${i === g.active ? ' selected' : ''}">${thumbHtml(base(), v.model?.img)}
      <span><b>${esc(v.nickname || (v.model ? v.model.name : describeVehicle(v)))}</b><small>${esc(describeVehicle(v))}</small></span>
      <span class="vactions">${i === g.active ? '<span class="caps">Attivo</span>' : `<button class="btn ghost" data-use="${i}">Usa</button>`}
      <button class="iconbtn" data-edit="${i}" aria-label="Modifica">✎</button>${g.vehicles.length > 1 ? `<button class="iconbtn" data-del="${i}" aria-label="Elimina">✕</button>` : ''}</span></li>`).join('')}</ul>
    <button class="btn ghost" id="g-add" style="width:100%;margin-top:12px">+ Aggiungi un veicolo</button>
    <button class="btn primary" id="g-close" style="margin-top:8px">Fatto</button>`;
  const card = $('modal-card');
  const activate = (i: number) => { const gg = store.garage(); gg.active = i; store.saveGarage(gg); profile = store.profile(); renderChip(); refreshZones(); if (dest) computeRoutes(); };
  card.querySelectorAll<HTMLElement>('[data-use]').forEach(b => b.onclick = () => { activate(Number(b.dataset.use)); openGarage(); });
  card.querySelectorAll<HTMLElement>('[data-edit]').forEach(b => b.onclick = () => { activate(Number(b.dataset.edit)); openProfile(); });
  card.querySelectorAll<HTMLElement>('[data-del]').forEach(b => b.onclick = () => {
    if (b.dataset.armed) { const gg = store.garage(); const i = Number(b.dataset.del); gg.vehicles.splice(i, 1); if (gg.active >= i) gg.active = Math.max(0, gg.active - 1); store.saveGarage(gg); profile = store.profile(); renderChip(); refreshZones(); openGarage(); }
    else { b.dataset.armed = '1'; b.textContent = 'Sicuro?'; }
  });
  $('g-add').onclick = () => openProfile(false, true);
  $('g-close').onclick = () => ($('modal').hidden = true);
  $('modal').hidden = false;
}
const base = () => new URL(import.meta.env.BASE_URL, location.href).href;

function openSettings() {
  $('modal-card').innerHTML = `
    <h1>Impostazioni</h1>
    <button class="btn ghost" id="s-profile" style="width:100%">Il mio garage · ${esc(profile ? (profile.nickname || profile.model?.name || describeVehicle(profile)) : '')}</button>
    <h3>Percorsi salvati</h3>
    ${store.routes().length ? `<ul class="garage">${store.routes().map(r => `<li class="vrow"><span><b>${esc(r.name)}</b><small>${esc(MODE_LABEL[r.mode])} · ${r.from ? 'da ' + esc(r.from.name) : 'dalla tua posizione'} · salvato il ${esc(new Date(r.savedAt).toLocaleDateString('it-IT'))}</small></span><button class="iconbtn" data-rdel="${esc(r.id)}" aria-label="Elimina percorso">✕</button></li>`).join('')}</ul>` : '<p class="small muted">Nessuno. Salvali dal pannello del percorso con il segnalibro.</p>'}
    <h3>Privacy</h3>
    <label class="check"><input type="checkbox" id="s-hist" ${settings.historyEnabled ? 'checked' : ''}/> <span>Ricorda le ultime destinazioni<br><span class="small muted">Solo su questo dispositivo. Puoi spegnerlo quando vuoi.</span></span></label>
    <label class="check"><input type="checkbox" id="s-map" ${settings.detailedMap ? 'checked' : ''}/> <span>Mappa di base dettagliata (OpenFreeMap)<br><span class="small muted">Scarica le tessere della mappa da un server esterno, che vede quale zona stai guardando. Senza, la mappa usa solo dati già nell'app.</span></span></label>
    <p class="small muted">Posizione: chiesta solo quando avvii la navigazione, elaborata sul telefono, mai inviata. Nessun account, nessuna pubblicità, nessun tracciamento.</p>
    <button class="btn danger" id="s-del" style="width:100%">Cancella tutti i miei dati</button>
    <h3>Guida</h3>
    <label class="check"><input type="checkbox" id="s-voice" ${settings.voice ? 'checked' : ''}/> <span>Indicazioni vocali</span></label>
    <h3>Fonti e copertura</h3>
    <p class="small">Copertura: <b>Comune di Milano</b> (circa ${esc(data.meta.bbox.join(', '))}). Dati stradali OSM del ${esc(String(data.meta.extractedAt).slice(0, 10))}.</p>
    <ul class="small">${sourceLinks(data.sources.map(s => s.id))}</ul>
    <p class="small muted">Livelli: <span class="badge b-verified">Verificato</span> letto in un atto del Comune · <span class="badge b-official-dataset">Dato ufficiale</span> open data del Comune, con la sua data · <span class="badge b-secondary">Fonte secondaria</span> stampa o OpenStreetMap · <span class="badge b-uncertain">Incerto</span> fonti in disaccordo o dato mancante.</p>
    <p class="small muted">Non coperti: cantieri e chiusure temporanee, traffico in tempo reale, ZTL non presenti nel dataset del Comune (es. ZTL Isola), deroghe MoVe-In.</p>
    <button class="btn primary" id="s-close">Fatto</button>`;
  const card = $('modal-card');
  $('s-profile').onclick = () => openGarage();
  card.querySelectorAll<HTMLElement>('[data-rdel]').forEach(b => b.onclick = () => { store.deleteRoute(b.dataset.rdel!); openSettings(); });
  ($('s-hist') as HTMLInputElement).onchange = e => { settings.historyEnabled = (e.target as HTMLInputElement).checked; store.saveSettings(settings); };
  ($('s-voice') as HTMLInputElement).onchange = e => { settings.voice = (e.target as HTMLInputElement).checked; store.saveSettings(settings); };
  ($('s-map') as HTMLInputElement).onchange = e => { settings.detailedMap = (e.target as HTMLInputElement).checked; store.saveSettings(settings); location.reload(); };
  $('s-del').onclick = () => { store.deleteAll(); location.reload(); };
  $('s-close').onclick = () => { $('modal').hidden = true; };
  $('modal').hidden = false;
}

function showZone(id: string) {
  const z = data.zones.find(x => x.id === id);
  if (!z || !profile) return;
  call<({ id: string } & Decision)[]>({ type: 'zones', vehicle: profile, at: (departure ?? new Date()).toISOString() }).then(st => {
    const d = st.find(s => s.id === id)!;
    const status = d.status === 'deny' ? 'Vietata ora al tuo veicolo' : d.status === 'uncertain' ? 'Regole incerte per il tuo veicolo' : 'Consentita ora al tuo veicolo';
    $('modal-card').innerHTML = `<h1>${esc(z.label)}</h1><p class="row" style="gap:8px">${STATUS_ICON[d.status]}<b>${status}</b> <span class="small muted">· ${esc(fmtWhen(departure ?? new Date()))}</span></p>
      ${d.reasons.map(r => reasonHtml(r)).join('') || '<p class="small muted">Nessuna regola di questa zona riguarda il tuo veicolo in questo momento.</p>'}
      ${z.ordinanza ? `<p class="small">Ordinanza: ${esc(z.ordinanza)}</p>` : ''}${z.deroghe ? `<p class="small">Deroghe (testo del Comune): "${esc(z.deroghe)}"</p>` : ''}${z.note ? `<p class="small">Note: ${esc(z.note)}</p>` : ''}
      <button class="btn primary" id="zclose">Chiudi</button>`;
    $('zclose').onclick = () => ($('modal').hidden = true);
    $('modal').hidden = false;
  });
}

function renderChip() {
  const chip = $('vehicle-chip');
  chip.innerHTML = profile ? `${profile.model ? thumbHtml(base(), profile.model.img, 'mini') : ''}<span>${esc(profile.nickname || profile.model?.name || describeVehicle(profile))}</span>` : 'Configura il veicolo';
}

/* ---------------- Avvio ---------------- */
async function main() {
  applyTheme();
  const base = new URL(import.meta.env.BASE_URL, location.href).href;
  const intro = startIntro($('loading'), base, { center: [START_VIEW.center[1], START_VIEW.center[0]], zoom: START_VIEW.zoom });
  introRef = intro;
  intro.setProgress(0.85);
  data = await call<InitData>({ type: 'init', base });
  initMap();
  await intro.done(new Promise(r => map.once('idle', r)));
  renderChip();
  if (!profile || !settings.disclaimerAccepted) openProfile(true);
  const q = $('q') as HTMLInputElement;
  q.oninput = () => search(q.value);
  q.onfocus = () => { if (!q.value) showSaved(); };
  $('btn-settings').onclick = openSettings;
  $('vehicle-chip').onclick = () => openGarage();
  $('btn-legend').onclick = () => { $('legend').hidden = !$('legend').hidden; };
  $('btn-locate').onclick = () => {
    if (!('geolocation' in navigator)) { toast('Posizione non disponibile.'); return; }
    navigator.geolocation.getCurrentPosition(p => {
      const c: LatLon = [p.coords.latitude, p.coords.longitude];
      const [a, b, cc, d] = data.meta.bbox;
      if (c[0] < a || c[0] > cc || c[1] < b || c[1] > d) { toast('Sei fuori dall\'area coperta (Comune di Milano). Uso una partenza di prova.'); return; }
      origin = { c, label: 'La tua posizione', gps: true }; setMarker('origin', c, 'marker-origin'); map.easeTo({ center: [c[1], c[0]], zoom: 15.5 });
      if (dest) computeRoutes();
    }, e => toast(`Posizione non disponibile: ${e.message}`), { enableHighAccuracy: true, timeout: 10000 });
  };
  $('nav-stop').onclick = () => { const b = $('nav-stop'); if (b.dataset.armed) stopNav(); else { b.dataset.armed = '1'; b.textContent = 'Tocca ancora'; setTimeout(() => { delete b.dataset.armed; b.textContent = 'Termina'; }, 2500); } };
  $('nav-voice').onclick = () => { settings.voice = !settings.voice; store.saveSettings(settings); updateVoiceBtn(); };
  $('nav-detour').onclick = async () => {
    if (!nav) return;
    const pts = await call<LatLon[]>({ type: 'detour', edges: nav.session.route.edges, progress: nav.simM });
    if (pts.length) { nav.detour = pts; nav.simM = Number.POSITIVE_INFINITY; toast('Simulo una svolta sbagliata: il percorso verrà ricalcolato.'); } else toast('Nessuna traversa adatta qui, riprova più avanti.');
  };
  setInterval(() => { if (!nav && !departure) refreshZones(); }, 60000);
}
let introRef: ReturnType<typeof startIntro> | null = null;
main().catch(e => { const msg = `Errore nel caricamento dei dati: ${String(e.message ?? e)}`; if (introRef) introRef.fail(msg); else $('loading').textContent = msg; });
void lastFix;
