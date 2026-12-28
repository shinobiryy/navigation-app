// Works out the road to every stop in src/ride.ts and writes src/ride-routes.json. Run: npm run ride
// Needs an internet connection and Node 22.18 or newer. Stops with an error if a leg uses an expressway.
import { writeFileSync } from 'node:fs';
import { DAYS } from '../src/ride.ts';
import { cumulative, decodeShape, encodeShape, legKey, metres, simplify, RIDE_COSTING } from '../src/nav.ts';

async function ask(from, to, costing) {
  const [name, options] = costing;
  await new Promise((r) => setTimeout(r, 1100)); // The free server allows one request a second.
  const res = await fetch('https://valhalla1.openstreetmap.de/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': 'navigation-app' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      locations: [from, to].map(([lon, lat]) => ({ lat, lon })),
      costing: name, costing_options: { [name]: options }, units: 'kilometers',
    }),
  });
  const body = await res.json();
  if (!body.trip) throw new Error(`${res.status} ${body.error}`);
  const leg = body.trip.legs[0];
  return { shape: decodeShape(leg.shape), km: leg.summary.length, seconds: leg.summary.time, highway: leg.maneuvers.some((m) => m.highway) };
}

const stops = DAYS.flatMap((d) => d.stops);
const legs = {};
for (let i = 1; i < stops.length; i++) {
  const points = [stops[i - 1].pos, ...(stops[i].via ?? []), stops[i].pos];
  const shape = [];
  let [km, slow, seconds] = [0, 0, 0];
  for (let k = 1; k < points.length; k++) {
    const road = await ask(points[k - 1], points[k], ['motor_scooter', RIDE_COSTING]);
    if (road.highway) throw new Error(`${stops[i].name}: the road uses an expressway`);
    // Scooter routing is the only kind here that never uses expressways, but it is slow on hills.
    // Where the motorcycle route is the same road, use its time.
    const moto = await ask(points[k - 1], points[k], ['motorcycle', {}]);
    const same = !moto.highway && Math.abs(moto.km - road.km) < road.km * 0.05;
    shape.push(...road.shape);
    km += road.km;
    slow += road.seconds;
    seconds += same ? moto.seconds : road.seconds;
    if (!same) console.log(`  ${stops[i].name}, part ${k}: scooter time kept`);
    const gap = Math.round(metres(road.shape.at(-1), points[k]));
    if (gap > 60) console.log(`  ${stops[i].name}, part ${k}: the road ends ${gap} m from the point`);
  }
  const short = simplify(shape, 8);
  legs[stops[i].id] = {
    key: legKey(stops[i - 1], stops[i]), km: +km.toFixed(1), seconds: Math.round(seconds),
    pace: +(seconds / slow).toFixed(2), shape: encodeShape(short),
  };
  console.log(`${stops[i].name}: ${km.toFixed(0)} km, ${(seconds / 3600).toFixed(1)} h, pace ${(seconds / slow).toFixed(2)}, ${short.length} of ${shape.length} points, drawn ${(cumulative(short).at(-1) / 1000).toFixed(0)} km`);
}
writeFileSync(new URL('../src/ride-routes.json', import.meta.url), JSON.stringify(legs, null, 1) + '\n');
