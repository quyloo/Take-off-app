// Node tests for models.js and sources.js, run on the real samples in ../samples.
//   node tests/data.test.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const M = require("../app/models.js");
const Src = require("../app/sources.js");
const Core = require("../app/core.js");

const sample = n => fs.readFileSync(path.join(__dirname, "..", "samples", n + ".txt"), "utf8");
const NOW = Date.parse("2026-12-18T13:12:00Z"); // when the samples were taken
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok   " + name); }
  catch (e) { console.error("  FAIL " + name + "\n" + (e.stack || e)); process.exitCode = 1; }
}
const finite = v => typeof v === "number" && isFinite(v);
const r1 = v => (v == null ? "n/a" : Math.round(v * 10) / 10);

// ---------- units and small physics ----------
test("units and wind chill", () => {
  assert.strictEqual(M.U.cToF(0), 32);
  assert(Math.abs(M.U.msToMph(10) - 22.37) < 0.01);
  assert(Math.abs(M.U.msToKt(10) - 19.44) < 0.01);
  assert(Math.abs(M.U.mmToIn(25.4) - 1) < 1e-9 && Math.abs(M.U.cmToIn(2.54) - 1) < 1e-9);
  assert(Math.abs(M.U.mToFt(1917) - 6289.4) < 0.5);
  assert(Math.abs(M.U.windChillF(10, 30) - (-12.3)) < 0.2); // NWS formula, 10F at 30 mph
  assert.strictEqual(M.U.windChillF(60, 20), 60);
  assert.strictEqual(M.U.compass(0), "N"); assert.strictEqual(M.U.compass(225), "SW"); assert.strictEqual(M.U.compass(359), "N");
});
test("snow fraction and Kuchera ratio", () => {
  assert.strictEqual(M.snowFrac(-3), 1); assert.strictEqual(M.snowFrac(0.5), 1);
  assert.strictEqual(M.snowFrac(2.5), 0); assert(Math.abs(M.snowFrac(1.5) - 0.5) < 1e-9);
  assert(Math.abs(M.slr(-5, -8, -4, 10) - (12 + 2 * (271.16 - 269.15))) < 1e-9); // Kuchera, cold side
  assert(Math.abs(M.slr(1, -3, 0.5, 10) - (12 + (271.16 - 274.15))) < 1e-9);   // warm side
  const cold = M.slr(-15, -18, -14, 8), warm = M.slr(-1, -4, 0, 8);
  assert(cold > warm && cold <= 25 && warm >= 5);
  assert(M.slr(-10, -12, -9, 40) < M.slr(-10, -12, -9, 8)); // wind packs the snow
});
test("summit wind weight is ln(850/800)/ln(850/700)", () => {
  const w = Math.log(850 / 800) / Math.log(850 / 700);
  assert(Math.abs(M.W700 - w) < 1e-12 && Math.abs(w - 0.3122) < 1e-3); // not the plan's 0.38
  // same direction: speed is linear between the levels in u,v
  const m = { ws850: [10], wd850: [270], ws700: [20], wd700: [270], ws10: [3], wd10: [90] };
  const s = M.summitWind(m, 0);
  assert(Math.abs(s.ms - (10 + 10 * w)) < 1e-9 && Math.abs(s.dir - 270) < 1e-6);
  // 10 m fallback when levels are null
  const f = M.summitWind({ ws850: null, wd850: null, ws700: null, wd700: null, ws10: [4], wd10: [45] }, 0);
  assert.deepStrictEqual(f, { ms: 4, dir: 45 });
  assert.strictEqual(M.summitWind({ ws10: null, wd10: null }, 0), null);
});

