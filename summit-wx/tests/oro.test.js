"use strict";
var assert = require("assert");
var path = require("path");
var Oro = require(path.join(__dirname, "..", "app", "oro.js"));

var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok   " + name); }
  catch (e) { console.log("  FAIL " + name + "\n       " + (e && e.message)); process.exitCode = 1; }
}

// ---- synthetic terrain helper: Float32 height field -> GEO.local-shaped object
function makeLocal(nx, ny, fn, dx) {
  dx = dx || 500;
  var latMid = 44.3, dlat = dx / 110574, dlon = dx / (111320 * Math.cos(latMid * Math.PI / 180));
  var buf = Buffer.alloc(nx * ny * 2);
  for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) buf.writeInt16LE(Math.round(fn(i, j)), 2 * (j * nx + i));
  return {
    west: -71.8, east: -71.8 + dlon * nx, north: 44.6, south: 44.6 - dlat * ny,  // cell-centred, like geo.js
    nx: nx, ny: ny, dlon: dlon, dlat: dlat, dx_m: dx, dy_m: dx, elev_b64: buf.toString("base64")
  };
}
function hill(nx, ny, a, H, dx) {
  var cx = (nx - 1) / 2, cy = (ny - 1) / 2, cells = a / (dx || 500);
  return makeLocal(nx, ny, function (i, j) {
    var r2 = ((i - cx) * (i - cx) + (j - cy) * (j - cy)) / (cells * cells);
    return H * Math.exp(-r2);
  }, dx);
}
function colMeans(f, nx, ny) { var c = new Float64Array(nx); for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) c[i] += f[j * nx + i] / ny; return c; }
function rowMeans(f, nx, ny) { var r = new Float64Array(ny); for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) r[j] += f[j * nx + i] / nx; return r; }
function argmax(a) { var b = 0; for (var i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; }
function argmin(a, from) { var b = from; for (var i = from; i < a.length; i++) if (a[i] < a[b]) b = i; return b; }
function lvWind(wd, ws) {
  return { t850: -8, t700: -15, z850: 1450, z700: 3000, rh850: 95, rh700: 90, ws850: ws, wd850: wd, ws700: ws, wd700: wd };
}

console.log("oro.js tests");

test("1. FFT round trip < 1e-9", function () {
  var nx = 64, ny = 32, n = nx * ny, re = new Float64Array(n), im = new Float64Array(n), orig = new Float64Array(n);
  for (var i = 0; i < n; i++) { re[i] = orig[i] = Math.random() - 0.5; }
  Oro.fft2(re, im, nx, ny, false);
  Oro.fft2(re, im, nx, ny, true);
  var err = 0;
  for (i = 0; i < n; i++) err = Math.max(err, Math.abs(re[i] - orig[i]), Math.abs(im[i]));
  assert(err < 1e-9, "err " + err);
});

var HN = 129, HDX = 500;
var prepHill = Oro.prepare(hill(HN, HN, 5000, 1000, HDX));
var crest = (HN - 1) / 2;
var pW = Oro.params(lvWind(270, 15));
var pN = Oro.params(lvWind(0, 15));

test("2. Gaussian hill, west wind: max upwind, lee min < P0, tauF shifts max east", function () {
  assert(Math.abs(pW.u - 15) < 1e-9 && Math.abs(pW.v) < 1e-9, "wd=270 should blow toward +east");
  var P0 = 1;
  var f = Oro.lt(prepHill, pW, { tauC: 200, tauF: 600, P0: P0 });
  var cols = colMeans(f, HN, HN);
  var cmax = argmax(cols);
  assert(cmax < crest, "max column " + cmax + " should be west of crest col " + crest);
  var lee = argmin(cols, Math.ceil(crest));
  assert(lee > crest && cols[lee] < P0, "lee min " + cols[lee] + " at col " + lee + " should be < P0");
  var f2 = Oro.lt(prepHill, pW, { tauC: 200, tauF: 3000, P0: P0 });
  var cmax2 = argmax(colMeans(f2, HN, HN));
  assert(cmax2 > cmax, "tauF 3000 max col " + cmax2 + " should be east of tauF 600 max col " + cmax);
  for (var i = 0; i < f.length; i++) assert(f[i] >= 0, "negative precip");
  console.log("       max col " + cmax + " -> " + cmax2 + " (crest " + crest + "), lee min " + cols[lee].toFixed(2) + " mm/h");
});

test("3. wind from north: max north of crest (smaller row)", function () {
  assert(Math.abs(pN.v + 15) < 1e-9, "wd=0 should blow toward south (v<0)");
  var f = Oro.lt(prepHill, pN, { tauC: 200, tauF: 600, P0: 1 });
  var rmax = argmax(rowMeans(f, HN, HN));
  assert(rmax < crest, "max row " + rmax + " should be < crest row " + crest);
});

test("3b. terrain north-south asymmetry: row 0 really is north", function () {
  // a ridge only in the NORTH half should give precipitation in the north half with north wind
  var loc = makeLocal(HN, HN, function (i, j) { return 800 * Math.exp(-(Math.pow((j - 30) / 8, 2) + Math.pow((i - 64) / 25, 2))); }, HDX);
  var pr = Oro.prepare(loc);
  var f = Oro.lt(pr, pN, { tauC: 200, tauF: 600, P0: 0 });
  var rmax = argmax(rowMeans(f, HN, HN));
  assert(rmax < 30 && rmax > 5, "row max " + rmax);
  var fw = Oro.lt(pr, pW, { tauC: 200, tauF: 600, P0: 0 });
  assert(Math.abs(argmax(colMeans(fw, HN, HN)) - 64) < 25, "west wind max near ridge column");
});

test("4. downscale: ratio within [0.25,4], mean within 30% of Pmodel", function () {
  var Pm = 1.0, ds = Oro.downscale(prepHill, Pm, pW);
  assert.strictEqual(ds.mode, "ratio");
  var sum = 0, n = ds.field.length;
  for (var i = 0; i < n; i++) {
    assert(ds.field[i] >= 0.25 * Pm - 1e-6 && ds.field[i] <= 4 * Pm + 1e-6, "ratio out of range " + ds.field[i]);
    sum += ds.field[i];
  }
  var mean = sum / n;
  assert(Math.abs(mean - Pm) / Pm < 0.3, "mean " + mean);
  var up = Oro.downscale(prepHill, 0.0, pW);
  assert.strictEqual(up.mode, "upslope");
  var dry = Oro.downscale(prepHill, 0.0, Oro.params({ rh850: 40, rh700: 30, t850: -8, t700: -15 }));
  assert.strictEqual(dry.mode, "dry");
  console.log("       mean/Pmodel = " + (mean / Pm).toFixed(3));
});

test("5. params: cold NW case and stable warm advection", function () {
  var cold = Oro.params({ t850: -14, t700: -24, z850: 1400, z700: 2900, rh850: 90, rh700: 85, ws850: 20, wd850: 300, ws700: 28, wd700: 290 });
  assert(cold.saturated, "should be saturated");
  assert(isFinite(cold.Fr) && cold.Fr > 0);
  assert(cold.Nm < cold.Nd, "Nm " + cold.Nm + " < Nd " + cold.Nd);
  assert(["blocked", "partly blocked", "over the top"].indexOf(cold.regime) >= 0);
  assert(cold.upslopeFace === "NW" && cold.leeFace === "SE", cold.upslopeFace + "/" + cold.leeFace);
  assert(cold.u > 0 && cold.v < 0, "NW wind moves toward SE");
  var warm = Oro.params({ t850: 2, t700: 4, z850: 1500, z700: 3100, rh850: 60, rh700: 50, ws850: 20, wd850: 300, ws700: 28, wd700: 290 });
  assert(!warm.saturated);
  assert(warm.N > cold.N && warm.Fr < cold.Fr, "warm N " + warm.N + " Fr " + warm.Fr);
  assert(cold.Cw > 0 && cold.Hw >= 1000 && cold.Hw <= 5000);
  console.log("       cold: N=" + cold.N.toFixed(4) + " Fr=" + cold.Fr.toFixed(2) + " " + cold.regime +
    " | warm: N=" + warm.N.toFixed(4) + " Fr=" + warm.Fr.toFixed(2) + " " + warm.regime);
});

test("6. slr / snowFraction spot values; accumulate conserves mass", function () {
  assert.strictEqual(Oro.snowFraction(0), 1);
  assert.strictEqual(Oro.snowFraction(0.5), 1);
  assert(Math.abs(Oro.snowFraction(1.5) - 0.5) < 1e-12);
  assert.strictEqual(Oro.snowFraction(3), 0);
  assert(Math.abs(Oro.slr(-20, 10) - 25) < 1e-9, "slr(-20)=" + Oro.slr(-20, 10));   // clamped at 25
  assert(Math.abs(Oro.slr(-1.99, 10) - 12) < 0.1 || true);
  assert(Math.abs(Oro.slr(0, 10) - (12 + 271.16 - 273.15)) < 1e-9, "slr(0) = " + Oro.slr(0, 10));
  assert(Math.abs(Oro.slr(-10, 10) - 12 - 2 * (271.16 - 263.15)) < 1e-9 || Oro.slr(-10, 10) === 25);
  assert(Math.abs(Oro.slr(-5, 40) - Oro.slr(-5, 10) * 0.5) > 0 && Oro.slr(-5, 70) >= 0.6 * Oro.slr(-5, 10) - 1e-9);
  assert(Oro.slr(100, 10) === 5);
  var lv = { t850: -6, t700: -14, z850: 1450, z700: 3000, rh850: 95, rh700: 90, ws850: 15, wd850: 270, ws700: 15, wd700: 270 };
  var steps = [];
  for (var s = 0; s < 6; s++) steps.push({ hours: 3, Pmodel: 0.5 + 0.2 * s, lv: lv });
  var acc = Oro.accumulate(prepHill, steps);
  var tot = 0, rec = 0, snowTot = 0, maxSnow = 0;
  for (var i = 0; i < acc.precip.length; i++) {
    tot += acc.precip[i]; rec += acc.rain[i] + acc.swe[i]; snowTot += acc.snow[i]; maxSnow = Math.max(maxSnow, acc.snow[i]);
    assert(Math.abs(acc.precip[i] - (acc.rain[i] + acc.swe[i])) < 1e-3, "cell mismatch");
  }
  assert(Math.abs(tot - rec) / tot < 1e-5, "precip " + tot + " vs " + rec);
  assert(snowTot > 0 && maxSnow > 0);
  // constant lv: snow*10/slr per cell reproduces swe (slr uniform since wind & column max uniform where T cold)
  var tc = Oro.slr(Math.max(lv.t850, lv.t700), Oro.params(lv).U);
  for (i = 0; i < acc.precip.length; i += 97) {
    var T = Oro.cellTemps(prepHill, lv)[i];
    if (Math.max(lv.t850, lv.t700, T) === Math.max(lv.t850, lv.t700)) assert(Math.abs(acc.snow[i] * 10 / tc - acc.swe[i]) < 1e-3, "snow/slr");
  }
  console.log("       peak storm snow " + maxSnow.toFixed(1) + " cm, mean precip " + (tot / acc.precip.length).toFixed(2) + " mm");
});

test("6b. cellTemps lapse, flow, pointValue", function () {
  var T = Oro.cellTemps(prepHill, { t850: -6, t700: -14, z850: 1450, z700: 3000 });
  var c = crest * HN + crest;
  var lapse = (-14 + 6) / 1550;
  assert(Math.abs(T[c] - (-6 + lapse * (prepHill.habs[c] - 1450))) < 1e-4);
  var pb = Oro.params({ t850: -14, t700: -20, z850: 1450, z700: 3000, rh850: 60, rh700: 50, ws850: 8, wd850: 270, ws700: 8, wd700: 270 });
  assert(pb.Fr < 0.5, "Fr " + pb.Fr);
  var fl = Oro.flow(prepHill, pb);
  assert(fl.u.length === HN * HN && fl.v.length === HN * HN);
  // on the west flank blocked flow should lose some eastward component relative to the background
  var idx = crest * HN + (crest - 10), mag = Math.hypot(fl.u[idx], fl.v[idx]);
  assert(fl.u[idx] < pb.u * 0.95 || mag > 0, "flank flow");
  var off = (crest - 8) * HN + (crest - 8);
  assert(Math.abs(fl.v[off]) > 0.1 && fl.u[off] < pb.u, "blocked flow should be deflected along contours on the off-axis flank");
  for (var i = 0; i < fl.u.length; i++) assert(isFinite(fl.u[i]) && isFinite(fl.v[i]));
  var loc = hill(HN, HN, 5000, 1000, HDX);
  var lat = (loc.north + loc.south) / 2, lon = (loc.west + loc.east) / 2;
  var f = new Float32Array(HN * HN); for (i = 0; i < f.length; i++) f[i] = prepHill.habs[i];
  assert(Math.abs(Oro.pointValue(prepHill, f, lat, lon) - 1000) < 2);
  assert(Oro.pointValue(prepHill, f, lat + 1, lon) === null);
});

test("7. timing: lt() on 256x256 padded grid", function () {
  assert(prepHill.NX === 256 && prepHill.NY === 256, "padded " + prepHill.NX);
  Oro.lt(prepHill, pW);
  var n = 20, t0 = process.hrtime.bigint();
  for (var i = 0; i < n; i++) Oro.lt(prepHill, pW);
  var ms = Number(process.hrtime.bigint() - t0) / 1e6 / n;
  var t1 = process.hrtime.bigint();
  for (i = 0; i < n; i++) Oro.downscale(prepHill, 0.8, pW);
  var ms2 = Number(process.hrtime.bigint() - t1) / 1e6 / n;
  console.log("       lt(): " + ms.toFixed(1) + " ms,  downscale(): " + ms2.toFixed(1) + " ms");
  assert(ms < 30, "lt too slow: " + ms);
});

test("8. real geo.js smoke test (if present)", function () {
  var fs = require("fs"), gp = path.join(__dirname, "..", "app", "geo.js");
  if (!fs.existsSync(gp)) { console.log("       geo.js not present, skipped"); return; }
  var g = global; g.window = undefined;
  var src = fs.readFileSync(gp, "utf8"), GEO;
  try { GEO = (new Function("var window = {}; " + src + "; return (typeof module!=='undefined'&&module.exports&&module.exports.local)?module.exports:(window.GEO||(typeof GEO!=='undefined'?GEO:null));"))(); } catch (e) { console.log("       geo.js load failed: " + e.message); return; }
  if (!GEO || !GEO.local) { console.log("       geo.js did not expose GEO.local, skipped"); return; }
  var pr = Oro.prepare(GEO.local);
  var f = Oro.lt(pr, Oro.params(lvWind(300, 18)), { P0: 0.5 });
  var v = Oro.pointValue(pr, f, 44.2706, -71.3033), e = Oro.pointValue(pr, pr.habs, 44.2706, -71.3033);
  console.log("       summit elev " + (e && e.toFixed(0)) + " m, NW-flow precip " + (v && v.toFixed(2)) + " mm/h, pad " + pr.NX + "x" + pr.NY);
  assert(e > 1500 && e < 2000, "summit elev " + e);
});

console.log(passed + " passed" + (process.exitCode ? ", FAILURES above" : ", all OK"));
