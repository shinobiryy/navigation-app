import 'maplibre-gl/dist/maplibre-gl.css';
import '@fontsource-variable/google-sans';
import './style.css';
import { AttributionControl, LngLatBounds, Map as MapView, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  OffRoute, formatDistance, formatDuration, hasArrived, matchRoute, metres, progress, viasAhead,
  type Fix, type LngLat, type Match, type Route,
} from './nav';
import { FriendlyError, PHILIPPINES, findRoute, searchPlaces, type Place } from './services';
import { icons, stepIcon } from './icons';
import { loadDone, loadLead, storeDone, storeLead } from './saved';
import type { Day, Stop } from './ride';
import { DAYS, PEOPLE, STOPS, clockText, dateText, legShape, legTo, planMinutes, hasLeft, minutesInto, setPlan, timetable as planTimes, type Lead, type Row } from './plan';
import { h } from './dom';
import { loadPlan, watchPlan, type Plan } from './sync';
import { setUpAdmin } from './admin';
import { face } from './face';
import { MAP_STYLE } from './route-editor';
import { addBases, profileOf, setTilt, showBase, type Base, type Profile } from './relief';
import { openTour, tourSeconds } from './tour';
import { makeProfile } from './profile';
import { checkNow, watchUpdates } from './update';

setWorkerUrl(workerUrl);

// Light or dark, as the phone is set. It can change on its own at night, while the app is open.
const night = matchMedia('(prefers-color-scheme: dark)');
const setTheme = () => {
  document.documentElement.dataset.theme = night.matches ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', night.matches ? '#0a100e' : '#0b5d4e');
};
setTheme();
night.addEventListener('change', setTheme);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $('panel');
const content = $('content');
const query = $<HTMLInputElement>('query');
const backButton = $('back');
const locateButton = $('locate');
const message = $('message');
const foldButton = $('fold');

const kept = loadPlan();
if (kept) setPlan(kept.days, kept.legs, kept.people);
let planVersion = kept?.version ?? 0;

type View = 'home' | 'place' | 'route' | 'nav';
let view: View = 'home';
let target: Place | null = null;
/** null means "my location". */
let start: Place | null = null;
let pickingStart = false;
type Tab = 'ride' | 'itinerary' | 'people';
let tab: Tab = 'ride';
let done = loadDone();
const nextStop = () => STOPS.find((s) => !done.includes(s.id)) ?? null;
const dayOf = (stop: Stop) => DAYS.findIndex((d) => d.stops.includes(stop));
let day = Math.max(0, DAYS.findIndex((d) => d.stops.some((s) => s === nextStop())));
const stopFor = (place: Place | null) => STOPS.find((s) => s.id === place?.id) ?? null;
/** The road from the rider to the first stop, drawn before the ride starts. */
let approach: Route | null = null;
let approachNote = '';
const leadKey = () => `${DAYS[0].date} ${STOPS[0].pos.join()}`;
/** How long that road takes. Every time on day 1 depends on it, so without it they are not shown. */
let lead: Lead | null = loadLead(leadKey());
const timetable = (d: Day) => planTimes(d, d === DAYS[0] ? lead : null);
const timesKnown = (d: Day) => d !== DAYS[0] || !!lead;
const timeAt = (d: Day, minutes: number, text = clockText) => (timesKnown(d) ? text(minutes) : '–');
let route: Route | null = null;
let routeError = '';
let fix: Fix | null = null;
/** Metres per second from the phone, or null when it cannot tell. */
let speed: number | null = null;
let locationProblem = '';

// ---------- Messages ----------

let messageTimer = 0;
function say(text: string, ms = 6000) {
  clearTimeout(messageTimer);
  message.textContent = text;
  message.hidden = !text;
  if (text && ms) messageTimer = window.setTimeout(() => say(''), ms);
}
const explain = (e: unknown) => {
  if (e instanceof FriendlyError) return e.message;
  console.error(e);
  return 'Something went wrong. Try again.';
};

// ---------- Map ----------

const DARK_STYLE = 'https://tiles.openfreemap.org/styles/dark';
const isDark = () => document.documentElement.dataset.theme === 'dark';
/** On a phone the map is too low for a tilted view of a whole day, so there it starts flat. */
let base: Base = 'terrain';
try {
  const kept = localStorage.getItem('navigation-app.map');
  if (kept === 'satellite' || kept === 'map') base = kept;
} catch {
  // Storage is blocked. The usual map is shown.
}
let touring = false;
/** The flight always starts on satellite pictures. While riding they are too blurry for streets, so the drawn map is used. */
const drawBase = () => showBase(map, view === 'nav' && base === 'satellite' ? 'map' : base, isDark());
let tilted = matchMedia('(min-width: 760px)').matches;
const map = new MapView({
  container: 'map',
  style: isDark() ? DARK_STYLE : MAP_STYLE,
  maxPitch: 65,
  bounds: [[119.9, 14.4], [121.9, 17.3]],
  maxBounds: [[PHILIPPINES[0] - 5, PHILIPPINES[1] - 5], [PHILIPPINES[2] + 5, PHILIPPINES[3] + 5]],
  attributionControl: false,
});
map.addControl(new AttributionControl({ compact: true, customAttribution: 'Search: Photon | Routes: Valhalla, FOSSGIS' }), 'bottom-right');

// The sources fold into the (i) button after a while, because they cover much of a small map.
setTimeout(() => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'), 6000);

let mapReady = false;
map.on('style.load', () => {
  mapReady = true;
  addBases(map, isDark());
  drawBase();
  setTilt(map, touring || tilted);
  map.addSource('plan', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  map.addLayer({ id: 'plan-edge', type: 'line', source: 'plan', layout, paint: { 'line-color': isDark() ? '#06110d' : '#ffffff', 'line-width': 9 } });
  map.addLayer({ id: 'plan-line', type: 'line', source: 'plan', filter: ['!', ['get', 'approach']], layout, paint: { 'line-color': ['get', isDark() ? 'bright' : 'color'], 'line-width': 5 } });
  map.addLayer({ id: 'approach-line', type: 'line', source: 'plan', filter: ['get', 'approach'], layout, paint: { 'line-color': '#1657d9', 'line-width': 4, 'line-dasharray': [0.5, 2] } });
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout, paint: { 'line-color': '#ffffff', 'line-width': 11 } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout, paint: { 'line-color': '#1657d9', 'line-width': 7 } });
  drawRoute();
  drawPlan();
});
map.on('error', (e) => {
  console.warn('Map:', e.error?.message);
  if (!mapReady) say('The map could not load. Check your connection and reload the page.', 0);
});

