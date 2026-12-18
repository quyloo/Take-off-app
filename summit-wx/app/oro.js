/*
 * oro.js: mesoscale orographic physics for the White Mountains. Pure, no DOM, no dependencies.
 *
 * Conventions
 *  - Grids are row-major, row 0 = NORTH, col 0 = WEST. Units are SI (m/s, K or degC, mm, cm).
 *  - Wind (u, v) is the direction the air moves TOWARD (u east, v north). `dir` is the
 *    meteorological direction it blows FROM (degrees).
 *
 * Main pieces
 *  - fft2          in-place radix-2 2-D FFT (Float64Array re/im, row-major nx columns by ny rows).
 *  - prepare       decode GEO.local terrain, remove base level, taper, zero-pad, precompute FFTs.
 *  - params        atmospheric state from pressure-level data: wind, N (dry/moist), Froude, regime.
 *  - lt            Smith & Barstad (2004) linear theory of orographic precipitation (mm/h).
 *  - downscale     ratio method: Pmodel * fine/coarse. RETURNS {field: Float32Array, mode} where
 *                  mode is "ratio" | "upslope" | "dry".
 *  - cellTemps, snowFraction, slr, accumulate   temperature, phase, snow-to-liquid ratio, totals.
 *  - flow          SCHEMATIC low-level wind for animated particles. NOT a CFD model: it only
 *                  removes the uphill wind component where the flow is blocked (Fr < 1) and applies
 *                  crude crest / gap speed-ups. Good for showing "air goes around and through".
 *  - pointValue    bilinear sample of a grid field.
 *
 * Spectral sign convention: forward FFT uses exp(-i(kx + ly)), inverse exp(+i(kx + ly)), with
 * k the EAST wavenumber and l the NORTH wavenumber. Because rows run north->south the y
 * coordinate is -row*dy, hence l = -2*pi*f_row/(NY*dy).
 */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------- constants
  var G = 9.80665, RD = 287.04, RV = 461.5, CP = 1004.0;
  var LV = 2.5e6, LS = 2.834e6, EPS = 0.622;
  var SAT_RH850 = 85, SAT_RH700 = 70;      // saturation thresholds (percent)
  var H_RELIEF = 1300;                     // Presidentials relief above the valleys (m)
  var COARSE_S = 6000;                     // m: what a ~13 km model "sees"
  var TAU_C = 1000, TAU_F = 1800;          // s
  var BASE_MSL = 600;                      // m: reference (cloud-base-ish) level for Tref

  function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }
  function isNum(x) { return typeof x === "number" && isFinite(x); }
  function dflt(x, d) { return isNum(x) ? x : d; }

  // ---------------------------------------------------------------- FFT
  var plans = {};
  function getPlan(n) {
    if (plans[n]) return plans[n];
    if (n < 1 || (n & (n - 1))) throw new Error("FFT size must be a power of two: " + n);
    var cs = new Float64Array(n / 2 || 1), sn = new Float64Array(n / 2 || 1), rev = new Uint32Array(n);
    for (var i = 0; i < n / 2; i++) { cs[i] = Math.cos(2 * Math.PI * i / n); sn[i] = Math.sin(2 * Math.PI * i / n); }
    var bits = 0; while ((1 << bits) < n) bits++;
    for (var j = 0; j < n; j++) {
      var r = 0, x = j;
      for (var b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[j] = r;
    }
    return (plans[n] = { n: n, cs: cs, sn: sn, rev: rev });
  }

  // 1-D FFT of n points starting at `off` (unscaled). inv=true uses exp(+i...).
  function fft1(re, im, off, n, inv) {
    var pl = getPlan(n), rev = pl.rev, cs = pl.cs, sn = pl.sn, i, j, tr, ti;
    for (i = 0; i < n; i++) {
      j = rev[i];
      if (j > i) {
        tr = re[off + i]; re[off + i] = re[off + j]; re[off + j] = tr;
        ti = im[off + i]; im[off + i] = im[off + j]; im[off + j] = ti;
      }
    }
    var sgn = inv ? 1 : -1;
    for (var size = 2; size <= n; size <<= 1) {
      var half = size >> 1, step = n / size;
      for (var start = 0; start < n; start += size) {
        for (var k = 0, t = 0; k < half; k++, t += step) {
          var wr = cs[t], wi = sgn * sn[t];
          var a = off + start + k, b = a + half;
          var xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }

  var colRe = new Float64Array(0), colIm = new Float64Array(0);
  /** In-place 2-D FFT. Array is ny rows of nx values. Inverse is scaled by 1/(nx*ny). */
  function fft2(re, im, nx, ny, inverse) {
    var x, y;
    for (y = 0; y < ny; y++) fft1(re, im, y * nx, nx, inverse);
    if (colRe.length < ny) { colRe = new Float64Array(ny); colIm = new Float64Array(ny); }
    for (x = 0; x < nx; x++) {
      for (y = 0; y < ny; y++) { colRe[y] = re[y * nx + x]; colIm[y] = im[y * nx + x]; }
      fft1(colRe, colIm, 0, ny, inverse);
      for (y = 0; y < ny; y++) { re[y * nx + x] = colRe[y]; im[y * nx + x] = colIm[y]; }
    }
    if (inverse) {
      var s = 1 / (nx * ny), n = nx * ny;
      for (var i = 0; i < n; i++) { re[i] *= s; im[i] *= s; }
    }
  }

  // ---------------------------------------------------------------- terrain
  function b64ToBytes(s) {
    if (typeof Buffer !== "undefined" && typeof atob === "undefined") return new Uint8Array(Buffer.from(s, "base64"));
    if (typeof atob === "function") {
      var bin = atob(s), out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(s, "base64"));
  }
  function decodeElev(b64, n) {
    var bytes = b64ToBytes(b64), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var out = new Float32Array(n);
    for (var i = 0; i < n && 2 * i + 1 < bytes.length; i++) out[i] = dv.getInt16(2 * i, true);
    return out;
  }
  function nextPow2(n) { var p = 1; while (p < n) p <<= 1; return p; }

  var work = { n: 0, re: null, im: null };
  function getWork(n) {
    if (work.n !== n) { work = { n: n, re: new Float64Array(n), im: new Float64Array(n) }; }
    return work;
  }

  /**
   * prep = prepare(local, opts?)  opts: {padFactor=1.6, taperCells=10, coarseS=6000}
   * Returns {nx, ny, dx, dy, h (based terrain, m), habs (absolute m), base, NX, NY, offX, offY,
   *          kx, ly, hHat{re,im}, hHatCoarse{re,im}, gauss, west, east, south, north, dlon, dlat}
   */
  function prepare(local, opts) {
    opts = opts || {};
    var nx = local.nx, ny = local.ny, n = nx * ny;
    var habs = decodeElev(local.elev_b64, n);
    var dx = local.dx_m, dy = local.dy_m;
    var dlon = local.dlon || (local.east - local.west) / (nx - 1);
    var dlat = local.dlat || (local.north - local.south) / (ny - 1);
    var latMid = (local.north + local.south) / 2;
    if (!isNum(dx)) dx = dlon * 111320 * Math.cos(latMid * Math.PI / 180);
    if (!isNum(dy)) dy = dlat * 110574;

    var sorted = Float32Array.from(habs).sort();
    var base = sorted[Math.floor(0.10 * (n - 1))];
    var h = new Float32Array(n), i, j;
    for (i = 0; i < n; i++) h[i] = Math.max(habs[i] - base, 0);

    var pad = opts.padFactor || 1.6, tc = opts.taperCells == null ? 10 : opts.taperCells;
    var NX = nextPow2(Math.ceil(pad * nx)), NY = nextPow2(Math.ceil(pad * ny));
    var offX = (NX - nx) >> 1, offY = (NY - ny) >> 1;
    var re = new Float64Array(NX * NY), im = new Float64Array(NX * NY);
    function tw(idx, len) {
      var e = Math.min(idx, len - 1 - idx);
      return e >= tc ? 1 : 0.5 * (1 - Math.cos(Math.PI * (e + 0.5) / tc));
    }
    var wx = new Float64Array(nx), wy = new Float64Array(ny);
    for (i = 0; i < nx; i++) wx[i] = tw(i, nx);
    for (j = 0; j < ny; j++) wy[j] = tw(j, ny);
    for (j = 0; j < ny; j++) for (i = 0; i < nx; i++) re[(j + offY) * NX + i + offX] = h[j * nx + i] * wx[i] * wy[j];
    fft2(re, im, NX, NY, false);

    // wavenumbers (rad/m). x east; y NORTH, rows run north->south so sign flips.
    var kx = new Float64Array(NX), ly = new Float64Array(NY);
    for (i = 0; i < NX; i++) kx[i] = 2 * Math.PI * (i <= NX / 2 ? i : i - NX) / (NX * dx);
    for (j = 0; j < NY; j++) ly[j] = -2 * Math.PI * (j <= NY / 2 ? j : j - NY) / (NY * dy);

    var s = opts.coarseS || COARSE_S, gauss = new Float64Array(NX * NY);
    var cre = new Float64Array(NX * NY), cim = new Float64Array(NX * NY);
    for (j = 0; j < NY; j++) for (i = 0; i < NX; i++) {
      var idx = j * NX + i, g = Math.exp(-(kx[i] * kx[i] + ly[j] * ly[j]) * s * s / 2);
      gauss[idx] = g; cre[idx] = re[idx] * g; cim[idx] = im[idx] * g;
    }
    return {
      nx: nx, ny: ny, dx: dx, dy: dy, h: h, habs: habs, base: base, NX: NX, NY: NY, offX: offX, offY: offY,
      kx: kx, ly: ly, hHat: { re: re, im: im }, hHatCoarse: { re: cre, im: cim }, gauss: gauss,
      west: local.west, east: local.east, south: local.south, north: local.north, dlon: dlon, dlat: dlat,
      _flow: null
    };
  }

  // ---------------------------------------------------------------- thermodynamics
  function esat(tC) {   // hPa, Tetens (over ice below 0 C)
    return tC >= 0 ? 6.1078 * Math.exp(17.27 * tC / (tC + 237.3)) : 6.1078 * Math.exp(21.875 * tC / (tC + 265.5));
  }
  function qsat(tC, pHPa) { var e = Math.min(esat(tC), 0.9 * pHPa); return EPS * e / (pHPa - e); }
  function gammaMoist(tC, pHPa) {  // K/m, positive
    var T = tC + 273.15, rs = qsat(tC, pHPa), L = tC < 0 ? LS : LV;
    return G * (1 + L * rs / (RD * T)) / (CP + L * L * rs * EPS / (RD * T * T));
  }
  var COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  function compass(deg) { return COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]; }

  /** Atmospheric state for the linear model and for the UI. See header for lv fields. */
  function params(lv) {
    lv = lv || {};
    var t850 = dflt(lv.t850, -8), t700 = dflt(lv.t700, -16);
    var z850 = dflt(lv.z850, 1450), z700 = dflt(lv.z700, 3000);
    var rh850 = dflt(lv.rh850, 70), rh700 = dflt(lv.rh700, 70);
    var ws850 = dflt(lv.ws850, dflt(lv.ws700, 10)), ws700 = dflt(lv.ws700, ws850);
    var wd850 = dflt(lv.wd850, dflt(lv.wd700, 270)), wd700 = dflt(lv.wd700, wd850);
    var d2r = Math.PI / 180;
    var u = 0.5 * (-ws850 * Math.sin(wd850 * d2r) - ws700 * Math.sin(wd700 * d2r));
    var v = 0.5 * (-ws850 * Math.cos(wd850 * d2r) - ws700 * Math.cos(wd700 * d2r));
    var U = Math.sqrt(u * u + v * v);
    var dir = U < 1e-6 ? 0 : (Math.atan2(-u, -v) / d2r + 360) % 360;

    var dz = Math.max(z700 - z850, 200);
    var lapse = (t700 - t850) / dz;           // degC/m (negative = cooling with height)
    var gam = -lapse;                          // environmental lapse rate, positive when cooling
    var T1 = t850 + 273.15, T2 = t700 + 273.15, Tm = 0.5 * (T1 + T2);
    var th1 = T1 * Math.pow(1000 / 850, 0.2857), th2 = T2 * Math.pow(1000 / 700, 0.2857);
    var Nd2 = clamp(G / (0.5 * (th1 + th2)) * (th2 - th1) / dz, 1e-6, 6e-4);
    var tmC = Tm - 273.15, Gm = gammaMoist(tmC, 775), qs = qsat(tmC, 775);
    var Lm = tmC < 0 ? LS : LV;
    var Nm2 = clamp((G / Tm) * (Gm - gam) * (1 + Lm * qs / (RD * Tm)), 1e-7, 4e-4);
    var saturated = rh850 >= SAT_RH850 && rh700 >= SAT_RH700;
    var N = saturated ? Math.sqrt(Nm2) : Math.sqrt(Nd2);

    var Tref = t850 + lapse * (BASE_MSL - z850), TrefK = Tref + 273.15;
    var gEff = Math.max(gam, 0.002);
    var Gref = gammaMoist(Tref, 950);
    var rhoS = (esat(Tref) * 100) / (RV * TrefK);
    var Cw = rhoS * Gref / gEff;
    var Hw = clamp(RV * TrefK * TrefK / ((Tref < 0 ? LS : LV) * gEff), 1000, 5000);
    var Fr = U / (N * H_RELIEF);
    var regime = Fr < 0.5 ? "blocked" : (Fr < 1 ? "partly blocked" : "over the top");
    return {
      u: u, v: v, U: U, dir: dir, Nd: Math.sqrt(Nd2), Nm: Math.sqrt(Nm2), N: N, Hw: Hw, Cw: Cw, Tref: Tref,
      Fr: Fr, regime: regime, saturated: saturated, lapse: lapse, t850: t850, t700: t700, z850: z850,
      upslopeFace: compass(dir), leeFace: compass(dir + 180)
    };
  }

  // ---------------------------------------------------------------- linear theory
  /**
   * Builds the spectral precipitation and runs the inverse FFT in the shared work buffers.
   * mode 0 = fine terrain, 1 = coarse terrain, 2 = both packed as fine + i*coarse
   * (precipitation is real, so one complex inverse FFT yields both fields).
   */
  function spectral(prep, p, tauC, tauF, mode) {
    var NX = prep.NX, NY = prep.NY, w = getWork(NX * NY), wr = w.re, wi = w.im;
    var hr = prep.hHat.re, hi = prep.hHat.im, gs = prep.gauss, kx = prep.kx, ly = prep.ly;
    var U = p.u, V = p.v, N2 = p.N * p.N, Hw = p.Hw, scale = p.Cw / (NX * NY);
    for (var j = 0; j < NY; j++) {
      var l = ly[j], row = j * NX;
      for (var i = 0; i < NX; i++) {
        var idx = row + i, k = kx[i], sig = U * k + V * l, pr = 0, pi = 0;
        if (Math.abs(sig) > 1e-12) {
          var s2 = sig * sig, K2 = k * k + l * l, ar, ai;
          if (s2 < N2) { var m = Math.sqrt((N2 - s2) / s2 * K2); if (sig < 0) m = -m; ar = 1; ai = -m * Hw; }
          else { ar = 1 + Math.sqrt((s2 - N2) / s2 * K2) * Hw; ai = 0; }
          // D = A * (1 + i sig tauC) * (1 + i sig tauF)
          var bi = sig * tauC, ci = sig * tauF;
          var er = 1 - bi * ci, ei = bi + ci;            // B*C
          var dr = ar * er - ai * ei, di = ar * ei + ai * er;
          // numerator: i * sig * hHat
          var nr = -sig * hi[idx], ni = sig * hr[idx];
          var inv = 1 / (dr * dr + di * di);
          pr = (nr * dr + ni * di) * inv * scale;
          pi = (ni * dr - nr * di) * inv * scale;
          // (scale folded into the numerator; inverse FFT here is unscaled below)
        }
        if (mode === 0) { wr[idx] = pr; wi[idx] = pi; }
        else if (mode === 1) { wr[idx] = pr * gs[idx]; wi[idx] = pi * gs[idx]; }
        else { var g = gs[idx]; wr[idx] = pr - g * pi; wi[idx] = pi + g * pr; }
      }
    }
    fft2Raw(wr, wi, NX, NY);
    return w;
  }
  // inverse FFT without the 1/(NX*NY) scale (already folded into `scale`)
  function fft2Raw(re, im, nx, ny) {
    var x, y;
    for (y = 0; y < ny; y++) fft1(re, im, y * nx, nx, true);
    if (colRe.length < ny) { colRe = new Float64Array(ny); colIm = new Float64Array(ny); }
    for (x = 0; x < nx; x++) {
      for (y = 0; y < ny; y++) { colRe[y] = re[y * nx + x]; colIm[y] = im[y * nx + x]; }
      fft1(colRe, colIm, 0, ny, true);
      for (y = 0; y < ny; y++) { re[y * nx + x] = colRe[y]; im[y * nx + x] = colIm[y]; }
    }
  }

  function cropAdd(prep, arr, P0, out) {
    var nx = prep.nx, ny = prep.ny, NX = prep.NX, ox = prep.offX, oy = prep.offY;
    var isArr = P0 && typeof P0 === "object", p0 = isArr ? 0 : (P0 || 0);
    for (var j = 0; j < ny; j++) for (var i = 0; i < nx; i++) {
      var v = arr[(j + oy) * NX + i + ox] * 3600 + (isArr ? P0[j * nx + i] : p0);
      out[j * nx + i] = v > 0 ? v : 0;
    }
    return out;
  }

  /** Linear-theory precipitation (mm/h), Float32Array nx*ny >= 0. o: {tauC, tauF, P0, coarse} */
  function lt(prep, p, o) {
    o = o || {};
    var w = spectral(prep, p, o.tauC == null ? TAU_C : o.tauC, o.tauF == null ? TAU_F : o.tauF, o.coarse ? 1 : 0);
    return cropAdd(prep, w.re, o.P0, new Float32Array(prep.nx * prep.ny));
  }

  /** Both fine and coarse fields from a single inverse FFT. */
  function ltPair(prep, p, o) {
    o = o || {};
    var w = spectral(prep, p, o.tauC == null ? TAU_C : o.tauC, o.tauF == null ? TAU_F : o.tauF, 2);
    var n = prep.nx * prep.ny;
    return { fine: cropAdd(prep, w.re, o.P0, new Float32Array(n)), coarse: cropAdd(prep, w.im, o.P0, new Float32Array(n)) };
  }

  /** Ratio-method downscaling. Returns {field: Float32Array (mm/h), mode: "ratio"|"upslope"|"dry"}. */
  function downscale(prep, Pmodel, p, o) {
    var n = prep.nx * prep.ny, out = new Float32Array(n), i;
    o = o || {};
    if (!isNum(Pmodel) || Pmodel < 0) Pmodel = 0;
    if (Pmodel < 0.05) {
      if (p.saturated) {
        var f = lt(prep, p, { P0: 0, tauC: o.tauC, tauF: o.tauF });
        for (i = 0; i < n; i++) out[i] = 0.5 * f[i];
        return { field: out, mode: "upslope" };
      }
      for (i = 0; i < n; i++) out[i] = Pmodel;
      return { field: out, mode: "dry" };
    }
    var pr = ltPair(prep, p, { P0: Pmodel, tauC: o.tauC, tauF: o.tauF });
    for (i = 0; i < n; i++) {
      var r = pr.coarse[i] > 0.01 ? clamp(pr.fine[i] / pr.coarse[i], 0.25, 4) : 1;
      out[i] = Pmodel * r;
    }
    return { field: out, mode: "ratio" };
  }

  // ---------------------------------------------------------------- temperature, phase, SLR
  function cellTemps(prep, lv) {
    lv = lv || {};
    var t850 = dflt(lv.t850, -8), t700 = dflt(lv.t700, -16), z850 = dflt(lv.z850, 1450), z700 = dflt(lv.z700, 3000);
    var lapse = clamp((t700 - t850) / Math.max(z700 - z850, 200), -0.0098, 0.003);
    var n = prep.nx * prep.ny, out = new Float32Array(n);
    for (var i = 0; i < n; i++) out[i] = t850 + lapse * (prep.habs[i] - z850);
    return out;
  }
  function snowFraction(tC) { return clamp((2.5 - tC) / 2.0, 0, 1); }
  /** Kuchera-style snow-to-liquid ratio from the column-max temperature, with wind packing. */
  function slr(tColumnMaxC, windMs) {
    var Tk = tColumnMaxC + 273.15;
    var r = Tk > 271.16 ? 12 + (271.16 - Tk) : 12 + 2 * (271.16 - Tk);
    r = clamp(r, 5, 25);
    var w = windMs == null ? 10 : windMs;
    return r * clamp(1 - (w - 10) / 60, 0.6, 1);
  }

  /**
   * steps = [{hours, Pmodel (or Pmodel_mm_h), lv}] ->
   * {precip (mm), snow (cm), rain (mm), swe (mm of liquid that fell as snow), modes:[...]}
   */
  function accumulate(prep, steps) {
    var n = prep.nx * prep.ny;
    var precip = new Float32Array(n), snow = new Float32Array(n), rain = new Float32Array(n), swe = new Float32Array(n);
    var modes = [];
    for (var s = 0; s < steps.length; s++) {
      var st = steps[s], lv = st.lv || {}, p = params(lv), hrs = st.hours == null ? 1 : st.hours;
      var Pm = st.Pmodel != null ? st.Pmodel : (st.Pmodel_mm_h != null ? st.Pmodel_mm_h : 0);
      var ds = downscale(prep, Pm, p);
      modes.push(ds.mode);
      if (ds.mode === "dry" && ds.field[0] <= 0) continue;
      var T = cellTemps(prep, lv), t850 = dflt(lv.t850, -8), t700 = dflt(lv.t700, -16);
      for (var i = 0; i < n; i++) {
        var q = ds.field[i] * hrs;
        if (q <= 0) continue;
        var frac = snowFraction(T[i]), tcm = Math.max(t850, t700, T[i]);
        precip[i] += q; rain[i] += q * (1 - frac); swe[i] += q * frac;
        snow[i] += q * frac * slr(tcm, p.U) / 10;
      }
    }
    return { precip: precip, snow: snow, rain: rain, swe: swe, modes: modes };
  }

  // ---------------------------------------------------------------- schematic flow
  function flowFields(prep) {
    if (prep._flow) return prep._flow;
    var NX = prep.NX, NY = prep.NY, N = NX * NY, w = getWork(N), s = 2000, i, j;
    var hr = prep.hHat.re, hi = prep.hHat.im, kx = prep.kx, ly = prep.ly, sc = 1 / N;
    // smoothed height
    for (j = 0; j < NY; j++) for (i = 0; i < NX; i++) {
      var idx = j * NX + i, g = Math.exp(-(kx[i] * kx[i] + ly[j] * ly[j]) * s * s / 2) * sc;
      w.re[idx] = hr[idx] * g; w.im[idx] = hi[idx] * g;
    }
    fft2Raw(w.re, w.im, NX, NY);
    var nx = prep.nx, ny = prep.ny, hs = new Float32Array(nx * ny), hmax = 1;
    for (j = 0; j < ny; j++) for (i = 0; i < nx; i++) {
      var v = w.re[(j + prep.offY) * NX + i + prep.offX]; hs[j * nx + i] = v; if (v > hmax) hmax = v;
    }
    // gradient packed as gx + i*gy (both real)
    for (j = 0; j < NY; j++) for (i = 0; i < NX; i++) {
      var id2 = j * NX + i, g2 = Math.exp(-(kx[i] * kx[i] + ly[j] * ly[j]) * s * s / 2) * sc;
      var sr = hr[id2] * g2, si = hi[id2] * g2;
      // gx^ = i k s^ ; gy^ = i l s^ ; Z = gx^ + i gy^
      var gxr = -kx[i] * si, gxi = kx[i] * sr, gyr = -ly[j] * si, gyi = ly[j] * sr;
      w.re[id2] = gxr - gyi; w.im[id2] = gxi + gyr;
    }
    fft2Raw(w.re, w.im, NX, NY);
    var gx = new Float32Array(nx * ny), gy = new Float32Array(nx * ny);
    for (j = 0; j < ny; j++) for (i = 0; i < nx; i++) {
      var q = (j + prep.offY) * NX + i + prep.offX;
      gx[j * nx + i] = w.re[q]; gy[j * nx + i] = w.im[q];
    }
    return (prep._flow = { hs: hs, hmax: hmax, gx: gx, gy: gy });
  }

  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /** Schematic low-level wind (m/s, toward) over nx*ny: {u, v}. See header: NOT a CFD model. */
  function flow(prep, p) {
    var f = flowFields(prep), n = prep.nx * prep.ny, u = new Float32Array(n), v = new Float32Array(n);
    var gref = 0.08, bf = clamp(1 - p.Fr, 0, 1), U = p.u, V = p.v;
    for (var i = 0; i < n; i++) {
      var gxv = f.gx[i], gyv = f.gy[i], gm = Math.sqrt(gxv * gxv + gyv * gyv);
      var uu = U, vv = V, beta = bf * smoothstep(0, gref, gm);
      if (gm > 1e-9 && beta > 0) {
        var ex = gxv / gm, ey = gyv / gm, dot = U * ex + V * ey;
        if (dot > 0) { uu -= beta * dot * ex; vv -= beta * dot * ey; }   // only strip the uphill part
      }
      var rel = f.hs[i] / f.hmax, fac = 1;
      if (p.Fr >= 0.7) fac = 1 + 0.6 * rel;
      else fac = 1 + 0.4 * beta * (1 - rel);
      u[i] = uu * fac; v[i] = vv * fac;
    }
    return { u: u, v: v };
  }

  // ---------------------------------------------------------------- sampling
  function pointValue(prep, field, lat, lon) {
    // GEO grids are cell-centred: node (i,j) sits at west+(i+0.5)*dlon, north-(j+0.5)*dlat
    var fx = (lon - prep.west) / prep.dlon - 0.5, fy = (prep.north - lat) / prep.dlat - 0.5;
    if (!(fx >= 0 && fy >= 0 && fx <= prep.nx - 1 && fy <= prep.ny - 1)) return null;
    var i0 = Math.min(Math.floor(fx), prep.nx - 2), j0 = Math.min(Math.floor(fy), prep.ny - 2);
    var tx = fx - i0, ty = fy - j0, nx = prep.nx;
    var a = field[j0 * nx + i0], b = field[j0 * nx + i0 + 1], c = field[(j0 + 1) * nx + i0], d = field[(j0 + 1) * nx + i0 + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }

  var api = {
    fft2: fft2, prepare: prepare, params: params, lt: lt, downscale: downscale, cellTemps: cellTemps,
    snowFraction: snowFraction, slr: slr, accumulate: accumulate, flow: flow, pointValue: pointValue,
    SAT_RH850: SAT_RH850, SAT_RH700: SAT_RH700, H_RELIEF: H_RELIEF, COARSE_S: COARSE_S,
    TAU_C: TAU_C, TAU_F: TAU_F
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Oro = api;
})(typeof window !== "undefined" ? window : globalThis);
