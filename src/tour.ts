// A flight over the whole ride. Where the camera is depends only on the time, so it can be paused and dragged.
import { Marker, type Map as MapView } from 'maplibre-gl';
import { h } from './dom';
import { icons } from './icons';
import { formatDuration, type LngLat } from './nav';
import { dateText, legTo, planMinutes, type Row } from './plan';
import { TILT, stopKm, type Profile } from './relief';
import type { Day } from './ride';

interface Camera { center: LngLat; elevation: number; zoom: number; bearing: number; pitch: number }
interface Part {
  kind: 'start' | 'day' | 'ride' | 'stop' | 'end';
  seconds: number;
  at: number;
  day: number;
  from: number;
  to: number;
  over: string;
  title: string;
  text: string;
}
/** What the flight needs from the app. */
interface Host {
  map: MapView;
  days: Day[];
  rows(day: number): Row[];
  time(day: number, minutes: number): string;
  profile(day: number): Promise<Profile>;
  color(day: number): string;
  showDay(day: number): void;
  closed(): void;
}

const STOP = 5;
const rideSeconds = (km: number) => Math.min(20, Math.max(3, Math.sqrt(km) * 1.5));
/** Known before any heights are loaded, for the button. */
export function tourSeconds(days: Day[]): number {
  let s = 15;
  for (const [i, d] of days.entries()) {
    if (i) s += 5;
    stopKm(d).forEach((km, k, all) => {
      const leg = km - (all[k - 1] ?? 0);
      s += STOP + (leg > 0 ? rideSeconds(leg) : 0);
    });
  }
  return s;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);
const turn = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
const up = (m: number) => `${(Math.round(m / 10) * 10).toLocaleString('en-US')} m`;

