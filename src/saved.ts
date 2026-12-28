const DONE = 'navigation-app.visited';

/** Ids of the ride stops already visited, kept on this device only. */
export function loadDone(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(DONE) ?? '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function storeDone(ids: string[]): boolean {
  try {
    localStorage.setItem(DONE, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}
