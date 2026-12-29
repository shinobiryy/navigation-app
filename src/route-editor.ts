// A full-screen map in the admin panel for dragging a day's road to another way.
import { LngLatBounds, Map as MapView, Marker, type GeoJSONSource } from 'maplibre-gl';
import { h } from './dom';
import { cumulative, decodeShape, formatDuration, matchRoute, type LngLat } from './nav';
import type { Stop } from './ride';
import { RoadError, type Leg } from './roads';

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
/** Each point is another request for every rider's phone, so there is a limit for one road. */
const MOST_POINTS = 6;
/** Pixels between the points offered along the road. */
const SPACING = 80;

/** A copy of the points with one put in, moved or taken out. */
const withPoint = (via: LngLat[], index: number, remove: number, ...add: LngLat[]) => [...via.slice(0, index), ...add, ...via.slice(index + remove)];

export interface RouteEdit {
  title: string;
  color: string;
  /** In riding order. The road to the first one is not shown. */
  stops: Stop[];
  firstNumber: number;
  roadTo(stop: Stop): Leg | null;
  totals(): [string, string][];
  /** Finds the road through these points and puts it in the draft, unless it is no longer wanted. */
  change(stop: Stop, via: LngLat[], stillWanted: () => boolean): Promise<void>;
  restore(stop: Stop, via?: LngLat[], ride?: number): void;
  closed(): void;
}

