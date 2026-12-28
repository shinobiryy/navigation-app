// Drives the built app in Chrome. Run "npm run build" first.
// Search and one route per travel mode use the live services; the simulated trip replays a recorded route.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const external = process.env.APP_URL;
const server = external ? null : await preview({ preview: { port: 4179, strictPort: true } });
const url = external ?? 'http://localhost:4179/';
mkdirSync('.shots', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

const START = { latitude: 52.517, longitude: 13.3888, accuracy: 8 };
const phone = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const desktop = { viewport: { width: 1280, height: 800 } };
const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
};
const routeUrl = '**/valhalla1.openstreetmap.de/route';

async function open(options, located = true) {
  const context = await browser.newContext({ ...options, ...(located ? { geolocation: START, permissions: ['geolocation'] } : {}) });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.setDefaultTimeout(25000);
  return { context, page };
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const live = async (from, to) => {
  const res = await fetch('https://valhalla1.openstreetmap.de/route', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'navigation-app' },
    body: JSON.stringify({ locations: [from, to], costing: 'auto', units: 'kilometers', language: 'en-US' }),
  });
  if (!res.ok) throw new Error(`Valhalla ${res.status}`);
  return res.json();
};
function decode(s) {
  const out = []; let i = 0, a = 0, b = 0;
  const n = () => { let sh = 0, r = 0, c; do { c = s.charCodeAt(i++) - 63; r |= (c & 31) << sh; sh += 5; } while (c >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < s.length) { a += n(); b += n(); out.push([a / 1e6, b / 1e6]); }
  return out;
}
/** Points about `gap` metres apart along a route. */
function sample(shape, gap) {
  const out = []; let left = 0;
  for (let i = 1; i < shape.length; i++) {
    const [p, q] = [shape[i - 1], shape[i]];
    const d = Math.hypot((q[0] - p[0]) * 111195, (q[1] - p[1]) * 111195 * Math.cos(p[0] * Math.PI / 180));
    for (let x = left; x < d; x += gap) out.push([p[0] + (q[0] - p[0]) * x / d, p[1] + (q[1] - p[1]) * x / d]);
    left = d ? (left >= d ? left - d : gap - ((d - left) % gap)) : left;
  }
  return [...out, shape.at(-1)];
}
/** Both ends of the route must be on screen and not behind the panel. */
async function endsVisible(page, name) {
  await page.waitForTimeout(1300);
  const bad = await page.evaluate(() => {
    const panel = document.querySelector('#panel').getBoundingClientRect();
    const markers = [...document.querySelectorAll('.maplibregl-marker')].map((m) => m.getBoundingClientRect());
    const hidden = markers.filter((b) => {
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      const behind = x > panel.left && x < panel.right && y > panel.top && y < panel.bottom;
      return behind || x < 0 || y < 0 || x > innerWidth || y > innerHeight;
    });
    return markers.length < 2 ? 'markers missing' : hidden.length ? `${hidden.length} hidden` : '';
  });
  check(name, !bad, bad);
}
async function mapTap(page, x, y) {
  await page.waitForFunction(() => document.querySelector('.maplibregl-canvas'));
  await page.locator('#map canvas').click({ position: { x, y } });
}

async function searchAndSave() {
  const { context, page } = await open(phone);
  await page.goto(url);
  await page.waitForSelector('.me');
  await page.waitForTimeout(3500);
  await page.screenshot({ path: '.shots/1-home.png' });
  await page.fill('#query', 'Brandenburger Tor');
  await page.waitForSelector('.places button');
  check('live search shows suggestions', (await page.locator('.places button').count()) > 0);
  await page.screenshot({ path: '.shots/2-search.png' });
  await page.locator('.places button').first().click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.fill('#save-name', '<b>Home</b>');
  await page.getByRole('button', { name: 'Save place' }).click();
  await page.waitForSelector('text=Remove from saved');
  await page.screenshot({ path: '.shots/3-place.png' });
  await page.getByRole('button', { name: 'Directions' }).click();
  for (const m of ['Car', 'Motorcycle', 'Bicycle', 'Walking']) {
    if (m !== 'Car') await page.getByRole('button', { name: m }).click();
    await page.waitForSelector('.steps li');
    check(`live route: ${m}`, (await page.locator('.steps li').count()) > 1, await page.locator('.summary div').innerText().then((t) => t.replace('\n', ', ')));
    await page.waitForTimeout(1300);
  }
  await endsVisible(page, 'whole route visible on phone');
  check('no sideways scrolling on phone', await noOverflow(page));
  await page.screenshot({ path: '.shots/4-route.png' });
  await page.reload();
  await page.waitForSelector('.places button');
  check('saved place survives a reload, name shown as plain text', (await page.locator('.places strong').first().innerText()) === '<b>Home</b>');
  await page.locator('.places button').first().click();
  await page.getByRole('button', { name: 'Remove from saved' }).click();
  await page.reload();
  await page.waitForSelector('text=Search for a place, or tap the map');
  check('saved place can be removed', true);
  check('no script errors (search)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function trip() {
  const end = { lat: 52.5294, lon: 13.3976 };
  const first = await live({ lat: START.latitude, lon: START.longitude }, end);
  // The wrong turn: drive on north past the Torstraße corner.
  const wrong = [0.0006, 0.0011, 0.0016, 0.002, 0.0024].map((d) => {
    const corner = decode(first.trip.legs[0].shape)[first.trip.legs[0].maneuvers[1].begin_shape_index];
    return [corner[0] + d, corner[1] - d * 0.2];
  });
  await new Promise((r) => setTimeout(r, 1200));
  const second = await live({ lat: wrong[2][0], lon: wrong[2][1] }, end);
  const { context, page } = await open(phone);
  const asked = [];
  await page.route(routeUrl, (r) => {
    asked.push(r.request().postDataJSON());
    r.fulfill({ json: asked.length === 1 ? first : second, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.goto(url);
  await page.waitForSelector('.me');
  await page.waitForTimeout(3000);
  await mapTap(page, 200, 200);
  await page.getByRole('button', { name: 'Directions' }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const move = async ([latitude, longitude]) => {
    await context.setGeolocation({ latitude, longitude, accuracy: 8 });
    await page.waitForTimeout(220);
  };
  const turn = () => page.locator('#turn-text').innerText();
  const left = () => page.locator('.summary span').innerText();
  const before = await left();
  const leg = first.trip.legs[0];
  const toCorner = decode(leg.shape).slice(0, leg.maneuvers[1].begin_shape_index);
  for (const p of sample(toCorner, 50)) await move(p);
  check('next turn is announced', (await turn()).includes('Torstraße'), `${await page.locator('#turn-distance').innerText()}: ${await turn()}`);
  check('distance left goes down', before !== (await left()), `${before} -> ${await left()}`);
  check('no reroute while on the route', asked.length === 1);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: '.shots/5-navigating.png' });
  await page.mouse.move(200, 400); await page.mouse.down(); await page.mouse.move(120, 300, { steps: 5 }); await page.mouse.up();
  check('dragging the map pauses following', await page.evaluate(() => document.body.classList.contains('looking-around')));
  await page.locator('#locate').click();
  check('location button resumes following', !(await page.evaluate(() => document.body.classList.contains('looking-around'))));
  for (const p of wrong.slice(0, 3)) await move(p);
  await page.waitForTimeout(500);
  check('wrong turn asks for a new route', asked.length === 2);
  const from = asked[1]?.locations[0];
  check('new route starts where the driver is', !!from && Math.abs(from.lat - wrong[2][0]) < 0.0007, from && `${from.lat}`);
  for (const p of sample(decode(second.trip.legs[0].shape), 50)) await move(p);
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('arrived'), null, { timeout: 5000 }).catch(() => {});
  check('arrival is announced and navigation ends', (await page.locator('#message').innerText().catch(() => '')).includes('arrived') && (await page.locator('body').getAttribute('data-view')) === 'home');
  check('no extra reroutes', asked.length === 2, `${asked.length} requests`);
  check('no script errors (trip)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function problems() {
  const { context, page } = await open(desktop, false);
  let reply = { status: 429, body: '{}' };
  await page.route(routeUrl, (r) => (reply ? r.fulfill({ ...reply, headers: { 'Access-Control-Allow-Origin': '*' } }) : r.abort()));
  await page.goto(url);
  await page.fill('#query', 'Alexanderplatz Berlin');
  await page.locator('.places button').first().click();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: '.shots/6-desktop.png' });
  await page.getByRole('button', { name: 'Directions' }).click();
  await page.waitForSelector('text=Location is turned off');
  check('refused location is explained', true);
  await page.getByRole('button', { name: 'Choose starting place' }).click();
  await page.fill('#query', 'Berlin Hauptbahnhof');
  await page.locator('.places button').first().click();
  await page.waitForSelector('text=service is busy');
  check('busy route service is explained', true);
  reply = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('text=did not respond');
  check('unreachable route service is explained', true);
  reply = { status: 400, body: JSON.stringify({ error_code: 154 }) };
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('text=too far');
  check('too-long route is explained', true);
  await page.unroute(routeUrl);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('.steps li');
  check('route from a chosen place, no Start button without GPS', (await page.getByRole('button', { name: 'Start', exact: true }).count()) === 0);
  await page.waitForTimeout(3000);
  await endsVisible(page, 'whole route visible on desktop');
  check('no sideways scrolling on desktop', await noOverflow(page));
  await page.screenshot({ path: '.shots/7-desktop-route.png' });
  await page.route('**/photon.komoot.io/**', (r) => r.abort());
  await page.getByRole('button', { name: 'Back' }).click();
  await page.fill('#query', 'Potsdam');
  await page.waitForSelector('text=search service did not respond');
  check('unreachable search is explained', true);
  check('no script errors (problems)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

const all = { searchAndSave, trip, problems };
const chosen = process.argv.slice(2);
await Promise.all(Object.entries(all).filter(([n]) => !chosen.length || chosen.includes(n)).map(([name, run]) =>
  run().catch((e) => check(`${name} finished`, false, e.message.split('\n').slice(0, 4).join(' ')))));
await browser.close();
await server?.close();
console.log(`${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
