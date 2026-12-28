// Keeps this phone's ride plan the same as everyone else's.
import type { Day, Person } from './ride';
import type { Leg } from './roads';

export interface Plan {
  version: number;
  days: Day[];
  legs: Record<string, Leg>;
  people?: Person[];
}

export const SYNC_URL: string = (import.meta.env.VITE_SYNC_URL ?? '').replace(/\/$/, '');
const KEY = 'navigation-app.plan';

/** The last plan received, so the app opens with it even without a signal. */
export function loadPlan(): Plan | null {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return p?.version > 0 && Array.isArray(p.days) && p.days.length && p.legs ? p : null;
  } catch {
    return null;
  }
}

export function watchPlan(onPlan: (plan: Plan) => void, onState: (connected: boolean) => void) {
  if (!SYNC_URL) return;
  let ws: WebSocket | null = null;
  let retry = 0;
  let delay = 1000;
  let heard = 0;
  const connect = () => {
    clearTimeout(retry);
    if (ws) {
      ws.onclose = ws.onmessage = null;
      ws.close();
    }
    heard = Date.now();
    ws = new WebSocket(`${SYNC_URL.replace(/^http/, 'ws')}/live`);
    ws.onmessage = (e) => {
      heard = Date.now();
      delay = 1000;
      onState(true);
      if (e.data === 'pong') return;
      const plan: Plan = JSON.parse(e.data);
      if (!plan.version) return;
      try {
        localStorage.setItem(KEY, e.data);
      } catch {
        // Storage is blocked. The plan still works until the page closes.
      }
      onPlan(plan);
    };
    ws.onclose = () => {
      onState(false);
      retry = window.setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30000);
    };
  };
  connect();
  // Phones drop connections without telling the page, so ask now and then, and start again after silence.
  setInterval(() => {
    if (Date.now() - heard > 50000) connect();
    else if (ws?.readyState === WebSocket.OPEN) ws.send('ping');
  }, 20000);
  const wake = () => {
    if (document.visibilityState === 'visible' && (ws?.readyState !== WebSocket.OPEN || Date.now() - heard > 25000)) connect();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', connect);
}

export async function post(path: '/login' | '/plan' | '/photo', body: object): Promise<{ status: number; version?: number; id?: string }> {
  try {
    const res = await fetch(SYNC_URL + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    return { ...(await res.json().catch(() => ({}))), status: res.status };
  } catch {
    return { status: 0 };
  }
}

export const photoUrl = (id: string) => `${SYNC_URL}/photo/${id}`;
