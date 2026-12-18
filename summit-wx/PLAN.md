# Presidential Range Snow, Storm & Avalanche: master plan

Upgrade of the claude.ai artifact "Presidential Ravines Wind Loading"
(slug `82c93790-7749-4144-9cda-9e5500c7b3c4`) into a full mountain-weather and
avalanche-support app for the White Mountains, centred on Mount Washington.

Not a go/no-go tool. MWAC's forecast and the user's own observations make that call.
The page must say so once, plainly.

## Runtime constraints (do not fight these)

- The page is a sandboxed artifact. It can NOT fetch other hosts. All live data comes
  through the viewer's Firecrawl connector: `mcp.callTool("Firecrawl", "firecrawl_scrape",
  {url, formats:["rawHtml"], maxAge:0, objective}, {cache:{staleTime, gcTime}})`.
  The JSON/CSV body arrives as a string under a `rawHtml` key somewhere in the result
  (see `findCsv` / `Cond.field` in the existing code). Firecrawl strips some opening HTML
  tags inside JSON strings: always strip tags from text fields.
- Scripts may load only from cdnjs / jsdelivr / unpkg / cdn.plot.ly. Images only data:/blob:
  or the artifact's own files (relative paths are fine: `relief_region.png`).
- Plain scripts, no bundler, no minifying. Every module uses the existing UMD-ish pattern:
  `(function(root){ ... if (typeof module!=="undefined") module.exports=api; else root.X=api; })(typeof window!=="undefined"?window:globalThis);`
  so it runs in the browser AND in node for tests.
- Pure modules (no DOM): `core.js`, `conditions.js`, `models.js`, `sources.js`, `oro.js`.
  DOM modules: `stormmap.js`, `ravines.js`, `app.js`.
- Internal units are METRIC/SI: °C, m/s, mm (liquid), cm (snow), hPa, m. Display converts
  to US units (°F, mph, in, ft) at the edge.
- Arrays of grid data are row-major, row 0 = NORTH, col 0 = WEST.

## The three scales (the core idea for "storms don't cross mountains like flat ground")

1. Synoptic (regional map, ~NY to Nova Scotia): where the storm is, its track, precip type
   bands, 850 hPa flow. Source: Open-Meteo gridded GFS/HRRR (`gfs_seamless`), 0.5°.
2. Mesoscale (White Mountains map, ~70 km box): how the range bends the storm.
   Smith & Barstad (2004) linear theory of orographic precipitation on a 500 m DEM,
   used as a downscaling ratio on blended model precip; Froude number blocking regime;
   schematic low-level flow that splits around / accelerates over the range; snow level
   per cell; snow-to-liquid ratio.
3. Micro (existing 3D lidar ravine map): Winstral Sx wind loading, now driven by observed
   AND forecast summit wind and snow.

## Data sources (all via Firecrawl, all verified working 2026-12-18)

| key | URL | ttl |
|---|---|---|
| point | `https://api.open-meteo.com/v1/forecast?latitude=..&longitude=..&elevation=..&hourly=..&models=..&past_days=2&forecast_days=7&wind_speed_unit=ms&timezone=UTC` (multi-location: comma lists; elevation list too) | 60 min |
| ens | `https://ensemble-api.open-meteo.com/v1/ensemble?...&models=gfs025,ecmwf_ifs025` | 180 min |
| grid_region | open-meteo forecast, 0.5° grid 42.0–47.5N, 76.5–65.5W, `models=gfs_seamless`, 3-hourly if supported, 84 h | 60 min |
| grid_local | open-meteo forecast, 0.1° grid 43.9–44.6N, 71.8–70.9W, `models=ncep_hrrr_conus` (fallback gfs_seamless), 48 h hourly | 60 min |
| mwac_layer | `https://api.avalanche.org/v2/public/products/map-layer/MWAC` | 30 min |
| mwac_fc | `https://api.avalanche.org/v2/public/product?type=forecast&center_id=MWAC&zone_id=2355` | 30 min |
| afd_list / afd | `https://api.weather.gov/products/types/AFD/locations/GYX` then `https://api.weather.gov/products/{id}` | 60 min |
| nws_fc | NWS gridpoint forecast for the summit (resolve once via `/points/44.2706,-71.3033`, hardcode) | 60 min |
| alerts | `https://api.weather.gov/alerts/active?point=44.2706,-71.3033` | 15 min |
| iem | IEM ASOS CSV, stations MWN, BML, HIE, IZG, LCI, CON, PWM (3 days) | 30 min |
| (existing) | KMWN obs, MWOBS current, Higher Summits Forecast, mesonet, F-6 PDFs | as now |

