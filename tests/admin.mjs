// Runs the plan server on this computer and checks that an admin's change reaches a rider's phone at once.
// Needs Chrome and an internet connection. Uses its own build, password and storage: never the live server.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { DAYS } from '../src/ride.ts';

const API = 'http://localhost:8799';
const APP = 'http://localhost:4180';
const PASSWORD = 'test-password';
const temp = mkdtempSync(join(tmpdir(), 'ride-'));
mkdirSync('.shots', { recursive: true });
process.env.VITE_SYNC_URL = API;
await build({ logLevel: 'error', build: { outDir: join(temp, 'site'), emptyOutDir: true } });
const site = await preview({ logLevel: 'error', build: { outDir: join(temp, 'site') }, preview: { port: 4180, strictPort: true } });
const server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/wrangler.jsonc', '--port', '8799',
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

  await swipe(a, 200, 600, 0, -150);
  check('scrolling does not open the admin panel', !(await isOpen(a)));
  await swipe(a, 60, 560, 200);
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
  check('the right password opens the editor', (await a.locator('.edit-day').count()) === 2 && (await a.locator('#admin details').count()) === 11);

  // The rider starts riding to the first stop.
  await r.waitForSelector('text=from you');
  await r.getByRole('button', { name: 'Go', exact: true }).click();
  await r.getByRole('button', { name: 'Start', exact: true }).click();
  const before = await r.locator('.summary span').innerText();

  // The admin moves that stop, changes a stop length and the start time.
  await a.locator('#admin input[type=time]').first().fill('04:00');
  await a.locator('#admin summary').first().click();
  await a.screenshot({ path: '.shots/10-admin-edit.png' });
  const first = a.locator('#admin details').first();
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
  check('the itinerary shows the new times', plan.includes('4:00 AM') && plan.includes('Stop for 55 min'));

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
  await a.locator('#admin summary').nth(2).click();
  await a.locator('#admin details').nth(2).getByRole('button', { name: 'Move down' }).click();
  await a.getByRole('button', { name: 'Save for everyone' }).click();
  await saved(a);
  await r.waitForFunction(() => { const t = document.querySelector('#content').textContent; return t.indexOf('Mangili') < t.indexOf('Malico Viewpoint'); });
  check('swapped stops change order live', true);

  // Two admins at once.
  const legs = JSON.parse(readFileSync('src/ride-routes.json', 'utf8'));
  check('an old copy cannot overwrite a newer plan by accident', (await send('/plan', { password: PASSWORD, base: 0, days: DAYS, legs })).status === 409);
  check('saving needs the password', (await send('/plan', { base: 0, days: DAYS, legs })).status === 401);

  // No signal: the last plan is still there.
  await a.close();
  await r.route('**/live', (x) => x.abort());
  await r.reload();
  await r.waitForSelector('.stops li');
  check('the last plan is kept on the phone', (await r.locator('.stops li').nth(2).innerText()).includes('Mangili'));
  check('no sideways scrolling', await r.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check('no script errors', ![...a.errors, ...r.errors].length, [...a.errors, ...r.errors].join('; '));

  // Guessing. Sent together, so the limit must hold for tries that overlap.
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => send('/login', { password: `guess-${i}` }).then((x) => x.status)));
  check('guessing is stopped after 5 tries', tries.filter((s) => s === 401).length <= 5 && tries.includes(429), tries.join(' '));
  check('and stays stopped, even for the right password', (await send('/login', { password: PASSWORD })).status === 429);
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