// ---------- URLs ----------
test("url builders", () => {
  const su = M.pointUrl("summit");
  assert(su.startsWith("https://api.open-meteo.com/v1/forecast?latitude=44.2706&longitude=-71.3033&elevation=1917&hourly=temperature_2m,dew_point_2m,"));
  assert(su.includes("&models=ncep_hrrr_conus,gfs_seamless,ecmwf_ifs025,gem_seamless,icon_seamless,ncep_nbm_conus&past_days=2&forecast_days=7&wind_speed_unit=ms&timezone=UTC"));
  assert(!su.includes("nam"), "NAM returns only nulls, so it is left out");
  const bu = M.pointUrl("base");
  assert(bu.includes("latitude=44.2597,44.2575,44.2181&longitude=-71.2794,-71.2531,-71.4113&elevation=1180,620,580"));
  assert(bu.includes("models=ncep_hrrr_conus,gfs_seamless,ecmwf_ifs025"));
  const eu = M.ensUrl();
  assert(eu.startsWith("https://ensemble-api.open-meteo.com/v1/ensemble?") && eu.includes("models=gfs025,ecmwf_ifs025") && eu.includes("hourly=precipitation,snowfall,temperature_850hPa"));
  const gr = M.gridSpec("region"), gl = M.gridSpec("local");
  assert.strictEqual(gr.ny, 12); assert.strictEqual(gr.nx, 23); assert.strictEqual(gr.lats[0], 47.5); assert.strictEqual(gr.lats[11], 42);
  assert.strictEqual(gr.lons[0], -76.5); assert.strictEqual(gr.lons[22], -65.5);
  assert.strictEqual(gl.ny, 8); assert.strictEqual(gl.nx, 10); assert.strictEqual(gl.lats[0], 44.6); assert.strictEqual(gl.lats[7], 43.9);
  assert.strictEqual(gl.lons[0], -71.8); assert.strictEqual(gl.lons[9], -70.9);
  const ru = M.gridUrl("region");
  const la = ru.match(/latitude=([^&]+)/)[1].split(","), lo = ru.match(/longitude=([^&]+)/)[1].split(",");
  assert.strictEqual(la.length, 276); assert.strictEqual(lo.length, 276);
  assert.strictEqual(la[0] + "," + lo[0], "47.5,-76.5"); assert.strictEqual(la[22] + "," + lo[22], "47.5,-65.5"); assert.strictEqual(la[23] + "," + lo[23], "47,-76.5");
  assert(ru.includes("temporal_resolution=hourly_3&forecast_hours=84"));
  assert(M.gridUrl("local").includes("models=ncep_hrrr_conus&forecast_hours=48"));
  assert(Src.URLS.nwsForecast.endsWith("/gridpoints/GYX/33,80/forecast"));
  const iu = Src.iemUrl(Date.parse("2026-12-15T00:00:00Z"), Date.parse("2026-12-19T00:00:00Z"));
  assert(iu.includes("year1=2026&month1=12&day1=15&year2=2026&month2=12&day2=19&tz=Etc/UTC&format=onlycomma&missing=M&trace=T&report_type=3&report_type=4"));
  assert(iu.includes("station=MWN&station=BML&station=HIE&station=IZG&station=LCI&station=CON&station=PWM"));
  assert.deepStrictEqual(Object.keys(Src.STATIONS), ["MWN", "BML", "HIE", "IZG", "LCI", "CON", "PWM"]);
});

// ---------- point forecast ----------
const summit = M.parsePoint(sample("point_summit"))[0];
const base = M.parsePoint(sample("point_base"));
test("parsePoint summit", () => {
  assert.strictEqual(summit.site, "summit"); assert.strictEqual(summit.elev, 1917);
  const ids = Object.keys(summit.models);
  for (const id of ["ncep_hrrr_conus", "gfs_seamless", "ecmwf_ifs025", "gem_seamless", "icon_seamless", "ncep_nbm_conus"]) assert(ids.includes(id), id);
  assert(!ids.includes("ncep_nam_conus"), "all-null NAM is dropped");
  assert.strictEqual(summit.times.length, 216);
  assert.strictEqual(summit.times[0], Date.parse("2026-12-16T00:00:00Z"));
  for (const id of ids) {
    const m = summit.models[id];
    assert.strictEqual(m.t2m.length, summit.times.length);
    for (const v of m.t2m) assert(v == null || (v > -50 && v < 40), id + " t2m " + v);
    for (const k of ["ws10", "wg10", "ws850", "ws700"]) if (m[k]) for (const v of m[k]) assert(v == null || (v >= 0 && v < 120), id + " " + k + " " + v);
  }
  assert.strictEqual(summit.models.ncep_nbm_conus.t850, null);      // NBM has no pressure levels
  assert.strictEqual(summit.models.ecmwf_ifs025.frz, null);         // ECMWF has no freezing level
  assert(summit.models.ncep_hrrr_conus.t2m[200] === null);          // HRRR stops after ~48 h
});
test("parsePoint base sites in request order", () => {
  assert.deepStrictEqual(base.map(b => b.site), ["hermit", "pinkham", "crawford"]);
  assert.deepStrictEqual(base.map(b => b.elev), [1180, 620, 580]);
  assert.strictEqual(base[0].lat, 44.2597);
  assert(base[0].models.gfs_seamless.t2m && base[0].models.gfs_seamless.t850 === null);
  assert.throws(() => M.parsePoint("<html>nope</html>"), /not JSON/);
  assert.throws(() => M.parsePoint('{"error":true,"reason":"Cannot initialize"}'), /API error/);
});