/** Fast averages over a window of a list. */
function averager(list: number[]) {
  const sums = [0];
  for (const v of list) sums.push(sums[sums.length - 1] + v);
  return (from: number, to: number) => {
    const a = Math.max(0, Math.min(list.length - 1, Math.round(from)));
    const b = Math.max(a, Math.min(list.length - 1, Math.round(to)));
    return (sums[b + 1] - sums[a]) / (b - a + 1);
  };
}
function track(p: Profile) {
  const per = (p.km.length - 1) / p.total;
  const lng = averager(p.pos.map((x) => x[0]));
  const lat = averager(p.pos.map((x) => x[1]));
  const tall = averager(p.height);
  const around = (km: number, w: number): LngLat => [lng((km - w) * per, (km + w) * per), lat((km - w) * per, (km + w) * per)];
  // Which way the road goes in general: small bends must not swing the camera.
  const wide = Math.min(9, p.total / 6);
  let last = 0;
  const heading = averager(p.km.map((km, i) => {
    const a = around(Math.max(0, km - wide), wide / 2);
    const b = around(Math.min(p.total, km + wide), wide / 2);
    const deg = (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
    last = i ? last + turn(last, deg) : deg;
    return last;
  }));
  const spot = (km: number): LngLat => p.pos[Math.max(0, Math.min(p.pos.length - 1, Math.round(km * per)))];
  return { p, around, spot, height: (km: number, w: number) => tall((km - w) * per, (km + w) * per), heading: (km: number) => heading((km - 6) * per, (km + 6) * per) };
}

/** What the road does between two places, told from its heights. */
function landText(p: Profile, from: number, to: number): string {
  const part = p.height.filter((_, i) => p.km[i] >= from && p.km[i] <= to);
  if (part.length < 2) return '';
  const [a, b, low, high] = [part[0], part[part.length - 1], Math.min(...part), Math.max(...part)];
  if (high < 300 && high - low < 200) return 'Flat lowland road.';
  if (b - a > 400) return `The road climbs ${up(b - a)}, up to ${up(high)}.`;
  if (a - b > 400) return `The road drops ${up(a - b)}, from ${up(high)} down to ${up(low)}.`;
  if (high - low > 400) return `Mountain road, up and down between ${up(low)} and ${up(high)}.`;
  return high > 1000 ? `Along the ridge at about ${up((low + high) / 2)}.` : 'Rolling hills.';
}

export async function openTour(host: Host) {
  const { map, days } = host;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const over = h('p', { class: 'tour-over' });
  const title = h('h1', {});
  const text = h('p', { class: 'tour-text' });
  const place = h('p', { class: 'tour-place', 'aria-hidden': 'true' });
  const line = h('canvas', { 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const flown = h('canvas', { class: 'flown', 'aria-hidden': 'true' }) as HTMLCanvasElement;
  const high = h('b', {});
  const far = document.createTextNode('');
  place.append(high, far);
  const slider = h('input', { type: 'range', min: 0, max: 1000, value: 0, step: 1, 'aria-label': 'Place in the flight' }) as HTMLInputElement;
  const play = h('button', { type: 'button', class: 'tour-play' });
  const quick = h('button', { type: 'button', 'aria-label': 'Speed' }, '1×');
  const voice = h('button', { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Read aloud' }, icons.voice());
  const box = h('section', { id: 'tour', 'aria-label': 'Flight over the ride' },
    h('button', { type: 'button', class: 'tour-close', 'aria-label': 'Close the flight', onclick: () => close() }, icons.close()),
    h('div', { class: 'tour-foot' },
      h('div', { class: 'tour-words' }, h('div', { 'aria-live': 'polite' }, over, title, text), place),
      h('div', { class: 'tour-bar' }, play, h('div', { class: 'tour-line' }, line, flown, slider), quick, voice)));
  document.body.append(box);
  document.body.classList.add('touring');
  const dot = new Marker({ element: h('div', { class: 'tour-dot' }) });

  let open = true;
  let running = false;
  let now = 0;
  let speed = 1;
  let aloud = false;
  let shown = -1;
  let shownDay = -1;
  let frame = 0;
  let before = 0;
  /** The view of the whole ride. Worked out once for every screen size, not for every picture. */
  let whole: Camera | null = null;
  // Very sharp phone screens cost a lot to fill. The flight starts at 2 and goes lower when a device cannot keep up.
  let sharp = Math.min(2, devicePixelRatio || 1);
  let pictures = 0;
  let spent = 0;

  function close() {
    if (!open) return;
    open = false;
    cancelAnimationFrame(frame);
    window.speechSynthesis?.cancel();
    removeEventListener('keydown', keys);
    map.off('dragstart', held);
    size.disconnect();
    dot.remove();
    box.remove();
    document.body.classList.remove('touring');
    map.setCenterClampedToGround(true);
    map.setPixelRatio(null as never);
    host.closed();
  }
  const held = (e: { originalEvent?: unknown }) => e.originalEvent && setRunning(false);
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
    else if (e.key === ' ' && !(e.target as Element).closest('button')) {
      e.preventDefault();
      setRunning(!running);
    }
  };
  addEventListener('keydown', keys);
  const size = new ResizeObserver(() => {
    whole = null;
    drawLine();
  });
  play.replaceChildren(calm ? icons.play() : icons.pause());
  play.setAttribute('aria-label', calm ? 'Play' : 'Pause');
  title.textContent = 'Getting the view ready…';
  play.focus({ preventScroll: true });

  let tracks: ReturnType<typeof track>[];
  try {
    tracks = (await Promise.all(days.map((_, i) => host.profile(i)))).map(track);
  } catch {
    title.textContent = 'The flight needs the heights of the land, and they could not load.';
    text.textContent = 'Check your connection, close this, and try again.';
    return;
  }
  if (!open) return;

  // ---------- What happens when ----------

  const parts: Part[] = [];
  const add = (p: Omit<Part, 'at'>) => parts.push({ ...p, at: parts.length ? parts[parts.length - 1].at + parts[parts.length - 1].seconds : 0 });
  // Distances are the itinerary's own. The line on the map is a little shorter than the road.
  const roadKm = days.map((_, i) => host.rows(i).reduce((all, r) => [...all, (all[all.length - 1] ?? 0) + (r.leg?.km ?? 0)], [] as number[]));
  const dayKm = (day: number) => roadKm[day][roadKm[day].length - 1];
  const told = (day: number, where: number) => {
    const marks = stopKm(days[day]);
    const k = Math.max(0, marks.findIndex((m) => m >= where - 0.001));
    const [a, b, from, to] = [marks[k - 1] ?? 0, marks[k], roadKm[day][k - 1] ?? 0, roadKm[day][k]];
    return b > a ? mix(from, to, Math.max(0, (where - a) / (b - a))) : to;
  };
  let number = 0;
  days.forEach((d, i) => {
    const { p } = tracks[i];
    const rows = host.rows(i);
    const first = i ? days[i - 1].stops[days[i - 1].stops.length - 1].name : d.stops[0].name;
    add({ kind: i ? 'day' : 'start', seconds: i ? 5 : 7, day: i, from: 0, to: 0, over: `${d.title}, ${dateText(d.date, 'short')}`, title: `${first} to ${d.stops[d.stops.length - 1].name}`, text: `${Math.round(dayKm(i))} km of road. The highest point is ${up(p.top.height)}.` });
    const kms = stopKm(d);
    d.stops.forEach((s, k) => {
      number++;
      const [a, b] = [kms[k - 1] ?? 0, kms[k]];
      const plans = (s.plans ?? []).map((x) => x.title).join(', ');
      if (b > a) add({ kind: 'ride', seconds: rideSeconds(b - a), day: i, from: a, to: b, over: `${d.title}, on the way`, title: `To ${s.name}`,
        text: [`${Math.round(rows[k].leg?.km ?? b - a)} km, about ${formatDuration(Math.round((rows[k].seconds || legTo(s.id)?.seconds || 0) / 300) * 300)}.`, landText(p, a, b), plans && `Planned on the way: ${plans}, ${formatDuration(planMinutes(s) * 60)}.`].filter(Boolean).join(' ') });
      const arrive = host.time(i, rows[k].arrive);
      add({ kind: 'stop', seconds: STOP, day: i, from: b, to: b, over: `${d.title}, stop ${number}`, title: s.name,
        text: [arrive !== '–' && `Arrive ${arrive}${s.stay ? `, stay ${formatDuration(s.stay * 60)}` : ''}.`, `${up(p.stops[k].height)} above sea level.`, s.note].filter(Boolean).join(' ') });
    });
  });
  const km = days.reduce((n, _, i) => n + dayKm(i), 0);
  const top = Math.max(...tracks.map((t) => t.p.top.height));
  add({ kind: 'end', seconds: 8, day: days.length - 1, from: tracks[tracks.length - 1].p.total, to: tracks[tracks.length - 1].p.total, over: 'The whole ride', title: `${Math.round(km)} km in ${days.length === 1 ? '1 day' : `${days.length} days`}`, text: `${number} stops, up to ${up(top)} above sea level, and no expressways.` });
  const total = parts[parts.length - 1].at + parts[parts.length - 1].seconds;
  const partAt = (t: number) => Math.max(0, parts.filter((p) => p.at <= t).length - 1);

  // ---------- Camera ----------

  const small = () => innerWidth < 760;
  function overview(): Camera {
    if (whole) return whole;
    const all = tracks.flatMap((t) => t.p.pos);
    const [x, y] = [all.map((p) => p[0]), all.map((p) => p[1])];
    const c = map.cameraForBounds([[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]], { padding: small() ? { top: 70, left: 20, right: 20, bottom: 230 } : { top: 60, left: 60, right: 60, bottom: 190 } });
    const at = c?.center as { lng: number; lat: number } | undefined;
    return whole = { center: at ? [at.lng, at.lat] : all[0], elevation: 0, zoom: c?.zoom ?? 7, bearing: 0, pitch: 25 };
  }
  const NEAR = 13;
  /** At a place: close by, slowly turning. `t` goes from 0 to 1 while the group is there. */
  function atStop(day: number, where: number, t: number): Camera {
    const k = tracks[day];
    return { center: k.spot(where), elevation: k.height(where, 0.6) * TILT, zoom: NEAR - (small() ? 0.5 : 0), bearing: k.heading(where) + t * 24, pitch: 62 };
  }
  function blend(a: Camera, b: Camera, t: number, lead = 1): Camera {
    const c = ease(Math.min(1, t * lead));
    return { center: [mix(a.center[0], b.center[0], c), mix(a.center[1], b.center[1], c)], elevation: mix(a.elevation, b.elevation, c), zoom: mix(a.zoom, b.zoom, ease(t)), bearing: a.bearing + turn(a.bearing, b.bearing) * ease(t), pitch: mix(a.pitch, b.pitch, ease(t)) };
  }
  function cameraAt(t: number): { camera: Camera; day: number; where: number } {
    const i = partAt(t);
    const p = parts[i];
    const u = calm ? (p.kind === 'ride' ? 0.5 : p.kind === 'start' || p.kind === 'end' ? Number(p.kind === 'end') : 0.5) : Math.min(1, (t - p.at) / p.seconds);
    const k = tracks[p.day];
    if (p.kind === 'start') return { camera: blend(overview(), atStop(p.day, 0, 0), Math.max(0, (u - 0.25) / 0.75), 1.7), day: p.day, where: 0 };
    if (p.kind === 'end') return { camera: blend(atStop(p.day, p.from, 1), overview(), Math.min(1, u * 1.5)), day: p.day, where: p.from };
    if (p.kind === 'day') {
      const last = tracks[p.day - 1];
      return { camera: blend(atStop(p.day - 1, last.p.total, 1), atStop(p.day, 0, 0), u), day: p.day, where: 0 };
    }
    if (p.kind === 'stop') return { camera: atStop(p.day, p.from, u), day: p.day, where: p.from };
    const where = mix(p.from, p.to, ease(u));
    const middle = Math.sin(Math.PI * u) ** 0.7;
    const long = p.to - p.from;
    const window = Math.min(4, long / 6) * middle;
    // The turn made at the last stop unwinds on the way to the next one.
    const left = parts[i - 1].kind === 'stop' ? 24 * (1 - ease(Math.min(1, u * 1.5))) : 0;
    const far = long > 60 ? 11.4 : long > 15 ? 12 : 12.6;
    return {
      camera: { center: k.around(where, window), elevation: k.height(where, 0.6 + 4 * middle) * TILT, zoom: mix(NEAR, far, middle) - (small() ? 0.5 : 0), bearing: k.heading(where) + left, pitch: 62 },
      day: p.day, where,
    };
  }

  // ---------- Drawing ----------

  /** The heights along the flight, drawn once: pale for all of it, and white on top for the part already flown. */
  function drawLine() {
    const [w, tall, k] = [line.clientWidth, line.clientHeight, devicePixelRatio || 1];
    if (!w) return;
    const shape = new Path2D();
    shape.moveTo(0, tall);
    for (let x = 0; x <= w; x++) {
      const { day, where } = cameraAt((x / w) * total);
      shape.lineTo(x, tall - 4 - (tracks[day].height(where, 0.4) / top) * (tall - 8));
    }
    shape.lineTo(w, tall);
    for (const [c, color] of [[line, '#ffffff4d'], [flown, '#ffffff']] as const) {
      c.width = w * k;
      c.height = tall * k;
      const ctx = c.getContext('2d')!;
      ctx.scale(k, k);
      ctx.fillStyle = color;
      ctx.fill(shape);
    }
  }
  function say(p: Part) {
    window.speechSynthesis?.cancel();
    if (!aloud) return;
    const words = new SpeechSynthesisUtterance(`${p.title}. ${p.text}`.replace(/\bkm\b/g, 'kilometers').replace(/(\d) m\b/g, '$1 meters').replace(/(\d) h\b/g, '$1 hours').replace(/\bmin\b/g, 'minutes'));
    words.lang = 'en-US';
    speechSynthesis.speak(words);
  }
  function draw() {
    const { camera, day, where } = cameraAt(now);
    if (day !== shownDay) {
      shownDay = day;
      host.showDay(day);
      dot.getElement().style.setProperty('--day', host.color(day));
    }
    map.jumpTo(camera);
    dot.setLngLat(tracks[day].spot(where)).addTo(map);
    const i = partAt(now);
    if (i !== shown) {
      shown = i;
      const p = parts[i];
      over.textContent = p.over;
      title.textContent = p.title;
      text.textContent = p.text;
      box.dataset.part = p.kind;
      slider.setAttribute('aria-valuetext', p.title);
      if (!calm) over.parentElement!.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 500, easing: 'ease-out' });
      say(p);
    }
    const [m, km] = [up(tracks[day].height(where, 0.2)), `${Math.round(told(day, where))} km`];
    if (high.textContent !== m) high.textContent = m;
    if (far.data !== km) far.data = km;
    slider.value = String((now / total) * 1000);
    flown.style.clipPath = `inset(0 ${100 - (now / total) * 100}% 0 0)`;
  }
  function setRunning(next: boolean) {
    if (!open) return;
    if (next && now >= total) now = 0;
    running = next;
    box.dataset.running = String(next);
    play.replaceChildren(next ? icons.pause() : icons.play());
    play.setAttribute('aria-label', next ? 'Pause' : 'Play');
    if (next) speechSynthesis?.resume();
    else speechSynthesis?.pause();
    cancelAnimationFrame(frame);
    before = performance.now();
    if (next) frame = requestAnimationFrame(step);
  }
  function step(at: number) {
    // A slow phone sees the flight take longer, not jump.
    const passed = Math.min(0.1, (at - before) / 1000) * speed;
    spent += at - before;
    if (++pictures === 60) {
      if (spent / 60 > 26 && sharp > 1.5) map.setPixelRatio(sharp = 1.5);
      pictures = spent = 0;
    }
    before = at;
    const p = parts[partAt(now)];
    const end = p.at + p.seconds - 0.001;
    // While it is being read aloud, a part waits for its last word.
    now = aloud && speechSynthesis.speaking && now + passed > end ? Math.min(now, end) : Math.min(total, now + passed);
    draw();
    if (now >= total) setRunning(false);
    else if (running) frame = requestAnimationFrame(step);
  }

  play.addEventListener('click', () => setRunning(!running));
  quick.addEventListener('click', () => {
    speed = speed === 1 ? 2 : speed === 2 ? 0.5 : 1;
    quick.textContent = `${speed}×`;
  });
  voice.addEventListener('click', () => {
    aloud = !aloud;
    voice.setAttribute('aria-pressed', String(aloud));
    say(parts[partAt(now)]);
  });
  voice.hidden = !('speechSynthesis' in window);
  slider.addEventListener('input', () => {
    now = Math.min(total - 0.01, (Number(slider.value) / 1000) * total);
    draw();
  });
  map.on('dragstart', held);
  map.setCenterClampedToGround(false);
  if (sharp < devicePixelRatio) map.setPixelRatio(sharp);
  size.observe(line);
  draw();
  // Start when the first view has its pictures, or after a few seconds on a slow connection.
  const began = performance.now();
  const wait = () => {
    if (!open || running) return;
    if (map.areTilesLoaded() || performance.now() - began > 5000) setRunning(!calm);
    else setTimeout(wait, 200);
  };
  setTimeout(wait, 600);
}
