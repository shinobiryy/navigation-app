// The shape of the land: relief on the map, and the height of the road along a day.
import type { DataDrivenPropertyValueSpecification, Map as MapView, RasterDEMSourceSpecification } from 'maplibre-gl';
import { cumulative, type LngLat } from './nav';
import { legShape } from './plan';
import type { Day } from './ride';

const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
/** About 73 m per pixel here: enough for mountain roads, and only a few small pictures per day. */
const ZOOM = 11;
/** One point every 250 m or so on the longest day, so that no pass is stepped over. */
const POINTS = 1600;

export interface Profile {
  /** Kilometres from the start of the day, height in metres, and position, for evenly spaced points. */
  km: number[];
  height: number[];
  pos: LngLat[];
  total: number;
  stops: { id: string; km: number; height: number }[];
  top: { km: number; height: number };
}

const tiles = new Map<string, Promise<Uint8ClampedArray>>();
function tile(x: number, y: number) {
  const key = `${x}/${y}`;
  if (!tiles.has(key)) {
    const load = (async () => {
      const res = await fetch(TILES.replace('{z}', String(ZOOM)).replace('{x}', String(x)).replace('{y}', String(y)), { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`Heights ${res.status}`);
      const image = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, 256, 256).data;
    })();
    load.catch(() => tiles.delete(key));
    tiles.set(key, load);
  }
  return tiles.get(key)!;
}
async function heightAt([lng, lat]: LngLat): Promise<number> {
  const n = 2 ** ZOOM * 256;
  const r = (lat * Math.PI) / 180;
  const px = Math.floor(((lng + 180) / 360) * n);
  const py = Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n);
  const data = await tile(px >> 8, py >> 8);
  const i = ((py & 255) * 256 + (px & 255)) * 4;
  return Math.max(0, data[i] * 256 + data[i + 1] + data[i + 2] / 256 - 32768);
}

/** Kilometres ridden when each stop is reached, from the first stop or, on later days, from the last stop of the day before. */
export function stopKm(day: Day): number[] {
  let km = 0;
  return day.stops.map((s) => {
    const shape = legShape(s.id);
    if (shape.length) km += cumulative(shape).at(-1)! / 1000;
    return km;
  });
}

export async function profileOf(day: Day): Promise<Profile> {
  // Read before waiting for the heights: the plan can change in the meantime.
  const ends = stopKm(day);
  const shape = day.stops.flatMap((s) => legShape(s.id));
  const cum = cumulative(shape);
  const total = cum.at(-1)!;
  if (!total) throw new Error('This day has no road yet');
  const pos: LngLat[] = [];
  const km: number[] = [];
  for (let i = 0, k = 0; i < POINTS; i++) {
    const at = (total * i) / (POINTS - 1);
    while (k < shape.length - 2 && cum[k + 1] < at) k++;
    const t = Math.min(1, (at - cum[k]) / (cum[k + 1] - cum[k] || 1));
    pos.push([shape[k][0] + t * (shape[k + 1][0] - shape[k][0]), shape[k][1] + t * (shape[k + 1][1] - shape[k][1])]);
    km.push(at / 1000);
  }
  const raw = await Promise.all(pos.map(heightAt));
  // A road cut into a slope wobbles between pixels, so take the middle of five.
  const height = raw.map((_, i) => raw.slice(Math.max(0, i - 2), i + 3).sort((a, b) => a - b)[Math.min(2, i, raw.length - 1 - i)]);
  const at = height.indexOf(Math.max(...height));
  // The same smoothed heights as the drawing, so that a stop can never be above the highest point.
  const heights = ends.map((k) => height[Math.round((k / (total / 1000)) * (POINTS - 1))]);
  return { km, height, pos, total: total / 1000, stops: day.stops.map((s, i) => ({ id: s.id, km: ends[i], height: heights[i] })), top: { km: km[at], height: height[at] } };
}

/** Rice plains, foothills, pine forest and bare ridge. */
export const LAND = {
  light: [[0, '#dfe6c4'], [150, '#c6d8a6'], [600, '#94ba83'], [1300, '#5f9270'], [2000, '#6f8f7d'], [2600, '#b9b6a0'], [2900, '#ebe6d8']],
  dark: [[0, '#16221d'], [150, '#1a2c23'], [600, '#1f3d2e'], [1300, '#28523f'], [2000, '#3a6350'], [2600, '#6a7768'], [2900, '#99a094']],
} as const;

export type Base = 'satellite' | 'terrain' | 'map';
/** How much taller the mountains are drawn than they are. */
export const TILT = 1.5;

