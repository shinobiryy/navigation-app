// Drives the built app in Chrome. Run "npm run build" first.
// Search and the ride home use the live services; the simulated trip replays recorded routes.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const external = process.env.APP_URL;
const server = external ? null : await preview({ preview: { port: 4179, strictPort: true } });
const url = external ?? 'http://localhost:4179/';
mkdirSync('.shots', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

const START = { latitude: 15.262, longitude: 120.9455, accuracy: 8 };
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
    body: JSON.stringify({ locations: [from, to], costing: 'motor_scooter', units: 'kilometers', language: 'en-US' }),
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
    const markers = [...document.querySelectorAll('.maplibregl-marker:not(.stop-pin)')].map((m) => m.getBoundingClientRect());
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
const tab = (page, name) => page.locator('#tabs').getByRole('button', { name }).click();
const cors = { 'Access-Control-Allow-Origin': '*' };

async function swipe(page, x, y, dy) {
  const cdp = await page.context().newCDPSession(page);
  const at = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await at('touchStart', [{ x, y }]);
  for (let i = 1; i <= 10; i++) { await at('touchMove', [{ x, y: y + (dy * i) / 10 }]); await page.waitForTimeout(16); }
  await at('touchEnd', []);
  await page.waitForTimeout(1200);
  // Drawing the map in software can hold the slide up, so wait until it has really ended.
  await page.waitForFunction(() => !document.querySelector('#panel').getAnimations().length, null, { timeout: 6000 }).catch(() => {});
}
const shown = (page) => page.evaluate(() => Math.round(innerHeight - document.querySelector('#panel').getBoundingClientRect().top));

async function folding() {
  const { context, page } = await open(phone);
  await page.goto(url);
  await page.waitForSelector('text=from you');
  await page.waitForTimeout(3000);
  const full = await shown(page);
  await swipe(page, 200, 600, 250);
  check('swiping down on the list leaves only the map', (await shown(page)) === 64, `${full} -> ${await shown(page)} px`);
  check('the folded bar names the next stop', (await page.locator('.peek').innerText()).includes('Petron Gapan'));
  await page.screenshot({ path: '.shots/15-folded.png' });
  await swipe(page, 200, 745, -300);
  check('swiping up brings the panel back', (await shown(page)) === full);
  await swipe(page, 200, 650, -200);
  const scrolled = await page.locator('#content').evaluate((e) => e.scrollTop);
  await swipe(page, 200, 560, 60);
  check('a scrolled list scrolls instead of folding', scrolled > 60 && (await shown(page)) === full, `scrolled ${scrolled}`);
  await page.locator('#content').evaluate((e) => (e.scrollTop = 0));
  for (const name of ['Itinerary', 'Attendees']) {
    await tab(page, name);
    await swipe(page, 200, 600, 200);
    check(`${name} folds too`, (await shown(page)) === 64);
    await page.locator('#fold').click();
    // The slide is 0.28 s, but drawing the map in software can hold it up.
    await page.waitForFunction((h) => Math.round(innerHeight - document.querySelector('#panel').getBoundingClientRect().top) === h, full, { timeout: 4000 }).catch(() => {});
    check(`${name} opens again with a tap`, (await shown(page)) === full, `${await shown(page)} px`);
  }
  await swipe(page, 200, 745, 34);
  check('a small slip does not fold it', (await shown(page)) === full);
  await page.locator('#fold').click();
  await page.waitForTimeout(1200);
  await page.locator('.stop-pin').nth(4).click();
  await page.waitForTimeout(600);
  check('a stop tapped on the folded map opens in full', (await page.locator('.facts').innerText()).includes('45 min') && (await shown(page)) > 200);
  await page.screenshot({ path: '.shots/16-place.png' });
  check('no script errors (folding)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function rideAndItinerary() {
  const { context, page } = await open(phone);
  await page.goto(url);
  await page.waitForSelector('text=from you');
  await page.waitForTimeout(4000);
  check('day 1 lists 8 stops, starting from my location', (await page.locator('.stops li').count()) === 8, await page.locator('.stops li').first().innerText().then((t) => t.replaceAll('\n', ', ')));
  const stays = await page.locator('.stops li').allInnerTexts();
  check('the ride shows how long we stay at each stop', stays[1].includes('Stay 30 min, leave') && stays[4].includes('Stay 45 min') && !stays[0].includes('Stay'));
  // Leaves home at 5:00, so the first stop is that plus the ride there.
  const [, away] = stays[0].match(/(\d+) min from you/) ?? [];
  const reach = +stays[0].match(/5:(\d\d) AM/)?.[1];
  check('the first arrival adds the ride from my location', away > 0 && Math.abs(reach - away) <= 5, `${away} min away, 5:${reach}`);
  check('stops are numbered on the map', (await page.locator('.stop-pin').allInnerTexts()).join() === '1,2,3,4,5,6,7,8');
  check('every stop of the day is visible above the panel', await page.evaluate(() => {
    const top = document.querySelector('#panel').getBoundingClientRect().top;
    return [...document.querySelectorAll('.stop-pin')].every((p) => { const b = p.getBoundingClientRect(); return b.top > 0 && b.bottom < top; });
  }));
  await page.screenshot({ path: '.shots/1-ride.png' });
  await page.getByRole('button', { name: /Day 2/ }).click();
  await page.waitForTimeout(1500);
  check('day 2 lists 3 stops', (await page.locator('.stops li').count()) === 3 && (await page.locator('.stop-pin').count()) === 3);
  await page.screenshot({ path: '.shots/2-day2.png' });
  await tab(page, 'Itinerary');
  const plan = await page.locator('#content').innerText();
  check('itinerary shows both dates', plan.includes('Friday, January 15, 2027') && plan.includes('Saturday, January 16, 2027'));
  check('itinerary has Mt. Olis and the breaks on the way home', plan.includes('Mt. Olis View Point') && !plan.includes('Polis') && /\+1 h\s+Breaks/.test(plan));
  check('itinerary shows when to leave home', /5:00 AM\s+Your location\s+Leave/.test(plan));
  check('no sideways scrolling on phone', await noOverflow(page));
  await page.screenshot({ path: '.shots/3-itinerary.png' });
  await page.locator('#content').evaluate((e) => { e.style.maxHeight = 'none'; e.parentElement.style.maxHeight = 'none'; e.parentElement.style.position = 'absolute'; e.parentElement.style.bottom = 'auto'; e.parentElement.style.top = '0'; document.body.style.overflow = 'visible'; });
  await page.screenshot({ path: '.shots/4-itinerary-full.png', fullPage: true });
  await page.reload();
  await page.locator('.stops li button').first().click();
  await page.getByRole('button', { name: 'Mark as visited' }).click();
  await page.reload();
  check('a visited stop is remembered and the next one is offered', (await page.locator('.next strong').innerText()) === 'San Nicolas stopover');
  await page.getByRole('button', { name: 'Clear all visited stops' }).click();
  check('visited stops can be cleared', (await page.locator('.next strong').innerText()) === 'Petron Gapan');
  check('no script errors (ride)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function startingPlace() {
  const { context, page } = await open(phone, false);
  await page.goto(url);
  check('there is no search on the main screen', !(await page.locator('#query').isVisible()) && (await page.locator('#tabs').innerText()).replace(/\s+/g, ' ') === 'Ride Itinerary Attendees');
  check('without a location no arrival times are made up', (await page.locator('.stops em').allInnerTexts()).every((t) => t === '–') && (await page.locator('#content').innerText()).includes('Turn on location'));
  await tab(page, 'Attendees');
  check('attendees can be opened', (await page.locator('#content').innerText()).includes('Nobody has been added yet'));
  await tab(page, 'Ride');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.getByRole('button', { name: 'Choose starting place' }).click();
  await page.fill('#query', 'Berlin Alexanderplatz');
  await page.waitForFunction(() => /Nothing found/.test(document.querySelector('#content').textContent) || document.querySelector('.places'));
  check('starting places stay in the Philippines', !(await page.locator('#content').innerText()).includes('Germany'));
  await page.fill('#query', 'Petron Cabanatuan');
  await page.locator('.places button').first().click();
  await page.waitForSelector('.steps li');
  check('live route from a chosen starting place', true);
  check('no script errors (start)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

/** The 400 km ride home, live, from Sagada. */
async function rideHome() {
  const { context, page } = await open(phone);
  await context.setGeolocation({ latitude: 17.0844848, longitude: 120.9005584, accuracy: 8 });
  const highways = [];
  page.on('response', async (r) => {
    if (r.url().endsWith('/route') && r.request().method() === 'POST' && r.ok()) highways.push((await r.json()).trip.legs[0].maneuvers.some((m) => m.highway));
  });
  await page.goto(url);
  await page.getByRole('button', { name: /Day 2/ }).click();
  await page.locator('.stops li button').nth(2).click();
  await page.waitForTimeout(3000);
  highways.length = 0;
  await page.getByRole('button', { name: 'Directions' }).click();
  await page.waitForSelector('.steps li', { timeout: 40000 });
  const text = await page.locator('.summary div').innerText();
  check('arrival with plans is shown', /with 1 h of plans/.test(text));
  check('live ride home over 200 km', /\b(39|40|41)\d km/.test(text), text.replaceAll('\n', ', '));
  check('ride home has no expressway', highways.length === 3 && !highways.includes(true), `${highways.length} parts`);
  check('only one arrival in the directions', (await page.locator('.steps').innerText()).match(/arrived|destination/gi)?.length === 1);
  await endsVisible(page, 'whole route visible on phone');
  await page.screenshot({ path: '.shots/5-ride-home.png' });
  check('no script errors (ride home)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function trip() {
  const end = { lat: 15.2768893, lon: 120.9491184 };
  const first = await live({ lat: START.latitude, lon: START.longitude }, end);
  const leg = first.trip.legs[0];
  const road = sample(decode(leg.shape), 50);
  // The wrong turn: leave the road sideways about a third of the way along.
  const third = Math.floor(road.length / 3);
  const wrong = [0.001, 0.0016, 0.0022].map((d) => [road[third][0] + d, road[third][1]]);
  await new Promise((r) => setTimeout(r, 1200));
  const second = await live({ lat: wrong[2][0], lon: wrong[2][1] }, end);
  const { context, page } = await open(phone);
  const asked = [];
  await page.route(routeUrl, (r) => {
    const from = r.request().postDataJSON().locations[0];
    const again = Math.abs(from.lat - START.latitude) + Math.abs(from.lon - START.longitude) > 0.0005;
    if (again) asked.push(from);
    r.fulfill({ json: again ? second : first, headers: cors });
  });
  await page.goto(url);
  await page.waitForSelector('text=from you');
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const move = async ([latitude, longitude]) => {
    await context.setGeolocation({ latitude, longitude, accuracy: 8 });
    await page.waitForTimeout(220);
  };
  const left = () => page.locator('.summary span').innerText();
  const before = await left();
  for (const p of road.slice(0, third + 1)) await move(p);
  check('next turn is announced', (await page.locator('#turn-text').innerText()).length > 5, `${await page.locator('#turn-distance').innerText()}: ${await page.locator('#turn-text').innerText()}`);
  check('distance left goes down', before !== (await left()), `${before} -> ${await left()}`);
  check('no reroute while on the route', asked.length === 0);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: '.shots/6-navigating.png' });
  await page.mouse.move(200, 400); await page.mouse.down(); await page.mouse.move(120, 300, { steps: 5 }); await page.mouse.up();
  check('dragging the map pauses following', await page.evaluate(() => document.body.classList.contains('looking-around')));
  await page.locator('#locate').click();
  check('location button resumes following', !(await page.evaluate(() => document.body.classList.contains('looking-around'))));
  for (const p of wrong) await move(p);
  await page.waitForTimeout(500);
  check('wrong turn asks for a new route', asked.length === 1);
  check('new route starts where the rider is', !!asked[0] && Math.abs(asked[0].lat - wrong[2][0]) + Math.abs(asked[0].lon - wrong[2][1]) < 0.0007);
  for (const p of sample(decode(second.trip.legs[0].shape), 50)) await move(p);
  await page.waitForFunction(() => document.querySelector('#message').textContent.includes('arrived'), null, { timeout: 5000 }).catch(() => {});
  const said = await page.locator('#message').innerText().catch(() => '');
  check('arrival is announced with the next stop', said.includes('arrived at Petron Gapan') && said.includes('Next stop: San Nicolas'), said);
  check('arrival marks the stop as visited', (await page.locator('.next strong').innerText()) === 'San Nicolas stopover');
  check('no extra reroutes', asked.length === 1, `${asked.length} reroutes`);
  check('no script errors (trip)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

/** On the morning itself, an hour after everyone should have left. */
async function rideDay() {
  const { context, page } = await open(phone);
  await page.clock.install({ time: new Date('2027-01-15T06:00:00+08:00') });
  await page.goto(url);
  await page.waitForFunction(() => /AM/.test(document.querySelector('.stops em')?.textContent));
  const first = () => page.locator('.stops em').first().innerText();
  const mins = (t) => { const [, h, m] = t.match(/(\d+):(\d+)/); return h * 60 + +m; };
  const a = await first();
  check('after leaving time, arrival counts from now', mins(a) >= 360 && mins(a) <= 390, a);
  await page.clock.runFor(30 * 60_000);
  const b = await first();
  check('and moves on while the rider is still there', Math.abs(mins(b) - mins(a) - 30) <= 5, `${a} -> ${b}`);
  await context.setGeolocation({ latitude: 15.1, longitude: 120.94, accuracy: 8 });
  await page.waitForFunction((t) => document.querySelector('.stops em').textContent !== t, b, { timeout: 15000 }).catch(() => {});
  const c = await first();
  check('and follows the live location', mins(c) > mins(b) + 5, `${b} -> ${c}`);
  check('no script errors (ride day)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

async function problems() {
  const { context, page } = await open(desktop, false);
  let reply = { status: 429, body: '{}' };
  await page.route(routeUrl, (r) => (reply ? r.fulfill({ ...reply, headers: cors }) : r.abort()));
  await page.goto(url);
  await page.waitForTimeout(4000);
  await page.screenshot({ path: '.shots/7-desktop.png' });
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await page.waitForSelector('text=Location is turned off');
  check('refused location is explained', true);
  await page.getByRole('button', { name: 'Choose starting place' }).click();
  await page.fill('#query', 'Quezon City Hall');
  await page.locator('.places button').first().click();
  await page.waitForSelector('text=service is busy');
  check('busy route service is explained', true);
  reply = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('text=did not respond');
  check('unreachable route service is explained', true);
  reply = { status: 400, body: JSON.stringify({ error_code: 154 }) };
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('text=more than 200 km');
  check('too-long route is explained', true);
  reply = { status: 200, body: JSON.stringify({ trip: { summary: {}, legs: [{ shape: '', maneuvers: [{ highway: true }] }] } }) };
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('text=uses an expressway');
  check('a route with an expressway is refused', true);
  await page.unroute(routeUrl);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('.steps li');
  check('route from a chosen place, no Start button without GPS', (await page.getByRole('button', { name: 'Start', exact: true }).count()) === 0);
  await page.waitForTimeout(3000);
  await endsVisible(page, 'whole route visible on desktop');
  check('no sideways scrolling on desktop', await noOverflow(page));
  await page.screenshot({ path: '.shots/8-desktop-route.png' });
  await page.route('**/photon.komoot.io/**', (r) => r.abort());
  await page.locator('.from').click();
  await page.fill('#query', 'Baguio');
  await page.waitForSelector('text=search service did not respond');
  check('unreachable search is explained', true);
  check('no script errors (problems)', !page.errors.length, page.errors.join('; '));
  await context.close();
}

const all = { rideDay, folding, rideAndItinerary, startingPlace, rideHome, trip, problems };
const chosen = process.argv.slice(2);
await Promise.all(Object.entries(all).filter(([n]) => !chosen.length || chosen.includes(n)).map(([name, run]) =>
  run().catch((e) => check(`${name} finished`, false, e.message.split('\n').slice(0, 4).join(' ')))));
await browser.close();
await server?.close();
console.log(`${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
