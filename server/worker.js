// Holds the shared ride plan and the attendees' photos. Anyone can read it; changing it needs the password, kept as the ADMIN_PASSWORD secret.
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
const PHOTO_ID = /^[0-9a-f-]{36}$/;
const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
const inPhilippines = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && p[0] >= 116 && p[0] <= 127 && p[1] >= 4.2 && p[1] <= 21.5;

/** Returns a clean copy with known fields only, or null when anything is wrong. */
export function cleanPlan(input) {
  const { days, legs, people = [] } = input ?? {};
  if (!Array.isArray(days) || !days.length || days.length > 10 || !legs || typeof legs !== 'object') return null;
  const ids = new Set();
  const out = { days: [], legs: {}, people: [] };
  if (!Array.isArray(people) || people.length > 100) return null;
  for (const p of people) {
    if (!text(p?.id, 40, 1) || ids.has(p.id) || !text(p.name, 60, 1) || (p.photo !== undefined && !PHOTO_ID.test(p.photo))) return null;
    ids.add(p.id);
    out.people.push({ id: p.id, name: p.name.trim(), photo: p.photo });
  }
  ids.clear();
  for (const d of days) {
    if (!text(d?.title, 40, 1) || !/^\d{4}-\d\d-\d\d$/.test(d.date) || Number.isNaN(Date.parse(d.date)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.depart)) return null;
    if (!Array.isArray(d.stops) || !d.stops.length || d.stops.length > 30) return null;
    const stops = [];
    for (const s of d.stops) {
      if (!text(s?.id, 40, 1) || ids.has(s.id) || !text(s.name, 100, 1) || !text(s.detail, 300) || !inPhilippines(s.pos) || !whole(s.stay, 2880)) return null;
      if (s.note !== undefined && !text(s.note, 500)) return null;
      if (s.plans !== undefined && !(Array.isArray(s.plans) && s.plans.length <= 20 && s.plans.every((p) => text(p?.title, 100, 1) && whole(p.minutes, 2880) && text(p.text, 500)))) return null;
      if (s.ride !== undefined && !whole(s.ride, 2880)) return null;
      if (s.via !== undefined && !(Array.isArray(s.via) && s.via.length <= 10 && s.via.every(inPhilippines))) return null;
      const first = !ids.size;
      ids.add(s.id);
      stops.push({ id: s.id, name: s.name.trim(), detail: s.detail.trim(), pos: s.pos, stay: s.stay, ride: s.ride, via: s.via, note: s.note?.trim() || undefined,
        plans: s.plans?.map((p) => ({ title: p.title.trim(), minutes: p.minutes, text: p.text.trim() })) });
      if (first) continue;
      const g = Object.hasOwn(legs, s.id) ? legs[s.id] : null;
      if (!g || !text(g.key, 1000, 1) || !text(g.shape, 400_000, 1) || ![g.km, g.seconds, g.pace].every((n) => Number.isFinite(n) && n >= 0)) return null;
      out.legs[s.id] = { key: g.key, km: g.km, seconds: g.seconds, pace: g.pace, shape: g.shape };
    }
    out.days.push({ title: d.title.trim(), date: d.date, depart: d.depart, stops });
  }
  return out;
}

/** A small JPEG as sent by the admin panel, or null. */
function readPhoto(data) {
  if (typeof data !== 'string' || data.length > 140_000) return null;
  try {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    return bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? bytes : null;
  } catch {
    return null;
  }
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
    if (request.method === 'GET') {
      const photo = await this.ctx.storage.get(`photo:${pathname.slice('/photo/'.length)}`);
      if (!photo) return json(404, { error: 'Not found' });
      return new Response(photo.bytes, { headers: {
        'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin',
      } });
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json(413, { error: 'Too large' });
    let body;
    try { body = JSON.parse(raw); } catch { return json(400, { error: 'Bad request' }); }
    const status = await this.allowed(body?.password, request.headers.get('CF-Connecting-IP') ?? 'unknown');
    if (status !== 200) return json(status, { error: status === 429 ? 'Too many tries' : 'Wrong password' });
    if (pathname === '/login') return json(200, { ok: true });
    if (pathname === '/photo') {
      const bytes = readPhoto(body.data);
      if (!bytes) return json(400, { error: 'The photo is not valid' });
      const id = crypto.randomUUID();
      await this.ctx.storage.put(`photo:${id}`, { at: Date.now(), bytes });
      return json(200, { id });
    }

    const plan = cleanPlan(body);
    if (!plan) return json(400, { error: 'The plan is not valid' });
    const photos = await this.ctx.storage.list({ prefix: 'photo:' });
    const used = new Set(plan.people.filter((p) => p.photo).map((p) => `photo:${p.photo}`));
    if ([...used].some((k) => !photos.has(k))) return json(400, { error: 'A photo is missing' });
    const old = await this.ctx.storage.get('plan');
    const version = old?.version ?? 0;
    if (body.base !== version) return json(409, { error: 'The plan was changed by someone else', version });
    const next = { version: version + 1, ...plan };
    await this.ctx.storage.put('plan', next);
    // Forget photos that were taken off the ride, and uploads that were never saved.
    const dropped = new Set((old?.people ?? []).map((p) => `photo:${p.photo}`));
    for (const [key, { at }] of photos) {
      if (!used.has(key) && (dropped.has(key) || at < Date.now() - 86_400_000)) await this.ctx.storage.delete(key);
    }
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
    const { pathname } = new URL(request.url);
    // Pictures are loaded by the browser without saying which site asked.
    const isPhoto = request.method === 'GET' && /^\/photo\/[0-9a-f-]{36}$/.test(pathname);
    const origin = request.headers.get('Origin');
    if (!isPhoto && origin !== env.APP_ORIGIN) return json(403, { error: 'Wrong site' });
    const cors = { 'Access-Control-Allow-Origin': env.APP_ORIGIN, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const known = isPhoto || pathname === '/live' ? 'GET' : ['/login', '/plan', '/photo'].includes(pathname) ? 'POST' : null;
    if (request.method !== known) return Response.json({ error: 'Not found' }, { status: 404, headers: cors });
    const res = await env.RIDE.get(env.RIDE.idFromName('ride')).fetch(request);
    if (res.status === 101) return res;
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
