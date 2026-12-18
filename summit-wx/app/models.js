// Forecast models: Open-Meteo point/ensemble/grid URLs and parsers, verification against
// observations, multi-model blend, snow-to-liquid ratio, storm tracking. No DOM. Runs in browser and node.
// Units are metric/SI inside (degC, m/s, mm liquid, cm snow, hPa, m). Display helpers are in U.
(function (root) {
  const OM = "https://api.open-meteo.com/v1/forecast";
  const OM_ENS = "https://ensemble-api.open-meteo.com/v1/ensemble";

  // ---------- sites and models ----------
  const SITES = {
    summit:   { id: "summit",   label: "Summit",         lat: 44.2706, lon: -71.3033, elev: 1917 },
    hermit:   { id: "hermit",   label: "Hermit Lake",    lat: 44.2597, lon: -71.2794, elev: 1180 },
    pinkham:  { id: "pinkham",  label: "Pinkham Notch",  lat: 44.2575, lon: -71.2531, elev: 620 },
    crawford: { id: "crawford", label: "Crawford Notch", lat: 44.2181, lon: -71.4113, elev: 580 },
  };
  const BASE_SITES = ["hermit", "pinkham", "crawford"];

  // horizon = forecast length in hours. enabled:false = accepted by Open-Meteo but returns only
  // nulls (checked 2026-12-18 for NAM), so it is left out of the URLs. Colours: colour-blind-safe set.
  const MODELS = [
    { id: "ncep_hrrr_conus", short: "HRRR",  label: "NOAA HRRR 3 km",    horizon: 48,  color: "#D55E00", enabled: true,  levels: true },
    { id: "ncep_nam_conus",  short: "NAM",   label: "NOAA NAM 3 km",     horizon: 60,  color: "#8C564B", enabled: false, levels: false },
    { id: "gfs_seamless",    short: "GFS",   label: "NOAA GFS",          horizon: 384, color: "#0072B2", enabled: true,  levels: true },
    { id: "ecmwf_ifs025",    short: "ECMWF", label: "ECMWF IFS 0.25",    horizon: 360, color: "#009E73", enabled: true,  levels: true },
    { id: "gem_seamless",    short: "GEM",   label: "Canadian GEM",      horizon: 240, color: "#CC79A7", enabled: true,  levels: true },
    { id: "icon_seamless",   short: "ICON",  label: "DWD ICON",          horizon: 180, color: "#E69F00", enabled: true,  levels: true },
    { id: "ncep_nbm_conus",  short: "NBM",   label: "NOAA Blend (NBM)",  horizon: 264, color: "#56B4E9", enabled: true,  levels: false },
  ];
  const modelById = id => MODELS.find(m => m.id === id) || null;

  // our short key -> Open-Meteo hourly variable
  const VARS = {
    t2m: "temperature_2m", td2m: "dew_point_2m", precip: "precipitation", snow: "snowfall", rain: "rain",
    wcode: "weather_code", cloud: "cloud_cover", ws10: "wind_speed_10m", wg10: "wind_gusts_10m",
    wd10: "wind_direction_10m", mslp: "pressure_msl", frz: "freezing_level_height",
    t850: "temperature_850hPa", t700: "temperature_700hPa", ws850: "wind_speed_850hPa",
    wd850: "wind_direction_850hPa", ws700: "wind_speed_700hPa", wd700: "wind_direction_700hPa",
    rh850: "relative_humidity_850hPa", rh700: "relative_humidity_700hPa",
    z850: "geopotential_height_850hPa", z700: "geopotential_height_700hPa",
  };
  const SUMMIT_HOURLY = Object.keys(VARS).map(k => VARS[k]);
  const BASE_HOURLY = ["temperature_2m", "precipitation", "snowfall", "rain", "weather_code", "wind_speed_10m",
    "wind_gusts_10m", "wind_direction_10m", "freezing_level_height"];
  const BASE_MODELS = ["ncep_hrrr_conus", "gfs_seamless", "ecmwf_ifs025"];

  // ---------- units ----------
  const U = {
    cToF: c => c * 9 / 5 + 32,
    fToC: f => (f - 32) * 5 / 9,
    msToMph: v => v * 2.2369363,
    msToKt: v => v * 1.9438445,
    ktToMs: v => v / 1.9438445,
    mmToIn: v => v / 25.4,
    cmToIn: v => v / 2.54,
    mToFt: v => v / 0.3048,
    // NWS wind chill (degF, mph); only defined for T <= 50 F and wind >= 3 mph
    windChillF(tF, mph) {
      if (tF > 50 || mph < 3) return tF;
      const v = Math.pow(mph, 0.16);
      return 35.74 + 0.6215 * tF - 35.75 * v + 0.4275 * tF * v;
    },
    compass(deg) {
      const n = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
      return n[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
    },
  };

  // ---------- small helpers ----------
  const D2R = Math.PI / 180;
  const isNum = v => typeof v === "number" && isFinite(v);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const at = (a, i) => (a && isNum(a[i]) ? a[i] : null);

  function parseJson(text, what) {
    if (text && typeof text === "object") return text;
    if (typeof text !== "string") throw new Error(what + ": expected the raw response text");
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error(what + ": response is not JSON (" + String(text).slice(0, 60).replace(/\s+/g, " ") + ")"); }
    if (j && !Array.isArray(j) && j.error) throw new Error(what + ": API error: " + (j.reason || j.error));
    return j;
  }
  // Open-Meteo times are "2026-12-18T13:00" in the requested zone (UTC for us)
  function utc(s) {
    if (/(Z|[+-]\d\d:?\d\d)$/.test(s.slice(10))) return Date.parse(s);
    return Date.parse(s.length === 16 ? s + ":00Z" : s + "Z");
  }
  function uv(ms, dirFrom) { return { u: -ms * Math.sin(dirFrom * D2R), v: -ms * Math.cos(dirFrom * D2R) }; }
  function fromUv(u, v) { return { ms: Math.hypot(u, v), dir: (Math.atan2(-u, -v) / D2R + 360) % 360 }; }
  function wmean(items) { // [{v, w}] -> weighted mean or null
    let s = 0, sw = 0;
    for (const it of items) if (isNum(it.v) && it.w > 0) { s += it.v * it.w; sw += it.w; }
    return sw > 0 ? s / sw : null;
  }
  function wdir(items) { // [{ms, dir, w}] -> vector-mean direction (deg from) or null
    let su = 0, sv = 0, sw = 0;
    for (const it of items) if (isNum(it.ms) && isNum(it.dir) && it.w > 0) {
      const c = uv(it.ms * it.w, it.dir); su += c.u; sv += c.v; sw += it.w;
    }
    return sw > 0 && (su || sv) ? fromUv(su, sv).dir : null;
  }
  function median(a) {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  const mean = a => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

  // ---------- URL builders ----------
  function q(pairs) { return pairs.map(p => p[0] + "=" + p[1]).join("&"); }
  const list = a => a.join(",");

  // kind "summit" | "base", or {sites:[ids], models:[ids], hourly:[names], pastDays, forecastDays}
  function pointUrl(kind) {
    let o;
    if (typeof kind === "string") {
      o = kind === "base"
        ? { sites: BASE_SITES, models: BASE_MODELS, hourly: BASE_HOURLY }
        : { sites: ["summit"], models: MODELS.filter(m => m.enabled).map(m => m.id), hourly: SUMMIT_HOURLY };
    } else o = kind || {};
    const sites = (o.sites || ["summit"]).map(id => SITES[id]);
    return OM + "?" + q([
      ["latitude", list(sites.map(s => s.lat))], ["longitude", list(sites.map(s => s.lon))],
      ["elevation", list(sites.map(s => s.elev))],
      ["hourly", list(o.hourly || SUMMIT_HOURLY)],
      ["models", list(o.models || MODELS.filter(m => m.enabled).map(m => m.id))],
      ["past_days", o.pastDays == null ? 2 : o.pastDays], ["forecast_days", o.forecastDays == null ? 7 : o.forecastDays],
      ["wind_speed_unit", "ms"], ["timezone", "UTC"],
    ]);
  }
  function ensUrl() {
    return OM_ENS + "?" + q([
      ["latitude", SITES.summit.lat], ["longitude", SITES.summit.lon], ["elevation", SITES.summit.elev],
      ["models", "gfs025,ecmwf_ifs025"], ["hourly", "precipitation,snowfall,temperature_850hPa"],
      ["forecast_days", 7], ["timezone", "UTC"],
    ]);
  }
  const GRIDS = {
    region: { latN: 47.5, latS: 42.0, dlat: 0.5, lonW: -76.5, lonE: -65.5, dlon: 0.5 },
    local:  { latN: 44.6, latS: 43.9, dlat: 0.1, lonW: -71.8, lonE: -70.9, dlon: 0.1 },
  };
  // lats north -> south, lons west -> east (1 decimal, so they print the same as the URL)
  function gridSpec(kind) {
    const g = GRIDS[kind];
    if (!g) throw new Error("gridSpec: unknown grid " + kind);
    const lats = [], lons = [];
    const ny = Math.round((g.latN - g.latS) / g.dlat) + 1, nx = Math.round((g.lonE - g.lonW) / g.dlon) + 1;
    for (let j = 0; j < ny; j++) lats.push(Math.round((g.latN - j * g.dlat) * 10) / 10);
    for (let i = 0; i < nx; i++) lons.push(Math.round((g.lonW + i * g.dlon) * 10) / 10);
    return { lats, lons, nx, ny, dlat: g.dlat, dlon: g.dlon };
  }
  function gridUrl(kind) {
    const s = gridSpec(kind), la = [], lo = [];
    for (const a of s.lats) for (const b of s.lons) { la.push(a); lo.push(b); } // lat-major, north first
    const common = [["latitude", list(la)], ["longitude", list(lo)]];
    if (kind === "region") {
      return OM + "?" + q(common.concat([
        ["hourly", "precipitation,snowfall,temperature_850hPa,wind_speed_850hPa,wind_direction_850hPa,pressure_msl,temperature_2m,cloud_cover"],
        ["models", "gfs_seamless"], ["temporal_resolution", "hourly_3"], ["forecast_hours", 84],
        ["wind_speed_unit", "ms"], ["timezone", "UTC"]]));
    }
    return OM + "?" + q(common.concat([
      ["hourly", "precipitation,snowfall,temperature_2m,wind_speed_850hPa,wind_direction_850hPa,temperature_850hPa"],
      ["models", "ncep_hrrr_conus"], ["forecast_hours", 48], ["wind_speed_unit", "ms"], ["timezone", "UTC"]]));
  }

  // ---------- point forecast ----------
  // Result: one entry per location in response order. models[id][key] is an array (nulls in gaps)
  // or null when the model does not offer that variable. Models with no data at all are left out.
  function parsePoint(text) {
    let j = parseJson(text, "point forecast");
    if (!Array.isArray(j)) j = [j];
    const baseOrder = BASE_SITES;
    return j.map((loc, idx) => {
      if (!loc || !loc.hourly || !loc.hourly.time) throw new Error("point forecast: location " + idx + " has no hourly block");
      const h = loc.hourly, times = h.time.map(utc);
      // which of our sites? match the echoed elevation, else fall back on request order
      let site = null;
      if (isNum(loc.elevation)) {
        for (const id in SITES) if (Math.abs(SITES[id].elev - loc.elevation) < 1.5) site = id;
      }
      if (!site) site = j.length === 1 ? "summit" : baseOrder[idx] || "loc" + idx;
      const S = SITES[site] || { lat: loc.latitude, lon: loc.longitude, elev: loc.elevation };
      const models = {};
      for (const m of MODELS) {
        const out = {};
        let any = false;
        for (const key in VARS) {
          const a = h[VARS[key] + "_" + m.id];
          // differenced accumulations can dip a hair below zero (seen in HRRR/GEM): clamp them
          const nonneg = key === "precip" || key === "snow" || key === "rain";
          if (a && a.some(isNum)) { out[key] = a.map(v => (isNum(v) ? (nonneg && v < 0 ? 0 : v) : null)); any = true; } else out[key] = null;
        }
        if (any) models[m.id] = out;
      }
      return { site, lat: S.lat, lon: S.lon, elev: S.elev, times, models };
    });
  }
  const W700 = Math.log(850 / 800) / Math.log(850 / 700); // weight toward 700 hPa (about 0.31)

  // wind at summit height (~800 hPa) from the 850 and 700 hPa winds, interpolated in u,v against ln(p)
  function summitWind(m, i) {
    const w8 = at(m.ws850, i), d8 = at(m.wd850, i), w7 = at(m.ws700, i), d7 = at(m.wd700, i);
    if (w8 != null && d8 != null && w7 != null && d7 != null) {
      const a = uv(w8, d8), b = uv(w7, d7);
      return fromUv(a.u * (1 - W700) + b.u * W700, a.v * (1 - W700) + b.v * W700);
    }
    if (w8 != null && d8 != null) return { ms: w8, dir: d8 };
    if (w7 != null && d7 != null) return { ms: w7, dir: d7 };
    const w10 = at(m.ws10, i), d10 = at(m.wd10, i);
    if (w10 != null && d10 != null) return { ms: w10 * 1.0, dir: d10 };
    return null;
  }

  // ---------- snow physics ----------
  function snowFrac(tC) { return tC == null ? null : clamp((2.5 - tC) / 2.0, 0, 1); }
  // Kuchera snow-to-liquid ratio from the warmest of 850/700/surface, thinned by wind packing
  function slr(t850, t700, tC, windMs) {
    const t = [t850, t700, tC].filter(isNum);
    if (!t.length) return null;
    const tk = Math.max.apply(null, t) + 273.15;
    let r = tk > 271.16 ? 12 + (271.16 - tk) : 12 + 2 * (271.16 - tk);
    r = clamp(r, 5, 25);
    return r * clamp(1 - ((windMs == null ? 10 : windMs) - 10) / 60, 0.6, 1);
  }

  // ---------- verification against observations ----------
  // obs: Core.parseCsv rows {t ms, tmpf, dir, kt}. Returns {id:{n, tBias, tMAE, wRatio, wMAE}}.
  function verify(pt, obs, opts) {
    const now = opts && opts.now != null ? opts.now : Date.now();
    const res = {};
    const times = pt.times;
    for (const id in pt.models) {
      const m = pt.models[id];
      const dT = [], ratios = [], pairs = [];
      for (const o of obs) {
        if (o.t > now) continue;
        let k = nearest(times, o.t);
        if (k < 0 || Math.abs(times[k] - o.t) > 40 * 60e3) continue;
        const t = at(m.t2m, k);
        if (o.tmpf != null && t != null) dT.push(t - U.fToC(o.tmpf));
        const sw = summitWind(m, k);
        if (o.kt != null && sw && sw.ms != null) {
          const ob = U.ktToMs(o.kt);
          pairs.push([ob, sw.ms]);
          if (sw.ms > 4) ratios.push([ob, sw.ms]); // light winds give noisy ratios
        }
      }
      // least squares through the origin: obs = ratio * model, robust to small denominators
      const ratio = ratios.length >= 3 ? clamp(ratios.reduce((a, p) => a + p[0] * p[1], 0) / ratios.reduce((a, p) => a + p[1] * p[1], 0), 0.7, 1.8) : null;
      // shrink toward the climatological summit speed-up so two quiet days can't swing a storm forecast
      const ratioS = ratio == null ? null : (ratios.length * ratio + 24 * DEFAULT_WIND_RATIO) / (ratios.length + 24);
      res[id] = {
        n: dT.length,
        tBias: dT.length ? mean(dT) : null,
        tMAE: dT.length ? mean(dT.map(Math.abs)) : null,
        wRatio: ratioS,
        wMAE: ratioS != null ? mean(pairs.map(p => Math.abs(p[0] - ratioS * p[1]))) : null,
        nWind: pairs.length,
      };
    }
    return res;
  }
  function nearest(times, t) { // binary search for the closest time
    let lo = 0, hi = times.length - 1;
    if (hi < 0) return -1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
    if (lo > 0 && Math.abs(times[lo - 1] - t) <= Math.abs(times[lo] - t)) lo--;
    return lo;
  }

  // ---------- blend ----------
  const MIN_VERIFY_N = 6;
  function tempWeights(ids, ver) {
    const raw = {};
    let have = [];
    for (const id of ids) {
      const v = ver && ver[id];
      raw[id] = v && v.n >= MIN_VERIFY_N && v.tMAE != null ? 1 / (v.tMAE + 0.5) : null;
      if (raw[id] != null) have.push(raw[id]);
    }
    const fill = have.length ? mean(have) : 1;
    let sum = 0;
    for (const id of ids) { if (raw[id] == null) raw[id] = fill; sum += raw[id]; }
    const w = {};
    for (const id of ids) w[id] = raw[id] / sum;
    return w;
  }
  const PRECIP_BOOST = { ncep_hrrr_conus: 1.5, ncep_nam_conus: 1.5, ncep_nbm_conus: 1.5, ecmwf_ifs025: 1.3 };
  const SHORT_RANGE = { ncep_hrrr_conus: 48, ncep_nam_conus: 60 }; // boost only inside this horizon (hours from now)
  const DEFAULT_WIND_RATIO = 1.3; // Mount Washington speed-up over free-air winds, used until a model is verified

  function blend(pt, ver, opts) {
    const now = opts && opts.now != null ? opts.now : Date.now();
    const ids = Object.keys(pt.models);
    const wts = tempWeights(ids, ver);
    const hours = [];
    for (let i = 0; i < pt.times.length; i++) {
      const t = pt.times[i];
      if (t < now - 3600e3) continue;
      const tT = [], wI = [], gI = [], pI = [], cI = [], mI = [], fI = [];
      const lvItems = { t850: [], t700: [], z850: [], z700: [], rh850: [], rh700: [], ws850: [], ws700: [] };
      const d850 = [], d700 = [], precipVals = [];
      const per = {};
      for (const id of ids) {
        const m = pt.models[id], w = wts[id], v = ver && ver[id];
        const verified = v && v.n >= MIN_VERIFY_N;
        const t2 = at(m.t2m, i);
        const tc = t2 == null ? null : t2 - (verified && v.tBias != null ? v.tBias : 0);
        if (tc != null) tT.push({ v: tc, w });
        const sw = summitWind(m, i);
        const ratio = v && v.wRatio != null && v.nWind >= MIN_VERIFY_N ? v.wRatio : DEFAULT_WIND_RATIO;
        const wind = sw ? sw.ms * ratio : null;
        if (sw) wI.push({ ms: wind, dir: sw.dir, w, v: wind });
        const g10 = at(m.wg10, i), s10 = at(m.ws10, i);
        if (g10 != null && s10 != null && s10 > 2) gI.push({ v: g10 / s10, w });
        const pr = at(m.precip, i);
        let pw = 0;
        if (pr != null) {
          pw = PRECIP_BOOST[id] || 1;
          if (SHORT_RANGE[id] && (t - now) / 3600e3 > SHORT_RANGE[id]) pw = 1;
          pI.push({ v: pr, w: pw });
          precipVals.push(pr);
        }
        for (const k of ["t850", "t700", "z850", "z700", "rh850", "rh700"]) { const x = at(m[k], i); if (x != null) lvItems[k].push({ v: x, w }); }
        const a8 = at(m.ws850, i), b8 = at(m.wd850, i), a7 = at(m.ws700, i), b7 = at(m.wd700, i);
        if (a8 != null) { lvItems.ws850.push({ v: a8, w }); if (b8 != null) d850.push({ ms: a8, dir: b8, w }); }
        if (a7 != null) { lvItems.ws700.push({ v: a7, w }); if (b7 != null) d700.push({ ms: a7, dir: b7, w }); }
        const cl = at(m.cloud, i); if (cl != null) cI.push({ v: cl, w });
        const ps = at(m.mslp, i); if (ps != null) mI.push({ v: ps, w });
        const fz = at(m.frz, i); if (fz != null) fI.push({ v: fz, w });
        per[id] = { precipMm: pr, snowCm: null, tC: tc, windMs: wind, _t2: tc };
      }
      if (!tT.length && !pI.length) continue;
      const tC = wmean(tT);
      const windMs = wmean(wI);
      const dir = wdir(wI);
      const gf = wmean(gI);
      const gustFactor = gf == null ? 1.25 : clamp(gf, 1.15, 1.4); // summit gusts run lower over mean than at 10 m in a valley
      const lv = {
        t850: wmean(lvItems.t850), t700: wmean(lvItems.t700), z850: wmean(lvItems.z850), z700: wmean(lvItems.z700),
        rh850: wmean(lvItems.rh850), rh700: wmean(lvItems.rh700),
        ws850: wmean(lvItems.ws850), wd850: wdir(d850), ws700: wmean(lvItems.ws700), wd700: wdir(d700),
      };
      const precipMm = wmean(pI);
      const sf = snowFrac(tC);
      const ratioS = slr(lv.t850, lv.t700, tC, windMs);
      const snowCm = precipMm != null && sf != null && ratioS != null ? precipMm * sf * ratioS / 10 : null;
      for (const id of ids) { // same method per model, with that model's own temperature and wind
        const p = per[id];
        if (p.precipMm == null) { delete p._t2; continue; }
        const m = pt.models[id];
        const tm = p.tC != null ? p.tC : tC;
        const sfm = snowFrac(tm);
        const slm = slr(at(m.t850, i) != null ? at(m.t850, i) : lv.t850, at(m.t700, i) != null ? at(m.t700, i) : lv.t700, tm, p.windMs != null ? p.windMs : windMs);
        p.snowCm = sfm != null && slm != null ? p.precipMm * sfm * slm / 10 : null;
        delete p._t2;
      }
      for (const id of ids) delete per[id]._t2;
      hours.push({
        t, tC,
        tLo: tT.length ? Math.min.apply(null, tT.map(x => x.v)) : null,
        tHi: tT.length ? Math.max.apply(null, tT.map(x => x.v)) : null,
        windMs, gustMs: windMs == null ? null : windMs * gustFactor, dir,
        precipMm, snowCm, slr: ratioS, snowFrac: sf, frzM: wmean(fI), lv,
        spreadMm: precipVals.length ? Math.max.apply(null, precipVals) - Math.min.apply(null, precipVals) : 0,
        cloud: wmean(cI), mslp: wmean(mI), nModels: tT.length, perModel: per,
      });
    }
    return { hours, weights: wts };
  }

  // ---------- ensemble ----------
  const ENS_VARS = { precipitation: "precip", snowfall: "snow", temperature_850hPa: "t850" };
  const ENS_ALIAS = { ncep_gefs025: "gfs025", ecmwf_ifs025_ensemble: "ecmwf_ifs025" };
  // Keys look like snowfall_member05_ecmwf_ifs025_ensemble; the control run has no "memberNN".
  // GEFS is answered as ncep_gefs025 (we asked for gfs025) and has no 850 hPa temperature.
  function parseEnsemble(text) {
    const j = parseJson(text, "ensemble");
    if (!j || !j.hourly || !j.hourly.time) throw new Error("ensemble: no hourly block");
    const h = j.hourly, times = h.time.map(utc), models = {};
    for (const key of Object.keys(h)) {
      if (key === "time") continue;
      const mt = key.match(/^(precipitation|snowfall|temperature_850hPa)(?:_member(\d+))?(?:_(.+))?$/);
      if (!mt || !h[key].some(isNum)) continue;
      let model = mt[3] || "ens";
      model = ENS_ALIAS[model] || model.replace(/_ensemble$/, "");
      const fld = ENS_VARS[mt[1]];
      const M = models[model] || (models[model] = { precip: [], snow: [], t850: [] });
      const mem = mt[2] == null ? 0 : +mt[2];
      M[fld][mem] = h[key].map(v => (isNum(v) ? v : null));
    }
    for (const id in models) for (const f in models[id]) models[id][f] = models[id][f].filter(Boolean); // control first, then 01..N
    return { times, models };
  }

  function quantile(sorted, p) { // linear interpolation on sorted values
    if (!sorted.length) return null;
    const x = (sorted.length - 1) * p, lo = Math.floor(x), hi = Math.ceil(x);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
  }
  function wquantile(vals, wts, p) { // weighted quantile, linear between step midpoints
    const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
    const tot = wts.reduce((s, x) => s + x, 0);
    let c = 0; const xs = [], ps = [];
    for (const i of idx) { c += wts[i]; xs.push(vals[i]); ps.push((c - wts[i] / 2) / tot); }
    if (p <= ps[0]) return xs[0];
    for (let k = 1; k < xs.length; k++) if (p <= ps[k]) return xs[k - 1] + (xs[k] - xs[k - 1]) * (p - ps[k - 1]) / (ps[k] - ps[k - 1]);
    return xs[xs.length - 1];
  }
  const ENS_THRESH = [1, 3, 6, 12, 18]; // inches

  // Snow totals (cm) per member between start and end (ms, end exclusive).
  // With member 850 hPa temperature we make snow from member precip: summit temperature ~ t850 - 3 K,
  // snow fraction and Kuchera ratio as in the blend (no wind thinning). Without it (GEFS) we scale the
  // model's own snowfall, which Open-Meteo makes as 0.7 cm per mm of precipitation, to a ratio of 12.
  function ensembleStats(ens, start, end, opts) {
    const slrFn = (opts && opts.slr) || ((t850, tC) => slr(t850, null, tC, 10));
    const out = { start, end, models: {}, pooled: null };
    const allT = [], allW = [];
    for (const id in ens.models) {
      const M = ens.models[id], totals = [];
      const nMem = Math.max(M.precip.length, M.snow.length);
      for (let k = 0; k < nMem; k++) {
        const pr = M.precip[k], sn = M.snow[k], t8 = M.t850[k];
        let tot = 0;
        for (let i = 0; i < ens.times.length; i++) {
          const t = ens.times[i];
          if (t < start || t >= end) continue;
          if (pr && t8 && isNum(pr[i]) && isNum(t8[i])) {
            const tc = t8[i] - 3;
            tot += pr[i] * snowFrac(tc) * slrFn(t8[i], tc) / 10;
          } else if (sn && isNum(sn[i])) tot += sn[i] / 0.7 * 12 / 10;
        }
        totals.push(tot);
      }
      out.models[id] = summarise(totals, totals.map(() => 1));
      for (const x of totals) { allT.push(x); allW.push(1 / totals.length); }
    }
    out.pooled = allT.length ? summarise(allT, allW) : null;
    return out;
  }
  function summarise(totals, wts) {
    const r = { n: totals.length, members: totals };
    if (!totals.length) return r;
    for (const [name, p] of [["p10", 0.1], ["p25", 0.25], ["p50", 0.5], ["p75", 0.75], ["p90", 0.9]]) r[name] = wquantile(totals, wts, p);
    const sw = wts.reduce((s, x) => s + x, 0);
    r.prob = {};
    for (const th of ENS_THRESH) {
      let a = 0;
      totals.forEach((x, i) => { if (U.cmToIn(x) > th) a += wts[i]; });
      r.prob[String(th)] = a / sw;
    }
    r.mean = totals.reduce((s, x, i) => s + x * wts[i], 0) / sw;
    return r;
  }

  // ---------- grids ----------
  // Fields are Float32Array(nt*ny*nx) indexed (ti*ny + j)*nx + i, j from the north row, NaN where missing.
  // precip is mm per step and snow is cm per step (Open-Meteo, 0.7 cm per mm; Oro/blend make better snow).
  // Region steps are 3 h (temporal_resolution=hourly_3) and appear to be 3 h sums; local steps are 1 h.
  function parseGrid(text, kind) {
    const j = parseJson(text, "grid");
    const arr = Array.isArray(j) ? j : [j];
    const spec = gridSpec(kind), nx = spec.nx, ny = spec.ny;
    if (arr.length !== nx * ny) throw new Error("grid: expected " + nx * ny + " locations for " + kind + ", got " + arr.length);
    const h0 = arr[0] && arr[0].hourly;
    if (!h0 || !h0.time) throw new Error("grid: no hourly block");
    const times = h0.time.map(utc), nt = times.length;
    const stepH = nt > 1 ? (times[1] - times[0]) / 3600e3 : 1;
    const direct = { precip: "precipitation", snow: "snowfall", t850: "temperature_850hPa", mslp: "pressure_msl", t2m: "temperature_2m", cloud: "cloud_cover" };
    const fields = {};
    const mk = () => new Float32Array(nt * ny * nx).fill(NaN);
    for (const f in direct) fields[f] = h0[direct[f]] ? mk() : null;
    const haveWind = h0.wind_speed_850hPa && h0.wind_direction_850hPa;
    fields.u850 = haveWind ? mk() : null; fields.v850 = haveWind ? mk() : null;
    arr.forEach((loc, k) => {
      const h = loc.hourly, row = Math.floor(k / nx), col = k % nx;
      for (const f in direct) {
        const a = fields[f]; if (!a) continue;
        const src = h[direct[f]];
        for (let ti = 0; ti < nt; ti++) if (isNum(src[ti])) a[(ti * ny + row) * nx + col] = src[ti];
      }
      if (haveWind) for (let ti = 0; ti < nt; ti++) {
        const s = h.wind_speed_850hPa[ti], d = h.wind_direction_850hPa[ti];
        if (isNum(s) && isNum(d)) {
          const c = uv(s, d), p = (ti * ny + row) * nx + col;
          fields.u850[p] = c.u; fields.v850[p] = c.v;
        }
      }
    });
    return { kind, times, lats: spec.lats, lons: spec.lons, nx, ny, dlat: spec.dlat, dlon: spec.dlon, stepH, nt, fields };
  }

  function hav(la1, lo1, la2, lo2) { // km
    const dl = (la2 - la1) * D2R, dn = (lo2 - lo1) * D2R;
    const a = Math.sin(dl / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin(dn / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // Low-pressure centres in one frame: strict local minima at least 0.5 hPa (mean) below the 8 neighbours,
  // refined with a parabola through each axis.
  function findLows(grid, ti) {
    const { nx, ny, lats, lons } = grid, P = grid.fields.mslp, base = ti * ny * nx, lows = [];
    const get = (j, i) => P[base + j * nx + i];
    for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const c = get(j, i);
      if (!isNum(c)) continue;
      let ok = true, sum = 0, n = 0;
      for (let dj = -1; dj <= 1 && ok; dj++) for (let di = -1; di <= 1; di++) {
        if (!dj && !di) continue;
        const v = get(j + dj, i + di);
        if (!isNum(v) || v <= c) { ok = false; break; }
        sum += v - c; n++;
      }
      if (!ok || sum / n < 0.5) continue;
      const fW = get(j, i - 1), fE = get(j, i + 1), fN = get(j - 1, i), fS = get(j + 1, i);
      const ox = clamp(0.5 * (fW - fE) / (fW - 2 * c + fE), -0.5, 0.5);
      const oy = clamp(0.5 * (fN - fS) / (fN - 2 * c + fS), -0.5, 0.5); // + = toward the south row
      const lat = lats[j] + oy * (lats[j + 1] - lats[j]);
      const lon = lons[i] + ox * (lons[i + 1] - lons[i]);
      lows.push({ lat, lon, p: c - 0.25 * ((fE - fW) * ox + (fS - fN) * oy) });
    }
    return lows;
  }
  // Link centres frame to frame (nearest within 500 km) and return the longest chain of >= 3 points,
  // preferring the deeper one on ties.
  function trackLows(grid) {
    if (!grid || !grid.fields || !grid.fields.mslp) return [];
    const chains = [];
    for (let ti = 0; ti < grid.nt; ti++) {
      const lows = findLows(grid, ti).map(l => ({ t: grid.times[ti], ti, lat: l.lat, lon: l.lon, p: l.p }));
      const taken = new Set();
      lows.sort((a, b) => a.p - b.p); // deepest first gets first pick
      for (const l of lows) {
        let best = null, bd = 500;
        for (const ch of chains) {
          const last = ch[ch.length - 1];
          if (last.ti !== ti - 1 || taken.has(ch)) continue;
          const d = hav(last.lat, last.lon, l.lat, l.lon);
          if (d <= bd) { bd = d; best = ch; }
        }
        if (best) { best.push(l); taken.add(best); } else chains.push([l]);
      }
    }
    let top = null;
    for (const ch of chains) {
      if (ch.length < 3) continue;
      const minP = Math.min.apply(null, ch.map(x => x.p));
      if (!top || ch.length > top.len || (ch.length === top.len && minP < top.minP)) top = { ch, len: ch.length, minP };
    }
    return top ? top.ch.map(x => ({ t: x.t, lat: x.lat, lon: x.lon, p: x.p })) : [];
  }

  // ---------- forecast hours -> pseudo observations for Core.analyseWeather ----------
  function toCoreObs(hours) {
    return hours.map((h, i) => {
      let wx = "";
      const rate = h.snowCm || 0;
      if (rate > 2.5) wx = "+SN"; else if (rate > 0.6) wx = "SN"; else if (rate > 0.03) wx = "-SN";
      else if (h.precipMm != null && h.precipMm > 0.03) wx = h.precipMm > 1.5 ? "RA" : "-RA";
      const kt = h.windMs == null ? null : U.msToKt(h.windMs);
      let snowed = false;
      for (let k = Math.max(0, i - 24); k <= i; k++) if ((hours[k].snowCm || 0) > 0.03) { snowed = true; break; }
      if (kt != null && kt > 25 && snowed && (h.tC == null || h.tC < 0)) wx = (wx ? wx + " " : "") + "BLSN";
      return { t: h.t, tmpf: h.tC == null ? null : U.cToF(h.tC), dir: h.dir == null ? null : Math.round(h.dir), kt: kt == null ? null : Math.round(kt * 10) / 10, wx, fc: true };
    });
  }

  const api = {
    SITES, MODELS, VARS, U, modelById, W700,
    pointUrl, ensUrl, gridUrl, gridSpec,
    parsePoint, summitWind, verify, blend, snowFrac, slr,
    parseEnsemble, ensembleStats, parseGrid, trackLows, toCoreObs,
  };
  if (typeof module !== "undefined") module.exports = api; else root.Models = api;
})(typeof window !== "undefined" ? window : globalThis);
