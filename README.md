# Ride Navigation

The route, itinerary and turn-by-turn directions for our motorcycle ride in North Luzon, January 15 to 16, 2027.
Expressways are never used.

## Changing the ride

Edit `src/ride.ts` (stops, dates, start times, minutes per stop), then:

    npm install
    npm run ride           # works out the roads again and saves them; needed when stops move
    npm run dev            # work on it locally
    npm test               # plan and navigation logic
    npm run build
    npm run test:browser   # needs Chrome and an internet connection

The live site is the contents of `dist`, published on the `gh-pages` branch.

Services (free, no uptime guarantee): map by OpenFreeMap, search by Photon, routes by the FOSSGIS Valhalla
server. Searches and the rider's position for a route are sent to them. Visited stops and saved places stay in the
browser. There is no live traffic and no road closure information, and map data can be wrong, so follow road signs.
