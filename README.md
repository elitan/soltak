<div align="center">

# Soltak

### Lönar sig solceller på ditt tak? Solar analysis for any roof in Sweden, in 3D.

**[soltak.apps.j4.se](https://soltak.apps.j4.se)**

Search an address. Soltak measures the roof from laser data, follows the sun hour by hour with the
shadows of every tree and neighbouring house, lays out the panels and shows what they earn.

<img src="docs/img/result.jpg" alt="A roof in 3D with solar panels laid out on two sides, and the result panel: 9 800 kWh per year, worth about 10 200 kr, paid back in 12–16 years" width="100%">

<sub>Mala, Skåne: 26 panels on two roof sides, each side labelled with what it produces.</sub>

</div>

---

The app is in Swedish. It is built for homeowners who wonder whether panels pay off, and for
installers who want a first answer before a site visit.

## What you get

- **The answer first.** A verdict for the roof ("Bra solläge"), yearly production in kWh, its value in
  kronor, the payback time as a range, and the profit over 25 years.
- **Your real roof.** Pitch, direction and shape of every roof side are measured from Lantmäteriet's
  1 m laser data, and so is every tree and house around it.
- **Real shadows.** The sun is traced hour by hour over three years of SMHI weather, against
  everything within 150 m and the terrain horizon out to 20 km. Pick a month and play the day to see
  what shades the roof, and when.
- **Panels you can move.** Panels are laid out the way an installer would. Click one to remove it,
  drag to switch several, or pick a ready-made layout: recommended, best economy, maximum production
  or only the best side. Every change shows what it did to production and payback.
- **Swedish economics.** Price area SE1–SE4, your own electricity use, three panel types, a home
  battery of 5–20 kWh, the tax deduction for green technology, and the split between electricity you
  use yourself and electricity you sell.
- **Share and print.** A link that opens the same roof, panels and settings again, and a one-page
  PDF report.
- **Works on a phone.** The result is a sheet from the bottom of the screen.

<table>
  <tr>
    <td width="50%"><img src="docs/img/landing.jpg" alt="The start screen: one question and an address field"><br><sub><b>Start</b>: one question and an address field, with suggestions while you type.</sub></td>
    <td width="50%"><img src="docs/img/economy.jpg" alt="November shadows across the garden, and the economy settings in the panel"><br><sub><b>Shadows and economy</b>: a November morning, and the settings behind the numbers.</sub></td>
  </tr>
</table>

<div align="center">
<img src="docs/img/report.jpg" alt="The printed report: the roof, key numbers, production per month, roof sides, economy and assumptions" width="70%">

<sub>The report as a PDF: the roof, the key numbers, the year, the roof sides and the assumptions.</sub>
</div>

## How the numbers are made

| | |
| --- | --- |
| Roof, trees, neighbours | Lantmäteriet airborne laser scanning, 1 m grid |
| Sun and weather | SMHI STRÅNG, hourly direct and diffuse irradiance, the last three full years |
| Shading | Ray-marched through the laser surface within 150 m, plus the terrain horizon to 20 km |
| Panels | 1.72 × 1.13 m modules, 0.4 m from roof edges, 14 % system losses |
| Electricity value | Monthly and hour-of-day spot price profiles per price area |
| Costs | A fixed part plus a price per kWp, and a price per kWh of battery |

Two things to know before trusting the kronor:

- **Prices and costs are estimates written into the code** (`web/app/lib/map/prices.ts`). The spot
  price profiles are typical values per month and hour, not downloaded market data, and the turnkey
  prices are set against Swedish price guides for 2026, not real quotes.
- **The battery is only valued for using more of your own solar electricity.** Income from grid
  services or buying cheap night-time electricity is not counted.

The result is an estimate, not a quote.

## Get started

Soltak is one small Rust binary with the web app embedded and its data in one SQLite file.

The roof analysis needs Lantmäteriet's laser data, which is free but needs a login:

1. Create a free account on [Geotorget](https://geotorget.lantmateriet.se/) and order the free products
   **Markhöjdmodell Nedladdning** and **Laserdata Nedladdning, skog**.
2. Add your login to `.env` (created from `.env.example` by `just dev`; Docker Compose reads it too):

   ```
   LM_USER=you@example.com
   LM_PASS=your-password
   ```

The login is only used by the server and never reaches the browser. Without it the 3D map still
loads, but no roof can be analysed.

### Run with Docker

```bash
docker compose up --build
```

Open http://localhost:3000.

### Develop

Requirements: Rust, Bun and [just](https://github.com/casey/just).

```bash
just dev      # api on :3000 + Vite on :5173, in the background
just check    # migrate, regenerate types, compile, typecheck, reload the api
just verify   # + format, clippy, tests and the frontend build
```

Then open http://localhost:5173. Built on [northstack](https://github.com/elitan/northstack); see
[AGENTS.md](AGENTS.md) for how the code is organised.

Each area is processed once (a few seconds to half a minute the first time) and then served from the
database. Areas not used for 48 hours are deleted.

## How it works

```
address ─► Photon / Nominatim ─► OpenStreetMap ─► building footprints, roads
                              ├► Lantmäteriet ──► server: 1 m terrain, laser surface, trees
                              ├► Esri imagery ──► ground texture and roof colours
                              └► SMHI STRÅNG ───► three years of hourly sun
                                                        │
       three.js scene ◄── roof sides, heat map, panels ◄┘  web worker: sun and shadows per roof cell
```

| Part | Where |
| --- | --- |
| The app: search, loading, state | `web/app/components/Hometown.tsx` |
| Result panel · start screen · printed report | `SolarPanel.tsx` · `Landing.tsx` · `PrintReport.tsx` |
| Data sources and address suggestions | `web/app/lib/map/sources.ts` |
| Scene, buildings, panels on the roof, camera | `web/app/lib/map/engine.ts` |
| Sun and shadow calculation | `web/app/lib/map/solar.ts` · `solar.worker.ts` |
| Roof shapes · panel layout | `roofs.ts` · `panels.ts` |
| Prices and economics · what a set of panels gives | `prices.ts` · `estimate.ts` |
| Saved analyses (`/rapport/<id>`) | `server/src/features/reports/` · `web/app/lib/report.ts` |
| Laser processing and 1 m terrain (server, Rust) | `server/src/features/lm/` |

The server is Rust ([northstack](https://github.com/elitan/northstack): axum, sqlx, SQLite) and reads
Lantmäteriet's Cloud Optimized GeoTIFFs and COPC point clouds directly, downloading only the parts
under the area. The browser side is React and three.js, built with Vite.

## Data and credits

- Laser data and terrain model © [Lantmäteriet](https://www.lantmateriet.se/), open data under their terms.
- Solar irradiance: [SMHI STRÅNG](https://strang.smhi.se/).
- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Address
  search by [Photon](https://photon.komoot.io/) and [Nominatim](https://nominatim.org/): what is typed
  in the address field is sent to them.
- Aerial imagery: Esri World Imagery, © Esri, Maxar, Earthstar Geographics. Check
  [Esri's terms](https://www.esri.com/en-us/legal/terms/full-master-agreement) before any commercial use.
- Far horizon: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen / AWS Open Data).

These services are free and shared, so please keep requests reasonable (the app caches what it can).
