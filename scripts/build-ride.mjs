// Works out the road to every stop in src/ride.ts and writes src/ride-routes.json. Run: npm run ride
// Needs an internet connection and Node 22.18 or newer. Stops with an error if a leg uses an expressway.
import { writeFileSync } from 'node:fs';
import { DAYS } from '../src/ride.ts';
import { buildLeg } from '../src/roads.ts';

const stops = DAYS.flatMap((d) => d.stops);
const legs = {};
for (let i = 1; i < stops.length; i++) {
  const { leg, via } = await buildLeg(stops[i - 1], stops[i]);
  if (via !== stops[i].via) throw new Error(`Add this to "${stops[i].id}" in src/ride.ts: via: ${JSON.stringify(via)}`);
  legs[stops[i].id] = leg;
  console.log(`${stops[i].name}: ${leg.km} km, ${(leg.seconds / 3600).toFixed(1)} h, pace ${leg.pace}`);
}
writeFileSync(new URL('../src/ride-routes.json', import.meta.url), JSON.stringify(legs, null, 1) + '\n');
