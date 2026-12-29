// Runs the plan server on this computer and checks that an admin's change reaches a rider's phone at once.
// Needs Chrome and an internet connection. Uses its own build, password and storage: never the live server.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { DAYS } from '../src/ride.ts';

// The parts do not depend on each other. Without a name, all run at the same time, each with its own server.
const PARTS = ['edit', 'route', 'people'];
const part = process.argv[2];
if (!part) {
  const codes = await Promise.all(PARTS.map((p) => new Promise((done) => {
    const run = spawn(process.execPath, ['tests/admin.mjs', p], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    run.stdout.on('data', (d) => (out += d));
    run.on('close', (code) => { console.log(`--- ${p}\n${out}`); done(code); });
  })));
  process.exit(codes.every((c) => c === 0) ? 0 : 1);
}
const number = PARTS.indexOf(part);
if (number < 0) throw new Error(`Choose one of: ${PARTS.join(', ')}`);
const API = `http://localhost:${8799 + number}`;
const APP = `http://localhost:${4180 + number}`;
const PASSWORD = 'test-password';
const temp = mkdtempSync(join(tmpdir(), 'ride-'));
mkdirSync('.shots', { recursive: true });
process.env.VITE_SYNC_URL = API;
await build({ logLevel: 'error', build: { outDir: join(temp, 'site'), emptyOutDir: true } });
const site = await preview({ logLevel: 'error', build: { outDir: join(temp, 'site') }, preview: { port: 4180 + number, strictPort: true } });
const server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/wrangler.jsonc', '--port', String(8799 + number), '--inspector-port', String(9329 + number),
  '--persist-to', join(temp, 'state'), '--var', `APP_ORIGIN:${APP}`, '--var', `ADMIN_PASSWORD:${PASSWORD}`], { stdio: 'pipe', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

const results = [];
const check = (name, ok, extra = '') => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
};
const send = (path, body, origin = APP) => fetch(API + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const phone = { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, permissions: ['geolocation'], geolocation: { latitude: 15.262, longitude: 120.9455, accuracy: 8 } };
let browser;

async function open() {
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  page.setDefaultTimeout(25000);
  await page.goto(APP);
  await page.waitForSelector('.stops li');
  await page.waitForFunction(() => !document.body.classList.contains('no-sync'));
  return { context, page };
}
async function swipe(page, x, y, dx, dy = 0) {
  const cdp = await page.context().newCDPSession(page);
  const at = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await at('touchStart', [{ x, y }]);
  for (let i = 1; i <= 8; i++) await at('touchMove', [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }]);
  await at('touchEnd', []);
  await page.waitForTimeout(300);
}
/** Drags with a finger: on the handle at once, elsewhere on the stop after holding it. */
async function dragTo(page, from, to, hold) {
  const [f, t] = [await from.boundingBox(), await to.boundingBox()];
  const cdp = await page.context().newCDPSession(page);
  const at = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const x = f.x + f.width / 2;
  const y = f.y + f.height / 2;
  const end = t.y + t.height / 2 + (t.y > f.y ? 20 : -20);
  await at('touchStart', [{ x, y }]);
  await page.waitForTimeout(hold);
  for (let i = 1; i <= 12; i++) { await at('touchMove', [{ x, y: y + ((end - y) * i) / 12 }]); await page.waitForTimeout(16); }
  await page.screenshot({ path: '.shots/17-admin-drag.png' });
  await at('touchEnd', []);
  await page.waitForTimeout(200);
}
const names = (page) => page.locator('#admin [data-stop] .name strong').allInnerTexts();
const isOpen = (page) => page.locator('#admin').evaluate((d) => d.open);
const saved = (page) => page.waitForFunction(() => /Everyone has/.test(document.querySelector('#admin .status')?.textContent), null, { timeout: 60000 });