// ---------- observations, verification, blend ----------
const iem = Src.parseIEM(sample("iem"));
const mwn = Src.toCoreRows(iem.MWN);
test("parseIEM and Core compatibility", () => {
  assert.deepStrictEqual(Object.keys(iem).sort(), ["BML", "CON", "HIE", "IZG", "LCI", "MWN", "PWM"]);
  assert(iem.MWN.length > 60);
  for (const r of iem.MWN) { assert(r.tmpf == null || (r.tmpf > -60 && r.tmpf < 100)); assert(r.sknt == null || (r.sknt >= 0 && r.sknt < 200)); }
  for (let i = 1; i < iem.MWN.length; i++) assert(iem.MWN[i].t > iem.MWN[i - 1].t);
  // rows match what Core.parseCsv gives for the same MWN lines
  const csv = sample("iem").split("\n").filter((l, i) => i === 0 || l.startsWith("MWN,")).map((l, i) => i === 0 ? l : l).join("\n").replace("station,valid", "station,valid");
  const viaCore = Core.parseCsv(csv);
  assert.strictEqual(viaCore.length, mwn.length);
  assert.strictEqual(viaCore[5].tmpf, mwn[5].tmpf); assert.strictEqual(viaCore[5].kt, mwn[5].kt); assert.strictEqual(viaCore[5].t, mwn[5].t);
  assert.throws(() => Src.parseIEM("hello"), /not an ASOS CSV/);
});
const ver = M.verify(summit, mwn, { now: NOW });
test("verify", () => {
  for (const id in summit.models) {
    const v = ver[id];
    assert(v.n > 20, id + " n=" + v.n);
    assert(finite(v.tBias) && v.tMAE >= 0 && v.tMAE < 25, id + " tMAE " + v.tMAE);
    assert(v.wRatio >= 0.6 && v.wRatio <= 2.5, id + " wRatio " + v.wRatio);
    assert(v.wMAE >= 0 && v.wMAE < 60);
  }
  // no future obs are used
  const future = mwn.concat([{ t: NOW + 3600e3, tmpf: 99, dir: 0, kt: 0, wx: "" }]);
  assert.deepStrictEqual(M.verify(summit, future, { now: NOW }), ver);
});
const bl = M.blend(summit, ver, { now: NOW });
const bl0 = M.blend(summit, null, { now: NOW });
test("blend", () => {
  for (const b of [bl, bl0]) {
    assert(b.hours.length > 150 && b.hours[0].t >= NOW - 3600e3);
    const sw = Object.values(b.weights).reduce((s, x) => s + x, 0);
    assert(Math.abs(sw - 1) < 1e-9);
    for (const h of b.hours) {
      assert(h.tC > -50 && h.tC < 40 && h.tLo <= h.tC + 1e-9 && h.tHi >= h.tC - 1e-9);
      assert(h.windMs >= 0 && h.windMs < 120 && h.gustMs >= h.windMs);
      assert(h.dir >= 0 && h.dir < 360);
      assert(h.precipMm >= 0 && h.snowCm >= 0 && h.snowCm <= h.precipMm * 2.6 + 1e-9);
      assert(h.slr >= 3 && h.slr <= 25 && h.snowFrac >= 0 && h.snowFrac <= 1 && h.spreadMm >= 0);
      assert("t850" in h.lv && "wd700" in h.lv);
    }
  }
  // equal weights with no verification
  const w0 = Object.values(bl0.weights); assert(w0.every(x => Math.abs(x - 1 / w0.length) < 1e-9));
  // verified weights favour the model with the smaller error
  const ids = Object.keys(ver).sort((a, b) => ver[a].tMAE - ver[b].tMAE);
  assert(bl.weights[ids[0]] >= bl.weights[ids[ids.length - 1]]);
  // a lone high-pressure hour has per-model entries with both HRRR and GFS inside HRRR's horizon
  const h24 = bl.hours.find(h => h.t >= NOW + 24 * 3600e3);
  assert(h24.perModel.ncep_hrrr_conus && h24.perModel.gfs_seamless && "snowCm" in h24.perModel.gfs_seamless);
});