Deterministic models at the point: `ncep_hrrr_conus, ncep_nam_conus, gfs_seamless,
ecmwf_ifs025, gem_seamless, icon_seamless, ncep_nbm_conus` (drop any Open-Meteo rejects).
ECMWF has no 800 hPa wind: summit-level wind is ALWAYS interpolated from 850/700 hPa
(u,v in log-p: weight 0.38 toward 700).

Point sites:
- summit  44.2706, -71.3033, 1917 m (KMWN)
- hermit  44.2597, -71.2794, 1180 m (Hermit Lake, Tuckerman)
- pinkham 44.2575, -71.2531,  620 m (Pinkham Notch)
- crawford 44.2181, -71.4113, 580 m (Crawford Notch, west side)

## Modules and contracts

### geo.js + relief PNGs (agent: GEO)
```
window.GEO = {
  region: { west:-76.5, east:-65.5, south:42.0, north:47.5, nx, ny, dlon, dlat,
            elev_b64 /* Int16 LE metres, row0=north */, img:"relief_region.png", imgW, imgH },
  local:  { west:-71.80, east:-70.90, south:43.95, north:44.60, nx, ny, dlon, dlat,
            dx_m, dy_m /* ~500 m */, elev_b64, img:"relief_local.png", imgW, imgH },
  lines:  { states:[[ [lon,lat],... ],...], coast:[...], lakes:[...] /* clipped to region */ },
  places: [{ name, lat, lon, kind:"peak"|"town"|"notch"|"station"|"ravine", elev_ft }]
}
GEO.decode(grid) -> Float32Array elevations (helper, pure)
```
Images are plain equirectangular (lon and lat linear) over exactly the bbox, with
imgW/imgH = (Δlon·cos(lat_mid))/Δlat. Hillshade + muted hypsometric tint, water flat,
designed to sit UNDER semi-transparent precipitation colours: low contrast, light.
Also a dark variant `relief_region_dark.png`, `relief_local_dark.png`.

### oro.js (agent: ORO)  — the mesoscale physics, pure
```
Oro.fft2(re, im, nx, ny, inverse)            // in-place radix-2
Oro.prepare(local /*GEO.local*/, opts?) -> prep {nx, ny, dx, dy, h, NX, NY, hHat, hHatCoarse, base}
Oro.params(lv) -> {u, v, U, dir, Nd, Nm, N, Hw, Cw, Fr, regime, saturated, lapse}
   lv = {t850, t700 (°C), z850, z700 (m), rh850, rh700 (%), ws850, wd850, ws700, wd700 (m/s, deg FROM)}
   regime: "blocked" (Fr<0.5) | "partly blocked" (0.5–1) | "over the top" (>=1)
Oro.lt(prep, p, {tauC=1000, tauF=1800, P0=0, coarse=false}) -> Float32Array mm/h (nx*ny), >=0
Oro.downscale(prep, Pmodel_mm_h, p) -> Float32Array mm/h  // ratio method, no double counting
Oro.cellTemps(prep, lv) -> Float32Array °C (lapse from 850/700, below 850 same lapse)
Oro.snowFraction(tC) ; Oro.slr(tC) ; 
Oro.accumulate(prep, steps) -> {precip, snow, rain} Float32Arrays (mm, cm, mm)
   steps = [{hours, Pmodel_mm_h, lv}]
Oro.flow(prep, p) -> {u:Float32Array, v:Float32Array}  // schematic low-level flow for particles
Oro.pointValue(prep, field, lat, lon)        // bilinear sample
```
Physics notes in the agent brief. Must have node tests (`tests/oro.test.js`) incl. a
Gaussian-hill case: windward max upwind of crest, lee minimum, total ≥ 0, shift with tauF.

