// Turns the ride plan into a timetable: no DOM or network, so it can be unit tested.
import { decodeShape, type LngLat } from './nav';
import { DAYS as FIRST_DAYS, type Day, type Person, type Stop } from './ride';
import type { Leg } from './roads';
import saved from './ride-routes.json';

export let DAYS: Day[] = FIRST_DAYS;
export let STOPS: Stop[] = DAYS.flatMap((d) => d.stops);
export let legs = saved as Record<string, Leg | undefined>;
export let PEOPLE: Person[] = [];
const shapes = new Map<string, LngLat[]>();

/** Replaces the whole plan. Everything that imports DAYS, STOPS or legs sees the new one. */
export function setPlan(days: Day[], nextLegs: Record<string, Leg | undefined>, people: Person[] = []) {
  PEOPLE = people;
  DAYS = days;
  STOPS = days.flatMap((d) => d.stops);
  legs = nextLegs;
  shapes.clear();
}

/** The leg that ends at a stop. The first stop has none: everyone rides there from their own place. */
export const legTo = (id: string): Leg | null => legs[id] ?? null;
export function legShape(id: string): LngLat[] {
  if (!shapes.has(id)) shapes.set(id, legs[id] ? decodeShape(legs[id]!.shape) : []);
  return shapes.get(id)!;
}

/** Minutes of plans between the stop before and this one. */
export const planMinutes = (stop: Stop | null) => (stop?.plans ?? []).reduce((n, p) => n + p.minutes, 0);

export interface Row {
  stop: Stop;
  number: number;
  leg: Leg | null;
  /** Seconds of riding to the stop: the admin's own number, or the estimate. */
  seconds: number;
  /** Minutes after midnight on the day of the ride. Can pass 1440. */
  arrive: number;
  leave: number;
}

/** The ride from the rider's own location to the first stop of day 1. */
export interface Lead {
  km: number;
  seconds: number;
  /** Minutes after midnight when it began, if that was later than planned. */
  leave?: number;
  /** Minutes after midnight when the rider really reached the first stop. */
  arrived?: number;
}

/** Minutes since midnight in the Philippines at the start of the day's date. */
export const minutesInto = (day: Day, now: number) => (now - Date.parse(`${day.date}T00:00:00+08:00`)) / 60000;
/** True from the time to leave until a day later. */
export function hasLeft(day: Day, now: number): boolean {
  const late = minutesInto(day, now) - Number(day.depart.slice(0, 2)) * 60 - Number(day.depart.slice(3));
  return late >= 0 && late < 1440;
}

/**
 * Pass `lead` for day 1 only. The other days start from the last stop of the day before.
 * `roadTo` lets the admin panel try out roads that are not saved yet.
 */
export function timetable(day: Day, lead: Lead | null = null, roadTo: (stop: Stop) => Leg | null = (s) => legTo(s.id)): { rows: Row[]; km: number; ride: number; end: number } {
  const [hour, minute] = day.depart.split(':').map(Number);
  const depart = hour * 60 + minute;
  let clock = depart;
  let km = lead?.km ?? 0;
  let ride = lead?.seconds ?? 0;
  if (lead) clock = lead.arrived ?? Math.max(clock, lead.leave ?? 0) + lead.seconds / 60;
  const rows = day.stops.map((stop, i) => {
    const leg = roadTo(stop);
    const seconds = leg ? (stop.ride !== undefined ? stop.ride * 60 : leg.seconds) : 0;
    if (leg) {
      km += leg.km;
      ride += seconds;
      clock += seconds / 60 + planMinutes(stop);
    }
    const arrive = clock;
    // "Leave now", ticked after this rider reached the first stop, means leaving that stop.
    clock = !i && lead?.arrived !== undefined && depart > lead.arrived ? depart : clock + stop.stay;
    return { stop, number: STOPS.indexOf(stop) + 1, leg, seconds, arrive, leave: clock };
  });
  return { rows, km, ride, end: rows[rows.length - 1].arrive };
}

/** Estimates are rounded to five minutes so they do not look more exact than they are. Pass 1 for a time that is known. */
export function clockText(minutes: number, step = 5): string {
  const m = Math.round(minutes / step) * step;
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
