import type { Place } from './services';

const KEY = 'navigation-app.saved';

export function loadSaved(): Place[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(list)) return [];
    return list.filter(
      (p) => typeof p?.name === 'string' && Array.isArray(p.pos) && p.pos.length === 2 && p.pos.every(Number.isFinite),
    );
  } catch {
    return [];
  }
}

/** Returns false when the browser refuses to store data, as some private windows do. */
export function storeSaved(places: Place[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(places));
    return true;
  } catch {
    return false;
  }
}

export const samePlace = (a: Place, b: Place) =>
  Math.abs(a.pos[0] - b.pos[0]) < 1e-5 && Math.abs(a.pos[1] - b.pos[1]) < 1e-5;