const pin = new Marker({ color: '#c8321f' });
const startPin = new Marker({ color: '#0b5d4e' });
const meDot = h('div', { class: 'me' });
const me = new Marker({ element: meDot });

function showMarker(marker: Marker, pos: LngLat | null) {
  if (pos) marker.setLngLat(pos).addTo(map);
  else marker.remove();
}

function drawRoute() {
  if (!mapReady) return;
  map.getSource<GeoJSONSource>('route')!.setData({
    type: 'FeatureCollection',
    features: route
      ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: route.shape } }]
      : [],
  });
}

const DAY_COLORS = ['#0b7a5e', '#b5460f', '#6a3fb5', '#a3245f'];
const DAY_BRIGHT = ['#5fd3ab', '#ff9d61', '#c3a2ff', '#ff94bd'];
const dayColor = (i: number) => DAY_COLORS[i % DAY_COLORS.length];
const makeMarkers = () => STOPS.map((stop, i) => {
  const element = h('button', { type: 'button', class: 'stop-pin sign-pin', 'aria-label': `Stop ${i + 1}: ${stop.name}`, onclick: (e: Event) => {
    e.stopPropagation();
    if (view === 'home' && !pickingStart || view === 'place') openStop(stop);
  } }, String(i + 1));
  element.style.setProperty('--day', dayColor(dayOf(stop)));
  return new Marker({ element, anchor: 'bottom' }).setLngLat(stop.pos);
});
let stopMarkers = makeMarkers();

/** The chosen day's roads and stops. Hidden while a single route is on the map. */
function drawPlan() {
  if (mapReady) drawBase();
  const show = view === 'home' || view === 'place';
  STOPS.forEach((stop, i) => {
    if (show && dayOf(stop) === day) stopMarkers[i].addTo(map);
    else stopMarkers[i].remove();
    stopMarkers[i].getElement().classList.toggle('done', done.includes(stop.id));
  });
  if (!mapReady) return;
  const line = (coordinates: LngLat[], isApproach: boolean) => ({
    type: 'Feature' as const, properties: { approach: isApproach, color: dayColor(day), bright: DAY_BRIGHT[day % DAY_BRIGHT.length] }, geometry: { type: 'LineString' as const, coordinates },
  });
  const lines = show ? DAYS[day].stops.filter((s) => legTo(s.id)).map((s) => line(legShape(s.id), false)) : [];
  if (show && day === 0 && approach) lines.push(line(approach.shape, true));
  map.getSource<GeoJSONSource>('plan')!.setData({ type: 'FeatureCollection', features: lines });
}

/** Set once the rider pans or zooms, so that folding the panel leaves their view alone. */
let mapMoved = false;
function fitDay() {
  mapMoved = false;
  const bounds = new LngLatBounds();
  for (const s of DAYS[day].stops) for (const p of [s.pos, ...legShape(s.id)]) bounds.extend(p);
  if (day === 0 && approach) for (const p of approach.shape) bounds.extend(p);
  map.fitBounds(bounds, { padding: clearSpace(), duration: 700, pitch: tilted ? 42 : 0, bearing: 0 });
}

const wide = matchMedia('(min-width: 760px)');

// ---------- Height of the road ----------

const roadDot = new Marker({ element: h('div', { class: 'road-dot' }) });
const profile = makeProfile((pos) => showMarker(roadDot, pos));
const profiles = new Map<string, Profile>();
let profileKey = '';
// Heights that were still loading for an old plan must not be shown for the new one.
const keyOf = (d: Day) => `${planVersion}:` + d.stops.map((s) => legTo(s.id)?.key ?? s.id).join();
/** The stop closest to the highest point, when the road there is really near it. */
function topStop(p: Profile) {
  const s = p.stops.reduce((a, b) => (Math.abs(b.km - p.top.km) < Math.abs(a.km - p.top.km) ? b : a));
  return Math.abs(s.km - p.top.km) < 8 ? `near ${STOPS.find((x) => x.id === s.id)?.name}` : `at ${Math.round(p.top.km)} km`;
}
async function profileFor(d: Day) {
  const key = keyOf(d);
  if (!profiles.has(key)) profiles.set(key, await profileOf(d));
  return profiles.get(key)!;
}
async function showProfile() {
  const d = DAYS[day];
  const key = keyOf(d);
  if (key === profileKey) return;
  profileKey = key;
  profile.show(null);
  try {
    await profileFor(d);
  } catch (e) {
    console.warn(e);
    if (key === profileKey) {
      profile.show(null, 1, '', 'Could not load. The rest of the app still works.');
      profileKey = '';
    }
    return;
  }
  if (key !== profileKey) return;
  const p = profiles.get(key)!;
  profile.show(p, STOPS.indexOf(d.stops[0]) + 1, topStop(p));
  refreshTimes();
}
const metresUp = (m: number) => `${(Math.round(m / 10) * 10).toLocaleString('en-US')} m`;
function placeProfile() {
  profile.root.classList.toggle('in-strip', wide.matches);
  $('strip').hidden = !(wide.matches && view === 'home' && !pickingStart && tab !== 'people');
  if (wide.matches) $('strip').replaceChildren(profile.root);
  profile.root.style.setProperty('--road', isDark() ? DAY_BRIGHT[day % DAY_BRIGHT.length] : dayColor(day));
}
wide.addEventListener('change', () => showHome());

// ---------- Which map ----------

