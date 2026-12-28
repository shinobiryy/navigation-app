import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { AttributionControl, LngLatBounds, Map as MapView, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  OffRoute, formatDistance, formatDuration, hasArrived, matchRoute, metres, progress,
  type Fix, type LngLat, type Match, type Route,
} from './nav';
import { FriendlyError, findRoute, searchPlaces, type Mode, type Place } from './services';
import { icons, stepIcon } from './icons';
import { loadSaved, samePlace, storeSaved } from './saved';

setWorkerUrl(workerUrl);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $('panel');
const content = $('content');
const query = $<HTMLInputElement>('query');
const backButton = $('back');
const locateButton = $('locate');
const message = $('message');

type Child = Node | string | null | false;
/** Builds elements from text nodes only, so place names can never be read as HTML. */
function h(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'onclick') node.addEventListener('click', v as EventListener);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return node;
}

const MODES: [Mode, string][] = [
  ['auto', 'Car'],
  ['motor_scooter', 'Motorcycle'],
  ['bicycle', 'Bicycle'],
  ['pedestrian', 'Walking'],
];

type View = 'home' | 'place' | 'route' | 'nav';
let view: View = 'home';
let target: Place | null = null;
/** null means "my location". */
let start: Place | null = null;
let pickingStart = false;
let mode: Mode = 'auto';
let route: Route | null = null;
let routeError = '';
let saved = loadSaved();
let fix: Fix | null = null;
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

const map = new MapView({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: [0, 20],
  zoom: 1.5,
  attributionControl: false,
});
map.addControl(new AttributionControl({ compact: true, customAttribution: 'Search: Photon | Routes: Valhalla, FOSSGIS' }), 'bottom-right');

let mapReady = false;
map.on('load', () => {
  mapReady = true;
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout, paint: { 'line-color': '#ffffff', 'line-width': 11 } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout, paint: { 'line-color': '#1657d9', 'line-width': 7 } });
  drawRoute();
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

const wide = matchMedia('(min-width: 760px)');
/** Keeps the part of the map we care about clear of the panel. */
function clearSpace() {
  const box = panel.getBoundingClientRect();
  return wide.matches
    ? { top: 60, bottom: 60, right: 60, left: box.right + 50 }
    : { top: 60, left: 40, right: 40, bottom: Math.min(innerHeight - box.top + 40, innerHeight * 0.65) };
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
    zoom: Math.max(zoom, map.getZoom()),
    offset: [(s.left - s.right) / 2, (s.top - s.bottom) / 2],
    duration: 700,
  });
}

new ResizeObserver(() => {
  const covered = wide.matches || view === 'nav' ? 0 : innerHeight - panel.getBoundingClientRect().top;
  document.documentElement.style.setProperty('--covered', `${Math.round(covered)}px`);
}).observe(panel);

map.on('click', (e) => {
  if (view !== 'home' && view !== 'place') return;
  const { lng, lat } = e.lngLat.wrap();
  const place = { name: 'Dropped pin', detail: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, pos: [lng, lat] as LngLat };
  if (pickingStart) chooseStart(place);
  else openPlace(place, false);
});

// ---------- Location ----------

let centred = false;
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
      locationProblem = '';
      if (view === 'nav') return follow();
      showMarker(me, fix.pos);
      if (first && view === 'home' && !centred) {
        centred = true;
        goTo(fix.pos);
      }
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

