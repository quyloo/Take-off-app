// Core logic: terrain analysis + wind/snow event detection. No DOM. Runs in browser and node.
(function (root) {
  const DMAX = 100;          // m, upwind search distance for Sx (Winstral)
  const SEP = 60;            // m, upwind separation for the drift-line (break) index
  const SX_SAT = 20;         // deg, Sx at which loading saturates
  const SB_LINE = 15;        // deg, break index above which a drift line is drawn

  function decodeTerrain(t) {
    const bin = typeof atob === "function" ? atob(t.b64) : Buffer.from(t.b64, "base64").toString("binary");
    const n = t.nx * t.ny, z = new Float32Array(n);
    for (let i = 0; i < n; i++) z[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) / 10;
    const T = { ...t, z, n };
    delete T.b64;
    analyse(T);
    T.sxCache = {}; T.sbCache = {};
    return T;
  }

  function at(T, a, r, c) { // clamp-index
    r = r < 0 ? 0 : r >= T.ny ? T.ny - 1 : r; c = c < 0 ? 0 : c >= T.nx ? T.nx - 1 : c;
    return a[r * T.nx + c];
  }
  function bilinear(T, a, r, c) {
    const r0 = Math.floor(r), c0 = Math.floor(c), fr = r - r0, fc = c - c0;
    return (at(T, a, r0, c0) * (1 - fc) + at(T, a, r0, c0 + 1) * fc) * (1 - fr) +
           (at(T, a, r0 + 1, c0) * (1 - fc) + at(T, a, r0 + 1, c0 + 1) * fc) * fr;
  }

  function analyse(T) {
    const { nx, ny, res, z } = T;
    T.slope = new Float32Array(T.n); T.aspect = new Float32Array(T.n); T.shade = new Float32Array(T.n);
    const az = 315 * Math.PI / 180, alt = 40 * Math.PI / 180;
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      const dzdx = (at(T, z, r, c + 1) - at(T, z, r, c - 1)) / (2 * res);   // east
      const dzdn = (at(T, z, r - 1, c) - at(T, z, r + 1, c)) / (2 * res);   // north
      const s = Math.atan(Math.hypot(dzdx, dzdn));
      const asp = Math.atan2(-dzdx, -dzdn);                                 // downhill compass bearing
      T.slope[i] = s * 180 / Math.PI;
      T.aspect[i] = ((asp * 180 / Math.PI) + 360) % 360;
      T.shade[i] = Math.max(0, Math.sin(alt) * Math.cos(s) + Math.cos(alt) * Math.sin(s) * Math.cos(az - asp));
    }
  }

  // Winstral Sx: max upwind horizon angle. + sheltered (loads), - exposed (scours).
  function sx(T, dirFrom) {
    const key = Math.round(dirFrom / 10) * 10 % 360;
    if (T.sxCache[key]) return T.sxCache[key];
    const { nx, ny, res, z } = T, out = new Float32Array(T.n).fill(-Math.PI / 2);
    const a = key * Math.PI / 180, dc = Math.sin(a), dr = -Math.cos(a);
    for (let d = res; d <= DMAX; d += res) {
      const sr = dr * d / res, sc = dc * d / res;
      const fr0 = Math.floor(sr), fc0 = Math.floor(sc), fr = sr - fr0, fc = sc - fc0;
      const w00 = (1 - fr) * (1 - fc), w01 = (1 - fr) * fc, w10 = fr * (1 - fc), w11 = fr * fc;
      const ny1 = ny - 1, nx1 = nx - 1;
      for (let r = 0; r < ny; r++) {
        let ra = r + fr0, rb = ra + 1;
        ra = ra < 0 ? 0 : ra > ny1 ? ny1 : ra; rb = rb < 0 ? 0 : rb > ny1 ? ny1 : rb;
        const oa = ra * nx, ob = rb * nx, row = r * nx;
        for (let c = 0; c < nx; c++) {
          let ca = c + fc0, cb = ca + 1;
          ca = ca < 0 ? 0 : ca > nx1 ? nx1 : ca; cb = cb < 0 ? 0 : cb > nx1 ? nx1 : cb;
          const zu = z[oa + ca] * w00 + z[oa + cb] * w01 + z[ob + ca] * w10 + z[ob + cb] * w11;
          const i = row + c, ang = Math.atan((zu - z[i]) / d);
          if (ang > out[i]) out[i] = ang;
        }
      }
    }
    for (let i = 0; i < T.n; i++) out[i] *= 57.29578;
    return (T.sxCache[key] = out);
  }

  // Break index: Sx here minus Sx a short way upwind. High where the ground drops away
  // behind a rollover or ridge crest: the lines where cornices and drifts form.
  function sb(T, dirFrom) {
    const key = Math.round(dirFrom / 10) * 10 % 360;
    if (T.sbCache[key]) return T.sbCache[key];
    const S = sx(T, key), { nx, ny, res } = T, out = new Float32Array(T.n);
    const a = key * Math.PI / 180, sr = -Math.cos(a) * SEP / res, sc = Math.sin(a) * SEP / res;
    for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) {
      const i = r * nx + c;
      out[i] = S[i] - bilinear(T, S, r + sr, c + sc);
    }
    return (T.sbCache[key] = out);
  }

  // ---------- weather ----------
  function parseCsv(text) {
    const lines = text.trim().split(/\r?\n/), head = lines[0].split(",");
    const ix = k => head.indexOf(k);
    const iv = ix("valid"), it = ix("tmpf"), id = ix("drct"), is = ix("sknt"), iw = ix("wxcodes");
    const obs = [];
    for (const ln of lines.slice(1)) {
      const f = ln.split(",");
      if (f.length < head.length) continue;
      const t = Date.parse(f[iv].replace(" ", "T") + ":00Z");
      const num = v => (v === "M" || v === "" || v == null ? null : +v);
      const o = { t, tmpf: num(f[it]), dir: num(f[id]), kt: num(f[is]), wx: f[iw] === "M" ? "" : (f[iw] || "") };
      if (!isNaN(t)) obs.push(o);
    }
    obs.sort((a, b) => a.t - b.t);
    return obs.filter((o, i) => i === 0 || o.t !== obs[i - 1].t);
  }

  function newSnow(wx) {
    for (let tok of wx.split(/\s+/)) {
      tok = tok.replace(/^[-+]/, "").replace(/^VC/, "");
      if (/^(BL|DR)/.test(tok)) continue;
      if (/(SN|SG|GS|PL)/.test(tok)) return true;
    }
    return false;
  }
  const blowing = wx => /(BL|DR)SN/.test(wx);

  function angDiff(a, b) { return Math.abs(((a - b + 540) % 360) - 180); }

  /**
   * Turn hourly obs into loading hours and grouped events.
   * opts: {start, end (ms), memoryH, thresholdKt, ignoreSnow}
   */
  function analyseWeather(obs, opts) {
    const { start, end, memoryH = 24, thresholdKt = 15, ignoreSnow = false } = opts;
    let lastSnow = -Infinity;
    const hours = [];
    for (const o of obs) {
      if (newSnow(o.wx)) lastSnow = o.t;
      if (o.t < start || o.t > end) continue;
      const fresh = o.t - lastSnow <= memoryH * 3600e3;
      const cold = o.tmpf == null || o.tmpf <= 34;
      const avail = ignoreSnow || ((fresh || blowing(o.wx)) && cold);
      const okWind = o.dir != null && o.kt != null && o.kt > 0;
      const w = avail && okWind ? Math.min(1, Math.max(0, (o.kt - thresholdKt) / (60 - thresholdKt))) : 0;
      hours.push({ ...o, snowing: newSnow(o.wx), blowing: blowing(o.wx), avail, w, event: -1 });
    }
    // group loading hours into events: split on >6 h gaps or a sustained >50 deg wind shift
    const events = [];
    let cur = null;
    const load = hours.filter(h => h.w > 0);
    load.forEach((h, k) => {
      let split = !cur || h.t - cur.end > 6 * 3600e3;
      if (!split && cur) {
        const m = meanDir(cur), nxt = load[k + 1];
        if (angDiff(h.dir, m) > 50 && (!nxt || angDiff(nxt.dir, m) > 50)) split = true;
      }
      if (split) { cur = { start: h.t, end: h.t, hours: [], sx: 0, sy: 0, wsum: 0, ktsum: 0 }; events.push(cur); }
      cur.hours.push(h); cur.end = h.t;
      cur.sx += h.w * Math.sin(h.dir * Math.PI / 180); cur.sy += h.w * Math.cos(h.dir * Math.PI / 180);
      cur.wsum += h.w; cur.ktsum += h.kt;
      h.event = events.length - 1;
    });
    events.forEach(e => {
      e.dir = meanDir(e); e.meanKt = e.ktsum / e.hours.length; e.n = e.hours.length;
      e.snowHours = e.hours.filter(h => h.snowing).length;
    });
    return { hours, events };
  }
  function meanDir(e) { return ((Math.atan2(e.sx, e.sy) * 180 / Math.PI) + 360) % 360; }

  function compass(d) {
    const n = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];
    return n[Math.round(d / 22.5) % 16];
  }

  // Loading map for one event: sum over its hours of shelter (Sx) plus drift-line bonus.
  function eventLoad(T, ev) {
    const L = new Float32Array(T.n), bins = {};
    for (const h of ev.hours) { const k = Math.round(h.dir / 10) * 10 % 360; bins[k] = (bins[k] || 0) + h.w; }
    for (const k in bins) {
      const S = sx(T, +k), B = sb(T, +k), w = bins[k];
      for (let i = 0; i < T.n; i++) {
        const s = S[i] > 4 ? Math.min(S[i] - 4, SX_SAT - 4) / (SX_SAT - 4) : 0;
        const b = B[i] > 4 ? Math.min(B[i] - 4, 14) / 14 : 0;
        L[i] += w * (0.5 * s + 0.8 * b);
      }
    }
    return L;
  }
  function driftLines(T, ev) {
    const B = sb(T, ev.dir), S = sx(T, ev.dir), m = new Uint8Array(T.n);
    for (let i = 0; i < T.n; i++) m[i] = B[i] > SB_LINE && S[i] > 0 && T.slope[i] > 25 ? 1 : 0;
    return m;
  }
  function percentile(arr, p) {
    const v = Array.from(arr).filter(x => x > 0).sort((a, b) => a - b);
    return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : 1;
  }

  const api = { decodeTerrain, sx, sb, parseCsv, analyseWeather, eventLoad, driftLines, percentile, compass, newSnow, angDiff };
  if (typeof module !== "undefined") module.exports = api; else root.Core = api;
})(typeof window !== "undefined" ? window : globalThis);