const baseBox = $('bases');
const layersButton = $('layers');
layersButton.append(icons.layers());
function openBases(open: boolean) {
  baseBox.hidden = !open;
  layersButton.setAttribute('aria-expanded', String(open));
}
function setBase(next: Base) {
  base = next;
  for (const b of baseBox.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.base === base));
  if (mapReady) drawBase();
}
for (const [id, name] of [['satellite', 'Satellite'], ['terrain', 'Terrain'], ['map', 'Map']] as [Base, string][]) {
  baseBox.append(h('button', { type: 'button', 'data-base': id, 'aria-pressed': String(id === base), onclick: () => {
    setBase(id);
    try {
      localStorage.setItem('navigation-app.map', id);
    } catch {
      // Storage is blocked. The choice lasts until the page closes.
    }
    openBases(false);
    layersButton.focus();
  } }, h('img', { src: `./map-${id}.jpg`, alt: '', width: 72, height: 72 }), name));
}
layersButton.addEventListener('click', () => openBases(!!baseBox.hidden));
document.addEventListener('pointerdown', (e) => {
  if (!baseBox.hidden && !(e.target as Element).closest('#bases, #layers')) openBases(false);
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && !baseBox.hidden && (openBases(false), layersButton.focus()));

// ---------- Flight over the ride ----------

function startTour() {
  const was = { base, tilted, day };
  touring = true;
  openBases(false);
  if (!folded) panel.inert = true;
  setBase('satellite');
  if (mapReady) setTilt(map, true);
  me.remove();
  openTour({
    map, days: DAYS, profile: (i) => profileFor(DAYS[i]), color: dayColor,
    rows: (i) => timetable(DAYS[i]).rows,
    time: (i, minutes) => timeAt(DAYS[i], minutes, shortClock),
    showDay: (i) => {
      day = i;
      drawPlan();
    },
    closed: () => {
      touring = false;
      panel.inert = false;
      day = was.day;
      setBase(was.base);
      setTilt(map, was.tilted);
      if (fix) showMarker(me, fix.pos);
      showHome();
      fitDay();
      document.querySelector<HTMLElement>('.fly')?.focus({ preventScroll: true });
    },
  });
}

const tiltButton = $('tilt');
tiltButton.setAttribute('aria-pressed', String(tilted));
tiltButton.addEventListener('click', () => {
  tilted = !tilted;
  tiltButton.setAttribute('aria-pressed', String(tilted));
  if (mapReady) setTilt(map, tilted);
  if (view === 'home') fitDay();
  else map.easeTo({ pitch: tilted ? 42 : 0 });
});
// The map, the road and the panel change together with the light or dark look.
new MutationObserver(() => {
  mapReady = false;
  map.setStyle(isDark() ? DARK_STYLE : MAP_STYLE);
  placeProfile();
  profile.draw();
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/** Keeps the part of the map we care about clear of the panel. */
function clearSpace() {
  // Sizes, not positions: the panel may still be sliding.
  return wide.matches
    ? { top: 80, bottom: (view === 'home' ? $('strip').offsetHeight : 0) + 50, right: 90, left: panel.offsetLeft + panel.offsetWidth + 50 }
    : { top: 62, left: 40, right: 76, bottom: Math.min((isFolded() ? BAR : panel.offsetHeight) + 26, innerHeight * 0.7) };
}

function fitRoute() {
  if (!route) return;
  const bounds = new LngLatBounds();
  for (const p of route.shape) bounds.extend(p);
  map.fitBounds(bounds, { padding: clearSpace(), maxZoom: 17, duration: 700 });
}

// Uses offset, not padding: easeTo padding stays on the map and would add to fitRoute's.
function goTo(pos: LngLat, zoom = 15.5) {
  const s = clearSpace();
  map.easeTo({
    center: pos,
    zoom: base === 'satellite' ? Math.min(zoom, 14) : Math.max(zoom, map.getZoom()),
    offset: [(s.left - s.right) / 2, (s.top - s.bottom) / 2],
    duration: 700,
  });
}

function measureCovered() {
  const covered = wide.matches || view === 'nav' ? `${$('strip').hidden || view === 'nav' ? 0 : $('strip').offsetHeight + 12}px` : isFolded() ? 'var(--bar)' : `${panel.offsetHeight}px`;
  document.documentElement.style.setProperty('--covered', covered);
}
const sizes = new ResizeObserver(measureCovered);
sizes.observe(panel);
sizes.observe($('strip'));
wide.addEventListener('change', measureCovered);

// ---------- Folding the panel away ----------

/** Height of the bar left on screen, without the phone's own bottom edge. Same as --bar in the styles. */
const BAR = 64;
let folded = false;
const canFold = () => view === 'home' && !pickingStart && !touring;
const isFolded = () => folded && canFold();

function showFold() {
  const now = isFolded();
  const next = nextStop();
  document.body.classList.toggle('folded', now);
  foldButton.hidden = !canFold();
  foldButton.setAttribute('aria-expanded', String(!now));
  foldButton.setAttribute('aria-label', now ? 'Show the ride plan' : 'Show only the map');
  foldButton.replaceChildren(h('i', {}), h('span', { class: 'peek' },
    h('span', {}, h('small', {}, next ? (done.length ? 'Next stop' : 'First stop') : 'Ride plan'), h('strong', {}, next?.name ?? 'All stops are done')),
    icons.up()));
  content.inert = $('tabs').inert = now;
  measureCovered();
}
function setFolded(next: boolean) {
  folded = next;
  showFold();
  if (canFold() && !mapMoved) fitDay();
}
foldButton.addEventListener('click', () => setFolded(!folded));

/** A finger on the panel. It moves the panel only when the list under it has nothing left to scroll. */
let pull: { x: number; y: number; active: boolean; at: number; time: number; speed: number } | null = null;
panel.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  const listScrolls = content.contains(e.target as Node) && content.scrollTop > 0;
  pull = canFold() && !wide.matches && e.touches.length === 1 && !listScrolls
    ? { x: t.clientX, y: t.clientY, active: false, at: t.clientY, time: e.timeStamp, speed: 0 } : null;
}, { passive: true });
panel.addEventListener('touchmove', (e) => {
  if (!pull) return;
  const t = e.touches[0];
  const [dx, dy] = [t.clientX - pull.x, t.clientY - pull.y];
  if (!pull.active) {
    if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    // Sideways opens the admin panel, and up scrolls the list.
    if (!e.cancelable || Math.abs(dx) >= Math.abs(dy) || dy > 0 === folded) {
      pull = null;
      return;
    }
    pull.active = true;
    panel.classList.add('pulled');
  }
  e.preventDefault();
  pull.speed = (t.clientY - pull.at) / Math.max(1, e.timeStamp - pull.time);
  pull.at = t.clientY;
  pull.time = e.timeStamp;
  const range = panel.offsetHeight - BAR;
  panel.style.transform = `translateY(${Math.min(range, Math.max(0, (folded ? range : 0) + dy))}px)`;
}, { passive: false });
function letGo(e: TouchEvent) {
  const p = pull;
  pull = null;
  if (!p?.active) return;
  panel.classList.remove('pulled');
  panel.style.transform = '';
  const dy = p.at - p.y;
  const flick = e.timeStamp - p.time < 80 && Math.abs(p.speed) > 0.4 && p.speed > 0 === dy > 0;
  if (e.type === 'touchend' && canFold() && (flick || Math.abs(dy) > 70)) setFolded(dy > 0);
}
panel.addEventListener('touchend', letGo);
panel.addEventListener('touchcancel', letGo);

map.on('click', (e) => {
  // The map takes taps only while choosing a starting place.
  if (!pickingStart) return;
  const { lng, lat } = e.lngLat.wrap();
  const place = { name: 'Dropped pin', detail: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, pos: [lng, lat] as LngLat };
  chooseStart(place);
});

// ---------- Location ----------

let watchId: number | null = null;
function watchLocation() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  if (!navigator.geolocation || !isSecureContext) {
    locationProblem = 'This browser cannot share your location with this page.';
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      const first = !fix;
      fix = { pos: [p.coords.longitude, p.coords.latitude], accuracy: p.coords.accuracy };
      speed = p.coords.speed;
      locationProblem = '';
      if (view === 'nav') return follow();
      if (!touring) showMarker(me, fix.pos);
      followStart();
      if (first && view === 'route' && !start && !route) loadRoute();
    },
    (e) => {
      locationProblem =
        e.code === e.PERMISSION_DENIED
          ? 'Location is turned off for this page. Allow it in your browser settings, or choose a starting place.'
          : 'Your location could not be found. Go somewhere with a clearer view of the sky, or choose a starting place.';
      if (view === 'nav') say(e.code === e.PERMISSION_DENIED ? 'Location was turned off, so the app cannot follow you.' : 'Looking for a GPS signal…', 0);
      else if (view === 'route' && !start && !route) loadRoute();
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 25000 },
  );
}

