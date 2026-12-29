// Works out the road between two stops, for the build script and the admin editor.
import { RIDE_COSTING, cumulative, decodeShape, encodeShape, legKey, metres, simplify, type LngLat } from './nav.ts';
import type { Stop } from './ride.ts';

export interface Leg {
  key: string;
  km: number;
  seconds: number;
  /** Riding time divided by the routing service's slow scooter time, for live routes on the same road. */
  pace: number;
  shape: string;
}

/** An error whose message is written for the person editing the ride. */
export class RoadError extends Error {}

interface Road { shape: LngLat[]; km: number; seconds: number; maneuvers: any[]; highway: boolean }

let last = 0;
async function ask(from: LngLat, to: LngLat, costing: string, options: object, again = true): Promise<Road | 'too far'> {
  // The free server allows one request a second.
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  let res: Response;
  try {
    res = await fetch('https://valhalla1.openstreetmap.de/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'navigation-app' },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        locations: [from, to].map(([lon, lat]) => ({ lat, lon })),
        costing, costing_options: { [costing]: options }, units: 'kilometers',
      }),
    });
  } catch {
    throw new RoadError('The route service did not respond. Try again in a moment.');
  }
  if (res.status === 429 && again) {
    await new Promise((r) => setTimeout(r, 4000));
    return ask(from, to, costing, options, false);
  }
  const body = await res.json().catch(() => null);
  if (body?.error_code === 154) return 'too far';
  if (!body?.trip) throw new RoadError(res.status === 429 ? 'The free route service is busy. Wait a minute, then try again.' : 'No motorcycle road was found.');
  const leg = body.trip.legs[0];
  return {
    shape: decodeShape(leg.shape), km: leg.summary.length, seconds: leg.summary.time,
    maneuvers: leg.maneuvers, highway: leg.maneuvers.some((m: any) => m.highway),
  };
}

/** Points every 130 km or so along a long road, never on an expressway or an unnamed ramp. */
export function splitPoints(shape: LngLat[], maneuvers: { highway?: boolean; street_names?: string[]; begin_shape_index: number; end_shape_index: number }[]): LngLat[] {
  const cum = cumulative(shape);
  const total = cum[cum.length - 1];
  const parts = Math.ceil(total / 130_000);
  const free = shape.map(() => false);
  for (const m of maneuvers) if (!m.highway && m.street_names?.length) free.fill(true, m.begin_shape_index + 1, m.end_shape_index);
  const out: LngLat[] = [];
  for (let k = 1; k < parts; k++) {
    const want = (total * k) / parts;
    let best = -1;
    for (let i = 0; i < shape.length; i++) if (free[i] && (best < 0 || Math.abs(cum[i] - want) < Math.abs(cum[best] - want))) best = i;
    if (best > 0 && !out.includes(shape[best])) out.push(shape[best]);
  }
  return out;
}

interface Part { road: Road; seconds: number }
/** Stretches already found, so that moving one point asks only for the roads on either side of it. */
const parts = new Map<string, Part>();
const partKey = (a: LngLat, b: LngLat) => `${a.join()} ${b.join()}`;

/** Roads through the via points, or null when a part is over the service's 200 km limit. */
async function through(from: { pos: LngLat }, to: Pick<Stop, 'name' | 'pos'>, via: LngLat[]) {
  const points = [from.pos, ...via, to.pos];
  const shape: LngLat[] = [];
  const found: Part[] = [];
  let [km, slow, seconds] = [0, 0, 0];
  for (let k = 1; k < points.length; k++) {
    const part = parts.get(partKey(points[k - 1], points[k])) ?? await findPart(k);
    if (!part) return null;
    found.push(part);
    shape.push(...part.road.shape);
    km += part.road.km;
    slow += part.road.seconds;
    seconds += part.seconds;
  }
  /** The via points moved onto the road they were matched to. */
  const passed = found.slice(0, -1).map((p) => p.road.shape[p.road.shape.length - 1]);
  const onRoad = [from.pos, ...passed, to.pos];
  found.forEach((p, i) => {
    parts.set(partKey(points[i], points[i + 1]), p);
    parts.set(partKey(onRoad[i], onRoad[i + 1]), p);
  });
  const leg: Leg = {
    key: legKey(from, { pos: to.pos, via }), km: +km.toFixed(1), seconds: Math.round(seconds),
    pace: slow ? +(seconds / slow).toFixed(2) : 1, shape: encodeShape(simplify(shape, 8)),
  };
  return { leg, passed };

  async function findPart(k: number): Promise<Part | null> {
    const road = await ask(points[k - 1], points[k], 'motor_scooter', RIDE_COSTING);
    if (road === 'too far') return null;
    if (road.highway) throw new RoadError(`${to.name}: the only road found uses an expressway.`);
    if (metres(road.shape[road.shape.length - 1], points[k]) > 2000) {
      throw new RoadError(k < points.length - 1 ? 'No motorcycle road is near that point. Try another place.' : `${to.name}: no road gets close to this place. Check its position.`);
    }
    // Scooter routing is the only kind here that never uses expressways, but it is slow on hills.
    // Where the motorcycle route is the same road, use its time.
    const moto = await ask(points[k - 1], points[k], 'motorcycle', {}).catch(() => null);
    const same = moto && moto !== 'too far' && !moto.highway && Math.abs(moto.km - road.km) < road.km * 0.05;
    return { road, seconds: same ? moto.seconds : road.seconds };
  }
}

/** The leg to a stop, the via points it needs, and those points moved onto the road. Never uses expressways. */
export async function buildLeg(from: { pos: LngLat }, to: Pick<Stop, 'name' | 'pos' | 'via'>): Promise<{ leg: Leg; via?: LngLat[]; passed: LngLat[] }> {
  const direct = await through(from, to, to.via ?? []);
  if (direct) return { ...direct, via: to.via };
  if (to.via?.length) throw new RoadError(`Part of the road to ${to.name} would be over 200 km without a point. Move a point nearer the middle.`);
  // Too long for one request. Other kinds of route have a higher limit, so use one only to choose where to split.
  for (const [costing, options] of [['motorcycle', {}], ['auto', { use_highways: 0, use_tolls: 0 }]] as const) {
    try {
      const guide = await ask(from.pos, to.pos, costing, options);
      if (guide === 'too far') continue;
      const via = splitPoints(guide.shape, guide.maneuvers).map(([x, y]): LngLat => [+x.toFixed(6), +y.toFixed(6)]);
      const made = via.length ? await through(from, to, via) : null;
      if (made) return { ...made, via };
    } catch (e) {
      if (!(e instanceof RoadError)) throw e;
    }
  }
  throw new RoadError(`No road without expressways was found to ${to.name}. Add a stop in between, or check its place.`);
}
