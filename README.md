# Navigation

A small web navigation app: place search, routes for car, motorcycle, bicycle and walking, live GPS with
automatic rerouting, and saved places.

    npm install
    npm run dev            # work on it locally
    npm test               # navigation logic
    npm run build
    npm run test:browser   # needs Chrome and an internet connection

The live site is the contents of `dist`, published on the `gh-pages` branch.

Services (free, no uptime guarantee): map by OpenFreeMap, search by Photon, routes by the FOSSGIS Valhalla
server. Searches and route points are sent to them. Saved places stay in the browser. There is no live
traffic, and map data can be wrong, so follow road signs.
