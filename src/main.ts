import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { AttributionControl, LngLatBounds, Map as MapView, Marker, setWorkerUrl, type GeoJSONSource } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import {
  OffRoute, formatDistance, formatDuration, hasArrived, matchRoute, metres, progress, viasAhead,
  type Fix, type LngLat, type Match, type Route,
} from './nav';
import { FriendlyError, PHILIPPINES, findRoute, searchPlaces, type Place } from './services';
import { icons, stepIcon } from './icons';
import { loadDone, loadSaved, samePlace, storeDone, storeSaved } from './saved';
import type { Stop } from './ride';
import { DAYS, STOPS, clockText, dateText, legShape, legTo, setPlan, timetable } from './plan';
import { h } from './dom';
import { loadPlan, watchPlan, type Plan } from './sync';
import { setUpAdmin } from './admin';

setWorkerUrl(workerUrl);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $('panel');
const content = $('content');
const query = $<HTMLInputElement>('query');
const backButton = $('back');
const locateButton = $('locate');
const message = $('message');

const kept = loadPlan();
if (kept) setPlan(kept.days, kept.legs);
let planVersion = kept?.version ?? 0;

type View = 'home' | 'place' | 'route' | 'nav';
let view: View = 'home';
let target: Place | null = null;
/** null means "my location". */
let start: Place | null = null;
let pickingStart = false;
type Tab = 'ride' | 'itinerary' | 'search';
let tab: Tab = 'ride';
let done = loadDone();
const nextStop = () => STOPS.find((s) => !done.includes(s.id)) ?? null;
const dayOf = (stop: Stop) => DAYS.findIndex((d) => d.stops.includes(stop));
let day = Math.max(0, DAYS.findIndex((d) => d.stops.some((s) => s === nextStop())));
const stopFor = (place: Place | null) => STOPS.find((s) => s.id === place?.id) ?? null;
/** The road from the rider to the first stop, drawn before the ride starts. */
let approach: Route | null = null;
let approachNote = '';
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
  bounds: [[119.9, 14.4], [121.9, 17.3]],
  maxBounds: [[PHILIPPINES[0] - 5, PHILIPPINES[1] - 5], [PHILIPPINES[2] + 5, PHILIPPINES[3] + 5]],
  attributionControl: false,
});
map.addControl(new AttributionControl({ compact: true, customAttribution: 'Search: Photon | Routes: Valhalla, FOSSGIS' }), 'bottom-right');