let approachAbort = new AbortController();
/** Where and when the road to the first stop was last asked for. */
let asked: { pos: LngLat; at: number } | null = null;
/** Before leaving, times count from "Leaves at". After it, from now, until the first stop is reached. */
function setLead(km: number, seconds: number) {
  lead = { km, seconds, ...(hasLeft(DAYS[0], Date.now()) ? { leave: minutesInto(DAYS[0], Date.now()) } : {}) };
  storeLead(leadKey(), lead);
}
/** Draws the times again where they are on screen, keeping the reader's place. */
function refreshTimes() {
  if (pull?.active || touring) return;
  const at = content.scrollTop;
  if (view === 'home' && !pickingStart && tab !== 'people') renderHome();
  else if (view === 'place') renderPlace();
  else return;
  content.scrollTop = at;
}
/** Keeps the start of the ride at the rider's live location. */
function followStart() {
  if (!fix || view === 'nav' || (done.length && hasLeft(DAYS[0], Date.now()))) return;
  const wait = asked ? Date.now() - asked.at : Infinity;
  if (!asked || (wait > 60_000 && (approachNote || metres(asked.pos, fix.pos) > 300))) loadApproach();
}
setInterval(() => {
  if (lead && fix && view !== 'nav' && !done.length && hasLeft(DAYS[0], Date.now())) {
    setLead(lead.km, lead.seconds);
    refreshTimes();
  }
  followStart();
}, 60_000);
async function loadApproach() {
  const first = STOPS[0];
  approachAbort.abort();
  const { signal } = (approachAbort = new AbortController());
  if (!fix || (done.length && hasLeft(DAYS[0], Date.now()))) return;
  const fresh = !approach;
  asked = { pos: fix.pos, at: Date.now() };
  try {
    const found = await findRoute(fix.pos, first.pos, [], 1, signal);
    if (signal.aborted) return;
    approach = found;
    approachNote = '';
    setLead(found.km, found.seconds);
  } catch (e) {
    if (signal.aborted) return;
    approachNote = explain(e);
  }
  refreshTimes();
  if (fresh && approach && canFold() && tab !== 'people' && day === 0 && !mapMoved) fitDay();
  drawPlan();
}

locateButton.addEventListener('click', () => {
  if (view === 'nav') {
    following = true;
    renderFollow();
    if (lastMatch) moveCamera(lastMatch);
  } else if (fix) {
    mapMoved = true;
    goTo(fix.pos, 16);
  } else {
    say(locationProblem || 'Looking for your location…');
    watchLocation();
  }
});

// ---------- Search ----------

let searchAbort = new AbortController();
let searchTimer = 0;
let results: Place[] = [];

query.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchAbort.abort();
  results = [];
  if (query.value.trim().length < 2) return renderHome();
  searchTimer = window.setTimeout(runSearch, 350);
});
$('search').addEventListener('submit', (e) => {
  e.preventDefault();
  if (results.length) chooseStart(results[0]);
  else if (query.value.trim().length >= 2) {
    clearTimeout(searchTimer);
    runSearch();
  }
});

async function runSearch() {
  searchAbort.abort();
  const { signal } = (searchAbort = new AbortController());
  const text = query.value.trim();
  try {
    const found = await searchPlaces(text, fix?.pos ?? null, signal);
    if (signal.aborted || view !== 'home') return;
    results = found;
    content.replaceChildren(
      found.length ? placeList(found) : h('p', { class: 'note' }, `Nothing found for “${text}”. Check the spelling, or add a city.`),
    );
  } catch (e) {
    if (!signal.aborted && view === 'home') content.replaceChildren(h('p', { class: 'note' }, explain(e)));
  }
}

