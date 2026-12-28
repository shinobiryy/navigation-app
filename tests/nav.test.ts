import { describe, expect, it } from 'vitest';
import {
  OffRoute, cumulative, decodeShape, formatDistance, formatDuration, hasArrived, matchRoute, metres, progress,
  type LngLat, type Route,
} from '../src/nav';

const make = (shape: LngLat[], stepAt: number[]): Route => ({
  shape, cum: cumulative(shape), km: 0, seconds: 0,
  steps: stepAt.map((at, i) => ({ type: 8, text: `s${i}`, km: 0, seconds: i < stepAt.length - 1 ? 100 : 0, at })),
});
// East about 1112 m along the equator, then north about 1112 m.
const L = make([[0, 0], [0.01, 0], [0.01, 0.01]], [0, 1, 2]);

describe('shape', () => {
  it('decodes a real Valhalla shape', () => {
    const s = decodeShape('chkdcBo`epXqGn@oEb@s@F');
    expect(s).toHaveLength(4);
    expect(s[0][1]).toBeCloseTo(52.517, 3);
    expect(s[0][0]).toBeCloseTo(13.3888, 3);
  });
  it('measures distance', () => expect(metres([0, 0], [0, 1])).toBeCloseTo(111195, -1));
});

describe('matching', () => {
  it('snaps to the route', () => {
    const m = matchRoute(L, [0.005, 0.0001], 0);
    expect(m.along).toBeCloseTo(556, 0);
    expect(m.off).toBeCloseTo(11.1, 0);
    expect(m.bearing).toBeCloseTo(90);
  });
  it('stays on the current pass when a route uses the same road twice', () => {
    const back = make([[0, 0], [0.02, 0], [0, 0]], [0, 1, 2]);
    expect(matchRoute(back, [0.005, 0], 500).along).toBeCloseTo(556, 0);
    expect(matchRoute(back, [0.005, 0], 3800).along).toBeCloseTo(3892, -1);
  });
  it('recovers after a long GPS gap', () => expect(matchRoute(L, [0.01, 0.009], 0).along).toBeCloseTo(2113, -1));
});

describe('progress', () => {
  it('counts down to the next step', () => {
    const p = progress(L, 556);
    expect(p.step.text).toBe('s1');
    expect(p.metresToStep).toBeCloseTo(556, 0);
    expect(p.secondsLeft).toBeCloseTo(150, 0);
  });
  it('moves on after the turn', () => expect(progress(L, 1115).step.text).toBe('s2'));
  it('ends at zero', () => {
    const p = progress(L, L.cum[2]);
    expect(p.metresLeft).toBe(0);
    expect(p.secondsLeft).toBe(0);
  });
});

describe('leaving the route', () => {
  it('needs three misses in a row', () => {
    const o = new OffRoute();
    expect([80, 80, 5, 80, 80, 80].map((d) => o.update(d, 10))).toEqual([false, false, false, false, false, true]);
  });
  it('ignores poor readings', () => {
    const o = new OffRoute();
    expect([500, 500, 500, 500].some((d) => o.update(d, 300))).toBe(false);
    expect([60, 60, 60].some((d) => o.update(d, 50))).toBe(false);
  });
});

describe('arrival and formatting', () => {
  it('arrives only at the end', () => {
    expect(hasArrived(L, L.cum[2] - 10, { pos: [0.01, 0.0099], accuracy: 10 })).toBe(true);
    expect(hasArrived(L, 500, { pos: [0.005, 0], accuracy: 10 })).toBe(false);
  });
  it('formats', () => {
    expect([5, 94, 740, 996, 1500, 25000].map(formatDistance)).toEqual(['Now', '90 m', '750 m', '1.0 km', '1.5 km', '25 km']);
    expect([10, 3540, 3600, 5400].map(formatDuration)).toEqual(['1 min', '59 min', '1 h', '1 h 30 min']);
  });
});