### models.js + sources.js (agent: DATA) — pure
```
Models.SITES, Models.MODELS
Models.pointUrl({sites, models, pastDays, forecastDays}), Models.ensUrl(..), Models.gridUrl(kind)
Models.parsePoint(text) -> [{site, lat, lon, elev, times:[ms], models:{id:{t2m,td2m,precip,snow,rain,wcode,
     cloud,ws10,wg10,wd10,mslp,frz,t850,t700,ws850,wd850,ws700,wd700,rh850,rh700,z850,z700}}}]
Models.summitWind(m, i) -> {ms, dir}   // log-p interp 850/700 -> 800 hPa
Models.verify(site, obs /*Core.parseCsv rows*/) -> {id:{n, tBias, tMAE, wRatio, wMAE}}
Models.blend(site, ver, {now}) -> {hours:[{t, tC, tLo, tHi, windMs, gustMs, dir, precipMm, snowCm, slr,
     snowFrac, frzM, lv /*levels for Oro.params*/, spreadMm, perModel:{id:{precipMm,tC,windMs}}}], weights}
Models.parseEnsemble(text) -> {times, precip:[[member hourly mm]], snow:[[cm]], t850?:[[...]]}
Models.ensembleStats(ens, start, end, slrFn?) -> {p10,p50,p90 (cm snow), prob:{1:..,3:..,6:..,12:..} (inches thresholds), members totals}
Models.parseGrid(text, axes) -> {times, lats, lons, nx, ny, fields:{precip,snow,t850,u850,v850,mslp,t2m,cloud}}
Models.trackLows(grid) -> [{t, lat, lon, p}]   // deepest closed low per frame, continuity-linked
Models.toCoreObs(blendHours) -> [{t, tmpf, dir, kt, wx}]  // feeds Core.analyseWeather for forecast loading

Src.URLS ; Src.parseMWACLayer(text) ; Src.parseMWACForecast(text) -> {type, published, expires, author,
     bottomLine, discussion:[paragraphs], danger:[{day, upper, middle, lower}], problems:[{name, likelihood,
     size, aspects, elevations, discussion}]}
Src.parseAFDList(text) -> id ; Src.parseAFD(text) -> {issued, sections:{synopsis, near, short, long, ...}}
Src.parseNWSForecast(text) -> [{name, start, end, isDay, temp, wind, short, detailed}]
Src.parseAlerts(text) -> [{event, headline, severity, onset, ends, description, instruction}]
Src.parseIEM(csv) -> {MWN:[{t,tmpf,dwpf,drct,sknt,gust,vsby,wx,p01i,mslp}], BML:[...], ...}
Src.STATIONS (id, name, lat, lon, elev_ft)
```
`samples/*.txt` hold real raw responses; `wx_snapshot.json` = `{takenAt, raw:{key:text}}`
used by the page when Firecrawl is absent. Node tests in `tests/data.test.js`.

### stormmap.js (agent: MAP) — canvas renderer
```
const m = StormMap.create(container, {geo /*GEO.region or GEO.local*/, imgLight, imgDark, places, lines})
m.setGrid(grid)                 // Models.parseGrid output
m.setField({west,east,south,north,nx,ny, values, scale:"snow"|"precip"|"temp"|"loading"}) // e.g. Oro output
m.setLayer("precip"|"type"|"temp"|"wind"|"none")
m.setFrame(i) ; m.frame ; m.onFrame(cb)
m.setFlow(fn(lon,lat,frameIdx)->[u,v]) // particles; default = grid 850 hPa wind
m.setTrack(lows) ; m.setMarkers([{lat,lon,label}])
m.play(); m.pause(); m.onHover(cb({lon,lat,elev,value}))
m.legend() -> HTML string for the active scale
m.destroy()
```
Particles: windy-style trails, 800–2000 by area, speed ∝ wind, off under
prefers-reduced-motion. HiDPI, resizes with ResizeObserver, pointer hover readout.
Precip type colours: snow blue→violet, mix pink, rain green, all semi-transparent.

### ravines.js + app.js + index.html (lead, Opus)
Tabs on the hash: `#now` (default) `#storm` `#snow` `#avalanche` `#stations` `#about`.
- Now: verdict headline + key numbers (summit now, next-72h snow range, MWAC danger/bulletin,
  alerts), Claude-written briefing (sample capability, cached), 7-day strip at 3 elevations.
- Storm: regional map ▸ White Mountains map switch, time scrubber + play, flow regime
  card ("NW flow 45 mph, partly blocked: upslope snow on the west slopes, gusty in the notches").
- Snow: model spaghetti (cumulative), ensemble plume + exceedance bars, blended hourly bars,
  snow level, SLR, orographic storm-total map of the range.
- Avalanche: MWAC bulletin/forecast, the existing 3D ravine loading map with past AND
  forecast events, aspect rose of forecast loading.
- Stations: KMWN + regional ASOS + MWOBS mesonet + model report card (last 48 h error).
- About: sources with freshness, method, limits.
Desktop install (desktop capability) and a compact `#widget` view.

### Phone widget (separate small artifact)
Fetches Open-Meteo + avalanche.org + api.weather.gov directly (widget fetch() can).

## Done means
Every module has node tests passing; the page renders with the snapshot alone (no
connector) and lights up live with Firecrawl; no console errors; works at 360 px wide;
light and dark.