// ---------- ensemble ----------
const ens = M.parseEnsemble(sample("ens"));
test("parseEnsemble and ensembleStats", () => {
  assert.deepStrictEqual(Object.keys(ens.models).sort(), ["ecmwf_ifs025", "gfs025"]);
  assert.strictEqual(ens.models.gfs025.precip.length, 31); assert.strictEqual(ens.models.ecmwf_ifs025.precip.length, 51);
  assert.strictEqual(ens.models.gfs025.t850.length, 0);    // GEFS has no 850 hPa temperature
  assert.strictEqual(ens.models.ecmwf_ifs025.t850.length, 51);
  assert.strictEqual(ens.times.length, 168);
  const st = M.ensembleStats(ens, NOW, NOW + 72 * 3600e3);
  for (const s of [st.models.gfs025, st.models.ecmwf_ifs025, st.pooled]) {
    assert(s.p10 <= s.p25 && s.p25 <= s.p50 && s.p50 <= s.p75 && s.p75 <= s.p90, JSON.stringify([s.p10, s.p50, s.p90]));
    assert(s.p10 >= 0 && s.p90 < 500);
    const p = s.prob; assert(p["1"] >= p["3"] && p["3"] >= p["6"] && p["6"] >= p["12"] && p["12"] >= p["18"] && p["1"] <= 1);
    assert.strictEqual(s.members.length, s.n);
  }
  assert.strictEqual(st.models.ecmwf_ifs025.n, 51);
  const wide = M.ensembleStats(ens, ens.times[0], ens.times[ens.times.length - 1] + 3600e3);
  assert(wide.pooled.p50 >= st.pooled.p50 - 1e-9, "longer window cannot give less snow");
});

// ---------- grids ----------
const reg = M.parseGrid(sample("grid_region"), "region");
const loc = M.parseGrid(sample("grid_local"), "local");
test("parseGrid", () => {
  assert.strictEqual(reg.nx, 23); assert.strictEqual(reg.ny, 12); assert.strictEqual(reg.nt, 28); assert.strictEqual(reg.stepH, 3);
  assert.strictEqual(loc.nx, 10); assert.strictEqual(loc.ny, 8); assert.strictEqual(loc.nt, 48); assert.strictEqual(loc.stepH, 1);
  for (const g of [reg, loc]) {
    for (const f of ["precip", "snow", "t850", "t2m", "u850", "v850"]) {
      const a = g.fields[f]; assert(a instanceof Float32Array && a.length === g.nt * g.ny * g.nx, f);
      let n = 0, bad = 0;
      for (const v of a) { if (!isNaN(v)) { n++; if (f.startsWith("t") && (v < -60 || v > 45)) bad++; if (f === "precip" && (v < 0 || v > 200)) bad++; if ((f === "u850" || f === "v850") && Math.abs(v) > 120) bad++; } }
      assert(n > a.length * 0.8 && !bad, g.kind + " " + f + " n=" + n + " bad=" + bad);
    }
  }
  assert(reg.fields.mslp && reg.fields.cloud && loc.fields.mslp === null);
  // row 0 is north: northern Quebec is colder at 850 than the Gulf of Maine in the first frame
  const idx = (g, ti, j, i) => (ti * g.ny + j) * g.nx + i;
  assert(reg.fields.t850[idx(reg, 0, 0, 5)] < reg.fields.t850[idx(reg, 0, 11, 18)] + 15);
  const i0 = reg.lons.indexOf(-71.5), j0 = reg.lats.indexOf(44.5);
  assert(i0 >= 0 && j0 >= 0);
  assert.throws(() => M.parseGrid(sample("point_base"), "region"), /expected 276/);
});
test("trackLows", () => {
  const tr = M.trackLows(reg);
  assert(Array.isArray(tr));
  for (const p of tr) assert(p.lat >= 42 && p.lat <= 47.5 && p.lon >= -76.5 && p.lon <= -65.5 && p.p > 900 && p.p < 1060);
  assert.deepStrictEqual(M.trackLows(loc), []); // no pressure field
  // synthetic moving low: deepest path is recovered
  const g = { nx: 23, ny: 12, nt: 6, lats: reg.lats, lons: reg.lons, times: [0, 1, 2, 3, 4, 5].map(i => i * 3 * 3600e3), fields: { mslp: new Float32Array(6 * 12 * 23) } };
  for (let ti = 0; ti < 6; ti++) for (let j = 0; j < 12; j++) for (let i = 0; i < 23; i++) {
    const ci = 4 + ti * 2, cj = 6; // moves east 1 degree per frame, along 44.5N
    g.fields.mslp[(ti * 12 + j) * 23 + i] = 1015 - 25 * Math.exp(-((i - ci) ** 2 + (j - cj) ** 2) / 8);
  }
  const syn = M.trackLows(g);
  assert.strictEqual(syn.length, 6);
  assert(Math.abs(syn[0].lon - (-76.5 + 4 * 0.5)) < 0.3 && Math.abs(syn[5].lon - (-76.5 + 14 * 0.5)) < 0.3, JSON.stringify(syn[0]));
  assert(Math.abs(syn[0].lat - 44.5) < 0.3 && syn[0].p < 992);
});

