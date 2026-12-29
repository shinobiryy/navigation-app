import { describe, expect, it } from 'vitest';
import { cumulative, decodeShape, encodeShape, legKey, metres, simplify, viasAhead, type LngLat } from '../src/nav';
import { STOPS, clockText, dateText, hasLeft, legShape, legTo, timetable } from '../src/plan';
import { DAYS } from '../src/ride';
import { splitPoints } from '../src/roads';

describe('the ride plan', () => {
  it('has saved roads that match the stops. If this fails, run "npm run ride"', () => {
    for (let i = 1; i < STOPS.length; i++) expect(legTo(STOPS[i].id)?.key, STOPS[i].name).toBe(legKey(STOPS[i - 1], STOPS[i]));
  });
  it('has roads that start and end at the stops', () => {
    for (let i = 1; i < STOPS.length; i++) {
      const shape = legShape(STOPS[i].id);
      expect(metres(shape[0], STOPS[i - 1].pos), STOPS[i].name).toBeLessThan(250);
      expect(metres(shape.at(-1)!, STOPS[i].pos), STOPS[i].name).toBeLessThan(250);
      expect(Math.abs(cumulative(shape).at(-1)! / 1000 / legTo(STOPS[i].id)!.km - 1)).toBeLessThan(0.05);
    }
  });
  it('is on the planned dates, with unique stops', () => {
    expect(DAYS.map((d) => dateText(d.date, 'long'))).toEqual(['Friday, January 15, 2027', 'Saturday, January 16, 2027']);
    expect(new Set(STOPS.map((s) => s.id)).size).toBe(STOPS.length);
  });
  it('adds riding, stops and breaks', () => {
    const { rows } = timetable(DAYS[0]);
    expect(rows[0].leave).toBe(300);
    expect(rows[1].arrive).toBeCloseTo(300 + legTo('san-nicolas')!.seconds / 60);
    expect(rows[2].arrive).toBeCloseTo(rows[1].arrive + 30 + legTo('malico')!.seconds / 60);
    const last = timetable(DAYS[1]).rows;
    expect(last[2].arrive).toBeCloseTo(last[1].leave + 60 + legTo('technohub')!.seconds / 60);
  });
  it('counts day 1 from the rider\'s own location, not from the first stop', () => {
    const day = { ...DAYS[0], depart: '02:00' };
    const { rows, km } = timetable(day, { km: 90, seconds: 2.5 * 3600 });
    expect(clockText(rows[0].arrive)).toBe('4:30 AM');
    expect(rows[1].arrive).toBeCloseTo(270 + rows[0].stop.stay + legTo('san-nicolas')!.seconds / 60);
    expect(km).toBeCloseTo(90 + timetable(day).km);
  });
  it('counts from the real time when the rider leaves late, never earlier than planned', () => {
    const day = { ...DAYS[0], depart: '02:00' };
    expect(timetable(day, { km: 9, seconds: 1800, leave: 150 }).rows[0].arrive).toBe(180);
    expect(timetable(day, { km: 9, seconds: 1800, leave: 60 }).rows[0].arrive).toBe(150);
    const at = (t: string) => hasLeft(day, Date.parse(`${t}:00+08:00`));
    expect([at('2027-01-15T01:59'), at('2027-01-15T02:00'), at('2027-01-16T02:00')]).toEqual([false, true, false]);
  });
  it('leaves the first stop at the time to leave, when the rider was already there', () => {
    const lead = { km: 9, seconds: 1800, leave: 300, arrived: 330 };
    const at = (depart: string) => timetable({ ...DAYS[0], depart }, lead).rows;
    expect([at('05:00')[0].arrive, at('05:00')[0].leave]).toEqual([330, 330 + DAYS[0].stops[0].stay]);
    expect([at('06:12')[0].arrive, at('06:12')[0].leave]).toEqual([330, 372]);
    expect(at('06:12')[1].arrive).toBeCloseTo(372 + legTo('san-nicolas')!.seconds / 60);
  });
  it('can try out a road that is not saved', () => {
    const usual = timetable(DAYS[0]);
    const tried = timetable(DAYS[0], null, (s) => (s.id === 'aritao' ? { ...legTo(s.id)!, km: legTo(s.id)!.km + 10, seconds: legTo(s.id)!.seconds + 1200 } : legTo(s.id)));
    expect(tried.km - usual.km).toBeCloseTo(10);
    expect(tried.end - usual.end).toBeCloseTo(20);
  });
  it('writes a known time to the minute', () => expect(clockText(372, 1)).toBe('6:12 AM'));
  it('writes clock times', () => {
    expect([0, 303, 720, 1439, 1500, -30].map((m) => clockText(m))).toEqual(['12:00 AM', '5:05 AM', '12:00 PM', '12:00 AM (next day)', '1:00 AM (next day)', '11:30 PM (day before)']);
  });
});

describe('long legs', () => {
  const home = STOPS.at(-1)!;
  it('drops via points already passed', () => {
    const shape = legShape(home.id);
    expect(viasAhead(shape, home.via!, STOPS.at(-2)!.pos)).toEqual(home.via);
    expect(viasAhead(shape, home.via!, [120.9365, 16.0815])).toEqual([home.via![1]]);
    expect(viasAhead(shape, home.via!, STOPS[0].pos)).toEqual([]);
  });
  it('encodes and simplifies shapes', () => {
    const s: LngLat[] = [[120.9, 15.2], [120.95, 15.20001], [121, 15.2], [121, 15.3]];
    expect(decodeShape(encodeShape(s))).toEqual(s);
    expect(simplify(s, 8)).toEqual([s[0], s[2], s[3]]);
  });
});

describe('splitting a long road', () => {
  // About 333 km north, with the middle on an expressway.
  const road: LngLat[] = Array.from({ length: 31 }, (_, i) => [121, 14 + i / 10]);
  it('makes parts under 200 km', () => {
    const p = splitPoints(road, [{ street_names: ['1'], begin_shape_index: 0, end_shape_index: 30 }]);
    expect(p).toHaveLength(2);
    [road[0], ...p, road[30]].reduce((a, b) => (expect(metres(a, b)).toBeLessThan(200_000), b));
  });
  it('never splits on an expressway', () => {
    const p = splitPoints(road, [
      { street_names: ['1'], begin_shape_index: 0, end_shape_index: 8 },
      { street_names: ['E1'], highway: true, begin_shape_index: 8, end_shape_index: 11 },
      { begin_shape_index: 11, end_shape_index: 12 },
      { street_names: ['1'], begin_shape_index: 12, end_shape_index: 30 },
    ]);
    expect(p[0][1] < 14.8 || p[0][1] > 15.2).toBe(true);
  });
  it('uses the riding time typed by the admin', () => {
    const day = structuredClone(DAYS[0]);
    day.stops[1].ride = 100;
    expect(timetable({ ...day, stops: day.stops.slice(0, 2) }).rows[1].arrive).toBe(400);
  });
});
