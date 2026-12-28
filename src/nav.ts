// Pure navigation maths: no DOM, map or network, so it can be unit tested.

export type LngLat = [number, number];

export interface Step {
  type: number;
  text: string;
  /** Kilometres and seconds from this step to the next one. */
  km: number;
  seconds: number;
  /** Index into Route.shape where this step happens. */
  at: number;
}

export interface Route {
  shape: LngLat[];
  /** Metres from the start of the route to each shape point. */
  cum: number[];
  steps: Step[];
  km: number;
  seconds: number;
}

export interface Fix {
  pos: LngLat;
  accuracy: number;
}

/** Valhalla encodes shapes with six decimal places, latitude first. */
export function decodeShape(encoded: string): LngLat[] {
  const out: LngLat[] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(i++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}

const RAD = Math.PI / 180;
const EARTH = 6371008.8;

export function metres(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a: LngLat, b: LngLat): number {
  const dLng = (b[0] - a[0]) * RAD;
  const y = Math.sin(dLng) * Math.cos(b[1] * RAD);
  const x =
    Math.cos(a[1] * RAD) * Math.sin(b[1] * RAD) -
    Math.sin(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.cos(dLng);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

export function cumulative(shape: LngLat[]): number[] {
  const cum = [0];
  for (let i = 1; i < shape.length; i++) cum.push(cum[i - 1] + metres(shape[i - 1], shape[i]));
  return cum;
}

export interface Match {
  /** Metres travelled along the route. */
  along: number;
  /** Metres between the real position and the route. */
  off: number;
  point: LngLat;
  bearing: number;
}

function nearest(route: Route, pos: LngLat, from: number, to: number): Match | null {
  const { shape, cum } = route;
  const kx = Math.cos(pos[1] * RAD) * RAD * EARTH;
  const ky = RAD * EARTH;
  let best: Match | null = null;
  for (let i = 0; i < shape.length - 1; i++) {
    if (cum[i + 1] < from || cum[i] > to) continue;
    const a = shape[i];
    const b = shape[i + 1];
    const ax = (a[0] - pos[0]) * kx;
    const ay = (a[1] - pos[1]) * ky;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || off < best.off) {
      best = {
        off,
        along: cum[i] + t * (cum[i + 1] - cum[i]),
        point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
        bearing: bearing(a, b),
      };
    }
  }
  return best;
}

/**
 * Find where a position sits on the route. A route can pass the same spot twice, so
 * the stretch near the last known progress wins whenever it is a believable match.
 */
export function matchRoute(route: Route, pos: LngLat, lastAlong: number): Match {
  const near = nearest(route, pos, lastAlong - 60, lastAlong + 600);
  if (near && near.off <= 35) return near;
  const any = nearest(route, pos, -Infinity, Infinity);
  return any ?? { along: 0, off: metres(pos, route.shape[0]), point: route.shape[0], bearing: 0 };
}

export interface Progress {
  metresLeft: number;
  secondsLeft: number;
  /** The upcoming step, and how far away it is. */
  step: Step;
  metresToStep: number;
}

export function progress(route: Route, along: number): Progress {
  const total = route.cum[route.cum.length - 1];
  const { steps, cum } = route;
  let i = steps.findIndex((s) => cum[s.at] > along + 5);
  if (i < 0) i = steps.length - 1;
  const step = steps[i];
  const metresToStep = Math.max(0, cum[step.at] - along);
  let secondsLeft = 0;
  for (let k = i; k < steps.length; k++) secondsLeft += steps[k].seconds;
  const prev = steps[i - 1];
  if (prev) {
    const length = cum[step.at] - cum[prev.at];
    if (length > 0) secondsLeft += prev.seconds * Math.min(1, metresToStep / length);
  }
  return { metresLeft: Math.max(0, total - along), secondsLeft, step, metresToStep };
}

/** GPS jumps around, so only several usable readings in a row count as leaving the route. */
export class OffRoute {
  private misses = 0;

  update(off: number, accuracy: number): boolean {
    if (accuracy > 100) return false;
    this.misses = off > Math.max(40, accuracy * 1.5) ? this.misses + 1 : 0;
    return this.misses >= 3;
  }

  reset() {
    this.misses = 0;
  }
}

export function hasArrived(route: Route, along: number, fix: Fix): boolean {
  const total = route.cum[route.cum.length - 1];
  const end = route.shape[route.shape.length - 1];
  return fix.accuracy <= 100 && total - along < 30 && metres(fix.pos, end) < 45;
}

export function formatDistance(m: number): string {
  if (m < 10) return 'Now';
  if (m < 995) return `${m < 200 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50} m`;
  return m < 9950 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 1000)} km`;
}

export function formatDuration(s: number): string {
  const min = Math.max(1, Math.round(s / 60));
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return rest ? `${Math.floor(min / 60)} h ${rest} min` : `${min / 60} h`;
}

/**
 * Scooter routing never uses expressways, unlike motorcycle routing, which only prefers to avoid them.
 * These options keep it on main roads and stop it going the long way round to avoid hills.
 */
export const RIDE_COSTING = { top_speed: 80, use_primary: 1, use_hills: 1 };

export function encodeShape(shape: LngLat[]): string {
  let out = '';
  let last = [0, 0];
  for (const [lng, lat] of shape) {
    const now = [Math.round(lat * 1e6), Math.round(lng * 1e6)];
    for (const k of [0, 1]) {
      const d = now[k] - last[k];
      let v = d < 0 ? ~(d << 1) : d << 1;
      while (v >= 0x20) {
        out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
        v >>>= 5;
      }
      out += String.fromCharCode(v + 63);
    }
    last = now;
  }
  return out;
}

/** Drops points that sit within `tolerance` metres of the line without them (Douglas-Peucker). */
export function simplify(shape: LngLat[], tolerance: number): LngLat[] {
  const keep = new Set([0, shape.length - 1]);
  const todo: [number, number][] = [[0, shape.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    const line = [shape[a], shape[b]];
    const route = { shape: line, cum: cumulative(line), steps: [], km: 0, seconds: 0 };
    let worst = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const off = nearest(route, shape[i], -Infinity, Infinity)?.off ?? metres(shape[i], shape[a]);
      if (off > worst) [worst, at] = [off, i];
    }
    if (at > 0) {
      keep.add(at);
      todo.push([a, at], [at, b]);
    }
  }
  return shape.filter((_, i) => keep.has(i));
}

/** Changes when a stop moves, so a test can tell that the saved roads are out of date. */
export const legKey = (from: { pos: LngLat }, to: { pos: LngLat; via?: LngLat[] }) =>
  [from.pos, ...(to.via ?? []), to.pos].map((p) => p.map((n) => n.toFixed(5)).join(',')).join(' ');

/** The via points that are still ahead of a position on the leg they belong to. */
export function viasAhead(leg: LngLat[], via: LngLat[], pos: LngLat): LngLat[] {
  const route = { shape: leg, cum: cumulative(leg), steps: [], km: 0, seconds: 0 };
  const here = matchRoute(route, pos, 0).along;
  return via.filter((v) => matchRoute(route, v, 0).along > here + 500);
}
