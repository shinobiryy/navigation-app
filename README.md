# Ride Navigation

The route, itinerary and turn-by-turn directions for our motorcycle ride in North Luzon, January 15 to 16, 2027.
Expressways are never used.

## Changing the ride

Swipe right in the app and enter the admin password to edit stops, notes, plans between stops, times and attendees.
"Change the route on the map" lets you drag the road another way, and "Leave now" starts a day at the moment you save.
Saving updates every open phone at once. Names and photos of attendees are on the plan server, never in this repository.

The shared plan and the password are held by a small Cloudflare Worker in `server/`. The password is the secret
`ADMIN_PASSWORD` there and must never be put in this repository. The app finds the server through `VITE_SYNC_URL` in `.env`.
`src/ride.ts` is only the starting plan, used until the first save. After changing it, run `npm run ride`.

## Working on the app

    npm install
    npm run dev
    npm test               # plan and navigation logic
    npm run build
    npm run test:browser   # riders; needs Chrome and an internet connection
    npm run test:admin     # admin and live updates, on a local copy of the server
    npm run deploy:server

The live site is the contents of `dist`, published on the `gh-pages` branch.

Services (free, no uptime guarantee): map by OpenFreeMap, heights by Terrain Tiles,
satellite pictures by EOX (Sentinel-2 cloudless 2024, CC BY-NC-SA 4.0: non-commercial use only), search by Photon, routes by the FOSSGIS Valhalla
server. Searches and the rider's position for a route are sent to them. Visited stops and saved places stay in the
browser. There is no live traffic and no road closure information, and map data can be wrong, so follow road signs.
