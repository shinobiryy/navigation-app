import type { Lead } from './plan';

const DONE = 'navigation-app.visited';
const LEAD = 'navigation-app.lead';

/** The ride to the first stop, kept on this device so that times still show without a signal. `key` names the stop and date. */
export function loadLead(key: string): Lead | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LEAD) ?? 'null');
    return kept?.key === key && Number.isFinite(kept.lead?.seconds) && Number.isFinite(kept.lead?.km) ? kept.lead : null;
  } catch {
    return null;
  }
}
export function storeLead(key: string, lead: Lead) {
  try {
    localStorage.setItem(LEAD, JSON.stringify({ key, lead }));
  } catch {
    // Storage is blocked. The times still work until the page closes.
  }
}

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
