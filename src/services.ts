import { cumulative, decodeShape, type LngLat, type Route } from './nav';

export type Mode = 'auto' | 'motor_scooter' | 'bicycle' | 'pedestrian';

export interface Place {
  name: string;
  detail: string;
  pos: LngLat;
}

/** An error whose message is written for the person using the app. */
export class FriendlyError extends Error {}

async function getJson(service: string, url: string, init: RequestInit, signal: AbortSignal) {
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
  if (res.status === 429) throw new FriendlyError(`The free ${service} service is busy. Wait a minute, then try again.`);
  const body = await res.json().catch(() => null);
  return { ok: res.ok, body };
}

export async function searchPlaces(query: string, near: LngLat | null, signal: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ q: query, limit: '7', lang: 'en' });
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
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name || street || p.city || p.country;
    if (!name) continue;
    const parts = [p.name ? street : '', p.district, p.city, p.state, p.country];
    const detail = [...new Set(parts.filter((x) => x && x !== name))].join(', ');
    if (seen.has(`${name}|${detail}`)) continue;
    seen.add(`${name}|${detail}`);
    places.push({ name, detail, pos: f.geometry.coordinates });
  }
  return places;
}

export async function findRoute(from: LngLat, to: LngLat, mode: Mode, signal: AbortSignal): Promise<Route> {
  const { ok, body } = await getJson(
    'route',
    'https://valhalla1.openstreetmap.de/route',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'navigation-app' },
      body: JSON.stringify({
        locations: [from, to].map(([lon, lat]) => ({ lat, lon })),
        costing: mode,
        units: 'kilometers',
        language: 'en-US',
      }),
    },
    signal,
  );
  if (!ok || !body?.trip) {
    if (body?.error_code === 154) throw new FriendlyError('That is too far for this way of travelling. Try another one, or a closer place.');
    if (body?.error_code === 171 || body?.error_code === 442) throw new FriendlyError('No route found between these places for this way of travelling.');
    throw new FriendlyError('The route service could not make this route. Try again, or choose another place.');
  }
  const leg = body.trip.legs[0];
  const shape = decodeShape(leg.shape);
  return {
    shape,
    cum: cumulative(shape),
    km: body.trip.summary.length,
    seconds: body.trip.summary.time,
    steps: leg.maneuvers.map((m: any) => ({
      type: m.type,
      text: m.instruction,
      km: m.length,
      seconds: m.time,
      at: m.begin_shape_index,
    })),
  };
}
