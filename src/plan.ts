// Turns the ride plan into a timetable: no DOM or network, so it can be unit tested.
import { decodeShape, type LngLat } from './nav';
import { DAYS, type Day, type Stop } from './ride';
import saved from './ride-routes.json';

export interface Leg {
  key: string;
  km: number;
  seconds: number;
  /** Riding time divided by the routing service's slow scooter time, for live routes on the same road. */
  pace: number;
  shape: string;
}
const legs = saved as Record<string, Leg | undefined>;
const shapes = new Map<string, LngLat[]>();

/** The leg that ends at a stop. The first stop has none: everyone rides there from their own place. */
export const legTo = (id: string): Leg | null => legs[id] ?? null;
export function legShape(id: string): LngLat[] {
  if (!shapes.has(id)) shapes.set(id, legs[id] ? decodeShape(legs[id].shape) : []);
  return shapes.get(id)!;
}

export const STOPS: Stop[] = DAYS.flatMap((d) => d.stops);

export interface Row {
  stop: Stop;
  number: number;
  leg: Leg | null;
  /** Minutes after midnight on the day of the ride. Can pass 1440. */
  arrive: number;
  leave: number;
}

export function timetable(day: Day): { rows: Row[]; km: number; ride: number; end: number } {
  const [hour, minute] = day.depart.split(':').map(Number);
  let clock = hour * 60 + minute;
  let km = 0;
  let ride = 0;
  const rows = day.stops.map((stop) => {
    const leg = legTo(stop.id);
    if (leg) {
      km += leg.km;
      ride += leg.seconds;
      clock += leg.seconds / 60 + (stop.rest ?? 0);
    }
    const arrive = clock;
    clock += stop.stay;
    return { stop, number: STOPS.indexOf(stop) + 1, leg, arrive, leave: clock };
  });
  return { rows, km, ride, end: rows[rows.length - 1].arrive };
}

/** Estimates are rounded to five minutes so they do not look more exact than they are. */
export function clockText(minutes: number): string {
  const m = Math.round(minutes / 5) * 5;
  const inDay = ((m % 1440) + 1440) % 1440;
  const h = Math.floor(inDay / 60);
  const text = `${h % 12 || 12}:${String(inDay % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  return m >= 1440 ? `${text} (next day)` : m < 0 ? `${text} (day before)` : text;
}

export function dateText(date: string, style: 'long' | 'short'): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: style, month: style, day: 'numeric', ...(style === 'long' ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });
}