locateButton.addEventListener('click', () => {
  if (view === 'nav') {
    following = true;
    renderFollow();
    if (lastMatch) moveCamera(lastMatch);
  } else if (fix) {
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
query.addEventListener('focus', () => {
  if (view === 'place') {
    query.select();
    showHome();
  }
});
$('search').addEventListener('submit', (e) => {
  e.preventDefault();
  if (results.length) pick(results[0]);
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

const pick = (place: Place) => (pickingStart ? chooseStart(place) : openPlace(place));

function placeList(places: Place[]) {
  return h('ul', { class: 'places' }, ...places.map((p) =>
    h('li', {}, h('button', { type: 'button', onclick: () => pick(p) },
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
  $('search').hidden = next === 'route' || next === 'nav';
  backButton.hidden = next === 'home' && !pickingStart;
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
  query.placeholder = pickingStart ? 'Choose a starting place' : 'Where to?';
  renderHome();
}

function renderHome() {
  results = [];
  content.replaceChildren(
    ...(pickingStart ? [h('button', { type: 'button', class: 'wide-link', onclick: () => chooseStart(null) }, 'Use my location')] : []),
    saved.length
      ? h('div', {}, h('h2', {}, 'Saved places'), placeList(saved))
      : h('p', { class: 'note' }, 'Search for a place, or tap the map.'),
  );
}

backButton.append(icons.back());
backButton.addEventListener('click', () => {
  query.value = '';
  if (pickingStart) {
    pickingStart = false;
    openRoute();
  } else showHome();
});

function openPlace(place: Place, move = true) {
  clearTimeout(searchTimer);
  searchAbort.abort();
  query.blur();
  target = place;
  start = null;
  query.value = place.name;
  setView('place');
  showMarker(pin, place.pos);
  renderPlace();
  if (move) goTo(place.pos);
}

function renderPlace() {
  const place = target!;
  const known = saved.find((s) => samePlace(s, place));
  content.replaceChildren(
    h('h1', {}, known?.name ?? place.name),
    h('p', { class: 'detail' }, place.detail),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'primary', onclick: openRoute }, 'Directions'),
      known
        ? h('button', { type: 'button', onclick: () => updateSaved(saved.filter((s) => s !== known)) }, 'Remove from saved')
        : h('button', { type: 'button', onclick: renderSaveForm }, 'Save'),
    ),
  );
}

function renderSaveForm() {
  const place = target!;
  const input = h('input', { id: 'save-name', type: 'text', maxlength: 60, autocomplete: 'off' }) as HTMLInputElement;
  input.value = place.name === 'Dropped pin' ? '' : place.name;
  input.placeholder = 'Home, School…';
  const form = h('form', { class: 'save' },
    h('label', { for: 'save-name' }, 'Name this place'),
    input,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'primary' }, 'Save place'),
      h('button', { type: 'button', onclick: renderPlace }, 'Cancel'),
    ),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    updateSaved([...saved, { ...place, name: input.value.trim() || place.name }]);
  });
  content.replaceChildren(form);
  input.focus();
  input.select();
}

function updateSaved(next: Place[]) {
  if (storeSaved(next)) saved = next;
  else say('This browser is blocking storage, so the place was not saved.');
  renderPlace();
}

// ---------- Route ----------

let routeAbort = new AbortController();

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
    const found = await findRoute(from, target!.pos, mode, signal);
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
    h('div', { class: 'modes', role: 'group', 'aria-label': 'Way of travelling' }, ...MODES.map(([id, label]) =>
      h('button', {
        type: 'button', 'aria-pressed': String(id === mode), onclick: () => {
          mode = id;
          loadRoute();
        },
      }, icons[id](), label),
    )),
    route
      ? h('div', { class: 'summary' },
          h('div', {}, h('strong', {}, formatDuration(route.seconds)), h('span', {}, `${formatDistance(Math.max(10, route.km * 1000))}, without traffic`)),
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
    zoom: mode === 'pedestrian' ? 17.5 : 16.5,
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
  if (onRoute && hasArrived(route, along, fix)) return arrive();
  renderProgress();
  if (lost) reroute();
}

function renderProgress() {
  const p = progress(route!, along);
  $('turn-icon').replaceChildren(stepIcon(p.step.type));
  $('turn-distance').textContent = formatDistance(p.metresToStep);
  $('turn-text').textContent = p.step.text;
  const eta = new Date(Date.now() + p.secondsLeft * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  content.replaceChildren(
    h('div', { class: 'summary' },
      h('div', {}, h('strong', {}, formatDuration(p.secondsLeft)), h('span', {}, `${formatDistance(Math.max(10, p.metresLeft))}, arrive ${eta}`)),
      h('button', { type: 'button', class: 'stop', onclick: stopNavigation }, 'End'),
    ),
  );
}

async function reroute() {
  if (rerouteAbort || Date.now() - lastReroute < 10000) return;
  lastReroute = Date.now();
  const abort = (rerouteAbort = new AbortController());
  say('You left the route. Finding a new one…', 0);
  try {
    const next = await findRoute(fix!.pos, target!.pos, mode, abort.signal);
    if (abort.signal.aborted) return;
    route = next;
    along = 0;
    offRoute.reset();
    drawRoute();
    say('Route updated.', 3000);
    renderProgress();
  } catch (e) {
    if (abort.signal.aborted) return;
    say(`${explain(e)} Still showing the old route.`);
  }
  rerouteAbort = null;
}

function arrive() {
  const name = target!.name;
  stopNavigation();
  say(`You have arrived at ${name}.`, 10000);
}

showHome();
watchLocation();