function placeList(places: Place[]) {
  return h('ul', { class: 'places' }, ...places.map((p) =>
    h('li', {}, h('button', { type: 'button', onclick: () => chooseStart(p) },
      h('strong', {}, p.name),
      p.detail && h('span', {}, p.detail),
      fix && h('em', {}, formatDistance(Math.max(10, metres(fix.pos, p.pos)))),
    )),
  ));
}

// ---------- Views ----------

function setView(next: View) {
  view = next;
  document.body.dataset.view = next;
  $('search').hidden = !(next === 'home' && pickingStart);
  $('tabs').hidden = next !== 'home' || pickingStart;
  for (const b of $('tabs').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  drawPlan();
  placeProfile();
  if (next === 'home') showProfile();
  else showMarker(roadDot, null);
  showFold();
  $('turn').hidden = next !== 'nav';
  locateButton.replaceChildren(icons.locate());
  content.scrollTop = 0;
}

function showHome() {
  clearTimeout(searchTimer);
  searchAbort.abort();
  routeAbort.abort();
  route = null;
  drawRoute();
  showMarker(startPin, null);
  if (!pickingStart) {
    target = null;
    showMarker(pin, null);
  }
  setView('home');
  renderHome();
}

for (const b of $('tabs').querySelectorAll('button')) {
  b.prepend(icons[b.dataset.tab as Tab]());
  b.addEventListener('click', () => {
    tab = b.dataset.tab as Tab;
    query.value = '';
    showHome();
    fitDay();
  });
}

const asPlace = (s: Stop): Place => ({ id: s.id, name: s.name, detail: s.detail, pos: s.pos });
function openStop(stop: Stop) {
  if (dayOf(stop) !== day) day = dayOf(stop);
  openPlace(asPlace(stop));
}
function goToStop(stop: Stop) {
  target = asPlace(stop);
  start = null;
  day = dayOf(stop);
  openRoute();
}

const dayButtons = () => h('div', { class: 'days', role: 'group', 'aria-label': 'Day' }, ...DAYS.map((d, i) =>
  h('button', { type: 'button', 'aria-pressed': String(i === day), onclick: () => {
    day = i;
    showHome();
    fitDay();
  } }, h('strong', {}, d.title), dateText(d.date, 'short')),
));

const legText = (km: number, seconds: number) => `${Math.round(km)} km, ${formatDuration(Math.round(seconds / 300) * 300)}`;

/** How long the group stays at a stop, as set by the admin. Empty when it does not stop there. */
const stayText = (stop: Stop) => (stop.stay ? `Stay ${formatDuration(stop.stay * 60)}` : '');
const shortClock = (minutes: number) => clockText(minutes).replace(/ \(.*/, '');
function stayChip(r: Row, last: boolean) {
  return r.stop.stay > 0 && h('small', { class: 'stay' }, stayText(r.stop) + (last || (!lead && STOPS.indexOf(r.stop) < DAYS[0].stops.length) ? '' : `, leave ${shortClock(r.leave)}`));
}
const daySummary = (d: Day, km: number, ride: number, end: number) => h('dl', { class: 'facts' },
  ...[['Distance', `${Math.round(km)} km`], ['Riding', formatDuration(Math.round(ride / 300) * 300)], ...(profiles.has(keyOf(d)) ? [['Highest', metresUp(profiles.get(keyOf(d))!.top.height)]] : []), ['Ends about', timeAt(d, end, shortClock)]]
    .map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));
/** Gives an element the colour of a day, for its badges and road. */
function inDayColor<T extends HTMLElement>(element: T, i: number): T {
  element.style.setProperty('--day', dayColor(i));
  return element;
}

const noStart = 'Turn on location to see arrival times. They count from where you are.';
function renderRide() {
  const next = nextStop();
  const { rows, km, ride, end } = timetable(DAYS[day]);
  content.replaceChildren(
    next
      ? h('div', { class: 'next' },
          h('div', {}, h('small', {}, `${done.length ? 'Next stop' : 'First stop'}, ${timeAt(DAYS[dayOf(next)], timetable(DAYS[dayOf(next)]).rows.find((r) => r.stop === next)!.arrive, shortClock)}`.replace(', –', '')), h('strong', {}, next.name)),
          h('button', { type: 'button', class: 'primary', onclick: () => goToStop(next) }, 'Go'))
      : h('p', { class: 'note' }, 'All stops are done. Welcome home!'),
    h('button', { type: 'button', class: 'fly', onclick: startTour }, icons.play(), h('span', {}, 'Fly over the ride'), h('small', {}, `${Math.round(tourSeconds(DAYS) / 60)} min`)),
    dayButtons(),
    wide.matches ? '' : profile.root,
    daySummary(DAYS[day], km, ride, end),
    timesKnown(DAYS[day]) ? '' : h('p', { class: 'note' }, approachNote || (fix ? 'Working out your arrival times…' : noStart)),
    inDayColor(h('ol', { class: 'stops' }, ...rows.map((r) => {
      const { stop, number, leg, seconds, arrive } = r;
      const isDone = done.includes(stop.id);
      const badge = h('b', { class: 'badge' }, isDone ? '✓' : String(number));
      return h('li', { class: stop === next ? 'upcoming' : null }, h('button', { type: 'button', class: isDone ? 'done' : null, onclick: () => openStop(stop) },
        badge,
        h('span', {}, h('strong', {}, stop.name), h('small', {}, (leg ? legText(leg.km, seconds) : lead ? `${legText(lead.km, lead.seconds)} from you` : 'From your location') + (planMinutes(stop) ? `, plus ${formatDuration(planMinutes(stop) * 60)} of plans` : '')),
          stayChip(r, r === rows.at(-1)),
          stop.note && h('small', { class: 'memo' }, stop.note)),
        h('em', {}, timeAt(DAYS[day], arrive, shortClock)),
      ));
    })), day),
    ...(done.length ? [h('button', { type: 'button', class: 'plain', onclick: () => {
      setDone([]);
      showHome();
    } }, 'Clear all visited stops')] : []),
  );
}

function renderItinerary() {
  content.replaceChildren(
    ...DAYS.map((d, i) => {
      const { rows, km, ride, end } = timetable(d);
      const from = i ? DAYS[i - 1].stops.at(-1)! : null;
      const row = (time: string, name: string, detail: string, extra: string, memo = '') =>
        h('li', {}, h('time', {}, time), h('div', {}, h('strong', {}, name), detail && h('small', {}, detail), memo && h('small', { class: 'memo' }, memo), extra && h('small', { class: 'extra' }, extra)));
      const travel = (text: string) => h('li', { class: 'travel' }, h('span', {}), h('div', {}, text));
      const list: HTMLElement[] = [];
      if (from) list.push(row(clockText(timeOf(d.depart), 1), from.name, from.detail, 'Leave'));
      for (const r of rows) {
        if (r.leg) list.push(travel(`Ride ${legText(r.leg.km, r.seconds)}`));
        else {
          list.push(row(clockText(lead?.arrived !== undefined ? lead.leave ?? timeOf(d.depart) : Math.max(timeOf(d.depart), lead?.leave ?? 0), 1), 'Your location', '', 'Leave'));
          list.push(travel(lead ? `Ride ${legText(lead.km, lead.seconds)}` : approachNote || noStart));
        }
        for (const p of r.stop.plans ?? []) {
          list.push(h('li', { class: 'between' }, h('span', {}, `+${formatDuration(p.minutes * 60)}`), h('div', {}, h('strong', {}, p.title), p.text && h('small', {}, p.text))));
        }
        list.push(row(timeAt(d, r.arrive), r.stop.name, r.stop.detail,
          [stayText(r.stop), !r.leg ? 'Meet here, then leave together' : r === rows.at(-1) ? `${d.title} ends here` : r.stop.stay ? (timesKnown(d) ? `leave ${clockText(r.leave)}` : '') : 'Ride on'].filter(Boolean).join(r === rows.at(-1) || !r.leg ? '. ' : ', '), r.stop.note));
      }
      return inDayColor(h('section', { class: 'day' },
        h('header', {}, h('b', {}, d.title), h('h1', {}, dateText(d.date, 'long')),
          h('p', {}, `${from ? from.name : rows[0].stop.name} to ${rows.at(-1)!.stop.name}`)),
        daySummary(d, km, ride, end),
        h('ol', { class: 'plan' }, ...list)), i);
    }),
    h('p', { class: 'note' }, 'Times are estimates without traffic. No expressways are used.'),
  );
}
const timeOf = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

function renderPeople() {
  content.replaceChildren(
    h('h1', {}, 'Attendees'),
    PEOPLE.length
      ? h('p', { class: 'detail' }, `${PEOPLE.length} on this ride`)
      : h('p', { class: 'note' }, 'Nobody has been added yet.'),
    h('ul', { class: 'people' }, ...PEOPLE.map((p) => h('li', {}, face(p), h('span', {}, p.name)))),
    h('button', { type: 'button', class: 'wide-link admin-link', onclick: () => admin.open() }, icons.edit(), 'Edit the ride (admin)'),
    h('button', { type: 'button', class: 'wide-link', onclick: async () => say(await checkNow()) }, 'Check for updates'),
  );
}

function setDone(next: string[]) {
  done = next;
  if (!storeDone(done)) say('This browser is blocking storage, so visited stops will be forgotten when you close the page.');
}

function renderHome() {
  results = [];
  if (!pickingStart && tab === 'ride') return renderRide();
  if (!pickingStart && tab === 'itinerary') return renderItinerary();
  if (!pickingStart) return renderPeople();
  content.replaceChildren(
    h('button', { type: 'button', class: 'wide-link', onclick: () => chooseStart(null) }, 'Use my location'),
    h('p', { class: 'note' }, 'Search for a place in the Philippines, or tap the map.'),
  );
}

backButton.append(icons.back());
backButton.addEventListener('click', () => {
  query.value = '';
  pickingStart = false;
  openRoute();
});

function openPlace(place: Place, move = true) {
  clearTimeout(searchTimer);
  searchAbort.abort();
  query.blur();
  target = place;
  start = null;
  setView('place');
  showMarker(pin, null);
  renderPlace();
  if (move) goTo(place.pos);
}

function renderPlace() {
  const stop = stopFor(target)!;
  const isDone = done.includes(stop.id);
  const info = timetable(DAYS[dayOf(stop)]).rows.find((r) => r.stop === stop)!;
  const up = profiles.get(keyOf(DAYS[dayOf(stop)]))?.stops.find((s) => s.id === stop.id)?.height;
  content.replaceChildren(
    h('div', { class: 'ends' },
      h('button', { type: 'button', class: 'round', 'aria-label': 'Back', onclick: () => {
        showHome();
        fitDay();
      } }, icons.back()),
      h('div', {}, h('h1', {}, stop.name))),
    h('p', { class: 'detail' }, stop.detail),
    stop.note ? h('p', { class: 'memo' }, stop.note) : '',
    inDayColor(h('p', { class: 'where' }, h('b', { class: 'badge' }, String(info.number)), DAYS[dayOf(stop)].title, h('span', {}, dateText(DAYS[dayOf(stop)].date, 'short'))), dayOf(stop)),
    h('dl', { class: 'facts' }, ...[['Arrive', timeAt(DAYS[dayOf(stop)], info.arrive, shortClock)], ['Stay', stop.stay ? formatDuration(stop.stay * 60) : 'No stop'], ['Leave', stop === DAYS[dayOf(stop)].stops.at(-1) ? 'Day ends' : timeAt(DAYS[dayOf(stop)], info.leave, shortClock)], ...(up === undefined ? [] : [['Height', metresUp(up)]])]
      .map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value)))),
    ...(stop.plans ?? []).map((p) => h('p', { class: 'detail' }, `On the way: ${p.title}, ${formatDuration(p.minutes * 60)}`)),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'primary', onclick: () => goToStop(stop) }, 'Directions'),
      h('button', { type: 'button', onclick: () => {
        setDone(isDone ? done.filter((d) => d !== stop.id) : [...done, stop.id]);
        renderPlace();
        drawPlan();
      } }, isDone ? 'Mark as not visited' : 'Mark as visited')));
}

