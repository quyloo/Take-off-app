/* stormmap.js - canvas storm map: relief + model field + isobars + track + flow particles.
 * Exposes window.StormMap.create(container, opts). Canvas 2D only, no libraries.
 * Layers (back to front): A (relief, model field, overlay field, contours, track)
 *                         C (flow particles / static arrows)
 *                         B (state lines, coast, place labels, markers, north arrow, scale bar)
 */
(function (root) {
  "use strict";

  var TZ = "America/New_York";
  var M_PER_DEG = 111320;
  var RATE_MAX = 8; // LUT range in mm/h

  // ---------- small helpers ----------
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function hex(h) {
    h = h.replace("#", "");
    return [parseInt(h.substr(0, 2), 16), parseInt(h.substr(2, 2), 16), parseInt(h.substr(4, 2), 16)];
  }
  function mix(a, b, t) { return a + (b - a) * t; }

  // Colour ramp stops: {r: value, c: "#hex", a: alpha}. LUT is indexed by sqrt(value/RATE_MAX).
  function buildLUT(stops, vmax) {
    var N = 256, lut = new Uint8ClampedArray(N * 4);
    var S = stops.map(function (s) { return { r: s.r, c: hex(s.c), a: s.a }; });
    for (var i = 0; i < N; i++) {
      var f = i / (N - 1), v = f * f * vmax, k = 0;
      var r, g, b, a;
      if (v <= S[0].r) { r = S[0].c[0]; g = S[0].c[1]; b = S[0].c[2]; a = S[0].a * (v / S[0].r > 0.5 ? 1 : 0.6 + 0.8 * v / S[0].r); }
      else if (v >= S[S.length - 1].r) { var L = S[S.length - 1]; r = L.c[0]; g = L.c[1]; b = L.c[2]; a = L.a; }
      else {
        while (k < S.length - 2 && v > S[k + 1].r) k++;
        var t = (v - S[k].r) / (S[k + 1].r - S[k].r), A = S[k], B = S[k + 1];
        r = mix(A.c[0], B.c[0], t); g = mix(A.c[1], B.c[1], t); b = mix(A.c[2], B.c[2], t); a = mix(A.a, B.a, t);
      }
      lut[i * 4] = r; lut[i * 4 + 1] = g; lut[i * 4 + 2] = b; lut[i * 4 + 3] = a * 255;
    }
    return lut;
  }
  var RAMPS = {
    snow: [{ r: 0.1, c: "#cfe8ff", a: 0.42 }, { r: 0.8, c: "#4f8fe0", a: 0.66 }, { r: 2.5, c: "#3346b5", a: 0.8 }, { r: 6, c: "#7a2fb8", a: 0.9 }],
    mix: [{ r: 0.1, c: "#f5b8da", a: 0.48 }, { r: 3, c: "#d0459c", a: 0.86 }],
    rain: [{ r: 0.1, c: "#a7e3a0", a: 0.4 }, { r: 1, c: "#2f9e44", a: 0.64 }, { r: 3, c: "#f2c94c", a: 0.8 }, { r: 8, c: "#e8590c", a: 0.9 }],
    loading: [{ r: 0.05, c: "#fff3a8", a: 0.4 }, { r: 0.35, c: "#f7b733", a: 0.65 }, { r: 0.7, c: "#e8590c", a: 0.8 }, { r: 1, c: "#b3172b", a: 0.9 }],
    wind: [{ r: 0.01, c: "#e8f3f0", a: 0.12 }, { r: 0.2, c: "#9fd8c8", a: 0.45 }, { r: 0.45, c: "#3fa7b5", a: 0.62 }, { r: 0.7, c: "#3a5fb0", a: 0.75 }, { r: 1, c: "#5a2a8c", a: 0.88 }]
  };
  var LUTS = {
    snow: buildLUT(RAMPS.snow, RATE_MAX), mix: buildLUT(RAMPS.mix, RATE_MAX), rain: buildLUT(RAMPS.rain, RATE_MAX),
    loading: buildLUT(RAMPS.loading, 1), wind: buildLUT(RAMPS.wind, 1)
  };
  function lutIndex(v, vmax) { return clamp(Math.round(Math.sqrt(clamp(v / vmax, 0, 1)) * 255), 0, 255); }

  // diverging temperature (t850): blue <-> red centred on 0 C; returns [r,g,b,a]
  var TCOLD = hex("#2b5fb8"), TCOLD2 = hex("#8fb8ea"), TWARM = hex("#f2a65a"), TWARM2 = hex("#c1272d");
  function tempColor(t, out) {
    var r, g, b, a;
    if (t < 0) {
      var s = clamp(-t / 18, 0, 1);
      r = mix(TCOLD2[0], TCOLD[0], s); g = mix(TCOLD2[1], TCOLD[1], s); b = mix(TCOLD2[2], TCOLD[2], s);
      a = 0.12 + 0.4 * Math.min(1, s * 1.4);
    } else {
      var w = clamp(t / 16, 0, 1);
      r = mix(TWARM[0], TWARM2[0], w); g = mix(TWARM[1], TWARM2[1], w); b = mix(TWARM[2], TWARM2[2], w);
      a = 0.12 + 0.4 * Math.min(1, w * 1.4);
    }
    out[0] = r; out[1] = g; out[2] = b; out[3] = a * 255;
  }

  function precipType(t850, t2m) {
    if (t850 <= -1 && t2m <= 1) return 0; // snow
    if (t850 >= 1 || t2m >= 3) return 2;  // rain
    return 1;                              // mix
  }
  var TYPE_NAMES = ["snow", "mix", "rain"];

  // ---------- marching squares ----------
  // returns flat array [x1,y1,x2,y2,...] in grid-index coordinates
  function contour(v, nx, ny, L) {
    var out = [], i, j;
    for (j = 0; j < ny - 1; j++) {
      for (i = 0; i < nx - 1; i++) {
        var a = v[j * nx + i], b = v[j * nx + i + 1], c = v[(j + 1) * nx + i + 1], d = v[(j + 1) * nx + i];
        var idx = (a > L ? 8 : 0) | (b > L ? 4 : 0) | (c > L ? 2 : 0) | (d > L ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        var tx = i + (L - a) / (b - a), bx = i + (L - d) / (c - d);   // top / bottom edge x
        var ly = j + (L - a) / (d - a), ry = j + (L - b) / (c - b);   // left / right edge y
        var T = [tx, j], R = [i + 1, ry], Bt = [bx, j + 1], Lf = [i, ly];
        var segs;
        switch (idx) {
          case 1: case 14: segs = [Lf, Bt]; break;
          case 2: case 13: segs = [Bt, R]; break;
          case 3: case 12: segs = [Lf, R]; break;
          case 4: case 11: segs = [T, R]; break;
          case 6: case 9: segs = [T, Bt]; break;
          case 7: case 8: segs = [T, Lf]; break;
          case 5: case 10:
            var hi = (a + b + c + d) / 4 > L;
            if ((idx === 5) === hi) segs = [T, Lf, Bt, R]; else segs = [T, R, Lf, Bt];
            break;
        }
        for (var s = 0; s < segs.length; s += 2) {
          out.push(segs[s][0], segs[s][1], segs[s + 1][0], segs[s + 1][1]);
        }
      }
    }
    return out;
  }

  // Catmull-Rom upsample by integer factor k (output (n-1)*k+1)
  function cr(p0, p1, p2, p3, t) {
    return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  }
  function upsample(v, nx, ny, k) {
    var nx2 = (nx - 1) * k + 1, ny2 = (ny - 1) * k + 1, tmp = new Float32Array(nx2 * ny), out = new Float32Array(nx2 * ny2), i, j, X, Y;
    for (j = 0; j < ny; j++) {
      for (X = 0; X < nx2; X++) {
        var gx = X / k, i1 = Math.floor(gx), t = gx - i1;
        if (i1 >= nx - 1) { i1 = nx - 2; t = 1; }
        var r = j * nx;
        var p0 = v[r + Math.max(i1 - 1, 0)], p1 = v[r + i1], p2 = v[r + i1 + 1], p3 = v[r + Math.min(i1 + 2, nx - 1)];
        tmp[j * nx2 + X] = cr(p0, p1, p2, p3, t);
      }
    }
    for (Y = 0; Y < ny2; Y++) {
      var gy = Y / k, j1 = Math.floor(gy), u = gy - j1;
      if (j1 >= ny - 1) { j1 = ny - 2; u = 1; }
      var ja = Math.max(j1 - 1, 0), jb = j1, jc = j1 + 1, jd = Math.min(j1 + 2, ny - 1);
      for (X = 0; X < nx2; X++) {
        out[Y * nx2 + X] = cr(tmp[ja * nx2 + X], tmp[jb * nx2 + X], tmp[jc * nx2 + X], tmp[jd * nx2 + X], u);
      }
    }
    return { a: out, nx: nx2, ny: ny2 };
  }

  // ---------- time labels ----------
  var fmtWd, fmtHr;
  try {
    fmtWd = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", hour12: true });
  } catch (e) { fmtWd = null; }
  function timeLabel(ms) {
    if (!fmtWd) return "";
    var p = fmtWd.formatToParts(new Date(ms)), wd = "", hr = "", ap = "";
    p.forEach(function (x) { if (x.type === "weekday") wd = x.value; else if (x.type === "hour") hr = x.value; else if (x.type === "dayPeriod") ap = x.value; });
    return wd + " " + hr + (ap ? ap.charAt(0).toLowerCase() : "");
  }

  // ---------- legend ----------
  function bar(css, a, b) {
    return '<div class="smap-lg-row"><span class="smap-lg-bar" style="display:inline-block;width:84px;height:9px;border-radius:2px;vertical-align:middle;background:' + css + '"></span> <span class="smap-lg-txt">' + a + (b ? " &rarr; " + b : "") + "</span></div>";
  }
  function grad(stops) {
    return "linear-gradient(90deg," + stops.map(function (s) { return s.c; }).join(",") + ")";
  }
  var LEGENDS = {
    precip: '<div class="smap-legend">' +
      bar(grad(RAMPS.snow), "Snow", "heavy") + bar(grad(RAMPS.mix), "Mix", "heavy") + bar(grad(RAMPS.rain), "Rain", "heavy") +
      '<div class="smap-lg-txt">0.1 to 6+ mm/h (0.004 to 0.25+ in/h). Dashed: 0&deg;C at 850 mb, the rain/snow line.</div></div>',
    temp: '<div class="smap-legend">' +
      bar("linear-gradient(90deg,#2b5fb8,#8fb8ea,#eee,#f2a65a,#c1272d)", "-18&deg;C", "+16&deg;C at 850 mb") +
      '<div class="smap-lg-txt">Dashed: 0&deg;C line.</div></div>',
    wind: '<div class="smap-legend">' + bar(grad(RAMPS.wind), "calm", "55+ mph") +
      '<div class="smap-lg-txt">850 mb wind (about 5,000 ft). Streaks show direction.</div></div>',
    clouds: '<div class="smap-legend">' + bar("linear-gradient(90deg,rgba(90,100,112,0),rgba(90,100,112,.7))", "clear", "overcast") + "</div>",
    none: '<div class="smap-legend"><div class="smap-lg-txt">Isobars every 4 hPa. L marks the low.</div></div>'
  };

  var MQ_DARK = root.matchMedia ? root.matchMedia("(prefers-color-scheme: dark)") : null;
  var MQ_RM = root.matchMedia ? root.matchMedia("(prefers-reduced-motion: reduce)") : null;

  // ==========================================================================
  function create(container, opts) {
    opts = opts || {};
    var geo = opts.geo, kind = opts.kind || "region";
    var places = opts.places || (root.GEO && root.GEO.places) || [];
    var lines = opts.lines || (root.GEO && root.GEO.lines) || {};
    var west = geo.west, east = geo.east, south = geo.south, north = geo.north;
    var midLat = (north + south) / 2, cosMid = Math.cos(midLat * Math.PI / 180);
    var aspect = geo.imgW && geo.imgH ? geo.imgW / geo.imgH : ((east - west) * cosMid) / (north - south);

    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    container.style.overflow = "hidden";
    container.style.touchAction = "pan-y";
    function mkCanvas() {
      var c = document.createElement("canvas");
      c.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;display:block";
      container.appendChild(c);
      return c;
    }
    var cA = mkCanvas(), cC = mkCanvas(), cB = mkCanvas();
    cA.setAttribute("role", "img");
    cA.setAttribute("aria-label", kind === "local" ? "White Mountains storm map" : "Regional storm map");
    var gA = cA.getContext("2d"), gC = cC.getContext("2d"), gB = cB.getContext("2d");
    var off = document.createElement("canvas"), gOff = off.getContext("2d");
    var offO = document.createElement("canvas"), gOffO = offO.getContext("2d");

    // ---------- state ----------
    var S = {
      grid: null, field: null, layer: "precip", pos: 0, playing: false, msPerFrame: 600,
      flow: null, track: [], markers: [], destroyed: false, dark: false, reduced: !!(MQ_RM && MQ_RM.matches),
      frameCbs: [], hoverCbs: [], lastIntFrame: 0
    };
    var W = 0, H = 0, dpr = 1, rx = 0, ry = 0, rw = 1, rh = 1, autoH = false;
    var dirtyA = true, dirtyB = true, dirtyC = true, lastADraw = 0;
    var imgs = {}, cur = null, curKey = "";
    var placeRects = [], placedBoxes = [];
    var visible = true, raf = 0, lastT = 0, accMs = 0;

    function isDark() {
      var t = document.documentElement.getAttribute("data-theme");
      if (t === "dark") return true;
      if (t === "light") return false;
      return !!(MQ_DARK && MQ_DARK.matches);
    }
    function pal() {
      return S.dark
        ? { ink: "#e8edf2", inkRGB: "232,237,242", ground: "#14181d", veil: "232,237,242", low: "#ff8a80", iso: "#ffc1e3" }
        : { ink: "#1d2530", inkRGB: "29,37,48", ground: "#eef0f2", veil: "90,100,112", low: "#c62828", iso: "#a31d6e" };
    }

    // ---------- projection ----------
    function px(lon) { return rx + (lon - west) / (east - west) * rw; }
    function py(lat) { return ry + (north - lat) / (north - south) * rh; }

    // ---------- images ----------
    function loadImg(url) {
      if (!url) return null;
      if (imgs[url]) return imgs[url];
      var im = new Image();
      im.onload = function () { im._ok = true; dirtyA = true; wake(); };
      im.onerror = function () { im._bad = true; };
      im.src = url;
      imgs[url] = im;
      return im;
    }
    function currentImg() { var u = S.dark ? (opts.imgDark || opts.imgLight) : (opts.imgLight || opts.imgDark); return loadImg(u); }

    // ---------- sizing ----------
    function resize() {
      var cw = container.clientWidth, ch = container.clientHeight;
      if (!cw) return;
      if (ch < 40 || autoH) { ch = Math.round(cw / aspect); container.style.height = ch + "px"; autoH = true; }
      dpr = Math.min(2, root.devicePixelRatio || 1);
      W = cw; H = ch;
      [cA, cB, cC].forEach(function (c) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); });
      if (W / H > aspect) { rh = H; rw = H * aspect; } else { rw = W; rh = W / aspect; }
      rx = (W - rw) / 2; ry = (H - rh) / 2;
      var ow = Math.max(8, Math.ceil(rw / 3)), oh = Math.max(8, Math.ceil(rh / 3));
      off.width = ow; off.height = oh;
      initParticles();
      curKey = "";
      dirtyA = dirtyB = dirtyC = true;
      placeRects = null;
      wake();
    }

    // ---------- grid frames ----------
    function gridInfo() {
      var g = S.grid; if (!g) return null;
      if (g._info) return g._info;
      var nx = g.nx || g.lons.length, ny = g.ny || g.lats.length;
      g._info = {
        nx: nx, ny: ny, lon0: g.lons[0], lat0: g.lats[0],
        dlon: (g.lons[nx - 1] - g.lons[0]) / (nx - 1), dlat: (g.lats[ny - 1] - g.lats[0]) / (ny - 1),
        nt: g.times.length, stepH: g.stepH || 3
      };
      return g._info;
    }
    function frameCount() { return S.grid ? S.grid.times.length : 0; }
    function blend(arr, i0, i1, w, out) {
      var n = out.length, o0 = i0 * n, o1 = i1 * n;
      if (!arr) { out.fill(0); return out; }
      if (w < 1e-3 || i0 === i1) { for (var k = 0; k < n; k++) out[k] = arr[o0 + k]; return out; }
      for (var q = 0; q < n; q++) out[q] = arr[o0 + q] * (1 - w) + arr[o1 + q] * w;
      return out;
    }
    function ensureCur() {
      var gi = gridInfo(); if (!gi) return null;
      var key = S.pos.toFixed(3) + "|" + S.grid.times.length;
      if (key === curKey && cur) return cur;
      var n = gi.nx * gi.ny, i0 = Math.floor(S.pos), i1 = Math.min(i0 + 1, gi.nt - 1), w = S.pos - i0;
      if (i0 >= gi.nt - 1) { i0 = i1 = gi.nt - 1; w = 0; }
      if (!cur || cur.n !== n) {
        cur = { n: n, rate: new Float32Array(n), t850: new Float32Array(n), t2m: new Float32Array(n), u: new Float32Array(n), v: new Float32Array(n), mslp: new Float32Array(n), cloud: new Float32Array(n), spd: new Float32Array(n), hasMslp: false, hasT2m: false };
      }
      var F = S.grid.fields;
      blend(F.precip, i0, i1, w, cur.rate);
      for (var k = 0; k < n; k++) cur.rate[k] = Math.max(0, cur.rate[k] / gi.stepH);
      blend(F.t850, i0, i1, w, cur.t850);
      if (F.t2m) { blend(F.t2m, i0, i1, w, cur.t2m); cur.hasT2m = true; } else { for (k = 0; k < n; k++) cur.t2m[k] = cur.t850[k] + 3; cur.hasT2m = false; }
      blend(F.u850, i0, i1, w, cur.u); blend(F.v850, i0, i1, w, cur.v);
      for (k = 0; k < n; k++) cur.spd[k] = Math.sqrt(cur.u[k] * cur.u[k] + cur.v[k] * cur.v[k]);
      if (F.mslp) { blend(F.mslp, i0, i1, w, cur.mslp); cur.hasMslp = true; } else cur.hasMslp = false;
      blend(F.cloud, i0, i1, w, cur.cloud);
      cur.isoCache = null;
      curKey = key;
      return cur;
    }
    // bilinear sample of a coarse array at lon/lat; null if outside grid extent
    function sampleC(arr, lon, lat) {
      var gi = gridInfo(); if (!gi) return null;
      var gx = (lon - gi.lon0) / gi.dlon, gy = (lat - gi.lat0) / gi.dlat;
      if (gx < -0.5 || gy < -0.5 || gx > gi.nx - 0.5 || gy > gi.ny - 0.5) return null;
      gx = clamp(gx, 0, gi.nx - 1.0001); gy = clamp(gy, 0, gi.ny - 1.0001);
      var i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, o = j * gi.nx + i;
      return (arr[o] * (1 - fx) + arr[o + 1] * fx) * (1 - fy) + (arr[o + gi.nx] * (1 - fx) + arr[o + gi.nx + 1] * fx) * fy;
    }

    // ---------- flow ----------
    var flowOut = [0, 0];
    function flowAt(lon, lat) {
      if (S.flow) {
        var r = S.flow(lon, lat, Math.round(S.pos));
        return r || flowOut;
      }
      var c = cur || ensureCur();
      if (!c) { flowOut[0] = flowOut[1] = 0; return flowOut; }
      var u = sampleC(c.u, lon, lat), v = sampleC(c.v, lon, lat);
      flowOut[0] = u === null ? 0 : u; flowOut[1] = v === null ? 0 : v;
      return flowOut;
    }
    // 'speed scale': metres of apparent movement per (m/s * s)
    function speedScale() {
      var frac = kind === "local" ? 0.14 : 0.0625; // map widths per second at 20 m/s
      return frac * (east - west) * M_PER_DEG * cosMid / 20;
    }

    // ---------- particles ----------
    var P = { n: 0, lon: null, lat: null, age: null, max: null };
    function respawn(i) {
      P.lon[i] = west + Math.random() * (east - west);
      P.lat[i] = south + Math.random() * (north - south);
      P.age[i] = Math.random() * 0.5;
      P.max[i] = 1.0 + Math.random() * 1.8;
    }
    function initParticles() {
      var n = clamp(Math.round(rw * rh / 1800), 300, 2500);
      P.n = n; P.lon = new Float32Array(n); P.lat = new Float32Array(n); P.age = new Float32Array(n); P.max = new Float32Array(n);
      for (var i = 0; i < n; i++) { respawn(i); P.age[i] = Math.random() * P.max[i]; }
      gC.setTransform(1, 0, 0, 1, 0, 0); gC.clearRect(0, 0, cC.width, cC.height);
    }
    var fadeCount = 0;
    function stepParticles(dt) {
      var p = pal(), sc = speedScale(), i;
      gC.setTransform(1, 0, 0, 1, 0, 0);
      gC.globalCompositeOperation = "destination-out";
      fadeCount++;
      gC.fillStyle = "rgba(0,0,0," + (fadeCount % 5 === 0 ? 0.32 : 0.10) + ")";
      gC.fillRect(0, 0, cC.width, cC.height);
      gC.globalCompositeOperation = "source-over";
      gC.setTransform(dpr, 0, 0, dpr, 0, 0);
      gC.strokeStyle = "rgba(" + p.inkRGB + "," + (S.dark ? 0.55 : 0.55) + ")";
      gC.lineWidth = 1.15; gC.lineCap = "round";
      gC.beginPath();
      var lonA = P.lon, latA = P.lat;
      for (i = 0; i < P.n; i++) {
        var lon = lonA[i], lat = latA[i];
        P.age[i] += dt;
        if (P.age[i] > P.max[i]) { respawn(i); continue; }
        var f = flowAt(lon, lat), u = f[0], v = f[1];
        if (u !== u || v !== v) { respawn(i); continue; }
        var nlon = lon + u * sc * dt / (M_PER_DEG * Math.cos(lat * Math.PI / 180));
        var nlat = lat + v * sc * dt / 110540;
        if (nlon < west || nlon > east || nlat < south || nlat > north) { respawn(i); continue; }
        gC.moveTo(px(lon), py(lat)); gC.lineTo(px(nlon), py(nlat));
        lonA[i] = nlon; latA[i] = nlat;
      }
      gC.stroke();
    }
    function drawArrows() {
      var p = pal(), step = 34, x, y;
      gC.setTransform(1, 0, 0, 1, 0, 0); gC.clearRect(0, 0, cC.width, cC.height);
      gC.setTransform(dpr, 0, 0, dpr, 0, 0);
      gC.strokeStyle = "rgba(" + p.inkRGB + ",0.55)"; gC.fillStyle = gC.strokeStyle; gC.lineWidth = 1.2; gC.lineCap = "round";
      for (y = ry + step / 2; y < ry + rh; y += step) {
        for (x = rx + step / 2; x < rx + rw; x += step) {
          var lon = west + (x - rx) / rw * (east - west), lat = north - (y - ry) / rh * (north - south);
          var f = flowAt(lon, lat), u = f[0], v = f[1], sp = Math.sqrt(u * u + v * v);
          if (sp < 0.5) continue;
          var L = clamp(6 + sp * 0.9, 7, 26), dx = u / sp, dy = -v / sp;
          var x0 = x - dx * L / 2, y0 = y - dy * L / 2, x1 = x + dx * L / 2, y1 = y + dy * L / 2;
          gC.beginPath(); gC.moveTo(x0, y0); gC.lineTo(x1, y1); gC.stroke();
          gC.beginPath(); gC.moveTo(x1, y1);
          gC.lineTo(x1 - dx * 5 + dy * 3, y1 - dy * 5 - dx * 3); gC.lineTo(x1 - dx * 5 - dy * 3, y1 - dy * 5 + dx * 3); gC.closePath(); gC.fill();
        }
      }
    }

    // ---------- field rendering ----------
    function renderModelField(gi, c) {
      var ow = off.width, oh = off.height, img = gOff.createImageData(ow, oh), d = img.data;
      var layer = S.layer, x, y, o = 0;
      var colI = new Int32Array(ow), colF = new Float32Array(ow), colOK = new Uint8Array(ow);
      for (x = 0; x < ow; x++) {
        var lon = west + (x + 0.5) / ow * (east - west), gx = (lon - gi.lon0) / gi.dlon;
        colOK[x] = gx >= -0.5 && gx <= gi.nx - 0.5 ? 1 : 0;
        gx = clamp(gx, 0, gi.nx - 1.0001); colI[x] = gx | 0; colF[x] = gx - (gx | 0);
      }
      var tc = [0, 0, 0, 0], veil = hex(S.dark ? "#e8edf2" : "#5a6470");
      var scale = S.field ? 0.6 : 1, nx = gi.nx;
      for (y = 0; y < oh; y++) {
        var lat = north - (y + 0.5) / oh * (north - south), gy = (lat - gi.lat0) / gi.dlat, rowOK = gy >= -0.5 && gy <= gi.ny - 0.5;
        gy = clamp(gy, 0, gi.ny - 1.0001);
        var j = gy | 0, fy = gy - j, r0 = j * nx, r1 = r0 + nx;
        for (x = 0; x < ow; x++, o += 4) {
          if (!rowOK || !colOK[x]) continue;
          var i = colI[x], fx = colF[x], w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          if (layer === "precip") {
            var rate = c.rate[r0 + i] * w00 + c.rate[r0 + i + 1] * w10 + c.rate[r1 + i] * w01 + c.rate[r1 + i + 1] * w11;
            if (rate < 0.1) continue;
            var t850 = c.t850[r0 + i] * w00 + c.t850[r0 + i + 1] * w10 + c.t850[r1 + i] * w01 + c.t850[r1 + i + 1] * w11;
            var t2 = c.t2m[r0 + i] * w00 + c.t2m[r0 + i + 1] * w10 + c.t2m[r1 + i] * w01 + c.t2m[r1 + i + 1] * w11;
            var ty = precipType(t850, t2), L = ty === 0 ? LUTS.snow : ty === 1 ? LUTS.mix : LUTS.rain, k = lutIndex(rate, RATE_MAX) * 4;
            d[o] = L[k]; d[o + 1] = L[k + 1]; d[o + 2] = L[k + 2]; d[o + 3] = L[k + 3] * scale;
          } else if (layer === "temp") {
            var tt = c.t850[r0 + i] * w00 + c.t850[r0 + i + 1] * w10 + c.t850[r1 + i] * w01 + c.t850[r1 + i + 1] * w11;
            tempColor(tt, tc); d[o] = tc[0]; d[o + 1] = tc[1]; d[o + 2] = tc[2]; d[o + 3] = tc[3];
          } else if (layer === "wind") {
            var sp = c.spd[r0 + i] * w00 + c.spd[r0 + i + 1] * w10 + c.spd[r1 + i] * w01 + c.spd[r1 + i + 1] * w11;
            var kw = lutIndex(sp, 25) * 4; // 25 m/s ~ 56 mph
            d[o] = LUTS.wind[kw]; d[o + 1] = LUTS.wind[kw + 1]; d[o + 2] = LUTS.wind[kw + 2]; d[o + 3] = LUTS.wind[kw + 3];
          } else if (layer === "clouds") {
            var cl = c.cloud[r0 + i] * w00 + c.cloud[r0 + i + 1] * w10 + c.cloud[r1 + i] * w01 + c.cloud[r1 + i + 1] * w11;
            d[o] = veil[0]; d[o + 1] = veil[1]; d[o + 2] = veil[2]; d[o + 3] = clamp(cl / 100, 0, 1) * (S.dark ? 150 : 175) * (cl > 20 ? 1 : cl / 20);
          }
        }
      }
      gOff.putImageData(img, 0, 0);
    }
    function overlayAlpha(scale) { return scale; }
    function renderOverlay(fl) {
      // render field into its own bbox rectangle
      var x0 = px(fl.west), x1 = px(fl.east), y0 = py(fl.north), y1 = py(fl.south);
      var ow = Math.max(4, Math.ceil((x1 - x0) / 3)), oh = Math.max(4, Math.ceil((y1 - y0) / 3));
      offO.width = ow; offO.height = oh;
      var img = gOffO.createImageData(ow, oh), d = img.data, o = 0, x, y;
      var vals = fl.values, n = fl.nx * fl.ny, frame = Math.round(S.pos);
      if (Array.isArray(vals)) vals = vals[clamp(frame, 0, vals.length - 1)];
      if (!vals) return null;
      var sc = fl.scale || "snow", LUT, vmax;
      if (sc === "snow") { LUT = LUTS.snow; vmax = RATE_MAX; }
      else if (sc === "precip") { LUT = LUTS.rain; vmax = RATE_MAX; }
      else if (sc === "loading") { LUT = LUTS.loading; vmax = 1; }
      else { LUT = LUTS.snow; vmax = RATE_MAX; }
      var lo = fl.vmin > 0 && fl.vmax > fl.vmin ? fl.vmin : 0; // optional floor: stretch the ramp over [vmin, vmax]
      var mult = fl.vmax ? (vmax / (fl.vmax - lo)) : (sc === "snow" ? 1.2 : 1); // cm/step: 1 cm ~ 1.2 on the ramp scale
      for (y = 0; y < oh; y++) {
        var gy = clamp((y + 0.5) / oh * (fl.ny - 1), 0, fl.ny - 1.0001), j = gy | 0, fy = gy - j;
        for (x = 0; x < ow; x++, o += 4) {
          var gx = clamp((x + 0.5) / ow * (fl.nx - 1), 0, fl.nx - 1.0001), i = gx | 0, fx = gx - i, q = j * fl.nx + i;
          var v = (vals[q] * (1 - fx) + vals[q + 1] * fx) * (1 - fy) + (vals[q + fl.nx] * (1 - fx) + vals[q + fl.nx + 1] * fx) * fy;
          var thr = sc === "loading" ? 0.05 : 0.1;
          if (lo) { if (!(v >= 0.25)) continue; v = Math.max(thr, (v - lo) * mult); }
          else v *= mult;
          if (!(v >= thr)) continue;
          var k = lutIndex(v, vmax) * 4;
          d[o] = LUT[k]; d[o + 1] = LUT[k + 1]; d[o + 2] = LUT[k + 2]; d[o + 3] = LUT[k + 3];
        }
      }
      gOffO.putImageData(img, 0, 0);
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    // ---------- text with halo ----------
    function halo(g, text, x, y, color, haloCol, w) {
      g.lineWidth = w || 3; g.strokeStyle = haloCol; g.lineJoin = "round"; g.strokeText(text, x, y);
      g.fillStyle = color; g.fillText(text, x, y);
    }
    function hit(r) {
      for (var i = 0; i < placeRects.length; i++) {
        var q = placeRects[i];
        if (r.x < q.x + q.w && r.x + r.w > q.x && r.y < q.y + q.h && r.y + r.h > q.y) return true;
      }
      for (i = 0; i < placedBoxes.length; i++) {
        var z = placedBoxes[i];
        if (r.x < z.x + z.w && r.x + r.w > z.x && r.y < z.y + z.h && r.y + r.h > z.y) return true;
      }
      return false;
    }
    function inRect(r) { return r.x >= rx + 2 && r.y >= ry + 2 && r.x + r.w <= rx + rw - 2 && r.y + r.h <= ry + rh - 2; }

    // ---------- draw A ----------
    function gridToXY(gi, k, X, Y) { // upsampled index -> screen
      return [px(gi.lon0 + X / k * gi.dlon), py(gi.lat0 + Y / k * gi.dlat)];
    }
    function drawContourSet(g, gi, up, k, levels, style, labelFn) {
      // style: {color, width, dash, widthFn}; labelFn(level)->string or null
      var p = pal(), labels = [];
      levels.forEach(function (L) {
        var segs = contour(up.a, up.nx, up.ny, L);
        if (!segs.length) return;
        g.beginPath();
        for (var s = 0; s < segs.length; s += 4) {
          var a = gridToXY(gi, k, segs[s], segs[s + 1]), b = gridToXY(gi, k, segs[s + 2], segs[s + 3]);
          g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
        }
        g.lineWidth = style.widthFn ? style.widthFn(L) : style.width;
        g.strokeStyle = style.color; g.setLineDash(style.dash || []); g.stroke(); g.setLineDash([]);
        if (labelFn && labelFn(L)) {
          // candidate: segment midpoints, prefer interior and spaced from other labels
          var cand = [];
          for (s = 0; s < segs.length; s += 4) {
            var m = gridToXY(gi, k, (segs[s] + segs[s + 2]) / 2, (segs[s + 1] + segs[s + 3]) / 2);
            if (m[0] > rx + 24 && m[0] < rx + rw - 24 && m[1] > ry + 12 && m[1] < ry + rh - 12) cand.push(m);
          }
          labels.push({ L: L, cand: cand });
        }
      });
      return labels;
    }
    function placeContourLabels(g, labels, text, color, minGap, maxPer, font) {
      var p = pal(), placedPts = [];
      g.font = font; g.textAlign = "center"; g.textBaseline = "middle";
      labels.forEach(function (lb) {
        var n = 0, cand = lb.cand, step = Math.max(1, Math.floor(cand.length / 6));
        for (var ci = Math.floor(cand.length / 3); ci < cand.length + Math.floor(cand.length / 3) && n < maxPer; ci += step) {
          var m = cand[ci % cand.length];
          var tx = text(lb.L), tw = g.measureText(tx).width + 4, r = { x: m[0] - tw / 2, y: m[1] - 6, w: tw, h: 12 };
          var ok = inRect(r) && !hit(r);
          for (var q = 0; ok && q < placedPts.length; q++) { if (Math.abs(placedPts[q][0] - m[0]) < minGap && Math.abs(placedPts[q][1] - m[1]) < minGap * 0.5) ok = false; }
          if (!ok) continue;
          // knock out line behind the label
          g.save(); g.globalAlpha = 0.85; g.fillStyle = p.ground; g.fillRect(r.x, r.y + 1, r.w, r.h - 2); g.restore();
          g.fillStyle = color; g.fillText(tx, m[0], m[1] + 0.5);
          placedBoxes.push(r); placedPts.push(m); n++;
        }
      });
    }

    function trackPos(t) {
      var tr = S.track; if (!tr || !tr.length) return null;
      if (t < tr[0].t - 6 * 3600e3 || t > tr[tr.length - 1].t + 6 * 3600e3) return null;
      if (t <= tr[0].t) return tr[0];
      for (var i = 0; i < tr.length - 1; i++) {
        if (t <= tr[i + 1].t) {
          var w = (t - tr[i].t) / Math.max(1, tr[i + 1].t - tr[i].t);
          return { t: t, lat: mix(tr[i].lat, tr[i + 1].lat, w), lon: mix(tr[i].lon, tr[i + 1].lon, w), p: mix(tr[i].p, tr[i + 1].p, w) };
        }
      }
      return tr[tr.length - 1];
    }
    function curTime() {
      var g = S.grid; if (!g) return null;
      var i0 = Math.floor(S.pos), i1 = Math.min(i0 + 1, g.times.length - 1);
      return mix(g.times[i0], g.times[i1], S.pos - i0);
    }

    function drawA() {
      var p = pal(), g = gA;
      if (!placeRects) layoutPlaces();
      placedBoxes = [];
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cA.width, cA.height);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.fillStyle = p.ground; g.fillRect(rx, ry, rw, rh);
      var im = currentImg();
      if (im && im._ok) { g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high"; g.drawImage(im, rx, ry, rw, rh); }
      g.save(); g.beginPath(); g.rect(rx, ry, rw, rh); g.clip();
      var gi = gridInfo(), c = gi ? ensureCur() : null;
      if (c && S.layer !== "none") {
        renderModelField(gi, c);
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
        g.drawImage(off, 0, 0, off.width, off.height, rx, ry, rw, rh);
      }
      if (S.field && (S.layer === "precip" || S.layer === "none")) {
        var rc = renderOverlay(S.field);
        if (rc) { g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high"; g.drawImage(offO, 0, 0, offO.width, offO.height, rc.x, rc.y, rc.w, rc.h); }
      }
      if (c && S.layer !== "none") {
        var showIso = S.layer === "precip" || S.layer === "temp";
        if (showIso) {
          var up = upsample(c.t850, gi.nx, gi.ny, 4);
          var lb = drawContourSet(g, gi, up, 4, [0], { color: p.iso, width: 1.8, dash: [7, 4] }, function () { return true; });
          g.save(); placeContourLabels(g, lb, function () { return "0\u00B0C 850 mb"; }, p.iso, 220, 2, "600 10.5px system-ui,sans-serif"); g.restore();
        }
      }
      if (c && c.hasMslp) {
        if (!c.isoCache) {
          var ups = upsample(c.mslp, gi.nx, gi.ny, 4), mn = 1e9, mx = -1e9;
          for (var q = 0; q < c.mslp.length; q++) { mn = Math.min(mn, c.mslp[q]); mx = Math.max(mx, c.mslp[q]); }
          var lv = []; for (var l = Math.ceil(mn / 4) * 4; l <= mx; l += 4) lv.push(l);
          c.isoCache = { up: ups, levels: lv };
        }
        var ic = c.isoCache;
        var isoCol = "rgba(" + p.inkRGB + ",0.42)";
        var lbs = drawContourSet(g, gi, ic.up, 4, ic.levels, { color: isoCol, widthFn: function (L) { return L % 20 === 0 ? 1.25 : 0.8; } }, function () { return true; });
        placeContourLabels(g, lbs, function (L) { return String(Math.round(L)); }, "rgba(" + p.inkRGB + ",0.78)", 90, 2, "10px system-ui,sans-serif");
      }
      drawTrack(g, p);
      g.restore();
      dirtyA = false;
    }

    function drawTrack(g, p) {
      var tr = S.track; if (!tr || !tr.length) return;
      var now = curTime(), i;
      // lines
      g.lineJoin = "round"; g.lineCap = "round";
      var past = [], fut = [];
      tr.forEach(function (q) { (now === null || q.t <= now ? past : fut).push(q); });
      var here = now !== null ? trackPos(now) : null;
      function path(arr, extra) {
        if (extra) arr = arr.concat(extra);
        if (arr.length < 1) return;
        g.beginPath(); arr.forEach(function (q, k) { if (k === 0) g.moveTo(px(q.lon), py(q.lat)); else g.lineTo(px(q.lon), py(q.lat)); });
      }
      var col = p.low;
      // halo then line
      [{ w: 4.2, c: S.dark ? "rgba(20,24,29,0.7)" : "rgba(255,255,255,0.8)" }, { w: 2, c: col }].forEach(function (st) {
        g.strokeStyle = st.c; g.lineWidth = st.w;
        g.setLineDash([]);
        path(past, here ? [here] : null); if (past.length || here) g.stroke();
        g.setLineDash([6, 5]);
        path(here ? [here].concat(fut) : fut, null); if ((here ? 1 : 0) + fut.length > 1) g.stroke();
        g.setLineDash([]);
      });
      // 6-hourly dots
      var six = 6 * 3600e3, dots = tr.filter(function (q) { return q.t % six === 0; });
      if (dots.length < 2 && tr.length > 1) { var stepN = Math.max(1, Math.round(six / Math.max(1, (tr[tr.length - 1].t - tr[0].t) / (tr.length - 1)))); dots = tr.filter(function (q, k) { return k % stepN === 0; }); }
      g.font = "600 10px system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "middle";
      dots.forEach(function (q) {
        var x = px(q.lon), y = py(q.lat);
        if (x < rx || x > rx + rw || y < ry || y > ry + rh) return;
        g.beginPath(); g.arc(x, y, 3, 0, 6.2832); g.fillStyle = p.ground; g.fill(); g.lineWidth = 1.6; g.strokeStyle = col; g.setLineDash([]); g.stroke();
        var tx = timeLabel(q.t), tw = g.measureText(tx).width + 2;
        var cands = [[x + 6, y - 9], [x + 6, y + 9], [x - tw - 6, y - 9], [x - tw - 6, y + 9]];
        for (var k = 0; k < cands.length; k++) {
          var r = { x: cands[k][0], y: cands[k][1] - 6, w: tw, h: 12 };
          if (inRect(r) && !hit(r)) { halo(g, tx, r.x, cands[k][1], col, S.dark ? "rgba(20,24,29,0.85)" : "rgba(255,255,255,0.9)", 3); placedBoxes.push(r); break; }
        }
      });
      // L marker
      if (here) {
        var x = px(here.lon), y = py(here.lat);
        if (x > rx - 10 && x < rx + rw + 10 && y > ry - 10 && y < ry + rh + 10) {
          g.beginPath(); g.arc(x, y, 12, 0, 6.2832); g.fillStyle = S.dark ? "rgba(20,24,29,0.55)" : "rgba(255,255,255,0.65)"; g.fill();
          g.lineWidth = 1.8; g.strokeStyle = col; g.stroke();
          g.font = "800 15px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = col; g.fillText("L", x, y + 0.5);
          if (here.p) {
            g.font = "600 10px system-ui,sans-serif"; halo(g, String(Math.round(here.p)), x, y + 21, col, S.dark ? "rgba(20,24,29,0.85)" : "rgba(255,255,255,0.9)", 3);
          }
          placedBoxes.push({ x: x - 13, y: y - 13, w: 26, h: 36 });
        }
      }
    }

    // ---------- places & B layer ----------
    var KIND_RANK = { peak: 0, town: 1, notch: 2, ravine: 3, station: 4 };
    function layoutPlaces() {
      placeRects = []; placedBoxes = [];
      var g = gB; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      var fs = kind === "local" ? 12 : 11;
      var list = [], out = [];
      (S.markers || []).forEach(function (m) { list.push({ mk: true, lat: m.lat, lon: m.lon, name: m.label || "", kind: m.kind || "marker", prio: -1 }); });
      places.forEach(function (pl) {
        var sc = pl.scale || "both";
        if (sc !== "both" && sc !== kind) return;
        if (pl.lat < south || pl.lat > north || pl.lon < west || pl.lon > east) return;
        list.push({ lat: pl.lat, lon: pl.lon, name: pl.name, kind: pl.kind, elev: pl.elev_ft || 0, prio: KIND_RANK[pl.kind] === undefined ? 5 : KIND_RANK[pl.kind] });
      });
      list.sort(function (a, b) { return a.prio - b.prio || (b.elev || 0) - (a.elev || 0); });
      list.forEach(function (pl) {
        var x = px(pl.lon), y = py(pl.lat), sz = pl.mk ? 5 : 4.5;
        var marker = { x: x - sz - 1, y: y - sz - 1, w: 2 * sz + 2, h: 2 * sz + 2 };
        if (hit(marker)) return;
        var italic = pl.kind === "notch" || pl.kind === "ravine";
        g.font = (italic ? "italic " : (pl.kind === "peak" || pl.mk ? "600 " : "")) + (italic || pl.kind === "station" ? fs - 1 : fs) + "px system-ui,sans-serif";
        var txt = pl.name + (pl.kind === "peak" && kind === "local" && pl.elev ? " " + Math.round(pl.elev).toLocaleString("en-US") + "'" : "");
        var tw = g.measureText(txt).width, th = fs + 2, placed = null;
        if (txt) {
          var cands = [[x + sz + 3, y - th / 2], [x - sz - 3 - tw, y - th / 2], [x - tw / 2, y - sz - th - 1], [x - tw / 2, y + sz + 2]];
          for (var k = 0; k < cands.length; k++) {
            var r = { x: cands[k][0] - 1, y: cands[k][1], w: tw + 2, h: th };
            if (inRect(r) && !hit(r)) { placed = r; placed.tx = cands[k][0]; placed.ty = cands[k][1] + th / 2 + 0.5; break; }
          }
        }
        if (!placed && !pl.mk && pl.kind !== "peak") return;
        if (!placed && pl.kind === "peak" && txt) { /* unlabelled peak: skip to keep it clean */ return; }
        placeRects.push(marker);
        if (placed) placeRects.push(placed);
        out.push({ x: x, y: y, sz: sz, pl: pl, txt: txt, placed: placed, font: g.font });
      });
      layoutPlaces.out = out;
    }
    function drawB() {
      var p = pal(), g = gB, i;
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cB.width, cB.height); g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.save(); g.beginPath(); g.rect(rx, ry, rw, rh); g.clip();
      function drawLines(arr, style, dash, width) {
        if (!arr) return;
        g.beginPath();
        arr.forEach(function (ln) { for (var k = 0; k < ln.length; k++) { var X = px(ln[k][0]), Y = py(ln[k][1]); if (k === 0) g.moveTo(X, Y); else g.lineTo(X, Y); } });
        g.strokeStyle = style; g.lineWidth = width; g.setLineDash(dash); g.stroke(); g.setLineDash([]);
      }
      g.lineJoin = "round";
      drawLines(lines.states, "rgba(" + p.inkRGB + ",0.25)", [5, 4], 0.9);
      drawLines(lines.coast, "rgba(" + p.inkRGB + ",0.30)", [], 0.9);
      drawLines(lines.lakes, "rgba(" + p.inkRGB + ",0.30)", [], 0.8);
      g.restore();
      placeRects = null; layoutPlaces();
      var halo_c = S.dark ? "rgba(20,24,29,0.9)" : "rgba(255,255,255,0.92)", ink = p.ink;
      (layoutPlaces.out || []).forEach(function (o) {
        var x = o.x, y = o.y, sz = o.sz, k = o.pl.kind;
        g.lineWidth = 1.3;
        if (o.pl.mk) {
          g.beginPath(); g.arc(x, y, 5, 0, 6.2832); g.fillStyle = "#e8590c"; g.fill(); g.strokeStyle = S.dark ? "#14181d" : "#fff"; g.lineWidth = 1.8; g.stroke();
        } else if (k === "peak") {
          g.beginPath(); g.moveTo(x, y - sz); g.lineTo(x + sz, y + sz * 0.8); g.lineTo(x - sz, y + sz * 0.8); g.closePath();
          g.fillStyle = ink; g.strokeStyle = halo_c; g.lineWidth = 1.2; g.stroke(); g.fill();
        } else if (k === "town") {
          g.beginPath(); g.arc(x, y, 3, 0, 6.2832); g.fillStyle = ink; g.strokeStyle = halo_c; g.lineWidth = 1.2; g.stroke(); g.fill();
        } else if (k === "station") {
          g.fillStyle = ink; g.strokeStyle = halo_c; g.lineWidth = 1.2; g.strokeRect(x - 3, y - 3, 6, 6); g.fillRect(x - 3, y - 3, 6, 6);
        } else {
          // notch / ravine: perpendicular tick
          g.strokeStyle = halo_c; g.lineWidth = 3.2; g.beginPath(); g.moveTo(x - 4, y + 3); g.lineTo(x + 4, y + 3); g.moveTo(x, y + 3); g.lineTo(x, y - 4); g.stroke();
          g.strokeStyle = ink; g.lineWidth = 1.4; g.beginPath(); g.moveTo(x - 4, y + 3); g.lineTo(x + 4, y + 3); g.moveTo(x, y + 3); g.lineTo(x, y - 4); g.stroke();
        }
        if (o.placed) {
          g.font = o.font; g.textAlign = "left"; g.textBaseline = "middle";
          halo(g, o.txt, o.placed.tx, o.placed.ty, o.pl.mk ? "#e8590c" : ink, halo_c, 3);
        }
      });
      // north arrow (top-right of map rect)
      var nx = rx + rw - 18, ny = ry + 30;
      g.fillStyle = "rgba(" + p.inkRGB + ",0.75)"; g.strokeStyle = halo_c; g.lineWidth = 2.4;
      g.beginPath(); g.moveTo(nx, ny - 14); g.lineTo(nx + 5, ny + 2); g.lineTo(nx, ny - 2); g.lineTo(nx - 5, ny + 2); g.closePath(); g.stroke(); g.fill();
      g.font = "700 11px system-ui,sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; halo(g, "N", nx, ny - 22, ink, halo_c, 3);
      // scale bar (bottom-left)
      var kmPerPx = (M_PER_DEG * cosMid * (east - west) / rw) / 1000;
      function nice(maxKm) { var a = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500], b = a[0]; for (var q = 0; q < a.length; q++) if (a[q] <= maxKm) b = a[q]; return b; }
      var targetPx = Math.min(110, rw * 0.28);
      var km = nice(targetPx * kmPerPx), mi = nice(targetPx * kmPerPx / 1.609344);
      var kx = km / kmPerPx, mx = mi * 1.609344 / kmPerPx, bx = rx + 12, by = ry + rh - 16;
      g.strokeStyle = halo_c; g.lineWidth = 4; g.lineCap = "butt";
      function sb(len, y, txt) {
        g.strokeStyle = halo_c; g.lineWidth = 4.5; g.beginPath(); g.moveTo(bx, y - 3); g.lineTo(bx, y); g.lineTo(bx + len, y); g.lineTo(bx + len, y - 3); g.stroke();
        g.strokeStyle = ink; g.lineWidth = 1.5; g.beginPath(); g.moveTo(bx, y - 3); g.lineTo(bx, y); g.lineTo(bx + len, y); g.lineTo(bx + len, y - 3); g.stroke();
        g.font = "600 10px system-ui,sans-serif"; g.textAlign = "left"; g.textBaseline = "bottom"; halo(g, txt, bx + len + 5, y + 4, ink, halo_c, 3);
      }
      sb(kx, by - 12, km + " km"); sb(mx, by, mi + " mi");
      dirtyB = false;
      dirtyA = true; // labels in A avoid placeRects
    }

    // ---------- hover ----------
    var elevData = null;
    function elevAt(lon, lat) {
      if (!geo.elev_b64) return null;
      if (!elevData) {
        try {
          var bin = atob(geo.elev_b64), buf = new Uint8Array(bin.length), k;
          for (k = 0; k < bin.length; k++) buf[k] = bin.charCodeAt(k);
          var dv = new DataView(buf.buffer); elevData = new Int16Array(bin.length >> 1);
          for (k = 0; k < elevData.length; k++) elevData[k] = dv.getInt16(k * 2, true);
        } catch (e) { elevData = false; }
      }
      if (!elevData) return null;
      var nx = geo.nx, ny = geo.ny;
      var gx = clamp((lon - west) / (east - west) * nx - 0.5, 0, nx - 1.0001), gy = clamp((north - lat) / (north - south) * ny - 0.5, 0, ny - 1.0001);
      var i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, o = j * nx + i;
      return Math.round((elevData[o] * (1 - fx) + elevData[o + 1] * fx) * (1 - fy) + (elevData[o + nx] * (1 - fx) + elevData[o + nx + 1] * fx) * fy);
    }
    function valuesAt(lon, lat) {
      var c = S.grid ? ensureCur() : null, v = { precipRate: null, type: null, t850: null, wind: null, windDir: null, mslp: null, t2m: null, cloud: null };
      if (c) {
        v.precipRate = sampleC(c.rate, lon, lat);
        v.t850 = sampleC(c.t850, lon, lat);
        v.t2m = sampleC(c.t2m, lon, lat);
        var u = sampleC(c.u, lon, lat), w = sampleC(c.v, lon, lat);
        if (u !== null) { v.wind = Math.sqrt(u * u + w * w); v.windDir = (Math.atan2(-u, -w) * 180 / Math.PI + 360) % 360; }
        if (c.hasMslp) v.mslp = sampleC(c.mslp, lon, lat);
        v.cloud = sampleC(c.cloud, lon, lat);
        if (v.t850 !== null) v.type = v.precipRate !== null && v.precipRate < 0.1 ? "none" : TYPE_NAMES[precipType(v.t850, v.t2m)];
      }
      if (S.field) {
        var fl = S.field, vals = Array.isArray(fl.values) ? fl.values[clamp(Math.round(S.pos), 0, fl.values.length - 1)] : fl.values;
        if (vals && lon >= fl.west && lon <= fl.east && lat >= fl.south && lat <= fl.north) {
          var gx = clamp((lon - fl.west) / (fl.east - fl.west) * (fl.nx - 1), 0, fl.nx - 1.0001), gy = clamp((fl.north - lat) / (fl.north - fl.south) * (fl.ny - 1), 0, fl.ny - 1.0001);
          var i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, q = j * fl.nx + i;
          v.field = (vals[q] * (1 - fx) + vals[q + 1] * fx) * (1 - fy) + (vals[q + fl.nx] * (1 - fx) + vals[q + fl.nx + 1] * fx) * fy;
          v.fieldScale = fl.scale;
        }
      }
      return v;
    }
    var hoverPending = null;
    function onMove(ev) {
      if (!S.hoverCbs.length) return;
      var b = container.getBoundingClientRect(), x = ev.clientX - b.left, y = ev.clientY - b.top;
      if (x < rx || x > rx + rw || y < ry || y > ry + rh) { fireHover(null); return; }
      var lon = west + (x - rx) / rw * (east - west), lat = north - (y - ry) / rh * (north - south);
      fireHover({ lon: lon, lat: lat, elev_m: elevAt(lon, lat), values: valuesAt(lon, lat), x: x, y: y });
    }
    function fireHover(o) { S.hoverCbs.forEach(function (cb) { try { cb(o); } catch (e) { console.error(e); } }); }
    function onLeave() { fireHover(null); }
    container.addEventListener("pointermove", onMove);
    container.addEventListener("pointerleave", onLeave);
    container.addEventListener("pointercancel", onLeave);

    // ---------- loop ----------
    function needsLoop() {
      return visible && !document.hidden && (S.playing || dirtyA || dirtyB || dirtyC || !S.reduced);
    }
    function wake() { if (!raf && !S.destroyed && needsLoop()) { lastT = 0; raf = requestAnimationFrame(tick); } }
    function emitFrame() {
      var f = Math.round(S.pos);
      if (f !== S.lastIntFrame) { S.lastIntFrame = f; S.frameCbs.forEach(function (cb) { try { cb(f); } catch (e) { console.error(e); } }); }
    }
    function tick(ts) {
      raf = 0;
      if (S.destroyed || !W) { if (!S.destroyed && W === 0) { raf = requestAnimationFrame(tick); } return; }
      var dt = lastT ? Math.min(0.05, (ts - lastT) / 1000) : 0.016; lastT = ts;
      var nf = frameCount();
      if (S.playing && nf > 1) {
        S.pos += dt * 1000 / S.msPerFrame;
        if (S.pos >= nf - 1) S.pos = 0;
        emitFrame();
        if (ts - lastADraw > 66) dirtyA = true;
      }
      if (dirtyB) { drawB(); }
      if (dirtyA) { drawA(); lastADraw = ts; dirtyC = true; }
      if (S.reduced) { if (dirtyC) { drawArrows(); dirtyC = false; } }
      else if (S.layer !== "none") { stepParticles(dt); dirtyC = false; }
      else { gC.setTransform(1, 0, 0, 1, 0, 0); gC.clearRect(0, 0, cC.width, cC.height); }
      if (needsLoop()) raf = requestAnimationFrame(tick);
    }

    // ---------- observers ----------
    var ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(function () { resize(); }) : null;
    if (ro) ro.observe(container); else root.addEventListener("resize", resize);
    var io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(function (es) {
      visible = es[es.length - 1].isIntersecting; if (visible) wake();
    }) : null;
    if (io) io.observe(container);
    function onVis() { if (!document.hidden) wake(); }
    document.addEventListener("visibilitychange", onVis);
    function themeChanged() {
      var d = isDark(); if (d === S.dark) return;
      S.dark = d; curKey = ""; dirtyA = dirtyB = dirtyC = true; initParticles(); wake();
    }
    var mo = new MutationObserver(themeChanged); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    function mqDark() { themeChanged(); }
    function mqRM() { S.reduced = !!MQ_RM.matches; gC.setTransform(1, 0, 0, 1, 0, 0); gC.clearRect(0, 0, cC.width, cC.height); dirtyC = true; wake(); }
    if (MQ_DARK && MQ_DARK.addEventListener) MQ_DARK.addEventListener("change", mqDark);
    if (MQ_RM && MQ_RM.addEventListener) MQ_RM.addEventListener("change", mqRM);

    S.dark = isDark();
    currentImg();
    resize();

    // ---------- public API ----------
    var api = {
      setGrid: function (g) {
        S.grid = g; if (g) g._info = null; cur = null; curKey = "";
        S.pos = clamp(S.pos, 0, Math.max(0, frameCount() - 1));
        dirtyA = dirtyC = true; wake();
      },
      setField: function (f) { S.field = f || null; dirtyA = true; wake(); },
      setLayer: function (n) { S.layer = n || "precip"; curKey = ""; dirtyA = dirtyC = true; if (S.layer === "none") { gC.setTransform(1, 0, 0, 1, 0, 0); gC.clearRect(0, 0, cC.width, cC.height); } wake(); },
      setFrame: function (i) {
        S.pos = clamp(+i || 0, 0, Math.max(0, frameCount() - 1)); dirtyA = dirtyC = true; emitFrame(); wake();
      },
      onFrame: function (cb) { S.frameCbs.push(cb); return function () { S.frameCbs = S.frameCbs.filter(function (x) { return x !== cb; }); }; },
      setFlow: function (fn) { S.flow = fn || null; dirtyC = true; wake(); },
      setTrack: function (lows) { S.track = (lows || []).slice().sort(function (a, b) { return a.t - b.t; }); dirtyA = true; wake(); },
      setMarkers: function (m) { S.markers = m || []; dirtyB = true; wake(); },
      play: function (ms) { S.msPerFrame = ms || 600; S.playing = true; if (S.pos >= frameCount() - 1) S.pos = 0; wake(); },
      pause: function () { S.playing = false; S.pos = Math.round(S.pos); dirtyA = dirtyC = true; emitFrame(); wake(); },
      onHover: function (cb) { S.hoverCbs.push(cb); },
      legendHTML: function () { return LEGENDS[S.layer] || LEGENDS.none; },
      valuesAt: valuesAt,
      destroy: function () {
        S.destroyed = true; if (raf) cancelAnimationFrame(raf);
        if (ro) ro.disconnect(); else root.removeEventListener("resize", resize);
        if (io) io.disconnect(); mo.disconnect();
        document.removeEventListener("visibilitychange", onVis);
        if (MQ_DARK && MQ_DARK.removeEventListener) MQ_DARK.removeEventListener("change", mqDark);
        if (MQ_RM && MQ_RM.removeEventListener) MQ_RM.removeEventListener("change", mqRM);
        container.removeEventListener("pointermove", onMove); container.removeEventListener("pointerleave", onLeave); container.removeEventListener("pointercancel", onLeave);
        [cA, cB, cC].forEach(function (c) { if (c.parentNode) c.parentNode.removeChild(c); });
      }
    };
    Object.defineProperty(api, "frame", { get: function () { return Math.round(S.pos); } });
    Object.defineProperty(api, "frameCount", { get: frameCount });
    Object.defineProperty(api, "playing", { get: function () { return S.playing; } });
    Object.defineProperty(api, "time", { get: function () { return curTime(); } });
    Object.defineProperty(api, "layer", { get: function () { return S.layer; } });
    wake();
    return api;
  }

  var apiOut = { create: create, _contour: contour, _upsample: upsample, _precipType: precipType };
  if (typeof module !== "undefined" && module.exports) module.exports = apiOut; else root.StormMap = apiOut;
})(typeof window !== "undefined" ? window : globalThis);