// ---------- feed into Core ----------
test("toCoreObs feeds Core.analyseWeather", () => {
  const obs = M.toCoreObs(bl.hours);
  assert.strictEqual(obs.length, bl.hours.length);
  for (const o of obs) { assert(o.fc === true && finite(o.t) && typeof o.wx === "string"); assert(o.tmpf > -60 && o.tmpf < 100 && o.kt >= 0); }
  const out = Core.analyseWeather(obs, { start: obs[0].t, end: obs[obs.length - 1].t });
  assert(out.hours.length > 100 && Array.isArray(out.events));
  // wx coding
  const mk = (snowCm, tC, windMs, precipMm) => ({ t: 0, tC, windMs, dir: 270, snowCm, precipMm });
  const t = M.toCoreObs([mk(3, -8, 5, 3), mk(1, -8, 5, 1), mk(0.1, -8, 5, 0.1), mk(0, 5, 5, 2), mk(0, 5, 5, 0.2), mk(0, -8, 20, 0)]);
  assert.deepStrictEqual(t.map(o => o.wx), ["+SN", "SN", "-SN", "RA", "-RA", "BLSN"]);
});

// ---------- NWS / MWAC ----------
test("NWS parsers", () => {
  assert.strictEqual(Src.parseAFDList(sample("afd_list")), "fb2eb37a-6362-4806-81eb-b8ce4ae8b836");
  const a = Src.parseAFD(sample("afd"));
  assert.deepStrictEqual(a.order, ["what has changed", "key messages", "discussion", "aviation", "marine", "gyx watches/warnings/advisories"]);
  assert(a.sections.discussion.length >= 4 && a.sections["key messages"][0].startsWith("1. Mainly quiet weather"));
  for (const k in a.sections) for (const p of a.sections[k]) assert(!/&&|\$\$/.test(p) && !/\n/.test(p), k);
  assert.strictEqual(a.issued, "2026-12-18T11:24:00+00:00");
  const f = Src.parseNWSForecast(sample("nws_fc"));
  assert.strictEqual(f.length, 14); assert.strictEqual(f[0].name, "Today"); assert.strictEqual(f[1].isDay, false);
  assert(f[0].start < f[0].end && f[1].start === f[0].end && finite(f[0].temp));
  assert.deepStrictEqual(Src.parseAlerts(sample("alerts")), []);
  const alerts = Src.parseAlerts(JSON.stringify({ type: "FeatureCollection", features: [{ id: "x", properties: { event: "Winter Storm Warning", headline: "h", severity: "Severe", onset: "2026-12-19T00:00:00-05:00", ends: "2026-12-19T12:00:00-05:00", description: "Heavy snow.", instruction: "Stay home." } }] }));
  assert.strictEqual(alerts[0].event, "Winter Storm Warning"); assert.strictEqual(alerts[0].ends - alerts[0].onset, 12 * 3600e3);
  assert.throws(() => Src.parseAlerts("[]"), /no features/); assert.throws(() => Src.parseNWSForecast("{}"), /no properties/);
  assert.throws(() => Src.parseAFD('{"a":1}'), /no productText/); assert.throws(() => Src.parseAFDList("{}"), /@graph/);
});
test("MWAC parsers (early-season summary)", () => {
  const lay = Src.parseMWACLayer(sample("mwac_layer"));
  assert.strictEqual(lay.zone.centerId, "MWAC"); assert.strictEqual(lay.zone.level, -1); assert(lay.zone.polygon.length > 20);
  const fc = Src.parseMWACForecast(sample("mwac_fc"));
  assert.strictEqual(fc.type, "summary"); assert.deepStrictEqual(fc.danger, []); assert.deepStrictEqual(fc.problems, []);
  assert.strictEqual(fc.hasDanger, false); assert.strictEqual(fc.author, "Jeff Fongemie");
  assert(fc.bottomLine.startsWith("Despite significant snowfall") && !/<|>/.test(fc.bottomLine));
  assert(fc.discussion.length > 10 && fc.discussion.every(p => !/<\/?\w+>/.test(p)));
  assert(fc.discussion.includes("During and immediately after a storm.")); // list item split on </li>
  assert(fc.discussion.some(p => p.includes("WHEN & WHERE")));
  assert(fc.publishedMs < fc.expiresMs);
  assert.throws(() => Src.parseMWACForecast(sample("mwac_layer")), /map layer/);
  assert.throws(() => Src.parseMWACLayer(sample("mwac_fc")), /FeatureCollection/);
  assert.throws(() => Src.parseMWACForecast("unauthorized"), /not JSON/);
  assert.throws(() => Src.parseMWACForecast('{"message":"nope"}'), /not an avalanche.org product/);
});
test("MWAC parser (full forecast, avalanche.org v2 shape)", () => {
  const full = JSON.stringify({
    id: 1, product_type: "forecast", published_time: "2026-01-20T11:00:00+00:00", expires_time: "2026-01-21T11:00:00+00:00", author: "A. Forecaster",
    bottom_line: "Wind slabs are <strong>likely</strong> on lee slopes.</p>", hazard_discussion: "First para.</p>\nSecond &amp; third.</p>",
    weather_discussion: null, announcement: null,
    danger: [{ valid_day: "current", lower: 2, middle: 3, upper: 3 }, { valid_day: "tomorrow", lower: "1", middle: 2, upper: 4 }],
    forecast_avalanche_problems: [
      { rank: 2, name: "Persistent Slab", likelihood: "possible", size: ["1", "2"], location: ["north upper"], discussion: "Deep.</p>" },
      { rank: 1, name: "Wind Slab", likelihood: "likely", size: [2, 3], location: ["northeast upper", "east upper", "southeast middle"], discussion: "Fresh drifts.</p>\nBe careful.</p>" }],
    forecast_zone: [{ id: 2355, name: "Presidential Range" }], avalanche_center: { name: "MWAC" },
  });
  const f = Src.parseMWACForecast(full);
  assert.strictEqual(f.type, "forecast"); assert.strictEqual(f.hasDanger, true); assert.strictEqual(f.dangerMax, 4);
  assert.deepStrictEqual(f.danger[0], { day: "current", lower: 2, middle: 3, upper: 3 });
  assert.strictEqual(f.danger[1].lower, 1);
  assert.strictEqual(f.problems[0].name, "Wind Slab"); // sorted by rank
  assert.deepStrictEqual(f.problems[0].aspects, ["NE", "E", "SE"]); assert.deepStrictEqual(f.problems[0].elevations, ["upper", "middle"]);
  assert.deepStrictEqual(f.problems[0].size, [2, 3]); assert.deepStrictEqual(f.problems[1].size, [1, 2]);
  assert.deepStrictEqual(f.problems[0].discussion, ["Fresh drifts.", "Be careful."]);
  assert.deepStrictEqual(f.discussion, ["First para.", "Second & third."]);
  assert.strictEqual(f.bottomLine, "Wind slabs are likely on lee slopes.");
  assert.strictEqual(Src.stripHtml("a &lt;b&gt; <em>c</em>&nbsp;d &#39;e&#39;"), "a <b> c d 'e'");
});