export function editRoute(edit: RouteEdit) {
  const dialog = document.getElementById('route-editor') as HTMLDialogElement;
  const mapBox = h('div', { class: 'route-map' });
  const facts = h('dl', { class: 'facts' });
  const status = h('p', { class: 'status', role: 'status' });
  const undoButton = h('button', { type: 'button', onclick: undo }, 'Undo') as HTMLButtonElement;
  const doneButton = h('button', { type: 'button', class: 'primary', onclick: () => dialog.close() }, 'Done') as HTMLButtonElement;
  dialog.replaceChildren(
    h('header', {}, h('h1', {}, `${edit.title} route`), h('p', {}, 'Drag a white point to another road. Tap a yellow point to remove it. Zoom in for more points.')),
    mapBox,
    h('footer', {}, facts, h('div', {}, status, h('div', { class: 'actions' }, undoButton, doneButton))));
  dialog.style.setProperty('--day', edit.color);
  dialog.showModal();

  const history: { stop: Stop; via?: LngLat[]; ride?: number }[] = [];
  let working = false;
  let closed = false;
  let droppedAt = 0;

  const say = (text: string, bad = false) => {
    status.textContent = text;
    status.classList.toggle('error', bad);
  };

  // ---------- Map ----------

  /** A road with the distance to each of its points, worked out once for each version of it. */
  const measured = new Map<string, { shape: LngLat[]; cum: number[] }>();
  function shapeTo(stop: Stop) {
    const leg = edit.roadTo(stop)!;
    let m = measured.get(leg.key);
    if (!m) {
      const shape = decodeShape(leg.shape);
      measured.set(leg.key, (m = { shape, cum: cumulative(shape) }));
    }
    return m;
  }
  const roads = edit.stops.slice(1);

  const bounds = new LngLatBounds();
  for (const s of edit.stops) bounds.extend(s.pos);
  for (const s of roads) for (const p of shapeTo(s).shape) bounds.extend(p);
  const map = new MapView({ container: mapBox, style: MAP_STYLE, bounds, fitBoundsOptions: { padding: { top: 45, left: 45, right: 45, bottom: 85 } }, dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true } });
  map.touchZoomRotate.disableRotation();
  map.on('error', (e) => console.warn('Map:', e.error?.message));
  let ready = false;
  map.on('style.load', () => {
    const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    const empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } as const;
    map.addSource('roads', empty);
    map.addSource('pull', empty);
    map.addLayer({ id: 'roads-edge', type: 'line', source: 'roads', layout, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
    map.addLayer({ id: 'roads-line', type: 'line', source: 'roads', layout, paint: { 'line-color': edit.color, 'line-width': 5 } });
    map.addLayer({ id: 'pull-line', type: 'line', source: 'pull', layout, paint: { 'line-color': '#14231f', 'line-width': 3, 'line-dasharray': [1, 2] } });
    ready = true;
    drawRoads();
  });
  const setLines = (source: string, lines: LngLat[][]) => {
    if (ready) map.getSource<GeoJSONSource>(source)!.setData({
      type: 'FeatureCollection',
      features: lines.map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } })),
    });
  };
  const drawRoads = () => setLines('roads', roads.map((s) => shapeTo(s).shape));

  edit.stops.forEach((s, i) => {
    const element = h('div', { class: 'stop-pin' }, String(edit.firstNumber + i));
    element.style.background = edit.color;
    new Marker({ element }).setLngLat(s.pos).addTo(map);
  });

  // ---------- Points ----------

  let handles: Marker[] = [];
  function addHandle(stop: Stop, pos: LngLat, index: number, fixed: boolean) {
    const element = h('button', { type: 'button', class: fixed ? 'handle fixed' : 'handle', 'aria-label': fixed ? `Remove this point on the road to ${stop.name}` : `Drag to change the road to ${stop.name}` });
    const marker = new Marker({ element, draggable: true }).setLngLat(pos).addTo(map);
    const via = stop.via ?? [];
    const before = via[index - 1] ?? edit.stops[edit.stops.indexOf(stop) - 1].pos;
    const after = via[fixed ? index + 1 : index] ?? stop.pos;
    const here = (): LngLat => {
      const { lng, lat } = marker.getLngLat();
      return [+lng.toFixed(6), +lat.toFixed(6)];
    };
    marker.on('drag', () => setLines('pull', [[before, here(), after]]));
    marker.on('dragend', () => {
      droppedAt = Date.now();
      change(stop, withPoint(via, index, fixed ? 1 : 0, here()));
    });
    // The press that ends a drag must not also remove the point.
    if (fixed) element.addEventListener('click', () => {
      if (Date.now() - droppedAt > 400) change(stop, withPoint(via, index, 1));
    });
    handles.push(marker);
  }

  /** Yellow points where the road was fixed, and white ones to pull, spread evenly over what is on screen. */
  function placeHandles() {
    for (const m of handles) m.remove();
    handles = [];
    if (working || closed) return;
    const { clientWidth: width, clientHeight: height } = mapBox;
    const taken = edit.stops.map((s) => map.project(s.pos));
    for (const s of roads) (s.via ?? []).forEach((v, i) => {
      taken.push(map.project(v));
      addHandle(s, v, i, true);
    });
    for (const s of roads) {
      const via = s.via ?? [];
      if (via.length >= MOST_POINTS) continue;
      const { shape, cum } = shapeTo(s);
      let furthest = 0;
      const viaAlong = via.map((v) => (furthest = Math.max(furthest, matchRoute({ shape, cum, steps: [], km: 0, seconds: 0 }, v, -Infinity).along)));
      let a = map.project(shape[0]);
      let next = SPACING / 2;
      for (let i = 1; i < shape.length; i++) {
        const b = map.project(shape[i]);
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        for (; next <= length; next += SPACING) {
          const t = next / length;
          const [x, y] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
          if (x < 20 || y < 20 || x > width - 20 || y > height - 20 || taken.some((p) => Math.hypot(p.x - x, p.y - y) < 38)) continue;
          const along = cum[i - 1] + (cum[i] - cum[i - 1]) * t;
          const p = map.unproject([x, y]);
          taken.push(map.project(p));
          addHandle(s, [p.lng, p.lat], viaAlong.filter((v) => v < along).length, false);
        }
        next -= length;
        a = b;
      }
    }
  }
  map.on('moveend', placeHandles);
  map.on('resize', placeHandles);

  function show() {
    facts.replaceChildren(...edit.totals().map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
    undoButton.disabled = working || !history.length;
    doneButton.disabled = working;
    setLines('pull', []);
    drawRoads();
    placeHandles();
  }

  // ---------- Changes ----------

  const signed = (n: number, text: string) => `${n < 0 ? '−' : '+'}${text}`;
  function difference(stop: Stop, old: { km: number; seconds: number }) {
    const leg = edit.roadTo(stop)!;
    const km = Math.round((leg.km - old.km) * 10) / 10;
    const seconds = leg.seconds - old.seconds;
    return `${signed(km, `${Math.abs(km)} km`)}, ${Math.abs(seconds) < 30 ? 'same time' : signed(seconds, formatDuration(Math.abs(seconds)))}`;
  }

  async function change(stop: Stop, via: LngLat[]) {
    if (working) return;
    const was = { stop, via: stop.via, ride: stop.ride };
    const leg = edit.roadTo(stop)!;
    const old = { km: leg.km, seconds: stop.ride !== undefined ? stop.ride * 60 : leg.seconds };
    working = true;
    for (const m of handles) m.setDraggable(false);
    undoButton.disabled = doneButton.disabled = true;
    say(`Finding the road to ${stop.name}…`);
    let text = '';
    let bad = false;
    try {
      await edit.change(stop, via, () => !closed);
      if (closed) return;
      history.push(was);
      text = `Road to ${stop.name}: ${difference(stop, old)}.${was.ride !== undefined ? ' The riding time you typed was replaced.' : ''}`;
    } catch (e) {
      if (closed) return;
      if (!(e instanceof RoadError)) console.error(e);
      text = e instanceof RoadError ? e.message : 'Something went wrong. Try again.';
      bad = true;
    }
    working = false;
    say(text, bad);
    show();
  }

  function undo() {
    const last = history.pop();
    if (!last) return;
    edit.restore(last.stop, last.via, last.ride);
    say(`Undone. The road to ${last.stop.name} is as it was.`);
    show();
  }

  dialog.addEventListener('close', () => {
    closed = true;
    map.remove();
    dialog.replaceChildren();
    edit.closed();
  }, { once: true });
  show();
}