try {
  for (let i = 0; i < 60; i++) {
    if (await send('/login', {}, 'http://elsewhere.example').then((r) => r.status === 403, () => false)) break;
    if (i === 59) throw new Error(`The server did not start:\n${log.slice(-1500)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  check('other sites are refused', true);
  check('a bad plan is refused', (await send('/plan', { password: PASSWORD, base: 0, days: [{ title: 'x' }], legs: {} })).status === 400);
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const [admin, rider] = await Promise.all([open(), open()]);
  const [a, r] = [admin.page, rider.page];

  if (part !== 'edit') {
    await swipe(a, 60, 560, 200);
    await a.locator('#admin input').fill(PASSWORD);
    await a.getByRole('button', { name: 'Open', exact: true }).click();
    await a.waitForSelector('.edit-day');
  }

  if (part === 'edit') {
  await swipe(a, 200, 600, 0, -150);
  check('scrolling does not open the admin panel', !(await isOpen(a)));
  // On a stop: sideways on the height graph moves along the road instead.
  await a.locator('.stops li').first().scrollIntoViewIfNeeded();
  const onStop = await a.locator('.stops li button').first().boundingBox();
  await swipe(a, 60, onStop.y + 20, 200);
  check('swiping right on the panel opens it, without pressing the stop', (await isOpen(a)) && (await a.locator('body').getAttribute('data-view')) === 'home');
  await a.getByRole('button', { name: 'Close', exact: true }).click();
  await swipe(a, 10, 150, 200);
  check('swiping right from the left edge of the map opens it', await isOpen(a));
  await a.locator('#admin input').fill('wrong');
  await a.getByRole('button', { name: 'Open', exact: true }).click();
  await a.waitForSelector('text=That password is not right');
  check('a wrong password is refused', (await a.locator('.edit-day').count()) === 0);
  await a.screenshot({ path: '.shots/9-admin-login.png' });
  await a.locator('#admin input').fill(PASSWORD);
  await a.getByRole('button', { name: 'Open', exact: true }).click();
  await a.waitForSelector('.edit-day');
  check('the right password opens the editor', (await a.locator('.edit-day').count()) === 2 && (await a.locator('.edit-day > details').count()) === 11);

  // The rider starts riding to the first stop.
  await r.waitForSelector('text=from you');
  await r.getByRole('button', { name: 'Go', exact: true }).click();
  await r.getByRole('button', { name: 'Start', exact: true }).click();
  const before = await r.locator('.summary span').innerText();

  // The admin moves that stop, changes a stop length and the start time.
  await a.locator('#admin input[type=time]').first().fill('04:00');
  await a.locator('#admin summary').first().click();
  const first = a.locator('#admin details').first();
  await a.evaluate(() => (document.querySelector('#admin .body').scrollTop = 0));
  await a.screenshot({ path: '.shots/10-admin-edit.png' });
  check('an open stop shows an X and not the word Close', !/\bClose\b/.test(await a.locator('#admin').innerText()));
  await first.locator('input[type=search]').fill('15.295432, 120.9487543');
  await first.locator('.places button').first().click();
  await a.locator('#admin summary').nth(1).click();
  await a.locator('#admin details').nth(1).getByLabel('Minutes at this stop').fill('55');
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  const at = Date.now();
  await r.waitForFunction(() => /ride plan was changed.*Route updated/.test(document.querySelector('#message').textContent));
  const after = await r.locator('.summary span').innerText();
  check('a rider on the road is sent to the new place', before !== after, `${before} -> ${after}, ${((Date.now() - at) / 1000).toFixed(1)} s`);
  await r.getByRole('button', { name: 'End' }).click();
  await r.locator('#tabs').getByRole('button', { name: 'Itinerary' }).click();
  let plan = await r.locator('#content').innerText();
  check('the itinerary shows the new times', plan.includes('4:00 AM') && plan.includes('Stay 55 min'));

  // Add a stop, move another one, and add a day, while the rider reads the itinerary.
  await a.getByRole('button', { name: 'Add stop' }).first().click();
  const fresh = a.locator('#admin details[open]').last();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  check('an unfinished stop cannot be saved', /name/.test(await a.locator('#admin .status').innerText()));
  await fresh.locator('input[type=search]').fill('16.6240, 120.7680');
  await fresh.locator('.places button').first().click();
  await a.locator('#admin details[open]').last().getByLabel('Name', { exact: true }).fill('<b>Homestay</b>');
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => document.querySelector('#content').textContent.includes('<b>Homestay</b>'));
  check('a new stop appears live, as plain text', (await r.locator('.plan b').count()) === 0);
  await a.locator('#admin details[open]').last().getByRole('button', { name: 'Remove', exact: true }).click();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => !document.querySelector('#content').textContent.includes('Homestay'));
  check('a removed stop disappears live', true);

  // Swap Malico Viewpoint and the park: three roads change.
  const stops = a.locator('#admin [data-stop]');
  await a.locator('#admin details[open] > summary').evaluateAll((all) => all.forEach((s) => s.click()));
  await stops.nth(1).scrollIntoViewIfNeeded();
  const order = await names(a);
  await stops.nth(2).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await dragTo(a, stops.nth(2).locator('.name'), stops.nth(3), 0);
  check('a quick swipe on a stop scrolls and moves nothing', (await names(a)).join() === order.join());
  await stops.nth(2).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await dragTo(a, stops.nth(2).locator('.name'), stops.nth(3), 500);
  const swapped = await names(a);
  check('holding and dragging a stop moves it', swapped[2] === order[3] && swapped[3] === order[2] && swapped.length === order.length, swapped.slice(1, 5).join(', '));
  check('dragging does not open the stop', (await a.locator('#admin details[open]').count()) === 0);
  await stops.nth(3).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await dragTo(a, stops.nth(3).locator('.grip'), stops.nth(2), 0);
  check('the handle drags at once, upwards too', (await names(a)).join() === order.join());
  await stops.nth(2).locator('.grip').press('ArrowDown');
  check('arrow keys on the handle move it as well', (await names(a)).join() === swapped.join());
  // Between days: the last stop of day 1 to the start of day 2 and back.
  // Day 2 starts further down than one screen, so the stop is held at the bottom edge until the list gets there.
  await stops.nth(7).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const grip = await stops.nth(7).locator('.grip').boundingBox();
  const list = await a.locator('#admin .body').boundingBox();
  const cdp = await admin.context.newCDPSession(a);
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const [gx, gy, low] = [grip.x + 22, grip.y + 24, list.y + list.height - 20];
  await touch('touchStart', [{ x: gx, y: gy }]);
  for (let i = 1; i <= 12; i++) { await touch('touchMove', [{ x: gx, y: gy + ((low - gy) * i) / 12 }]); await a.waitForTimeout(16); }
  await a.waitForFunction((y) => document.querySelectorAll('#admin [data-stop]')[8].getBoundingClientRect().bottom < y, low - 10);
  await touch('touchEnd', []);
  await a.waitForTimeout(200);
  const perDay = () => a.locator('.edit-day').evaluateAll((d) => d.map((x) => x.querySelectorAll('[data-stop]').length).join());
  check('a stop can be dragged to another day', (await perDay()) === '7,4', await perDay());
  // The list scrolls near its edge, so the place in day 2 varies. One press moves the stop one place.
  const presses = (await names(a)).indexOf(order[7]) - 6;
  for (let i = 0; i < presses; i++) await stops.nth((await names(a)).indexOf(order[7])).locator('.grip').press('ArrowUp');
  check('and back', (await perDay()) === '8,3' && (await names(a)).join() === swapped.join(), `${await perDay()} after ${presses} presses`);
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => { const t = document.querySelector('#content').textContent; return t.indexOf('Mangili') < t.indexOf('Malico Viewpoint'); });
  check('swapped stops change order live', true);

  // A trip between two stops, and a note. The rider's arrival times must move by exactly its length.
  await r.locator('#tabs').getByRole('button', { name: 'Ride' }).click();
  const times = () => r.locator('.stops em').allInnerTexts();
  const mins = (t) => { const [, h, m, p] = t.match(/(\d+):(\d+) (.)M/); return (h % 12) * 60 + +m + (p === 'P' ? 720 : 0); };
  const old = await times();
  await a.getByRole('button', { name: '+ Add a trip or plan here' }).nth(3).click();
  const box = a.locator('#admin .link details[open]');
  await box.getByLabel('Trip or plan').fill('Lunch');
  await box.getByLabel('How long, in minutes').fill('45');
  await box.getByLabel('Description').fill('Bulalo by the road');
  await a.screenshot({ path: '.shots/11-admin-plan.png' });
  await a.locator('#admin .edit-day > details').nth(4).locator('summary').click();
  await a.locator('#admin .edit-day > details').nth(4).getByLabel('Note').fill('Fill up here, no fuel until Atok');
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => document.querySelector('#content').textContent.includes('Fill up here'));
  const now = await times();
  check('a plan between stops moves later arrival times only', now.slice(0, 4).join() === old.slice(0, 4).join() && now.slice(4).every((t, i) => mins(t) - mins(old[i + 4]) === 45), `${old[4]} -> ${now[4]}`);
  await r.screenshot({ path: '.shots/12-ride-note.png' });
  await r.locator('#tabs').getByRole('button', { name: 'Itinerary' }).click();
  plan = await r.locator('#content').innerText();
  check('the itinerary shows the plan and the note', /\+45 min\s+Lunch\s+Bulalo by the road/.test(plan) && plan.includes('no fuel until Atok'));

  }

  if (part === 'route') {
  await r.locator('#tabs').getByRole('button', { name: 'Itinerary' }).click();
  await a.locator('#admin input[type=time]').first().fill('04:00');
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => document.querySelector('#content').textContent.includes('4:00 AM'));
  // Drag the road to another way. The map, the distance and the times must follow it.
  const day1 = a.locator('#admin .edit-day').first();
  const kept = () => r.evaluate(() => JSON.parse(localStorage.getItem('navigation-app.plan')));
  const plan1 = await kept();
  await a.locator('#admin details[open] > summary').evaluateAll((all) => all.forEach((s) => s.click()));
  await day1.getByRole('button', { name: 'Change the route on the map' }).click();
  await a.waitForSelector('#route-editor .handle:not(.fixed)');
  await a.waitForTimeout(4000);
  await a.screenshot({ path: '.shots/18-route-editor.png' });
  const facts = () => a.locator('#route-editor .facts').innerText();
  const factsBefore = await facts();
  const fixedBefore = await a.locator('.handle.fixed').count();
  const handle = a.locator('#route-editor .handle[aria-label*="San Nicolas"]:not(.fixed)').first();
  const hb = await handle.boundingBox();
  const cdp = await a.context().newCDPSession(a);
  const finger = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const [hx, hy] = [hb.x + hb.width / 2, hb.y + hb.height / 2];
  await finger('touchStart', [{ x: hx, y: hy }]);
  for (let i = 1; i <= 10; i++) { await finger('touchMove', [{ x: hx - 3 * i, y: hy }]); await a.waitForTimeout(16); }
  await a.screenshot({ path: '.shots/19-route-pull.png' });
  await finger('touchEnd', []);
  const settled = (text) => a.waitForFunction((t) => new RegExp(t).test(document.querySelector('#route-editor .status').textContent) && !document.querySelector('#route-editor .primary').disabled, text, { timeout: 60000 });
  await settled('^Road to');
  const factsAfter = await facts();
  check('dragging a point changes the road, distance and time', factsAfter !== factsBefore && (await a.locator('.handle.fixed').count()) === fixedBefore + 1, `${factsBefore} -> ${factsAfter}; ${await a.locator('#route-editor .status').innerText()}`.replaceAll('\n', ' '));
  await a.screenshot({ path: '.shots/20-route-changed.png' });
  await a.getByRole('button', { name: 'Undo' }).click();
  check('undo puts the road back', (await facts()) === factsBefore && (await a.locator('.handle.fixed').count()) === fixedBefore);
  await finger('touchStart', [{ x: hx, y: hy }]);
  for (let i = 1; i <= 10; i++) { await finger('touchMove', [{ x: hx - 3 * i, y: hy }]); await a.waitForTimeout(16); }
  await finger('touchEnd', []);
  await settled('^Road to');
  await a.locator('#route-editor').getByRole('button', { name: 'Done' }).click();
  const timesBefore = await r.locator('.plan').first().innerText();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction((v) => JSON.parse(localStorage.getItem('navigation-app.plan')).version > v, plan1.version);
  await r.waitForTimeout(300);
  const plan2 = await kept();
  check('riders get the new road and new times', plan2.days[0].stops[1].via?.length === 1 && plan2.legs['san-nicolas'].shape !== plan1.legs['san-nicolas'].shape && (await r.locator('.plan').first().innerText()) !== timesBefore,
    `${plan1.legs['san-nicolas'].km} -> ${plan2.legs['san-nicolas'].km} km`);
  check('other roads stay as they were', Object.keys(plan1.legs).every((k) => k === 'san-nicolas' || plan1.legs[k].shape === plan2.legs[k].shape));
  // Tapping the point takes it off again.
  await day1.getByRole('button', { name: 'Change the route on the map' }).click();
  await a.locator('.handle.fixed[aria-label*="San Nicolas"]').tap();
  await settled('^Road to');
  check('tapping a yellow point removes it', (await a.locator('.handle.fixed').count()) === fixedBefore && (await facts()).split('\n')[1] === factsBefore.split('\n')[1]);
  await a.locator('#route-editor').getByRole('button', { name: 'Done' }).click();

  // Leave now.
  const times0 = await day1.locator('input[type=time]').inputValue();
  const date0 = await day1.locator('input[type=date]').inputValue();
  check('day 2 cannot leave before day 1', await a.locator('#admin .edit-day').nth(1).getByLabel('Leave now').isDisabled());
  await day1.getByLabel('Leave now').tap();
  const there = () => new Date(Date.now() + 8 * 3600e3).toISOString();
  check('leave now fills in this moment', (await day1.locator('input[type=date]').inputValue()) === there().slice(0, 10) && (await day1.locator('input[type=time]').isDisabled()));
  await day1.evaluate((e) => e.scrollIntoView());
  await a.screenshot({ path: '.shots/21-leave-now.png' });
  await day1.getByLabel('Leave now').tap();
  check('unticking puts the plan back', (await day1.locator('input[type=time]').inputValue()) === times0 && (await day1.locator('input[type=date]').inputValue()) === date0);
  await day1.getByLabel('Leave now').tap();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction((v) => JSON.parse(localStorage.getItem('navigation-app.plan')).version > v, plan2.version);
  await r.waitForTimeout(1500);
  const plan3 = await kept();
  const late = Date.now() - Date.parse(`${plan3.days[0].date}T${plan3.days[0].depart}:00+08:00`);
  check('riders get the real time of leaving', late >= 0 && late < 180000 && Date.parse(plan3.days[1].date) - Date.parse(plan3.days[0].date) === 86400000, `${plan3.days[0].date} ${plan3.days[0].depart}, then ${plan3.days[1].date}`);
  const firstTimes = await r.locator('.plan').first().locator('time').allInnerTexts();
  check('arrival times follow it', firstTimes.length > 5 && firstTimes.every((t) => /\d/.test(t)) && firstTimes[0] !== '4:00 AM', firstTimes.slice(0, 4).join(', '));
  await r.screenshot({ path: '.shots/22-left-now.png' });

  }

  if (part === 'people') {
  // Attendees, with a photo: a wide picture, so it has to be cropped.
  await r.locator('#tabs').getByRole('button', { name: 'Attendees' }).click();
  await a.locator('#admin .parts').getByRole('button', { name: 'Attendees' }).click();
  for (const name of ['Juan Dela Cruz', 'Maria']) {
    await a.getByRole('button', { name: 'Add attendee' }).click();
    await a.locator('#admin details[open]').getByLabel('Name').fill(name);
  }
  const picture = Buffer.from(await a.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 800;
    const g = c.getContext('2d');
    g.fillStyle = '#7aa'; g.fillRect(0, 0, 1200, 800);
    g.fillStyle = '#fc9'; g.beginPath(); g.arc(600, 400, 220, 0, 7); g.fill();
    return c.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await a.locator('#admin summary').first().click();
  await a.locator('#admin input[type=file]').first().setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: picture });
  await a.waitForSelector('#admin canvas');
  await a.locator('#admin canvas').scrollIntoViewIfNeeded();
  await a.screenshot({ path: '.shots/13-admin-photo.png' });
  await a.getByRole('button', { name: 'Use this photo' }).click();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => { const i = document.querySelector('.people img'); return i?.complete && i.naturalWidth === 320; });
  check('attendees and photos appear live', (await r.locator('.people li').allInnerTexts()).map((t) => t.split('\n').at(-1)).join() === 'Juan Dela Cruz,Maria');
  await r.screenshot({ path: '.shots/14-attendees.png' });
  const src = await r.locator('.people img').getAttribute('src');
  a.locator('#admin details[open]').getByRole('button', { name: 'Remove attendee' }).click();
  await a.waitForFunction(() => document.querySelectorAll('#admin details').length === 1);
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => document.querySelectorAll('.people li').length === 1);
  check('a removed attendee disappears, and so does the photo', (await fetch(src)).status === 404);
  check('a photo needs the password and must be a JPEG', (await send('/photo', { data: 'x' })).status === 401 && (await send('/photo', { password: PASSWORD, data: btoa('<svg>'.repeat(50)) })).status === 400);

  // Two admins at once.
  const legs = JSON.parse(readFileSync('src/ride-routes.json', 'utf8'));
  check('an old copy cannot overwrite a newer plan by accident', (await send('/plan', { password: PASSWORD, base: 0, days: DAYS, legs })).status === 409);
  check('saving needs the password', (await send('/plan', { base: 0, days: DAYS, legs })).status === 401);

  }

  await a.close();
  if (part === 'edit') {
  // No signal: the last plan is still there.
  await r.route('**/live', (x) => x.abort());
  await r.reload();
  await r.waitForSelector('.stops li');
  check('the last plan is kept on the phone', (await r.locator('.stops li').nth(2).innerText()).includes('Mangili'));
  // A phone seeing the app for the first time gets the plan while the heights are still loading.
  const late = await browser.newContext(phone);
  const l = await late.newPage();
  await l.route(/elevation-tiles/, async (x) => { await new Promise((go) => setTimeout(go, 2500)); await x.continue(); });
  await l.goto(APP);
  await l.waitForSelector('.read b');
  const [heads, badges] = [await l.locator('.heads b').allInnerTexts(), await l.locator('.stops .badge').allInnerTexts()];
  check('the height graph has the numbers of the live plan', heads.join() === badges.join() && heads[0] === '1', heads.join());
  check('and the highest point is shown', (await l.locator('.facts').innerText()).includes('Highest'));
  await late.close();
  }
  check('no sideways scrolling', await r.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('no script errors', ![...a.errors, ...r.errors].length, [...a.errors, ...r.errors].join('; '));

  if (part === 'people') {
  // Guessing. Sent together, so the limit must hold for tries that overlap.
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => send('/login', { password: `guess-${i}` }).then((x) => x.status)));
  check('guessing is stopped after 5 tries', tries.filter((s) => s === 401).length <= 5 && tries.includes(429), tries.join(' '));
  check('and stays stopped, even for the right password', (await send('/login', { password: PASSWORD })).status === 429);
  }
} catch (e) {
  check('finished', false, e.message.split('\n').slice(0, 6).join(' '));
} finally {
  await browser?.close();
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/t', '/f']);
  else server.kill();
  await site.close();
  await new Promise((r) => setTimeout(r, 500));
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* Windows may still hold a file. */ }
}
console.log(`${results.filter(Boolean).length} of ${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