/** The colours a style came with, to go back to after satellite view. */
let own = new Map<string, unknown>();
const from = (l: object) => ('source-layer' in l ? l['source-layer'] : '');

/** Adds the satellite pictures and the relief under the roads and names. Run once for every new style. */
export function addBases(map: MapView, dark: boolean) {
  own = new Map();
  const heights: RasterDEMSourceSpecification = { type: 'raster-dem', tiles: [TILES], tileSize: 256, maxzoom: 13, encoding: 'terrarium', attribution: 'Heights: Terrain Tiles, Mapzen' };
  map.addSource('heights', heights);
  map.addSource('ground', heights);
  map.addSource('satellite', { type: 'raster', tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg'], tileSize: 256, maxzoom: 14,
    attribution: '<a href="https://cloudless.eox.at">Sentinel-2 cloudless 2024</a> by EOX (modified Copernicus Sentinel data 2024), CC BY-NC-SA 4.0' });
  const layers = map.getStyle().layers;
  const water = layers.find((l) => from(l) === 'water' || from(l) === 'waterway')?.id;
  const road = layers.find((l) => from(l) === 'transportation')?.id;
  const ramp = ['interpolate', ['linear'], ['elevation'], ...LAND[dark ? 'dark' : 'light'].flat()] as unknown as DataDrivenPropertyValueSpecification<string>;
  map.addLayer({ id: 'land', type: 'color-relief', source: 'heights', layout: { visibility: 'none' }, paint: { 'color-relief-color': ramp as never, 'color-relief-opacity': dark ? 0.9 : 0.85 } }, water);
  map.addLayer({ id: 'shade', type: 'hillshade', source: 'heights', layout: { visibility: 'none' }, paint: {
    'hillshade-exaggeration': 0.55, 'hillshade-illumination-direction': 320, 'hillshade-shadow-color': dark ? '#000000' : '#1d3b33', 'hillshade-highlight-color': dark ? '#6f9a86' : '#fffbe8', 'hillshade-accent-color': dark ? '#07110d' : '#456b58',
  } }, water);
  map.addLayer({ id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' }, paint: { 'raster-brightness-min': 0.1, 'raster-contrast': -0.08, 'raster-saturation': -0.08, 'raster-fade-duration': 200 } }, road);
}

/** Shows one kind of map. Names and roads are redrawn so they can be read on it. */
export function showBase(map: MapView, base: Base, dark: boolean) {
  const see = (id: string, on: boolean) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  see('land', base === 'terrain');
  see('shade', base === 'terrain');
  see('satellite', base === 'satellite');
  const paint = (id: string, name: 'background-color' | 'fill-color' | 'fill-opacity' | 'line-color' | 'line-opacity' | 'text-color' | 'text-halo-color' | 'text-halo-width', value: unknown) => {
    const key = `${id} ${name}`;
    if (!own.has(key)) own.set(key, map.getPaintProperty(id, name));
    map.setPaintProperty(id, name, (value === null ? own.get(key) : value) as never);
  };
  const photo = base === 'satellite';
  let under = true;
  for (const l of map.getStyle().layers) {
    if (l.id === 'satellite') under = false;
    // Where a picture has not arrived yet, dark ground shows instead of the pale map.
    if (l.type === 'background') paint(l.id, 'background-color', photo ? '#1b2a22' : null);
    if (under && l.type === 'fill') {
      if (from(l) === 'water') paint(l.id, 'fill-color', photo ? '#1a2a3a' : null);
      else paint(l.id, 'fill-opacity', photo ? 0 : null);
    }
    if (l.type === 'line' && from(l) === 'transportation') {
      // The dark map draws its roads almost black, which is hard to read on a ride before sunrise.
      paint(l.id, 'line-color', photo ? '#ffffff' : !dark ? null : /casing/.test(l.id) ? '#0d1714' : /motorway|trunk|primary|major/.test(l.id) ? '#94a79f' : '#667a72');
      paint(l.id, 'line-opacity', photo ? (/casing|path|service|minor|rail/.test(l.id) ? 0 : 0.3) : null);
    }
    if ((l.type === 'fill' || l.type === 'fill-extrusion') && from(l) === 'building') see(l.id, !photo);
    if (l.type === 'symbol' && l.layout?.['text-field']) {
      const light = photo || dark;
      paint(l.id, 'text-color', light ? '#ffffff' : null);
      paint(l.id, 'text-halo-color', light ? (photo ? '#0b1a14c0' : '#0a100e') : null);
      paint(l.id, 'text-halo-width', light ? 1.3 : null);
    }
  }
}
export const setTilt = (map: MapView, on: boolean) => map.setTerrain(on ? { source: 'ground', exaggeration: TILT } : null);
