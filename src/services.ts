import { RIDE_COSTING, cumulative, decodeShape, type LngLat, type Route, type Step } from './nav';

/** West, south, east, north edges of the Philippines. */
export const PHILIPPINES = [116, 4.2, 127, 21.5] as const;

export interface Place {
  /** Set when the place is a stop of the ride. */
  id?: string;
  name: string;
  detail: string;
  pos: LngLat;
}

/** An error whose message is written for the person using the app. */
export class FriendlyError extends Error {}

async function getJson(service: string, url: string, init: RequestInit, signal: AbortSignal, again = false): Promise<{ ok: boolean; body: any }> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new FriendlyError(
      navigator.onLine === false
        ? 'You are offline. Connect to the internet and try again.'
        : `The ${service} service did not respond. Try again in a moment.`,
    );
  }
  if (res.status === 429 && again) {
    await new Promise((r) => setTimeout(r, 1500));
    signal.throwIfAborted();
    return getJson(service, url, init, signal);
  }
  if (res.status === 429) throw new FriendlyError(`The free ${service} service is busy. Wait a minute, then try again.`);
  const body = await res.json().catch(() => null);
  return { ok: res.ok, body };
}

export async function searchPlaces(query: string, near: LngLat | null, signal: AbortSignal): Promise<Place[]> {
  const typed = query.match(/^\s*\(?\s*(\d{1,2}\.\d+)\s*,\s*(1\d{2}\.\d+)\s*\)?\s*$/);
  if (typed) {
    // Coordinates copied from a map app, for places the search does not know.
    const [lat, lng] = [Number(typed[1]), Number(typed[2])];
    const [west, south, east, north] = PHILIPPINES;
    return lng >= west && lng <= east && lat >= south && lat <= north ? [{ name: 'Dropped pin', detail: `${lat}, ${lng}`, pos: [lng, lat] }] : [];
  }
  const params = new URLSearchParams({ q: query, limit: '10', lang: 'en', bbox: PHILIPPINES.join(',') });
  if (near) {
    // About 1 km precision is enough to rank nearby places first.
    params.set('lon', near[0].toFixed(2));
    params.set('lat', near[1].toFixed(2));
  }
  const { ok, body } = await getJson('search', `https://photon.komoot.io/api/?${params}`, {}, signal);
  if (!ok || !Array.isArray(body?.features)) throw new FriendlyError('Search is not working right now. Try again in a moment.');
  const seen = new Set<string>();
  const places: Place[] = [];
  for (const f of body.features) {
    const p = f.properties ?? {};
    if (p.countrycode !== 'PH') continue;
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name || street || p.city || p.country;
    if (!name) continue;
    const parts = [p.name ? street : '', p.district, p.city, p.county, p.state];
    const detail = [...new Set(parts.filter((x) => x && x !== name))].join(', ');
    if (seen.has(`${name}|${detail}`)) continue;
    seen.add(`${name}|${detail}`);
    places.push({ name, detail, pos: f.geometry.coordinates });
  }
  return places;
}

async function findPart(from: LngLat, to: LngLat, signal: AbortSignal) {
  const { ok, body } = await getJson(
    'route',
    'https://valhalla1.openstreetmap.de/route',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'navigation-app' },
      body: JSON.stringify({
        locations: [from, to].map(([lon, lat]) => ({ lat, lon })),
        costing: 'motor_scooter',
        costing_options: { motor_scooter: RIDE_COSTING },
        units: 'kilometers',
        language: 'en-US',
      }),
    },
    signal,
    true, // A road through several points is several requests, which can be too quick for the free server.
  );
  if (!ok || !body?.trip) {
    if (body?.error_code === 154) throw new FriendlyError('That is more than 200 km away, which is too far for one route. Pick a closer stop, or try again when you are nearer.');
    if (body?.error_code === 171 || body?.error_code === 442) throw new FriendlyError('No motorcycle route found between these places.');
    throw new FriendlyError('The route service could not make this route. Try again, or choose another place.');
  }
  const leg = body.trip.legs[0];
  // Scooter routing does not use expressways. This is a second check, because motorcycles are not allowed on them.
  if (leg.maneuvers.some((m: any) => m.highway)) throw new FriendlyError('The only route found uses an expressway, so it is not shown.');
  return { shape: decodeShape(leg.shape), km: body.trip.summary.length as number, seconds: body.trip.summary.time as number, maneuvers: leg.maneuvers as any[] };
}

/** Finds a motorcycle route without expressways. `pace` turns scooter time into riding time. */
export async function findRoute(from: LngLat, to: LngLat, via: LngLat[], pace: number, signal: AbortSignal): Promise<Route> {
  const points = [from, ...via, to];
  const shape: LngLat[] = [];
  const steps: Step[] = [];
  let km = 0;
  let seconds = 0;
  for (let i = 1; i < points.length; i++) {
    const part = await findPart(points[i - 1], points[i], signal);
    if (i > 1) steps.pop(); // Arriving at a via point is not an arrival.
    for (const m of part.maneuvers) {
      steps.push({ type: m.type, text: m.instruction, km: m.length, seconds: m.time * pace, at: shape.length + m.begin_shape_index });
    }
    shape.push(...part.shape);
    km += part.km;
    seconds += part.seconds * pace;
  }
  return { shape, cum: cumulative(shape), km, seconds, steps };
}