// ---------- Route ----------

let routeAbort = new AbortController();

function routeTo(from: LngLat, place: Place, signal: AbortSignal) {
  const stop = stopFor(place);
  const via = stop?.via?.length ? viasAhead(legShape(stop.id), stop.via, from) : [];
  return findRoute(from, place.pos, via, (stop && legTo(stop.id)?.pace) || 1, signal);
}

function chooseStart(place: Place | null) {
  pickingStart = false;
  start = place;
  query.value = '';
  query.blur();
  openRoute();
}

function openRoute() {
  setView('route');
  showMarker(pin, target!.pos);
  showMarker(startPin, start?.pos ?? null);
  loadRoute();
}

async function loadRoute() {
  routeAbort.abort();
  const { signal } = (routeAbort = new AbortController());
  route = null;
  routeError = '';
  drawRoute();
  const from = start?.pos ?? fix?.pos;
  if (!from) routeError = locationProblem;
  renderRoute();
  if (!from) return;
  try {
    const found = await routeTo(from, target!, signal);
    if (signal.aborted) return;
    route = found;
  } catch (e) {
    if (signal.aborted) return;
    routeError = explain(e);
  }
  drawRoute();
  renderRoute();
  fitRoute();
}

function pickStart() {
  pickingStart = true;
  query.value = '';
  showHome();
  query.focus();
}

