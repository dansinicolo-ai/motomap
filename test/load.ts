import { readFileSync } from 'node:fs';
import { buildGraph, prepareZones, type CuratedRule, type Graph, type OsmExtract, type Zone } from '../src/engine';

let cached: { g: Graph; curated: CuratedRule[] } | null = null;
export function loadMilano() {
  if (cached) return cached;
  const x = JSON.parse(readFileSync('public/data/milano-centro.osm.json', 'utf8')) as OsmExtract;
  const zones = prepareZones((JSON.parse(readFileSync('public/data/zones-milano.json', 'utf8')) as { zones: Zone[] }).zones);
  const curated = (JSON.parse(readFileSync('public/data/rules-milano.json', 'utf8')) as { rules: CuratedRule[] }).rules;
  cached = { g: buildGraph(x, zones), curated };
  return cached;
}
