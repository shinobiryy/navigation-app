// Holds the shared ride plan. Anyone can read it; changing it needs the password, kept as the ADMIN_PASSWORD secret.
// Every open app keeps a WebSocket here and gets a new plan the moment it is saved.
import { DurableObject } from 'cloudflare:workers';

const MAX_BODY = 900_000;
const WINDOW = 15 * 60_000;
const TRIES_PER_PERSON = 5;
const TRIES_IN_ALL = 100;

const digest = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
async function same(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return crypto.subtle.timingSafeEqual(x, y);
}

const text = (v, max, min = 0) => typeof v === 'string' && v.length <= max && v.trim().length >= min;
const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
const inPhilippines = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 116 && p[0] <= 127 && p[1] >= 4.2 && p[1] <= 21.5;

/** Returns a clean copy with known fields only, or null when anything is wrong. */
export function cleanPlan(input) {
  const { days, legs } = input ?? {};
  if (!Array.isArray(days) || !days.length || days.length > 10 || !legs || typeof legs !== 'object') return null;
  const ids = new Set();
  const out = { days: [], legs: {} };
  for (const d of days) {
    if (!text(d?.title, 40, 1) || !/^\d{4}-\d\d-\d\d$/.test(d.date) || Number.isNaN(Date.parse(d.date)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.depart)) return null;
    if (!Array.isArray(d.stops) || !d.stops.length || d.stops.length > 30) return null;
    const stops = [];
    for (const s of d.stops) {
      if (!text(s?.id, 40, 1) || ids.has(s.id) || !text(s.name, 100, 1) || !text(s.detail, 300) || !inPhilippines(s.pos) || !whole(s.stay, 2880)) return null;
      if (s.rest !== undefined && !whole(s.rest, 1440)) return null;
      if (s.ride !== undefined && !whole(s.ride, 2880)) return null;
      if (s.via !== undefined && !(Array.isArray(s.via) && s.via.length <= 10 && s.via.every(inPhilippines))) return null;
      const first = !ids.size;
      ids.add(s.id);
      stops.push({ id: s.id, name: s.name.trim(), detail: s.detail.trim(), pos: s.pos, stay: s.stay, rest: s.rest, ride: s.ride, via: s.via });
      if (first) continue;
      const g = Object.hasOwn(legs, s.id) ? legs[s.id] : null;
      if (!g || !text(g.key, 1000, 1) || !text(g.shape, 400_000, 1) || ![g.km, g.seconds, g.pace].every((n) => Number.isFinite(n) && n >= 0)) return null;
      out.legs[s.id] = { key: g.key, km: g.km, seconds: g.seconds, pace: g.pace, shape: g.shape };
    }
    out.days.push({ title: d.title.trim(), date: d.date, depart: d.depart, stops });
  }
  return out;
}

const json = (status, body) => Response.json(body, { status });

export class Ride extends DurableObject {
  /** Failed tries by person. Kept in storage so that a restart does not reset them. */
  async allowed(password, who) {
    const now = Date.now();
    const recent = ((await this.ctx.storage.get('tries')) ?? []).filter((t) => t.at > now - WINDOW);
    if (recent.length >= TRIES_IN_ALL || recent.filter((t) => t.who === who).length >= TRIES_PER_PERSON) return 429;
    // Count the try before comparing, so that many tries sent at once cannot slip past the limit.
    const id = crypto.randomUUID();
    await this.ctx.storage.put('tries', [...recent, { at: now, who, id }]);
    if (this.env.ADMIN_PASSWORD && typeof password === 'string' && await same(password, this.env.ADMIN_PASSWORD)) {
      await this.ctx.storage.put('tries', ((await this.ctx.storage.get('tries')) ?? []).filter((t) => t.id !== id));
      return 200;
    }
    return 401;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/live') {
      if (request.headers.get('Upgrade') !== 'websocket') return json(426, { error: 'WebSocket only' });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify((await this.ctx.storage.get('plan')) ?? { version: 0 }));
      return new Response(null, { status: 101, webSocket: client });
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json(413, { error: 'Too large' });
    let body;
    try { body = JSON.parse(raw); } catch { return json(400, { error: 'Bad request' }); }
    const status = await this.allowed(body?.password, request.headers.get('CF-Connecting-IP') ?? 'unknown');
    if (status !== 200) return json(status, { error: status === 429 ? 'Too many tries' : 'Wrong password' });
    if (pathname === '/login') return json(200, { ok: true });

    const plan = cleanPlan(body);
    if (!plan) return json(400, { error: 'The plan is not valid' });
    const version = (await this.ctx.storage.get('plan'))?.version ?? 0;
    if (body.base !== version) return json(409, { error: 'The plan was changed by someone else', version });
    const next = { version: version + 1, ...plan };
    await this.ctx.storage.put('plan', next);
    const message = JSON.stringify(next);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(message); } catch { /* That phone has gone; it reads the plan again when it reconnects. */ }
    }
    return json(200, { version: next.version });
  }

  webSocketMessage() {}
  webSocketClose(ws, code) {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* Already closed. */ }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (origin !== env.APP_ORIGIN) return json(403, { error: 'Wrong site' });
    const cors = { 'Access-Control-Allow-Origin': env.APP_ORIGIN, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const { pathname } = new URL(request.url);
    const known = pathname === '/live' ? 'GET' : ['/login', '/plan'].includes(pathname) ? 'POST' : null;
    if (request.method !== known) return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
    const res = await env.RIDE.get(env.RIDE.idFromName('ride')).fetch(request);
    if (res.status === 101) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