const arriveAt = (seconds: number) => new Date(Date.now() + seconds * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** The arrival time if the group does everything planned on the way to this stop. */
function plannedLine(seconds: number) {
  const extra = planMinutes(stopFor(target)) * 60;
  return extra ? h('span', { class: 'planned' }, `${arriveAt(seconds + extra)} with ${formatDuration(extra)} of plans`) : null;
}

function renderRoute() {
  const waiting = start || fix ? 'Finding a route…' : 'Looking for your location…';
  content.replaceChildren(
    h('div', { class: 'ends' },
      h('button', { type: 'button', class: 'round', 'aria-label': 'Back', onclick: () => openPlace(target!) }, icons.back()),
      h('div', {},
        h('button', { type: 'button', class: 'from', onclick: pickStart }, h('small', {}, 'From'), start?.name ?? 'My location'),
        h('p', {}, h('small', {}, 'To'), target!.name),
      ),
    ),
    route
      ? h('div', { class: 'summary' },
          h('div', {}, h('strong', {}, formatDuration(route.seconds)), h('span', {}, `${formatDistance(Math.max(10, route.km * 1000))}, no expressways`), plannedLine(route.seconds)),
          !start && h('button', { type: 'button', class: 'primary', onclick: startNavigation }, 'Start'),
        )
      : h('p', { class: 'note' }, routeError || waiting),
    !route && routeError !== '' && h('div', { class: 'actions' },
      h('button', { type: 'button', onclick: () => {
        if (!start && !fix) watchLocation();
        loadRoute();
      } }, 'Try again'),
      h('button', { type: 'button', onclick: pickStart }, 'Choose starting place'),
    ) || '',
    route
      ? h('ol', { class: 'steps' }, ...route.steps.map((s) =>
          h('li', {}, stepIcon(s.type), h('span', {}, s.text), s.km > 0 && h('em', {}, formatDistance(Math.max(10, s.km * 1000)))),
        ))
      : '',
  );
}

// ---------- Navigation ----------

const offRoute = new OffRoute();
let following = true;
let along = 0;
let lastMatch: Match | null = null;
let rerouteAbort: AbortController | null = null;
let lastReroute = 0;
/** Set when a plan change could not be routed yet. It is tried again as the rider moves. */
let planRetry = '';
let wakeLock: WakeLockSentinel | null = null;

async function keepAwake() {
  try {
    wakeLock = (await navigator.wakeLock?.request('screen')) ?? null;
    if (view !== 'nav') wakeLock?.release();
  } catch {
    // Not supported, or refused to save battery. Navigation still works.
  }
}
document.addEventListener('visibilitychange', () => {
  if (view === 'nav' && document.visibilityState === 'visible') keepAwake();
});

function startNavigation() {
  if (!route || !fix) return;
  along = 0;
  lastMatch = null;
  lastReroute = 0;
  following = true;
  offRoute.reset();
  setView('nav');
  showMarker(startPin, null);
  meDot.classList.add('moving');
  keepAwake();
  follow();
  renderFollow();
}

function stopNavigation() {
  rerouteAbort?.abort();
  rerouteAbort = null;
  planRetry = '';
  wakeLock?.release();
  wakeLock = null;
  meDot.classList.remove('moving');
  me.setRotation(0);
  say('');
  if (fix) showMarker(me, fix.pos);
  map.easeTo({ pitch: 0, bearing: 0, duration: 0 });
  query.value = '';
  showHome();
}

const renderFollow = () => document.body.classList.toggle('looking-around', view === 'nav' && !following);
// Only gestures carry an originalEvent. Our own camera moves must not stop following.
for (const type of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'] as const) {
  map.on(type, (e) => {
    if (e.originalEvent) mapMoved = true;
    if (view === 'nav' && e.originalEvent) {
      following = false;
      renderFollow();
    }
  });
}

function moveCamera(m: Match) {
  map.easeTo({
    center: m.point,
    bearing: m.bearing,
    zoom: 16.5,
    pitch: 45,
    offset: [0, innerHeight * 0.17],
    duration: 900,
  });
}

function follow() {
  if (!route || !fix) return;
  if (!rerouteAbort) say('');
  const m = matchRoute(route, fix.pos, along);
  const lost = offRoute.update(m.off, fix.accuracy);
  const onRoute = m.off <= Math.max(40, fix.accuracy * 1.5);
  if (onRoute) along = m.along;
  // Snap to the road while on the route. Otherwise show where the person really is.
  lastMatch = onRoute ? m : { ...m, point: fix.pos };
  showMarker(me, lastMatch.point);
  me.setRotationAlignment('map').setRotation(m.bearing);
  if (following) moveCamera(lastMatch);
  if (planRetry && !rerouteAbort && Date.now() - lastReroute > 15000) {
    const note = planRetry;
    planRetry = '';
    reroute(note);
  }
  if (!planRetry && !rerouteAbort && onRoute && hasArrived(route, along, fix)) return arrive();
  renderProgress();
  if (lost) reroute();
}

function renderProgress() {
  const p = progress(route!, along);
  $('turn-icon').replaceChildren(stepIcon(p.step.type));
  $('turn-distance').textContent = formatDistance(p.metresToStep);
  $('turn-text').textContent = p.step.text;
  const then = route!.steps[route!.steps.indexOf(p.step) + 1];
  $('turn-then').hidden = !then;
  if (then) $('turn-then').replaceChildren(h('span', {}, 'Then'), stepIcon(then.type));
  content.replaceChildren(
    h('div', { class: 'summary' },
      gauge(speed),
      h('div', {}, h('strong', {}, formatDuration(p.secondsLeft)), h('span', {}, `${formatDistance(Math.max(10, p.metresLeft))}, arrive ${arriveAt(p.secondsLeft)}`), plannedLine(p.secondsLeft)),
      h('button', { type: 'button', class: 'stop', onclick: stopNavigation }, 'End'),
    ),
  );
}

/** A speedometer to 100 km/h. Empty while the phone does not know the speed. */
function gauge(metresPerSecond: number | null) {
  const kmh = metresPerSecond === null || Number.isNaN(metresPerSecond) ? null : Math.max(0, Math.round(metresPerSecond * 3.6));
  const box = h('div', { class: 'gauge', role: 'img', 'aria-label': kmh === null ? 'Speed not known' : `${kmh} kilometres per hour` }, h('b', {}, kmh === null ? '–' : String(kmh)), h('small', {}, 'km/h'));
  const ticks = Array.from({ length: 21 }, (_, i) => {
    const a = ((-215 + i * 12.5) * Math.PI) / 180;
    const inner = 41;
    return `<path d="M${50 + inner * Math.cos(a)} ${50 + inner * Math.sin(a)}L${50 + 46 * Math.cos(a)} ${50 + 46 * Math.sin(a)}" class="${kmh !== null && i * 5 <= kmh ? 'on' : ''}"/>`;
  }).join('');
  box.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 100 100" aria-hidden="true">${ticks}</svg>`);
  return box;
}

/** `planNote` is set when the admin changed the ride, which must not wait for the usual pause. */
async function reroute(planNote = '') {
  if (planNote) rerouteAbort?.abort();
  else if (rerouteAbort || Date.now() - lastReroute < 10000) return;
  lastReroute = Date.now();
  const abort = (rerouteAbort = new AbortController());
  say(planNote || 'You left the route. Finding a new one…', 0);
  try {
    const next = await routeTo(fix!.pos, target!, abort.signal);
    if (abort.signal.aborted) return;
    route = next;
    along = 0;
    offRoute.reset();
    drawRoute();
    say(planNote ? `${planNote} Route updated.` : 'Route updated.', planNote ? 10000 : 3000);
    renderProgress();
  } catch (e) {
    if (abort.signal.aborted) return;
    if (planNote) planRetry = planNote;
    say(`${planNote} ${explain(e)} Still showing the old route.`.trim());
  }
  rerouteAbort = null;
}

function arrive() {
  const name = target!.name;
  const stop = stopFor(target);
  if (stop) {
    // Reaching the first stop fixes the real arrival time, and the rest of the day counts from it.
    if (stop === STOPS[0] && lead && !done.includes(stop.id) && hasLeft(DAYS[0], Date.now())) {
      const arrived = minutesInto(DAYS[0], Date.now());
      lead = { ...lead, leave: arrived - lead.seconds / 60, arrived };
      storeLead(leadKey(), lead);
    }
    setDone([...done.filter((d) => d !== stop.id), stop.id]);
    tab = 'ride';
    const next = nextStop();
    if (next) day = dayOf(next);
  }
  stopNavigation();
  const next = stop && nextStop();
  say(`You have arrived at ${name}.${next ? ` Next stop: ${next.name}.` : ''}`, 10000);
}

// ---------- Live plan ----------

/** Swaps in a plan saved by the admin, whatever the rider is doing at the time. */
function applyPlan(plan: Plan) {
  // The version can go down only if the server was set up again, so any difference counts.
  if (plan.version === planVersion) return;
  planVersion = plan.version;
  const stop = stopFor(target);
  const wasNext = !!stop && stop === nextStop();
  const firstKey = leadKey();
  const firstPos = STOPS[0].pos.join();
  for (const m of stopMarkers) m.remove();
  // The flight was worked out from the old plan.
  document.querySelector<HTMLElement>('.tour-close')?.click();
  setPlan(plan.days, plan.legs, plan.people);
  stopMarkers = makeMarkers();
  day = Math.min(day, DAYS.length - 1);
  showProfile();
  if (leadKey() !== firstKey) {
    // On another date the road to the same first stop is still as long, so the times can stay on screen.
    const samePlace = STOPS[0].pos.join() === firstPos;
    if (!samePlace) approach = null;
    lead = loadLead(leadKey()) ?? (samePlace && lead ? { km: lead.km, seconds: lead.seconds } : null);
    loadApproach();
  }
  if (stop) {
    const same = STOPS.find((s) => s.id === stop.id);
    // Riders heading for the next stop follow the plan. Someone who picked another stop keeps it while it exists.
    const now = (wasNext ? nextStop() : same) ?? same ?? nextStop();
    if (!now) {
      if (view === 'nav') stopNavigation();
      else showHome();
      say('The ride plan was changed. All stops are done.');
      return;
    }
    const moved = now.id !== stop.id || now.pos.join() !== stop.pos.join() || JSON.stringify(now.via) !== JSON.stringify(stop.via);
    target = asPlace(now);
    day = dayOf(now);
    if (view === 'nav') {
      if (moved) reroute(`The ride plan was changed. Now going to ${now.name}.`);
      return;
    }
    if (view === 'route') {
      if (moved) openRoute();
      else renderRoute();
    } else if (view === 'place') openPlace(target, moved);
  } else if (view === 'home' && !pickingStart) {
    const at = content.scrollTop;
    renderHome();
    content.scrollTop = at;
    if (tab === 'ride') fitDay();
  }
  if (view === 'nav') return;
  drawPlan();
  say('The ride plan was updated.');
}

const admin = setUpAdmin({ version: () => planVersion, near: () => fix?.pos ?? null, lead: () => lead, dayColor });
showHome();
fitDay();
watchLocation();
watchPlan(applyPlan, (connected) => document.body.classList.toggle('no-sync', !connected));
watchUpdates(say);