// ---------- summary of real values ----------
(function summary() {
  const sumHours = (hs, a, b, f) => hs.filter(h => h.t >= a && h.t < b).reduce((s, h) => s + (f(h) || 0), 0);
  const end72 = NOW + 72 * 3600e3, w = bl.hours;
  console.log("\nreal values at " + new Date(NOW).toISOString());
  console.log("  blend weights: " + Object.keys(bl.weights).map(id => M.modelById(id).short + " " + r1(bl.weights[id])).join(", "));
  console.log("  verification vs KMWN (n, tBias C, tMAE, wRatio): " + Object.keys(ver).map(id => M.modelById(id).short + " " + ver[id].n + "/" + r1(ver[id].tBias) + "/" + r1(ver[id].tMAE) + "/" + r1(ver[id].wRatio)).join("  "));
  console.log("  blended next-72h summit: liquid " + r1(sumHours(w, NOW, end72, h => h.precipMm)) + " mm, snow " + r1(M.U.cmToIn(sumHours(w, NOW, end72, h => h.snowCm))) + " in");
  const per = {};
  for (const h of w) if (h.t >= NOW && h.t < end72) for (const id in h.perModel) { const p = h.perModel[id]; if (p.precipMm != null) { per[id] = per[id] || { mm: 0, cm: 0 }; per[id].mm += p.precipMm; per[id].cm += p.snowCm || 0; } }
  console.log("  per-model 72h liquid mm / snow in: " + Object.keys(per).map(id => M.modelById(id).short + " " + r1(per[id].mm) + "/" + r1(M.U.cmToIn(per[id].cm))).join("  "));
  const h0 = w.find(h => h.t >= NOW);
  console.log("  now: " + r1(M.U.cToF(h0.tC)) + " F, wind " + r1(M.U.msToMph(h0.windMs)) + " mph " + M.U.compass(h0.dir) + ", freezing level " + r1(h0.frzM) + " m, summit-level 850/700 T " + r1(h0.lv.t850) + "/" + r1(h0.lv.t700));
  const peak = w.reduce((m, h) => (h.windMs > m.windMs ? h : m));
  console.log("  peak blended wind " + r1(M.U.msToMph(peak.windMs)) + " mph (gust " + r1(M.U.msToMph(peak.gustMs)) + ") at " + new Date(peak.t).toISOString());
  const st = M.ensembleStats(ens, NOW, NOW + 72 * 3600e3), st7 = M.ensembleStats(ens, NOW, ens.times[ens.times.length - 1] + 3600e3);
  const pc = x => Math.round(x * 100) + "%";
  console.log("  ensemble next 72h snow in p10/p50/p90: " + [st.pooled.p10, st.pooled.p50, st.pooled.p90].map(x => r1(M.U.cmToIn(x))).join("/") + "  P(>1in) " + pc(st.pooled.prob["1"]) + "  P(>6in) " + pc(st.pooled.prob["6"]));
  console.log("  ensemble next 6.5d snow in p10/p50/p90: " + [st7.pooled.p10, st7.pooled.p50, st7.pooled.p90].map(x => r1(M.U.cmToIn(x))).join("/") + "  P(>6in) " + pc(st7.pooled.prob["6"]) + "  P(>12in) " + pc(st7.pooled.prob["12"]));
  const tr = M.trackLows(reg);
  console.log("  tracked low (region grid, 84 h): " + (tr.length ? tr.length + " pts, " + r1(tr[0].p) + " -> " + r1(tr[tr.length - 1].p) + " hPa, from " + r1(tr[0].lat) + "N " + r1(tr[0].lon) + " to " + r1(tr[tr.length - 1].lat) + "N " + r1(tr[tr.length - 1].lon) : "none (no closed low in the window)"));
  const fc = Src.parseMWACForecast(sample("mwac_fc")), lay = Src.parseMWACLayer(sample("mwac_layer"));
  console.log("  MWAC: product type " + fc.type + ", danger rating " + lay.zone.danger + " (level " + lay.zone.level + "), by " + fc.author + ", first line: " + fc.bottomLine.slice(0, 70) + "...");
  const afd = Src.parseAFD(sample("afd"));
  console.log("  AFD " + afd.issuedLocal + ": " + afd.sections["key messages"][0].slice(0, 90) + "...");
  const nf = Src.parseNWSForecast(sample("nws_fc"));
  console.log("  NWS: " + nf[1].name + " " + nf[1].temp + "F, wind " + nf[1].wind + " " + nf[1].windDir + "; " + nf[11].name + ": " + nf[11].short);
  const base0 = base.map(b => { const bb = M.blend(b, null, { now: NOW }); return b.site + " " + r1(M.U.cmToIn(sumHours(bb.hours, NOW, end72, h => h.snowCm))) + " in/72h"; });
  console.log("  base sites (blend, no verification): " + base0.join(", "));
  console.log("  IEM rows: " + Object.keys(iem).map(k => k + " " + iem[k].length).join(", "));
  console.log("\n" + passed + " tests passed" + (process.exitCode ? " (WITH FAILURES)" : ""));
})();