let mapReady = false;
map.on('load', () => {
  mapReady = true;
  map.addSource('plan', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  map.addLayer({ id: 'plan-edge', type: 'line', source: 'plan', layout, paint: { 'line-color': '#ffffff', 'line-width': 8 } });
  map.addLayer({ id: 'plan-line', type: 'line', source: 'plan', filter: ['!', ['get', 'approach']], layout, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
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
const dayColor = (i: number) => DAY_COLORS[i % DAY_COLORS.length];
const makeMarkers = () => STOPS.map((stop, i) => {
  const element = h('button', { type: 'button', class: 'stop-pin', 'aria-label': `Stop ${i + 1}: ${stop.name}`, onclick: (e: Event) => {
    e.stopPropagation();
    if (view === 'home' && !pickingStart || view === 'place') openStop(stop);
  } }, String(i + 1));
  element.style.background = dayColor(dayOf(stop));
  return new Marker({ element }).setLngLat(stop.pos);
});
let stopMarkers = makeMarkers();

/** The chosen day's roads and stops. Hidden while a single route is on the map. */
function drawPlan() {
  const show = view === 'home' || view === 'place';
  STOPS.forEach((stop, i) => {
    if (show && dayOf(stop) === day) stopMarkers[i].addTo(map);
    else stopMarkers[i].remove();
    stopMarkers[i].getElement().classList.toggle('done', done.includes(stop.id));
  });
  if (!mapReady) return;
  const line = (coordinates: LngLat[], isApproach: boolean) => ({
    type: 'Feature' as const, properties: { approach: isApproach, color: dayColor(day) }, geometry: { type: 'LineString' as const, coordinates },
  });
  const lines = show ? DAYS[day].stops.filter((s) => legTo(s.id)).map((s) => line(legShape(s.id), false)) : [];
  if (show && day === 0 && approach) lines.push(line(approach.shape, true));
  map.getSource<GeoJSONSource>('plan')!.setData({ type: 'FeatureCollection', features: lines });
}

function fitDay() {
  const bounds = new LngLatBounds();
  for (const s of DAYS[day].stops) for (const p of [s.pos, ...legShape(s.id)]) bounds.extend(p);
  if (day === 0 && approach) for (const p of approach.shape) bounds.extend(p);
  map.fitBounds(bounds, { padding: clearSpace(), duration: 700 });
}

const wide = matchMedia('(min-width: 760px)');
/** Keeps the part of the map we care about clear of the panel. */
function clearSpace() {
  const box = panel.getBoundingClientRect();
  return wide.matches
    ? { top: 60, bottom: 60, right: 60, left: box.right + 50 }
    : { top: 60, left: 40, right: 40, bottom: Math.min(innerHeight - box.top + 70, innerHeight * 0.7) };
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
  // Only the search tab takes taps, so touching the ride map by accident does nothing.
  if (!(view === 'home' && (tab === 'search' || pickingStart)) && !(view === 'place' && !stopFor(target))) return;
  const { lng, lat } = e.lngLat.wrap();
  const place = { name: 'Dropped pin', detail: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, pos: [lng, lat] as LngLat };
  if (pickingStart) chooseStart(place);
  else openPlace(place, false);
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
      locationProblem = '';
      if (view === 'nav') return follow();
      showMarker(me, fix.pos);
      if (first) loadApproach();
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
async function loadApproach() {
  const first = STOPS[0];
  approachAbort.abort();
  const { signal } = (approachAbort = new AbortController());
  if (!fix || done.length) return;
  try {
    const found = await findRoute(fix.pos, first.pos, [], 1, signal);
    if (signal.aborted) return;
    approach = found;
    approachNote = '';
  } catch (e) {
    if (signal.aborted) return;
    approachNote = explain(e);
  }
  if (view === 'home') {
    const wasRide = tab !== 'search' && !pickingStart;
    if (wasRide) {
      const at = content.scrollTop;
      renderHome();
      content.scrollTop = at;
      if (day === 0 && approach) fitDay();
    }
  }
  drawPlan();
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
  const searching = next === 'home' && (tab === 'search' || pickingStart);
  $('search').hidden = !searching && !(next === 'place' && !stopFor(target));
  backButton.hidden = next === 'home' && !pickingStart;
  $('tabs').hidden = next !== 'home' || pickingStart;
  for (const b of $('tabs').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
  drawPlan();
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
  query.placeholder = pickingStart ? 'Choose a starting place' : 'Search in the Philippines';
  renderHome();
}

for (const b of $('tabs').querySelectorAll('button')) {
  b.addEventListener('click', () => {
    tab = b.dataset.tab as Tab;
    query.value = '';
    showHome();
    if (tab !== 'search') fitDay();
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

function renderRide() {
  const next = nextStop();
  content.replaceChildren(
    dayButtons(),
    next
      ? h('div', { class: 'next' },
          h('div', {}, h('small', {}, done.length ? 'Next stop' : 'First stop'), h('strong', {}, next.name)),
          h('button', { type: 'button', class: 'primary', onclick: () => goToStop(next) }, 'Go'))
      : h('p', { class: 'note' }, 'All stops are done. Welcome home!'),
    h('ol', { class: 'stops' }, ...timetable(DAYS[day]).rows.map(({ stop, number, leg, seconds, arrive }) => {
      const isDone = done.includes(stop.id);
      const badge = h('b', { class: 'badge' }, isDone ? '✓' : String(number));
      badge.style.background = dayColor(day);
      return h('li', {}, h('button', { type: 'button', class: isDone ? 'done' : null, onclick: () => openStop(stop) },
        badge,
        h('span', {}, h('strong', {}, stop.name), h('small', {}, leg ? legText(leg.km, seconds) : approach ? `${legText(approach.km, approach.seconds)} from you` : 'From your location')),
        h('em', {}, clockText(arrive).replace(/ \(.*/, '')),
      ));
    })),
    ...(done.length ? [h('button', { type: 'button', class: 'plain', onclick: () => {
      setDone([]);
      showHome();
    } }, 'Clear all visited stops')] : []),
  );
}

function renderItinerary() {
  content.replaceChildren(
    h('p', { class: 'note' }, 'Times are estimates without traffic. No expressways are used.'),
    ...DAYS.map((d, i) => {
      const { rows, km, ride, end } = timetable(d);
      const from = i ? DAYS[i - 1].stops.at(-1)! : null;
      const row = (time: string, name: string, detail: string, extra: string) =>
        h('li', {}, h('time', {}, time), h('div', {}, h('strong', {}, name), h('small', {}, detail), extra && h('small', { class: 'extra' }, extra)));
      const travel = (text: string) => h('li', { class: 'travel' }, h('span', {}), h('div', {}, text));
      const list: HTMLElement[] = [];
      if (from) list.push(row(clockText(timeOf(d.depart)), from.name, from.detail, 'Leave'));
      for (const r of rows) {
        const rest = r.stop.rest ? `, plus ${formatDuration(r.stop.rest * 60)} of breaks` : '';
        if (r.leg) list.push(travel(`Ride ${legText(r.leg.km, r.seconds)}${rest}`));
        else list.push(travel(approach
          ? `From your location: ${legText(approach.km, approach.seconds)}. Leave by ${clockText(r.leave - approach.seconds / 60)}.`
          : approachNote || 'From your own location. Turn on location to see your ride there.'));
        list.push(row(clockText(r.arrive), r.stop.name, r.stop.detail,
          !r.leg ? 'Meet here, then leave together' : r === rows.at(-1) ? `${d.title} ends here` : r.stop.stay ? `Stop for ${formatDuration(r.stop.stay * 60)}, leave ${clockText(r.leave)}` : 'Ride on'));
      }
      return h('section', { class: 'day' },
        h('h1', {}, `${d.title}: ${dateText(d.date, 'long')}`),
        h('p', { class: 'detail' }, `${from ? from.name : rows[0].stop.name} to ${rows.at(-1)!.stop.name}. ${Math.round(km)} km, ${formatDuration(Math.round(ride / 300) * 300)} of riding, ends about ${clockText(end)}.`),
        h('ol', { class: 'plan' }, ...list));
    }),
  );
}
const timeOf = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

function setDone(next: string[]) {
  done = next;
  if (!storeDone(done)) say('This browser is blocking storage, so visited stops will be forgotten when you close the page.');
}

function renderHome() {
  results = [];
  if (!pickingStart && tab === 'ride') return renderRide();
  if (!pickingStart && tab === 'itinerary') return renderItinerary();
  content.replaceChildren(
    ...(pickingStart ? [h('button', { type: 'button', class: 'wide-link', onclick: () => chooseStart(null) }, 'Use my location')] : []),
    saved.length
      ? h('div', {}, h('h2', {}, 'Saved places'), placeList(saved))
      : h('p', { class: 'note' }, 'Search for a fuel station, food or any place in the Philippines, or tap the map.'),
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
  showMarker(pin, stopFor(place) ? null : place.pos);
  renderPlace();
  if (move) goTo(place.pos);
}

function renderPlace() {
  const place = target!;
  const known = saved.find((s) => samePlace(s, place));
  const stop = stopFor(place);
  if (stop) {
    const isDone = done.includes(stop.id);
    const info = timetable(DAYS[dayOf(stop)]).rows.find((r) => r.stop === stop)!;
    content.replaceChildren(
      h('div', { class: 'ends' },
        h('button', { type: 'button', class: 'round', 'aria-label': 'Back', onclick: () => {
          showHome();
          fitDay();
        } }, icons.back()),
        h('div', {}, h('h1', {}, stop.name))),
      h('p', { class: 'detail' }, stop.detail),
      h('p', { class: 'detail' }, `${DAYS[dayOf(stop)].title}, stop ${info.number}, about ${clockText(info.arrive)}`),
      h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'primary', onclick: () => goToStop(stop) }, 'Directions'),
        h('button', { type: 'button', onclick: () => {
          setDone(isDone ? done.filter((d) => d !== stop.id) : [...done, stop.id]);
          renderPlace();
          drawPlan();
        } }, isDone ? 'Mark as not visited' : 'Mark as visited')));
    return;
  }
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
          h('div', {}, h('strong', {}, formatDuration(route.seconds)), h('span', {}, `${formatDistance(Math.max(10, route.km * 1000))}, no expressways`)),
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
  const eta = new Date(Date.now() + p.secondsLeft * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  content.replaceChildren(
    h('div', { class: 'summary' },
      h('div', {}, h('strong', {}, formatDuration(p.secondsLeft)), h('span', {}, `${formatDistance(Math.max(10, p.metresLeft))}, arrive ${eta}`)),
      h('button', { type: 'button', class: 'stop', onclick: stopNavigation }, 'End'),
    ),
  );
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
  const firstPos = STOPS[0].pos.join();
  for (const m of stopMarkers) m.remove();
  setPlan(plan.days, plan.legs);
  stopMarkers = makeMarkers();
  day = Math.min(day, DAYS.length - 1);
  if (STOPS[0].pos.join() !== firstPos) {
    approach = null;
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
  } else if (view === 'home' && !pickingStart && tab !== 'search') {
    const at = content.scrollTop;
    renderHome();
    content.scrollTop = at;
    if (tab === 'ride') fitDay();
  }
  drawPlan();
  say('The ride plan was updated.');
}

setUpAdmin({ version: () => planVersion, near: () => fix?.pos ?? null });
showHome();
fitDay();
watchLocation();
watchPlan(applyPlan, (connected) => document.body.classList.toggle('no-sync', !connected));
