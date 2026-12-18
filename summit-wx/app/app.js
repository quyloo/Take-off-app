/* app.js: the page. Loads data (live through the Firecrawl connector, else the saved snapshot),
 * derives the blend, the mountain model and the verdict, and renders the tabs.
 * Depends on: Plotly, TERRAIN, Core, Cond, GEO, Oro, Models, Src, StormMap, Ravines. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const TZ = "America/New_York";
  const U = Models.U;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = u => (typeof u === "string" && /^https:\/\//.test(u.trim()) ? u.trim() : null);
  const isNum = v => typeof v === "number" && isFinite(v);
  const r0 = v => (isNum(v) ? String(Math.round(v)) : "–");
  const inch = cm => (isNum(cm) ? U.cmToIn(cm) : null);
  function fmtIn(cm, unit) {
    const v = inch(cm); if (v == null) return "–";
    const s = v < 0.05 ? "0" : v < 9.95 ? v.toFixed(1).replace(/\.0$/, "") : String(Math.round(v));
    return unit === false ? s : s + (unit || "″");
  }
  const fmtF = c => (isNum(c) ? Math.round(U.cToF(c)) + "°F" : "–");
  const mph = ms => (isNum(ms) ? Math.round(U.msToMph(ms)) : null);
  const compass = d => (isNum(d) ? U.compass(d) : "");
  const dtf = (o) => new Intl.DateTimeFormat("en-US", Object.assign({ timeZone: TZ }, o));
  const F_DAY = dtf({ weekday: "short" }), F_DAYL = dtf({ weekday: "long" }), F_DT = dtf({ weekday: "short", hour: "numeric" }),
    F_DTM = dtf({ weekday: "short", hour: "numeric", minute: "2-digit" }), F_MD = dtf({ month: "short", day: "numeric" }),
    F_KEY = dtf({ year: "numeric", month: "2-digit", day: "2-digit" }), F_HM = dtf({ hour: "numeric", minute: "2-digit" });
  const dayKey = t => F_KEY.format(new Date(t));
  function ago(t) {
    if (!t) return ""; const m = Math.round((Date.now() - t) / 60e3);
    return m < 2 ? "just now" : m < 60 ? m + " min ago" : m < 48 * 60 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago";
  }
  // resolve a CSS colour variable (they use light-dark(), which Plotly can't read) to rgb()
  function cssVar(n) {
    const el = document.createElement("span");
    el.style.color = "var(" + n + ")"; el.style.display = "none";
    document.body.appendChild(el);
    const c = getComputedStyle(el).color; el.remove();
    return c;
  }
  const DANGER = { 1: ["Low", "#50B848", "#0e1a2b"], 2: ["Moderate", "#FFF200", "#0e1a2b"], 3: ["Considerable", "#F7941E", "#0e1a2b"], 4: ["High", "#ED1C24", "#fff"], 5: ["Extreme", "#231F20", "#fff"] };

  // ------------------------------------------------------------------ state
  const S = {
    raw: {}, at: {}, live: {}, err: {}, takenAt: null, now: Date.now(), mcp: null, D: null,
    cond: null, extraObs: [], tab: null, maps: {}, nowWin: 72, ensWin: 72, stormScale: "local", stormLayer: "precip",
  };
  const SNAP_OBS = window.SNAPSHOT_CSV ? Core.parseCsv(window.SNAPSHOT_CSV) : [];
  const CS = window.CONDITIONS_SNAPSHOT || {};
  S.cond = { cur: CS.cur, fc: CS.fc, mes: CS.mes, f6: Object.assign({}, CS.f6 || {}), live: {}, takenAt: CS.takenAt ? Date.parse(CS.takenAt) : null };

  // ------------------------------------------------------------------ derive
  function attempt(key, fn) {
    try { const v = fn(); delete S.err[key]; return v; } catch (e) { S.err[key] = String(e && e.message || e); console.warn(key, e); return null; }
  }
  function mergeObs() {
    const map = new Map();
    for (const o of SNAP_OBS) map.set(o.t, o);
    for (const o of S.extraObs) map.set(o.t, o);
    const D = S.D;
    if (D && D.iem && D.iem.MWN) for (const o of Src.toCoreRows(D.iem.MWN)) map.set(o.t, o);
    return [...map.values()].filter(o => isNum(o.t)).sort((a, b) => a.t - b.t);
  }
  function sumWin(hours, key, t0, t1) {
    let s = 0, any = false;
    for (const h of hours) if (h.t > t0 && h.t <= t1 && isNum(h[key])) { s += h[key]; any = true; }
    return any ? s : null;
  }
  function derive() {
    const raw = S.raw, now = S.now, D = { now };
    S.D = D;
    D.iem = attempt("iem", () => Src.parseIEM(raw.iem)) || {};
    D.obs = mergeObs();
    D.pt = attempt("point_summit", () => Models.parsePoint(raw.point_summit)[0]);
    if (D.pt) {
      D.ver = attempt("verify", () => Models.verify(D.pt, D.obs, { now }));
      D.bl = attempt("blend", () => Models.blend(D.pt, D.ver, { now }));
    }
    D.base = {};
    const bases = attempt("point_base", () => Models.parsePoint(raw.point_base)) || [];
    for (const b of bases) { const bl = attempt("blend_" + b.site, () => Models.blend(b, null, { now })); if (bl) D.base[b.site] = bl; }
    D.ens = attempt("ens", () => Models.parseEnsemble(raw.ens));
    D.gridR = attempt("grid_region", () => Models.parseGrid(raw.grid_region, "region"));
    D.gridL = attempt("grid_local", () => Models.parseGrid(raw.grid_local, "local"));
    D.lows = D.gridR ? attempt("track", () => Models.trackLows(D.gridR)) || [] : [];
    D.layer = attempt("mwac_layer", () => Src.parseMWACLayer(raw.mwac_layer));
    D.mwac = attempt("mwac_fc", () => Src.parseMWACForecast(raw.mwac_fc));
    D.afd = attempt("afd", () => Src.parseAFD(raw.afd));
    D.nws = attempt("nws_fc", () => Src.parseNWSForecast(raw.nws_fc));
    D.alerts = (attempt("alerts", () => Src.parseAlerts(raw.alerts)) || []).filter(a => !a.expires || a.expires > now);
    const H = D.bl ? D.bl.hours : [];
    D.fut = H.filter(h => h.t > now);
    D.snow = { 24: sumWin(H, "snowCm", now, now + 24 * 3600e3), 72: sumWin(H, "snowCm", now, now + 72 * 3600e3), 168: sumWin(H, "snowCm", now, now + 168 * 3600e3) };
    D.ensStats = {};
    if (D.ens) for (const w of [24, 72, 168]) D.ensStats[w] = attempt("ens_" + w, () => Models.ensembleStats(D.ens, now, now + w * 3600e3));
    D.cur = H.find(h => h.t >= now - 1800e3) || H[0] || null;
    const next24 = D.fut.filter(h => h.t <= now + 24 * 3600e3 && isNum(h.windMs));
    D.peak24 = next24.reduce((a, h) => (!a || h.windMs > a.windMs ? h : a), null);
    D.danger = dangerInfo(D);
    D.events = rainOnSnow(D);
    return D;
  }
  function dangerInfo(D) {
    const m = D.mwac, z = D.layer && D.layer.zone;
    let level = null;
    if (m && m.hasDanger && isNum(m.dangerMax) && m.dangerMax > 0) level = m.dangerMax;
    else if (z && isNum(z.level) && z.level > 0) level = z.level;
    return { level, zone: z, product: m, offSeason: z ? z.offSeason : false };
  }
  // hours of rain at the summit (liquid falling as rain) in the next 7 days, grouped into events
  function rainOnSnow(D) {
    const ev = [];
    let cur = null;
    for (const h of D.fut) {
      const rain = isNum(h.precipMm) && isNum(h.snowFrac) ? h.precipMm * (1 - h.snowFrac) : 0;
      if (rain > 0.3) {
        if (!cur || h.t - cur.end > 6 * 3600e3) { cur = { start: h.t, end: h.t, mm: 0, tMax: h.tC }; ev.push(cur); }
        cur.end = h.t; cur.mm += rain; cur.tMax = Math.max(cur.tMax, h.tC);
      }
    }
    return ev.filter(e => e.mm >= 2);
  }

  // ------------------------------------------------------------------ the mountain model
  let PREP = null;
  function prep() {
    if (!PREP) PREP = Oro.prepare(GEO.local);
    return PREP;
  }
  // 3-hour steps of the summit blend between t0 and t1
  function stepsBetween(t0, t1) {
    const H = (S.D.bl ? S.D.bl.hours : []).filter(h => h.t > t0 && h.t <= t1 && isNum(h.precipMm));
    const out = [];
    for (let i = 0; i < H.length; i += 3) {
      const g = H.slice(i, i + 3);
      const p = g.reduce((a, h) => a + h.precipMm, 0) / g.length;
      out.push({ hours: g.length, Pmodel: p, lv: g[Math.floor(g.length / 2)].lv, t: g[0].t });
    }
    return out;
  }
  const ACC = {};
  function stormTotal(win) {
    const key = S.D.now + ":" + win;
    if (ACC[key]) return ACC[key];
    const P = prep();
    const res = Oro.accumulate(P, stepsBetween(S.D.now, S.D.now + win * 3600e3));
    return (ACC[key] = res);
  }
  // The linear terrain model alone gives the summit 2 to 3 times the model blend. Calibrate it:
  // anchor the summit to the blend, and pick how strongly snow varies from place to place
  // (exponent beta) so the valley sites land near their own elevation blends.
  //   calibrated(x) = blendSummit * (raw(x) / raw(summit)) ^ beta
  function calTotal(win) {
    const key = "cal:" + S.D.now + ":" + win;
    if (ACC[key]) return ACC[key];
    const D = S.D, P = prep(), res = stormTotal(win), raw = res.snow, SI = Models.SITES, t1 = D.now + win * 3600e3;
    const pv = s => Oro.pointValue(P, raw, s.lat, s.lon);
    const fS = pv(SI.summit), bS = D.bl ? sumWin(D.bl.hours, "snowCm", D.now, t1) : null;
    let beta = calBeta();
    const out = new Float32Array(raw.length);
    if (fS > 0.05 && isNum(bS)) {
      for (let i = 0; i < raw.length; i++) out[i] = raw[i] > 0 ? bS * Math.pow(raw[i] / fS, beta) : 0;
    } else out.set(raw);
    return (ACC[key] = { snow: out, raw, beta, modes: res.modes, rawSummit: fS, blendSummit: bS });
  }
  // fitted once per data load on the 72 h window, then used for every map
  function calBeta() {
    const key = "beta:" + S.D.now;
    if (ACC[key] != null) return ACC[key];
    const D = S.D, P = prep(), raw = stormTotal(72).snow, SI = Models.SITES, t1 = D.now + 72 * 3600e3;
    const pv = s => Oro.pointValue(P, raw, s.lat, s.lon);
    const fS = pv(SI.summit), bS = D.bl ? sumWin(D.bl.hours, "snowCm", D.now, t1) : null;
    let num = 0, den = 0;
    for (const id of ["hermit", "pinkham", "crawford"]) {
      const bl = D.base[id]; if (!bl || !(fS > 0.05) || !(bS > 0.05)) continue;
      const b = sumWin(bl.hours, "snowCm", D.now, t1), f = pv(SI[id]);
      if (!(b > 0.05) || !(f > 0.05)) continue;
      const x = Math.log(f / fS), y = Math.log(b / bS);
      num += x * y; den += x * x;
    }
    // keep at least some terrain signal: a fit near 0 would erase the mountain effect altogether
    const beta = den > 0.01 ? Math.min(1, Math.max(0.35, num / den)) : 0.5;
    return (ACC[key] = beta);
  }
  function lvAt(t) {
    const H = S.D.bl ? S.D.bl.hours : [];
    let best = null, bd = Infinity;
    for (const h of H) { const d = Math.abs(h.t - t); if (d < bd) { bd = d; best = h; } }
    return best;
  }
  const overlayBox = () => {
    const L = GEO.local;
    return { west: L.west + L.dlon / 2, east: L.east - L.dlon / 2, north: L.north - L.dlat / 2, south: L.south + L.dlat / 2, nx: L.nx, ny: L.ny };
  };

  // ------------------------------------------------------------------ header
  function setStatus(text, live) {
    $("statusText").textContent = text;
    $("status").classList.toggle("live", !!live);
  }
  function statusLine() {
    const live = Object.keys(S.live).length;
    if (live) {
      const oldest = Math.min(...Object.values(S.live));
      setStatus("Live · updated " + ago(oldest), true);
    } else if (S.takenAt) {
      setStatus("Saved data from " + F_DTM.format(new Date(S.takenAt)) + (S.mcp ? "" : " · open in Claude with Firecrawl connected for live data"), false);
    }
  }
  function renderHeader() {
    const D = S.D, c = D.cur, cond = S.cond.cur;
    // verdict
    const v = verdict(D);
    $("verdict").textContent = v.head;
    $("verdictSub").textContent = v.sub;
    // summit now: prefer MWOBS current reading when fresh, else KMWN obs, else blend
    const lastObs = D.obs.length ? D.obs[D.obs.length - 1] : null;
    let tF = null, wMph = null, dir = null, when = "";
    if (cond && S.cond.live.cur) { tF = cond.temp; wMph = cond.windMph; dir = cond.dir; when = "Observatory, " + (cond.time || ""); }
    else if (lastObs && D.now - lastObs.t < 3 * 3600e3) { tF = lastObs.tmpf; wMph = isNum(lastObs.kt) ? lastObs.kt * 1.15078 : null; dir = lastObs.dir; when = "KMWN, " + F_HM.format(new Date(lastObs.t)); }
    else if (c) { tF = U.cToF(c.tC); wMph = U.msToMph(c.windMs); dir = c.dir; when = "Model estimate"; }
    const chill = isNum(tF) && isNum(wMph) ? U.windChillF(tF, wMph) : null;
    fig("fNow", isNum(tF) ? Math.round(tF) + "<small>°F</small>" : "–",
      (isNum(wMph) ? esc(compass(dir)) + " " + Math.round(wMph) + " mph" : "") + (isNum(chill) && chill < tF - 2 ? ", feels " + Math.round(chill) + "°" : "") + (when ? " · " + esc(when) : ""));
    const e72 = D.ensStats[72] && D.ensStats[72].pooled;
    fig("fSnow", isNum(D.snow[72]) ? fmtIn(D.snow[72], false) + "<small> in</small>" : "–",
      e72 && isNum(e72.p10) ? "Likely range " + fmtIn(e72.p10, false) + "–" + fmtIn(e72.p90, false) + " in" : "Blend of " + (D.cur ? D.cur.nModels : 0) + " models");
    const pk = D.peak24;
    fig("fWind", pk ? mph(pk.windMs) + "<small> mph</small>" : "–", pk ? esc(compass(pk.dir)) + ", gusts " + mph(pk.gustMs) + " · " + esc(F_DT.format(new Date(pk.t))) : "");
    const dg = D.danger;
    let dv = "–", ds = "";
    if (dg.level && DANGER[dg.level]) { const d = DANGER[dg.level]; dv = `<span class="danger" style="background:${d[1]};color:${d[2]}">${dg.level} · ${d[0]}</span>`; ds = "Mount Washington Avalanche Center"; }
    else if (dg.product) { dv = "No rating"; ds = dg.product.type === "summary" ? "Early-season summary posted" : "Check the bulletin"; }
    else if (dg.zone && dg.offSeason) { dv = "Off season"; }
    fig("fAv", dv, ds);
  }
  function fig(id, v, s) {
    const el = $(id);
    el.querySelector(".v").innerHTML = v;
    el.querySelector(".s").innerHTML = s || "&nbsp;";
  }
  function dayName(t) {
    const d0 = dayKey(S.D.now), d = dayKey(t);
    if (d === d0) return "today";
    if (d === dayKey(S.D.now + 86400e3)) return "tomorrow";
    return F_DAYL.format(new Date(t));
  }
  function verdict(D) {
    const s72 = D.snow[72], s7 = D.snow[168], pk = D.peak24;
    const parts = [];
    let head;
    const warn = D.alerts.find(a => /Warning/.test(a.event)) || D.alerts.find(a => /Watch|Advisory/.test(a.event));
    if (warn) head = warn.event;
    else if (isNum(s72) && U.cmToIn(s72) >= 0.5) {
      // when does most of it fall?
      let acc = 0, half = null;
      for (const h of D.fut) { if (h.t > D.now + 72 * 3600e3) break; acc += h.snowCm || 0; if (half == null && acc >= s72 / 2) half = h.t; }
      head = fmtIn(s72, " inches").replace(/^1 inches/, "1 inch") + " of new snow on the summit" + (half ? ", most of it " + dayName(half) : "");
    } else if (isNum(s7) && U.cmToIn(s7) >= 1) {
      const first = D.fut.find(h => h.t > D.now + 72 * 3600e3 && (h.snowCm || 0) > 0.2);
      head = "Quiet for three days, then " + fmtIn(s7 - (s72 || 0), " inches").replace(/^1 inches/, "1 inch") + " of snow" + (first ? " from " + dayName(first.t) : "");
    } else head = "Little or no new snow this week";
    if (pk && mph(pk.windMs) >= 50) parts.push("Summit winds reach " + mph(pk.windMs) + " mph " + (dayName(pk.t) === "today" ? "today" : dayName(pk.t)) + ", gusting " + mph(pk.gustMs) + ".");
    for (const e of D.events) { parts.push("Rain on the summit " + dayName(e.start) + " (about " + U.mmToIn(e.mm).toFixed(1) + " in), which can wet and weaken the snowpack."); break; }
    const km = D.afd && (D.afd.sections["key messages"] || D.afd.sections.synopsis);
    if (km && km[0] && parts.length < 2) parts.push("Forecasters: " + firstSentence(km[0]));
    return { head, sub: parts.join(" ") || "Models, summit observations and forecaster discussion are blended below." };
  }
  function firstSentence(p) {
    const t = String(p).replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim();
    const m = t.match(/^(.{20,220}?[.!?])(\s|$)/);
    return m ? m[1] : t.slice(0, 200) + (t.length > 200 ? "…" : "");
  }

  // ------------------------------------------------------------------ Now tab
  function renderNow() {
    renderWeek();
    renderAvCard();
    renderAlerts();
    renderBriefing();
    renderNowMap();
  }
  function seg(el, items, cur, on) {
    el.innerHTML = "";
    for (const [v, label] of items) {
      const b = document.createElement("button");
      b.textContent = label; b.className = v === cur ? "on" : ""; b.setAttribute("aria-pressed", v === cur);
      b.onclick = () => { [...el.children].forEach(x => { x.className = x === b ? "on" : ""; x.setAttribute("aria-pressed", x === b); }); on(v); };
      el.appendChild(b);
    }
  }
  const WINS = [[24, "24 h"], [48, "48 h"], [72, "3 days"], [168, "7 days"]];
  function renderNowMap() {
    seg($("nowWin"), WINS, S.nowWin, v => { S.nowWin = v; drawNowMap(); });
    drawNowMap();
  }
  function drawNowMap() {
    const D = S.D;
    if (!D.bl) { $("nowMapNote").textContent = "No model data to map."; return; }
    let m = S.maps.now;
    if (!m) {
      m = S.maps.now = StormMap.create($("nowMap"), { geo: GEO.local, imgLight: GEO.local.img, imgDark: GEO.local.img_dark, places: GEO.places, lines: GEO.lines, kind: "local" });
      m.setLayer("none");
      m.onHover(h => {
        const el = $("nowRead");
        if (!h || h.values.field == null) { el.hidden = true; return; }
        el.hidden = false;
        el.textContent = fmtIn(h.values.field) + " of snow" + (h.elev_m != null ? " · " + Math.round(U.mToFt(h.elev_m)).toLocaleString() + " ft" : "");
      });
      m.setMarkers(markerList());
    }
    const res = calTotal(S.nowWin);
    const vals = res.snow;
    // stretch the colours over the field's own range so the terrain pattern shows
    const sorted = Float32Array.from(vals).filter(v => v > 0.25).sort();
    const q = f => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] : 0);
    const vmax = Math.max(2.54, q(0.995), res.blendSummit || 0), lo = q(0.02);
    const vmin = lo > 1.27 && vmax - lo > 1.27 ? Math.floor(U.cmToIn(lo) * 2) / 2 * 2.54 : 0;
    m.setField(Object.assign(overlayBox(), { values: vals, scale: "snow", vmax, vmin }));
    $("nowLegend").innerHTML = `<div style="font-weight:600;margin-bottom:4px">Snow, next ${esc(WINS.find(w => w[0] === S.nowWin)[1])}</div>
      <div style="height:10px;border-radius:5px;background:linear-gradient(90deg,#cfe8ff,#4f8fe0,#3346b5,#7a2fb8)"></div>
      <div style="display:flex;justify-content:space-between"><span>${vmin ? fmtIn(vmin) + " or less" : "trace"}</span><span>${fmtIn(vmax)}</span></div>`;
    const P = prep(), pv = (lat, lon) => Oro.pointValue(P, vals, lat, lon);
    const S0 = Models.SITES, sm = pv(S0.summit.lat, S0.summit.lon), pk = pv(S0.pinkham.lat, S0.pinkham.lon), cr = pv(S0.crawford.lat, S0.crawford.lon);
    $("nowMapNote").textContent = "Summit " + fmtIn(sm) + ", Pinkham Notch " + fmtIn(pk) + ", Crawford Notch " + fmtIn(cr) +
      ". The summit matches the model blend; the terrain model spreads it by slope, height and exposure to the wind.";
    const mode = res.modes.filter(x => x !== "dry").length;
    $("nowMapLede").textContent = mode ? "Forecast snowfall over the White Mountains at 500 m detail. The models' snow is redistributed by a model of air rising over the terrain." : "No precipitation in the blend for this window.";
  }
  function markerList() {
    return [{ lat: Models.SITES.summit.lat, lon: Models.SITES.summit.lon, label: "Mt Washington", kind: "you" }];
  }
  function dayRows() {
    const D = S.D, out = [];
    const all = { summit: D.bl ? D.bl.hours : [] };
    for (const k in D.base) all[k] = D.base[k].hours;
    for (let d = 0; d < 7; d++) {
      const key = dayKey(D.now + d * 86400e3);
      const row = { key, t: null };
      for (const site in all) {
        const hs = all[site].filter(h => h.t > D.now && dayKey(h.t - 1) === key);
        if (!hs.length) continue;
        row.t = row.t || hs[0].t;
        const snow = hs.reduce((a, h) => a + (h.snowCm || 0), 0), liq = hs.reduce((a, h) => a + (h.precipMm || 0), 0);
        const rain = hs.reduce((a, h) => a + (isNum(h.precipMm) && isNum(h.snowFrac) ? h.precipMm * (1 - h.snowFrac) : 0), 0);
        const ts = hs.map(h => h.tC).filter(isNum), ws = hs.map(h => h.windMs).filter(isNum), gs = hs.map(h => h.gustMs).filter(isNum);
        row[site] = { snow, liq, rain, hi: ts.length ? Math.max(...ts) : null, lo: ts.length ? Math.min(...ts) : null, wind: ws.length ? Math.max(...ws) : null, gust: gs.length ? Math.max(...gs) : null };
      }
      if (row.t) out.push(row);
    }
    return out;
  }
  function wxWord(r) {
    if (!r) return "";
    if (r.liq < 0.5) return "Dry";
    if (r.rain > 0.6 * r.liq) return "Rain";
    if (r.rain > 0.15 * r.liq) return "Mix";
    return "Snow";
  }
  function renderWeek() {
    const rows = dayRows(), D = S.D;
    const mx = Math.max(1, ...rows.map(r => (r.summit ? U.cmToIn(r.summit.snow) : 0)));
    const sites = [["hermit", "Hermit Lake"], ["pinkham", "Pinkham"], ["crawford", "Crawford"]].filter(s => rows.some(r => r[s[0]]));
    $("week").innerHTML = `<thead><tr><th>Day</th><th>Summit snow</th><th>Temp</th><th>Wind (gust)</th>${sites.map(s => `<th>${s[1]}</th>`).join("")}</tr></thead><tbody>` +
      rows.map(r => {
        const s = r.summit;
        const w = s ? wxWord(s) : "";
        const bar = s ? `<span class="daybar" style="width:${Math.round(40 * U.cmToIn(s.snow) / mx)}px"></span>` : "";
        return `<tr><td><b>${esc(dayKey(r.t) === dayKey(D.now) ? "Today" : F_DAY.format(new Date(r.t)))}</b>&nbsp;<span class="muted">${esc(F_MD.format(new Date(r.t)).replace(/^\w+ /, ""))}</span></td>
          <td>${s ? fmtIn(s.snow) + bar + (w === "Rain" || w === "Mix" ? ` <span class="tag warn">${w}</span>` : "") : "–"}</td>
          <td>${s ? r0(U.cToF(s.hi)) + "° / " + r0(U.cToF(s.lo)) + "°" : "–"}</td>
          <td>${s && isNum(s.wind) ? mph(s.wind) + " (" + mph(s.gust) + ") mph" : "–"}</td>
          ${sites.map(x => `<td>${r[x[0]] ? fmtIn(r[x[0]].snow) + (wxWord(r[x[0]]) === "Rain" ? " <span class='tag warn'>rain</span>" : "") : "–"}</td>`).join("")}</tr>`;
      }).join("") + "</tbody>";
  }
  function renderAvCard() {
    const D = S.D, dg = D.danger, m = D.mwac, z = dg.zone;
    let html = `<h3>Avalanche bulletin</h3>`;
    if (dg.level && DANGER[dg.level]) {
      html += dangerScale(dg.level);
    }
    if (m) {
      html += `<p class="note">${esc(m.type === "summary" ? "Summary" : "Forecast")} by ${esc(m.author || "MWAC")}, ${m.publishedMs ? esc(F_DTM.format(new Date(m.publishedMs))) : ""}</p>`;
      if (m.bottomLine) html += `<p>${esc(trimText(m.bottomLine, 360))}</p>`;
      if (m.problems && m.problems.length) html += `<p><b>Problems:</b> ${m.problems.map(p => esc(p.name)).join(", ")}</p>`;
    } else if (z && z.travelAdvice) html += `<p>${esc(trimText(z.travelAdvice, 360))}</p>`;
    else html += `<p class="empty">No bulletin loaded.</p>`;
    html += `<p><a href="#avalanche">Full bulletin and ravine wind loading</a></p>`;
    $("avCard").innerHTML = html;
  }
  function dangerScale(level) {
    return `<div class="dangerScale" role="img" aria-label="Danger level ${level} of 5">${[1, 2, 3, 4, 5].map(l => `<div class="${l === level ? "cur" : ""}" style="background:${DANGER[l][1]};color:${DANGER[l][2]}">${l} ${DANGER[l][0]}</div>`).join("")}</div>`;
  }
  function trimText(s, n) { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n).replace(/\s\S*$/, "") + "…" : s; }
  function renderAlerts() {
    const A = S.D.alerts, el = $("alertCard");
    if (!A.length) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<h3>Weather alerts</h3>` + A.map(a => `<p><span class="tag warn">${esc(a.event)}</span> ${esc(a.headline)}</p><details><summary>Details</summary><p class="note" style="white-space:pre-wrap">${esc(a.description)}</p>${a.instruction ? `<p class="note" style="white-space:pre-wrap">${esc(a.instruction)}</p>` : ""}</details>`).join("");
  }

  // ------------------------------------------------------------------ Claude briefing (sample)
  let SAMPLE = null, briefBusy = false;
  const BRIEF_KEY = "pr-brief-v1";
  function briefFacts() {
    const D = S.D, rows = dayRows();
    const e = D.ensStats[72] && D.ensStats[72].pooled, e7 = D.ensStats[168] && D.ensStats[168].pooled;
    const lines = [];
    lines.push("Now (US Eastern): " + F_DTM.format(new Date(D.now)));
    lines.push("Summit snow blend: next 24 h " + fmtIn(D.snow[24]) + ", 72 h " + fmtIn(D.snow[72]) + ", 7 days " + fmtIn(D.snow[168]) + ".");
    if (e) lines.push("Ensemble 72 h snow p10/p50/p90: " + fmtIn(e.p10) + "/" + fmtIn(e.p50) + "/" + fmtIn(e.p90) + "; chance over 6 in " + Math.round(100 * (e.prob["6"] || 0)) + "%.");
    if (e7) lines.push("Ensemble 7-day p10/p50/p90: " + fmtIn(e7.p10) + "/" + fmtIn(e7.p50) + "/" + fmtIn(e7.p90) + ".");
    for (const r of rows) {
      const s = r.summit; if (!s) continue;
      lines.push(F_DAY.format(new Date(r.t)) + ": summit " + wxWord(s) + ", snow " + fmtIn(s.snow) + ", rain " + U.mmToIn(s.rain).toFixed(2) + " in, temp " + r0(U.cToF(s.lo)) + " to " + r0(U.cToF(s.hi)) + " F, wind max " + mph(s.wind) + " mph gust " + mph(s.gust) + (r.pinkham ? "; Pinkham snow " + fmtIn(r.pinkham.snow) : ""));
    }
    const p = D.cur && D.cur.lv ? Oro.params(D.cur.lv) : null;
    if (p) lines.push("Flow now: from " + p.upslopeFace + " at " + Math.round(U.msToMph(p.U)) + " mph, Froude " + p.Fr.toFixed(2) + " (" + p.regime + ").");
    if (D.danger.level) lines.push("MWAC danger level " + D.danger.level + " (" + DANGER[D.danger.level][0] + ").");
    if (D.mwac && D.mwac.bottomLine) lines.push("MWAC bottom line: " + trimText(D.mwac.bottomLine, 500));
    const km = D.afd && D.afd.sections["key messages"];
    if (km) lines.push("NWS Gray key messages: " + trimText(km.join(" "), 700));
    if (S.cond.fc && S.cond.fc.summary) lines.push("Observatory higher-summits forecast: " + trimText(S.cond.fc.summary, 500));
    for (const a of D.alerts) lines.push("Alert: " + a.event + ": " + a.headline);
    return lines.join("\n");
  }
  function renderBriefing(text) {
    const el = $("brief");
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(BRIEF_KEY) || "null"); } catch (e) { saved = null; }
    const b = text || (saved && Date.now() - saved.at < 6 * 3600e3 ? saved : null);
    if (!SAMPLE) {
      el.innerHTML = `<h3>Briefing</h3><p class="muted">${esc(fallbackBrief())}</p>`;
      return;
    }
    let html = "";
    if (b && b.value) {
      html += `<div class="head">${esc(b.value.headline || "")}</div><ol>${(b.value.points || []).slice(0, 5).map(p => `<li>${esc(p)}</li>`).join("")}</ol>
        <p class="note">Written by Claude from the numbers on this page, ${esc(ago(b.at))}. It can be wrong: check the bulletin before you go.</p>`;
    } else html += `<h3>Briefing</h3><p class="muted">${esc(fallbackBrief())}</p>`;
    html += `<div class="row"><button id="briefBtn" class="${b ? "" : "primary"}">${b ? "Write a new briefing" : "Ask Claude for a plain-English briefing"}</button><span class="note" id="briefMsg"></span></div>`;
    el.innerHTML = html;
    $("briefBtn").onclick = writeBriefing;
  }
  function fallbackBrief() {
    const D = S.D, rows = dayRows(), wet = rows.find(r => r.summit && (wxWord(r.summit) === "Rain" || wxWord(r.summit) === "Mix"));
    const big = rows.reduce((a, r) => (r.summit && (!a || r.summit.snow > a.summit.snow) ? r : a), null);
    const bits = [];
    if (big && U.cmToIn(big.summit.snow) >= 1) bits.push("The snowiest day is " + F_DAYL.format(new Date(big.t)) + " with about " + fmtIn(big.summit.snow) + " at the summit.");
    if (wet) bits.push(F_DAYL.format(new Date(wet.t)) + " turns wet up high, with " + wxWord(wet.summit).toLowerCase() + " on the summit.");
    if (D.peak24) bits.push("Wind peaks near " + mph(D.peak24.windMs) + " mph in the next day.");
    return bits.join(" ") || "A quiet stretch: no significant snow, rain or wind in the blend.";
  }
  async function writeBriefing() {
    if (!SAMPLE || briefBusy) return;
    briefBusy = true;
    const btn = $("briefBtn"), msg = $("briefMsg");
    btn.disabled = true; msg.textContent = "Writing…";
    const prompt = "You are a mountain weather forecaster writing for backcountry skiers and hikers on Mount Washington, New Hampshire.\n" +
      "From ONLY the data below, write a short briefing. Use US units. Lead with what matters most for safety and snow. Do not invent numbers. " +
      "Mention the avalanche center's rating only as given; never give your own avalanche rating.\n" +
      "Return JSON: {\"headline\": string under 90 characters, \"points\": array of 3 to 5 strings, each one sentence under 160 characters}.\n\nDATA\n" + briefFacts();
    try {
      const value = await SAMPLE.json(prompt, { modelTier: "quick" });
      if (!value || typeof value.headline !== "string" || !Array.isArray(value.points)) throw { message: "The answer was not in the expected shape." };
      const rec = { at: Date.now(), value: { headline: value.headline, points: value.points.filter(p => typeof p === "string") } };
      try { localStorage.setItem(BRIEF_KEY, JSON.stringify(rec)); } catch (e) { /* storage off */ }
      briefBusy = false;
      renderBriefing(rec);
    } catch (e) {
      briefBusy = false;
      btn.disabled = false;
      if (e && e.code === "not_granted") { SAMPLE = null; renderBriefing(); return; }
      msg.textContent = e && e.code === "rate_limited" ? "Claude is busy. Try again in a few minutes." : "Couldn't write a briefing: " + (e && e.message || "unknown error");
    }
  }

  // ------------------------------------------------------------------ Storm tab
  function stormTimes() {
    const D = S.D, g = S.stormScale === "local" ? D.gridL : D.gridR;
    return g ? g.times : [];
  }
  function ensureStormMaps() {
    const D = S.D;
    if (!S.maps.region && D.gridR) {
      const el = document.createElement("div"); el.className = "map"; el.id = "stormMapR";
      $("stormMap").appendChild(el);
      const m = S.maps.region = StormMap.create(el, { geo: GEO.region, imgLight: GEO.region.img, imgDark: GEO.region.img_dark, places: GEO.places, lines: GEO.lines, kind: "region" });
      m.setGrid(D.gridR); m.setTrack(stormy(D.lows) ? D.lows : []); m.setMarkers(markerList());
      m.onHover(stormHover);
      m.onFrame(() => syncScrub());
    }
    if (!S.maps.local && D.gridL) {
      const el = document.createElement("div"); el.className = "map"; el.id = "stormMapL";
      $("stormMap").appendChild(el);
      const m = S.maps.local = StormMap.create(el, { geo: GEO.local, imgLight: GEO.local.img, imgDark: GEO.local.img_dark, places: GEO.places, lines: GEO.lines, kind: "local" });
      m.setGrid(D.gridL); m.setTrack(stormy(D.lows) ? D.lows : []); m.setMarkers(markerList());
      m.onHover(stormHover);
      m.onFrame(i => { localOverlay(i); syncScrub(); });
      m.setFlow(localFlow);
    }
  }
  // mountain-adjusted precipitation for one local frame: model field x Smith-Barstad fine/coarse ratio
  const LOC = { frames: {}, flows: {} };
  function localOverlay(i) {
    const m = S.maps.local, g = S.D.gridL;
    if (!m || !g) return;
    if (S.stormLayer !== "precip") { m.setField(null); return; }
    let f = LOC.frames[i];
    if (!f) {
      const P = prep(), h = lvAt(g.times[i]);
      const nx = g.nx, ny = g.ny, base = i * nx * ny, pr = g.fields.precip, step = g.stepH || 1;
      let sum = 0, n = 0;
      for (let k = 0; k < nx * ny; k++) { const v = pr[base + k]; if (isNum(v)) { sum += v; n++; } }
      const mean = n ? sum / n / step : 0;
      const L = GEO.local, out = new Float32Array(L.nx * L.ny), beta = calBeta();
      if (h && h.lv && mean >= 0.05) {
        const p = Oro.params(h.lv), ds = Oro.downscale(P, mean, p);
        for (let j = 0; j < L.ny; j++) {
          const lat = L.north - (j + 0.5) * L.dlat;
          const fy = Math.min(Math.max((g.lats[0] - lat) / g.dlat, 0), ny - 1.0001), j0 = fy | 0, ty = fy - j0;
          for (let ii = 0; ii < L.nx; ii++) {
            const lon = L.west + (ii + 0.5) * L.dlon;
            const fx = Math.min(Math.max((lon - g.lons[0]) / g.dlon, 0), nx - 1.0001), i0 = fx | 0, tx = fx - i0;
            const q = base + j0 * nx + i0;
            const a = pr[q], b = pr[q + 1], c = pr[q + nx], d = pr[q + nx + 1];
            const pg = isNum(a) && isNum(b) && isNum(c) && isNum(d) ? ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty) / step : mean;
            out[j * L.nx + ii] = Math.max(0, pg) * Math.pow(ds.field[j * L.nx + ii] / mean, beta);
          }
        }
      }
      const cold = h && isNum(h.lv && h.lv.t850) ? h.lv.t850 < 0.5 : true;
      f = LOC.frames[i] = { values: out, scale: cold ? "snow" : "precip" };
    }
    m.setField(Object.assign(overlayBox(), { values: f.values, scale: f.scale, vmax: 8 }));
  }
  function localFlow(lon, lat, frame) {
    const g = S.D.gridL; if (!g) return null;
    let fl = LOC.flows[frame];
    if (!fl) {
      const h = lvAt(g.times[Math.max(0, Math.min(g.times.length - 1, Math.round(frame)))]);
      if (!h || !h.lv) return null;
      fl = LOC.flows[frame] = Oro.flow(prep(), Oro.params(h.lv));
    }
    const L = GEO.local, i = Math.round((lon - L.west) / L.dlon - 0.5), j = Math.round((L.north - lat) / L.dlat - 0.5);
    if (i < 0 || j < 0 || i >= L.nx || j >= L.ny) return null;
    return [fl.u[j * L.nx + i], fl.v[j * L.nx + i]];
  }
  function stormHover(h) {
    const el = $("stormRead");
    if (!h) { el.hidden = true; return; }
    const v = h.values, bits = [];
    if (h.elev_m != null) bits.push(Math.round(U.mToFt(h.elev_m)).toLocaleString() + " ft");
    if (v.field != null && S.stormScale === "local" && S.stormLayer === "precip") bits.push((v.field < 0.05 ? "dry" : U.mmToIn(v.field).toFixed(2) + " in/h") + " mountain-adjusted");
    else if (v.precipRate != null) bits.push(v.precipRate < 0.05 ? "dry" : (v.type || "precip") + " " + U.mmToIn(v.precipRate).toFixed(2) + " in/h");
    if (isNum(v.t2m)) bits.push(Math.round(U.cToF(v.t2m)) + "°F at ground");
    if (isNum(v.wind)) bits.push(compass(v.windDir) + " " + Math.round(U.msToMph(v.wind)) + " mph at 5,000 ft");
    if (isNum(v.mslp)) bits.push(Math.round(v.mslp) + " hPa");
    el.textContent = bits.join(" · ");
    el.hidden = !bits.length;
  }
  function activeStorm() { return S.maps[S.stormScale]; }
  function syncScrub() {
    const m = activeStorm(); if (!m) return;
    const ts = stormTimes();
    $("scrub").max = Math.max(0, ts.length - 1);
    $("scrub").value = m.frame;
    $("when").textContent = isNum(m.time) ? F_DT.format(new Date(m.time)) : "–";
    if (!m.playing) $("play").textContent = "Play";
    renderRegime(m.time);
  }
  function frameNear(times, t) {
    let k = 0, bd = Infinity;
    times.forEach((x, i) => { const d = Math.abs(x - t); if (d < bd) { bd = d; k = i; } });
    return k;
  }
  function showStorm() {
    ensureStormMaps();
    const R = S.maps.region, L = S.maps.local;
    if (!R && !L) { $("stormMap").innerHTML = `<p class="empty" style="padding:20px">No map data loaded.</p>`; return; }
    if (S.stormScale === "local" && !L) S.stormScale = "region";
    if (S.stormScale === "region" && !R) S.stormScale = "local";
    const prev = S.maps[S.stormScale === "local" ? "region" : "local"];
    const t = prev && isNum(prev.time) ? prev.time : S.D.now;
    if (R) { R.container = R.container || $("stormMapR"); $("stormMapR").style.display = S.stormScale === "region" ? "" : "none"; }
    if (L) $("stormMapL").style.display = S.stormScale === "local" ? "" : "none";
    if (prev) prev.pause();
    const m = activeStorm();
    m.setLayer(S.stormLayer === "pressure" ? "none" : S.stormLayer);
    m.setFrame(frameNear(stormTimes(), t));
    if (S.stormScale === "local") localOverlay(m.frame); else m.setField(null);
    $("stormLegend").innerHTML = (S.stormScale === "local" && S.stormLayer === "precip" ? `<div class="note" style="margin-bottom:4px">Mountain-adjusted precipitation</div>` : "") + m.legendHTML();
    syncScrub();
    renderRegimeChart();
    renderTrack();
  }
  function renderStormControls() {
    seg($("stormScale"), [["region", "New England"], ["local", "White Mountains"]], S.stormScale, v => { S.stormScale = v; showStorm(); });
    seg($("stormLayer"), [["precip", "Precip"], ["temp", "Temperature"], ["wind", "Wind"], ["clouds", "Clouds"], ["pressure", "Pressure"]], S.stormLayer, v => { S.stormLayer = v; showStorm(); });
    $("scrub").oninput = () => { const m = activeStorm(); if (m) { m.pause(); m.setFrame(+$("scrub").value); } };
    $("play").onclick = () => {
      const m = activeStorm(); if (!m) return;
      if (m.playing) { m.pause(); $("play").textContent = "Play"; }
      else { m.play(S.stormScale === "local" ? 350 : 600); $("play").textContent = "Pause"; }
    };
  }
  const LEE_TOWNS = { E: "Pinkham Notch and Gorham", NE: "Jackson and Pinkham", SE: "Jefferson and Randolph", S: "the Northern Presidentials' north side", SW: "Randolph and Gorham",
    W: "Bretton Woods and Crawford Notch", NW: "Crawford Notch and Bartlett", N: "Jackson and Bartlett" };
  function regimeText(p) {
    const up = p.upslopeFace, lee = p.leeFace, wind = Math.round(U.msToMph(p.U));
    const moist = p.saturated ? "Moist air: clouds build on the " + up + "-facing slopes." : "Air aloft is fairly dry, so mountain snow is limited.";
    if (p.regime === "blocked") return `The air is too stable to climb the range. It stalls on the ${up} side and squeezes through the notches, so snow falls on the ${up} foothills and the summits can sit above it. Gaps like Pinkham and Crawford Notch get gusty. ${moist}`;
    if (p.regime === "partly blocked") return `Some air rides over the range and some goes around. Expect upslope snow on the ${up}-facing slopes, heaviest just below the crests, and gusts through the notches. ${moist}`;
    return `The air rides straight over the range at ${wind} mph. Snow piles onto the ${up}-facing slopes and summits, then blows over the ridge: ${lee}-facing ravines load, and ${LEE_TOWNS[lee] || "the lee side"} sits in a snow shadow with downslope wind. ${moist}`;
  }
  function renderRegime(t) {
    const h = lvAt(isNum(t) ? t : S.D.now), el = $("regimeCard");
    if (!h || !h.lv) { el.innerHTML = "<h3>Mountain airflow</h3><p class='empty'>No upper-air data.</p>"; return; }
    const p = Oro.params(h.lv);
    el.innerHTML = `<h3>Mountain airflow, ${esc(F_DT.format(new Date(h.t)))}</h3>
      <p class="big" style="margin:4px 0">${esc(p.upslopeFace)} ${Math.round(U.msToMph(p.U))}<small style="font-size:22px"> mph</small></p>
      <p><span class="tag${p.regime === "blocked" ? " warn" : ""}">${esc(p.regime === "over the top" ? "Flowing over the top" : p.regime === "blocked" ? "Blocked" : "Partly blocked")}</span> <span class="note">Froude ${p.Fr.toFixed(2)}</span></p>
      <p>${esc(regimeText(p))}</p>
      <div class="kv"><span>Temp at 5,000 / 10,000 ft</span><b>${fmtF(h.lv.t850)} / ${fmtF(h.lv.t700)}</b></div>
      <div class="kv"><span>Snow ratio</span><b>${isNum(h.slr) ? Math.round(h.slr) + ":1" : "–"}</b></div>
      <div class="kv"><span>Freezing level</span><b>${isNum(h.frzM) ? Math.round(U.mToFt(h.frzM) / 100) * 100 + " ft" : "–"}</b></div>`;
  }
  function plotTheme() {
    const ink = cssVar("--ink") || "#0f1b2b", mute = cssVar("--mute") || "#566475", line = cssVar("--line") || "#dbe2ea";
    return {
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { family: "Barlow, system-ui, sans-serif", size: 13, color: ink },
      margin: { l: 44, r: 12, t: 8, b: 36 },
      xaxis: { gridcolor: line, linecolor: line, tickfont: { color: mute }, zeroline: false },
      yaxis: { gridcolor: line, linecolor: line, tickfont: { color: mute }, zeroline: false },
      legend: { orientation: "h", y: -0.2, font: { color: mute } },
      hoverlabel: { font: { family: "Barlow, system-ui, sans-serif" } },
    };
  }
  const PCFG = { displayModeBar: false, responsive: true };
  function plot(id, traces, layout) {
    const el = $(id); if (!el || !window.Plotly) return;
    const base = plotTheme();
    const L = Object.assign({}, base, layout || {});
    L.xaxis = Object.assign({}, base.xaxis, (layout || {}).xaxis || {});
    L.yaxis = Object.assign({}, base.yaxis, (layout || {}).yaxis || {});
    if (layout && layout.yaxis2) { L.yaxis2 = Object.assign({}, base.yaxis, { overlaying: "y", side: "right", showgrid: false }, layout.yaxis2); L.margin = Object.assign({}, L.margin, { r: 44 }); }
    Plotly.react(el, traces, L, PCFG);
  }
  const nyDates = ts => ts.map(t => new Date(t).toLocaleString("sv-SE", { timeZone: TZ }).replace(" ", "T"));
  function nowShape(y1) {
    return { type: "line", x0: nyDates([S.D.now])[0], x1: nyDates([S.D.now])[0], y0: 0, y1: y1 || 1, yref: "paper", line: { color: cssVar("--mute"), width: 1, dash: "dot" } };
  }
  function renderRegimeChart() {
    const H = S.D.fut.filter(h => h.t <= S.D.now + 84 * 3600e3 && h.lv);
    if (!H.length) return;
    const ps = H.map(h => Oro.params(h.lv));
    const x = nyDates(H.map(h => h.t));
    const band = (y0, y1, c) => ({ type: "rect", xref: "paper", x0: 0, x1: 1, y0, y1, fillcolor: c, line: { width: 0 }, layer: "below" });
    plot("regimeChart", [{
      x, y: ps.map(p => Math.min(p.Fr, 3)), type: "scatter", mode: "lines", line: { color: cssVar("--acc"), width: 2.5 }, name: "Froude",
      text: ps.map(p => p.upslopeFace + " " + Math.round(U.msToMph(p.U)) + " mph, " + p.regime), hovertemplate: "%{x|%a %-I %p}<br>Fr %{y:.2f}<br>%{text}<extra></extra>",
    }], {
      xaxis: { tickformat: "%a %-d", hoverformat: "%a %-I %p" }, yaxis: { title: { text: "Froude", font: { size: 12 } }, range: [0, 3] }, showlegend: false,
      shapes: [band(0, 0.5, "rgba(194,65,12,.10)"), band(0.5, 1, "rgba(194,65,12,.05)")],
      annotations: [{ xref: "paper", x: 0.01, y: 0.25, text: "blocked", showarrow: false, xanchor: "left", font: { size: 12, color: cssVar("--mute") } },
        { xref: "paper", x: 0.01, y: 1.6, text: "over the top", showarrow: false, xanchor: "left", font: { size: 12, color: cssVar("--mute") } }],
    });
  }
  function renderTrack() {
    const L = S.D.lows, el = $("trackCard"), sm = Models.SITES.summit;
    el.innerHTML = "<h3>Storm track</h3>";
    if (!L || !L.length || !stormy(L)) {
      el.innerHTML += "<p class='muted'>No organized storm in view" + (L && L.length ? " (only a weak " + Math.round(Math.min(...L.map(l => l.p))) + " hPa low)" : "") + ". Weather here is coming from fronts, upslope flow or high pressure.</p>";
      return;
    }
    const m = activeStorm(), t = m && isNum(m.time) ? m.time : S.D.now;
    let cur = L[0]; for (const l of L) if (Math.abs(l.t - t) < Math.abs(cur.t - t)) cur = l;
    const minP = L.reduce((a, l) => (l.p < a.p ? l : a), L[0]);
    const dist = hav(sm.lat, sm.lon, cur.lat, cur.lon), brg = bearing(sm.lat, sm.lon, cur.lat, cur.lon);
    const i = L.indexOf(cur), nxt = L[Math.min(L.length - 1, i + 1)], prv = L[Math.max(0, i - 1)];
    let moving = "";
    if (nxt !== prv) { const b = bearing(prv.lat, prv.lon, nxt.lat, nxt.lon), sp = hav(prv.lat, prv.lon, nxt.lat, nxt.lon) / ((nxt.t - prv.t) / 3600e3); moving = ", moving " + U.compass(b) + " at " + Math.round(sp * 0.621) + " mph"; }
    const side = cur.lon > sm.lon + 0.5 ? "east" : cur.lon < sm.lon - 0.5 ? "west" : "near";
    const note = side === "east" ? "A low passing east of the mountains usually means a northeast wind and colder air: snow, then upslope snow on the northwest flow behind it." : side === "west" ? "A low tracking west of the mountains pulls warm air north: watch for mixed precipitation or rain on the summit before it turns back to snow." : "The low is passing right over the area.";
    el.innerHTML += `<p class="big" style="font-size:34px">${Math.round(cur.p)} <small style="font-size:18px">hPa</small></p>
      <p>Low ${Math.round(dist * 0.621)} miles ${U.compass(brg)} of the summit${esc(moving)} at ${esc(F_DT.format(new Date(cur.t)))}. Deepest ${Math.round(minP.p)} hPa ${esc(F_DT.format(new Date(minP.t)))}.</p><p class="note">${esc(note)}</p>`;
  }
  function stormy(L) { return L && L.length >= 3 && Math.min(...L.map(l => l.p)) <= 1008; }
  function hav(a, b, c, d) { const R = 6371, r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
  function bearing(a, b, c, d) { const r = Math.PI / 180, y = Math.sin((d - b) * r) * Math.cos(c * r), x = Math.cos(a * r) * Math.sin(c * r) - Math.sin(a * r) * Math.cos(c * r) * Math.cos((d - b) * r); return (Math.atan2(y, x) / r + 360) % 360; }

  // ------------------------------------------------------------------ Snow tab
  function renderSnow() {
    const D = S.D;
    if (!D.bl) { $("snowLede").textContent = "No model data loaded."; return; }
    const ids = Object.keys(D.pt.models), w = D.bl.weights;
    const tot = {}; for (const id of ids) tot[id] = 0;
    const H = D.fut.filter(h => h.t <= D.now + 168 * 3600e3), x = nyDates(H.map(h => h.t));
    const traces = [];
    const ymax = { v: 0 };
    for (const id of ids) {
      const mm = Models.modelById(id) || { short: id, color: "#888" };
      let acc = 0, last = -1;
      const y = H.map((h, k) => { const p = h.perModel[id]; if (p && isNum(p.snowCm)) { acc += p.snowCm; last = k; } return p && p.precipMm != null ? U.cmToIn(acc) : null; });
      if (last < 0) continue;
      ymax.v = Math.max(ymax.v, U.cmToIn(acc));
      traces.push({ x, y, name: mm.short + " " + Math.round(100 * (w[id] || 0)) + "%", type: "scatter", mode: "lines", line: { color: mm.color, width: 1.6 }, connectgaps: false, hovertemplate: mm.short + " %{y:.1f} in<extra></extra>" });
    }
    let acc = 0;
    const yb = H.map(h => { acc += h.snowCm || 0; return U.cmToIn(acc); });
    traces.push({ x, y: yb, name: "Blend", type: "scatter", mode: "lines", line: { color: cssVar("--ink"), width: 4 }, hovertemplate: "Blend %{y:.1f} in<extra></extra>" });
    plot("cumChart", traces, { xaxis: { tickformat: "%a %-d", hoverformat: "%a %-I %p" }, yaxis: { title: { text: "inches", font: { size: 12 } }, rangemode: "tozero" }, hovermode: "x unified", shapes: [] });
    // hourly
    const H3 = D.fut.filter(h => h.t <= D.now + 84 * 3600e3), x3 = nyDates(H3.map(h => h.t));
    const snowIn = H3.map(h => U.cmToIn(h.snowCm || 0)), rainIn = H3.map(h => isNum(h.precipMm) && isNum(h.snowFrac) ? U.mmToIn(h.precipMm * (1 - h.snowFrac)) : 0);
    plot("hourChart", [
      { x: x3, y: snowIn, type: "bar", name: "Snow (in)", marker: { color: cssVar("--acc") }, hovertemplate: "%{y:.2f} in snow<extra></extra>" },
      { x: x3, y: rainIn, type: "bar", name: "Rain (in liquid)", marker: { color: "#2f9e44" }, hovertemplate: "%{y:.2f} in rain<extra></extra>" },
      { x: x3, y: H3.map(h => isNum(h.tC) ? U.cToF(h.tC) : null), yaxis: "y2", type: "scatter", mode: "lines", name: "Temp (°F)", line: { color: cssVar("--warn"), width: 2 }, hovertemplate: "%{y:.0f}°F<extra></extra>" },
      { x: x3, y: H3.map(h => isNum(h.tLo) ? U.cToF(h.tLo) : null), yaxis: "y2", type: "scatter", mode: "lines", line: { width: 0 }, showlegend: false, hoverinfo: "skip" },
      { x: x3, y: H3.map(h => isNum(h.tHi) ? U.cToF(h.tHi) : null), yaxis: "y2", type: "scatter", mode: "lines", line: { width: 0 }, fill: "tonexty", fillcolor: "rgba(194,65,12,.12)", name: "Model spread", hoverinfo: "skip" },
    ], { barmode: "stack", bargap: 0.1, xaxis: { tickformat: "%a %-I %p", hoverformat: "%a %-I %p" }, yaxis: { title: { text: "inches per hour", font: { size: 12 } }, rangemode: "tozero" }, yaxis2: { title: { text: "°F", font: { size: 12 } }, range: (() => { const v = H3.flatMap(h => [h.tLo, h.tHi, h.tC]).filter(isNum).map(U.cToF); return [Math.floor(Math.min(...v, 32) - 3), Math.ceil(Math.max(...v, 32) + 3)]; })() },
      hovermode: "x unified", shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y2", y0: 32, y1: 32, line: { color: cssVar("--mute"), width: 1, dash: "dash" } }] });
    // lede
    const e = D.ensStats[168] && D.ensStats[168].pooled;
    $("snowLede").textContent = "Blend: " + fmtIn(D.snow[24]) + " in 24 hours, " + fmtIn(D.snow[72]) + " in 3 days, " + fmtIn(D.snow[168]) + " in 7 days at the summit." +
      (e && isNum(e.p10) ? " Across 82 ensemble runs the 7-day total ranges " + fmtIn(e.p10) + " to " + fmtIn(e.p90) + " (middle 80%)." : "") +
      " Models disagree from " + fmtIn(Math.min(...traces.slice(0, -1).map(t => (t.y.filter(isNum).pop() || 0) * 2.54))) + " to " + fmtIn(Math.max(...traces.slice(0, -1).map(t => (t.y.filter(isNum).pop() || 0) * 2.54))) + " over the week.";
    renderEns();
    renderElev();
    renderObsSnow();
  }
  function renderEns() {
    seg($("ensWin"), [[24, "24 h"], [72, "3 days"], [168, "7 days"]], S.ensWin, v => { S.ensWin = v; renderEns(); });
    const st = S.D.ensStats[S.ensWin];
    if (!st || !st.pooled) { $("ensBars").innerHTML = "<p class='empty'>No ensemble data.</p>"; return; }
    const P = st.pooled;
    $("ensBars").innerHTML = [1, 3, 6, 12, 18].map(th => {
      const p = P.prob[String(th)] || 0;
      return `<div class="bar"><span>Over ${th}″</span><span style="background:color-mix(in srgb,var(--ink) 10%,transparent);border-radius:7px"><i style="width:${Math.max(p > 0 ? 2 : 0, Math.round(100 * p))}%"></i></span><span>${Math.round(100 * p)}%</span></div>`;
    }).join("") + `<p class="note">Middle of the runs: ${fmtIn(P.p50)}. One run in ten gives more than ${fmtIn(P.p90)}.</p>`;
    const names = { gfs025: "American (GEFS)", ecmwf_ifs025: "European (ECMWF)" };
    plot("ensChart", Object.keys(st.models).map((id, k) => ({
      y: st.models[id].members.map(U.cmToIn), type: "box", name: names[id] || id, boxpoints: "all", jitter: 0.6, pointpos: 0,
      marker: { size: 5, color: k ? "#009E73" : "#0072B2", opacity: 0.6 }, line: { color: k ? "#009E73" : "#0072B2" }, fillcolor: "rgba(0,0,0,0)",
      hovertemplate: "%{y:.1f} in<extra>" + (names[id] || id) + "</extra>",
    })), { yaxis: { title: { text: "inches", font: { size: 12 } }, rangemode: "tozero" }, showlegend: false, margin: { l: 44, r: 12, t: 8, b: 30 } });
  }
  function renderElev() {
    const D = S.D, res = calTotal(72), P = prep();
    const sites = [["summit", "Summit", 6288], ["hermit", "Hermit Lake", 3870], ["pinkham", "Pinkham Notch", 2030], ["crawford", "Crawford Notch", 1900]];
    const rows = sites.map(([id, name, ft]) => {
      const bl = id === "summit" ? D.bl : D.base[id];
      const s = Models.SITES[id], oro = Oro.pointValue(P, res.snow, s.lat, s.lon);
      const v = w => (bl ? fmtIn(sumWin(bl.hours, "snowCm", D.now, D.now + w * 3600e3)) : "–");
      return `<tr><td>${name}<br><span class="muted">${ft.toLocaleString()} ft</span></td><td>${v(24)}</td><td>${v(72)}</td><td>${v(168)}</td><td>${fmtIn(oro)}</td></tr>`;
    });
    $("elevTable").innerHTML = `<div class="scroll"><table class="tstack"><thead><tr><th>Place</th><th>24 h</th><th>3 days</th><th>7 days</th><th>Mountain map, 3 days</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
      <p class="note">The first three columns blend the models at each spot\'s elevation. The last is the mountain map: the summit blend spread over the terrain, calibrated so the summit matches and the valleys land near their own forecasts.</p>`;
  }
  function renderObsSnow() {
    const C = S.cond, c = C.cur, now = new Date(S.D.now);
    const ym = (y, m) => y + "-" + String(m).padStart(2, "0");
    const curKey = ym(now.getUTCFullYear(), now.getUTCMonth() + 1);
    let season = 0;
    for (const [y, m] of Cond.seasonMonths(now)) { const f = C.f6[ym(y, m)]; if (f && isNum(f.total)) season += f.total; }
    const month = C.f6[curKey] && isNum(C.f6[curKey].total) ? C.f6[curKey].total : null;
    if (isNum(month)) season += month;
    $("obsSnow").innerHTML = (c && C.live.cur ? `<div class="kv"><span>Last 24 hours</span><b>${isNum(c.snow24) ? c.snow24.toFixed(1) + "″" : "–"}</b></div>` : "") +
      `<div class="kv"><span>This month</span><b>${isNum(month) ? month.toFixed(1) + "″" : "–"}</b></div>
       <div class="kv"><span>Season since July 1</span><b>${season.toFixed(1)}″</b></div>
       <p class="note">Mount Washington Observatory daily climate sheets${C.live.cur ? "" : C.takenAt ? ", saved " + esc(ago(C.takenAt)) : ""}.</p>`;
  }

  // ------------------------------------------------------------------ Avalanche tab
  let RAV = null;
  function renderAvalanche() {
    const D = S.D, m = D.mwac, dg = D.danger, z = dg.zone;
    let h = `<h3>Mount Washington Avalanche Center</h3>`;
    if (dg.level) h += dangerScale(dg.level);
    if (m) {
      h += `<p class="note">${esc(m.type === "summary" ? "Conditions summary" : "Avalanche forecast")} · ${esc(m.author || "")} · ${m.publishedMs ? esc(F_DTM.format(new Date(m.publishedMs))) : ""}${m.expiresMs ? (m.expiresMs < S.D.now ? " · <b>expired</b> " : " · good until ") + esc(F_DTM.format(new Date(m.expiresMs))) : ""}</p>`;
      if (m.danger && m.danger.length) h += `<div class="scroll"><table><thead><tr><th>Day</th><th>Alpine</th><th>Treeline</th><th>Below</th></tr></thead><tbody>${m.danger.map(d => `<tr><td>${esc(d.day || d.valid_day || "")}</td>${["upper", "middle", "lower"].map(k => `<td>${isNum(d[k]) && DANGER[d[k]] ? `<span class="danger" style="background:${DANGER[d[k]][1]};color:${DANGER[d[k]][2]}">${d[k]}</span>` : "–"}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      if (m.bottomLine) h += `<h4 style="margin:12px 0 4px">Bottom line</h4><p>${esc(m.bottomLine)}</p>`;
      for (const p of m.problems || []) h += `<h4 style="margin:12px 0 4px">${esc(p.name)}</h4><p class="note">${esc([p.likelihood, (p.size || []).join("–") && "size " + (p.size || []).join("–"), (p.aspects || []).join(" "), (p.elevations || []).join(", ")].filter(Boolean).join(" · "))}</p>${(p.discussion || []).map(x => `<p>${esc(x)}</p>`).join("")}`;
      if (m.discussion && m.discussion.length) h += `<details><summary>Discussion</summary>${m.discussion.map(x => `<p>${esc(x)}</p>`).join("")}</details>`;
      if (m.weather && m.weather.length) h += `<details><summary>Mountain weather</summary>${m.weather.map(x => `<p>${esc(x)}</p>`).join("")}</details>`;
    } else if (z && z.travelAdvice) h += `<p>${esc(z.travelAdvice)}</p>`;
    else h += `<p class="empty">Bulletin not loaded.</p>`;
    const link = (z && safeUrl(z.link)) || "https://www.mountwashingtonavalanchecenter.org/";
    h += `<p><a href="${esc(link)}" target="_blank" rel="noopener">Read it at the avalanche center</a></p>`;
    $("mwacFull").innerHTML = h;
    mountRavines();
  }
  function mountRavines() {
    const D = S.D, fc = D.bl ? Models.toCoreObs(D.bl.hours.filter(h => h.t > D.now)) : [];
    const mes = S.cond.mes || [], head = mes.find(x => x.id === "HEAD") || null, sm = mes.find(x => x.id === "SUMT");
    const sDir = sm && isNum(sm.dir) ? sm.dir : (D.obs.length ? D.obs[D.obs.length - 1].dir : null);
    const opts = { obs: D.obs, forecast: fc, headwall: head, summitDir: sDir };
    if (!RAV) RAV = Ravines.mount($("ravines"), Object.assign({ onPullRange: pullRange }, opts));
    else RAV.update(opts);
    setTimeout(renderLoadSummary, 0);
  }
  function renderLoadSummary() {
    const el = $("loadSummary"), ev = RAV ? RAV.events() : [];
    const fc = ev.filter(e => e.fc), past = ev.filter(e => !e.fc && e.end > S.D.now - 72 * 3600e3);
    const line = e => `<div class="kv"><span>${esc(F_DT.format(new Date(e.start)))} – ${esc(F_DT.format(new Date(e.end)))}</span><b>${esc(compass(e.dir))} wind ${Math.round(e.meanKt * 1.15078)} mph → loads ${esc(compass((e.dir + 180) % 360))}-facing slopes</b></div>`;
    el.innerHTML = `<h3>Wind loading</h3>
      <p class="note">Snow moved by wind piles up on slopes facing away from it. These are the periods when summit wind was or will be strong enough to move snow, with snow available.</p>
      <h4 style="margin:10px 0 2px">Coming up</h4>${fc.length ? fc.map(line).join("") : "<p class='empty'>No loading events in the forecast.</p>"}
      <h4 style="margin:10px 0 2px">Last 3 days</h4>${past.length ? past.map(line).join("") : "<p class='empty'>None.</p>"}`;
  }
  async function pullRange(start, end) {
    if (!S.mcp) throw new Error("Live data needs the Firecrawl connector.");
    const txt = await scrape(Src.URLS.iem(start, end), 60);
    const rows = Src.parseIEM(txt).MWN || [];
    S.extraObs = S.extraObs.concat(Src.toCoreRows(rows));
    S.D.obs = mergeObs();
    if (RAV) RAV.update({ obs: S.D.obs });
  }

  // ------------------------------------------------------------------ Forecasts tab
  function renderForecasts() {
    const C = S.cond, fc = C.fc;
    $("hsf").innerHTML = fc ? `<h3>Higher Summits Forecast</h3><p class="note">Mount Washington Observatory · ${esc(fc.updated || "")}${fc.author ? " · " + esc(fc.author) : ""}${C.live.fc ? "" : " · saved copy"}</p>
      <p>${esc(fc.summary)}</p>${(fc.periods || []).map(p => `<h4>${esc(p.name)}</h4><p>${esc(p.text)}</p>${Object.keys(p).filter(k => k !== "name" && k !== "text").map(k => `<div class="kv"><span>${esc(k)}</span><b>${esc(p[k])}</b></div>`).join("")}`).join("")}
      <p><a href="https://www.mountwashington.org/experience-the-weather/higher-summit-forecast.aspx" target="_blank" rel="noopener">At the Observatory</a></p>` : "<h3>Higher Summits Forecast</h3><p class='empty'>Not loaded.</p>";
    const A = S.D.afd;
    if (A) {
      const order = A.order || Object.keys(A.sections);
      const first = ["key messages", "what has changed", "synopsis"];
      const main = order.filter(k => first.includes(k)), rest = order.filter(k => !first.includes(k));
      const sec = k => `<h4>${esc(A.titles && A.titles[k] || k.replace(/\b\w/g, c => c.toUpperCase()))}</h4>${A.sections[k].map(p => `<p>${esc(p)}</p>`).join("")}`;
      $("afd").innerHTML = `<h3>Forecast discussion</h3><p class="note">National Weather Service, Gray, Maine · ${esc(A.issuedLocal || (A.issuedMs ? F_DTM.format(new Date(A.issuedMs)) : ""))}</p>${main.map(sec).join("")}
        ${rest.length ? `<details><summary>Full discussion</summary>${rest.map(sec).join("")}</details>` : ""}`;
    } else $("afd").innerHTML = "<h3>Forecast discussion</h3><p class='empty'>Not loaded.</p>";
    const N = S.D.nws;
    $("nwsPoint").innerHTML = `<h3>NWS point forecast, summit</h3>` + (N && N.length ? N.slice(0, 10).map(p => `<div class="kv" style="display:block"><div style="display:flex;justify-content:space-between;gap:10px"><b style="text-align:left">${esc(p.name)}</b><b>${isNum(p.temp) ? p.temp + "°" + esc(p.tempUnit) : ""}</b></div><div class="note">${esc(p.detailed || p.short)}</div></div>`).join("") : "<p class='empty'>Not loaded.</p>");
  }

  // ------------------------------------------------------------------ Stations tab
  function renderStations() {
    const D = S.D, mwn = (D.iem.MWN || []).filter(r => r.t > D.now - 72 * 3600e3);
    const rows = mwn.length ? mwn : D.obs.filter(o => o.t > D.now - 72 * 3600e3).map(o => ({ t: o.t, tmpf: o.tmpf, sknt: o.kt, gust: null }));
    if (rows.length) {
      const x = nyDates(rows.map(r => r.t));
      plot("obsChart", [
        { x, y: rows.map(r => r.tmpf), name: "Temp °F", type: "scatter", mode: "lines", line: { color: cssVar("--warn"), width: 2 } },
        { x, y: rows.map(r => isNum(r.sknt) ? r.sknt * 1.15078 : null), name: "Wind mph", yaxis: "y2", type: "scatter", mode: "lines", line: { color: cssVar("--acc"), width: 2 } },
        { x, y: rows.map(r => isNum(r.gust) ? r.gust * 1.15078 : null), name: "Gust mph", yaxis: "y2", type: "scatter", mode: "markers", marker: { color: cssVar("--acc"), size: 4 } },
      ], { xaxis: { tickformat: "%a %-I %p", hoverformat: "%a %-I %p" }, yaxis: { title: { text: "°F", font: { size: 12 } } }, yaxis2: { title: { text: "mph", font: { size: 12 } }, rangemode: "tozero" }, hovermode: "x unified" });
    } else $("obsChart").innerHTML = "<p class='empty'>No summit observations loaded.</p>";
    const mes = S.cond.mes || [];
    $("mesTable").innerHTML = mes.length ? `<table class="tstack"><thead><tr><th>Station</th><th>Elev</th><th>Temp</th><th>Wind</th><th>Snow depth</th><th>Updated</th></tr></thead><tbody>${mes.slice().sort((a, b) => (b.elevFt || 0) - (a.elevFt || 0)).map(s =>
      `<tr${s.updated && Date.now() - s.updated > 6 * 3600e3 ? ' class="stale"' : ""}><td>${esc(s.name || s.id)}</td><td>${isNum(s.elevFt) ? Math.round(s.elevFt).toLocaleString() + " ft" : ""}</td><td>${isNum(s.temp) ? Math.round(s.temp) + "°F" : "–"}</td><td>${isNum(s.wind) ? esc(compass(s.dir)) + " " + Math.round(s.wind) + (isNum(s.gust) ? " G" + Math.round(s.gust) : "") : "–"}</td><td>${isNum(s.snowDepth) ? s.snowDepth.toFixed(1) + "″" : "–"}</td><td>${s.updated ? esc(ago(s.updated)) : ""}</td></tr>`).join("")}</tbody></table>
      <p class="note">${S.cond.live.mes ? "Live" : "Saved copy"} from the Observatory's mesonet.</p>` : "<p class='empty'>Not loaded.</p>";
    const st = Src.STATIONS;
    $("iemTable").innerHTML = `<table class="tstack"><thead><tr><th>Station</th><th>Elev</th><th>Temp</th><th>Wind</th><th>Weather</th><th>Time</th></tr></thead><tbody>${Object.keys(st).map(id => {
      const r = (D.iem[id] || []).slice(-1)[0], s = st[id];
      if (!r) return "";
      return `<tr><td>${esc(s.name)}</td><td>${s.elev_ft.toLocaleString()} ft</td><td>${isNum(r.tmpf) ? Math.round(r.tmpf) + "°F" : "–"}</td><td>${isNum(r.sknt) ? esc(compass(r.drct)) + " " + Math.round(r.sknt * 1.15078) + (isNum(r.gust) ? " G" + Math.round(r.gust * 1.15078) : "") + " mph" : "–"}</td><td>${esc(Cond.decodeWx(r.wx) || "")}</td><td>${esc(F_HM.format(new Date(r.t)))}</td></tr>`;
    }).join("")}</tbody></table>`;
    // summit obs card
    const c = S.cond.cur;
    $("summitObs").innerHTML = c ? `<h3>Summit observation</h3><p class="note">Mount Washington Observatory · ${esc(c.time || "")}${S.cond.live.cur ? "" : " · saved " + esc(ago(S.cond.takenAt))}</p>
      <p class="big">${r0(c.temp)}°F <small style="font-size:20px" class="muted">feels ${r0(c.chill)}°</small></p>
      <div class="kv"><span>Wind</span><b>${esc(c.dirTxt || "")} ${r0(c.windMph)} mph, gust ${r0(c.gustMph)}</b></div>
      <div class="kv"><span>Peak gust, 24 h</span><b>${r0(c.peak24)} mph</b></div>
      <div class="kv"><span>Weather</span><b>${esc(Cond.decodeWx(c.wx) || "none reported")}</b></div>
      <div class="kv"><span>Visibility</span><b>${esc(c.vis || "–")}</b></div>
      <div class="kv"><span>24 h high / low</span><b>${r0(c.hi24)}° / ${r0(c.lo24)}°</b></div>
      ${c.metar ? `<p class="note"><code>${esc(c.metar)}</code></p>` : ""}` : "<h3>Summit observation</h3><p class='empty'>Not loaded.</p>";
    // report card
    const V = D.ver || {}, W = D.bl ? D.bl.weights : {};
    $("report").innerHTML = `<table><thead><tr><th>Model</th><th>Hours</th><th>Temp error</th><th>Bias</th><th>Wind factor</th><th>Weight</th></tr></thead><tbody>${Object.keys(W).sort((a, b) => W[b] - W[a]).map(id => {
      const v = V[id] || {}, m = Models.modelById(id) || { label: id, color: "#888" };
      return `<tr><td><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${m.color};margin-right:6px"></span>${esc(m.label)}</td><td>${v.n || 0}</td><td>${isNum(v.tMAE) ? (v.tMAE * 1.8).toFixed(1) + "°F" : "–"}</td><td>${isNum(v.tBias) ? (v.tBias > 0 ? "+" : "") + (v.tBias * 1.8).toFixed(1) + "°F" : "–"}</td><td>${isNum(v.wRatio) ? "×" + v.wRatio.toFixed(2) : "–"}</td><td>${Math.round(100 * W[id])}%</td></tr>`;
    }).join("")}</tbody></table>
    <p class="note">Bias is the model minus the summit reading; the blend removes it. Wind factor is how much stronger the summit blows than the model's free-air wind at summit height.</p>`;
  }

  // ------------------------------------------------------------------ About tab
  const SOURCES = [
    ["point_summit", "Open-Meteo: HRRR, GFS, ECMWF, Canadian GEM, ICON and NBM at the summit", "https://open-meteo.com/"],
    ["point_base", "Open-Meteo: models at Hermit Lake, Pinkham and Crawford Notch", "https://open-meteo.com/"],
    ["ens", "Open-Meteo ensembles: 31 GEFS and 51 ECMWF runs", "https://open-meteo.com/en/docs/ensemble-api"],
    ["grid_region", "Open-Meteo GFS grid over New England (storm map)", "https://open-meteo.com/"],
    ["grid_local", "Open-Meteo HRRR grid over the White Mountains", "https://open-meteo.com/"],
    ["iem", "Iowa Environmental Mesonet: KMWN and regional airports", "https://mesonet.agron.iastate.edu/"],
    ["mwac_fc", "Mount Washington Avalanche Center bulletin (avalanche.org)", "https://www.mountwashingtonavalanchecenter.org/"],
    ["afd", "NWS Gray forecast discussion", "https://forecast.weather.gov/product.php?site=GYX&issuedby=GYX&product=AFD"],
    ["nws_fc", "NWS point forecast and alerts", "https://forecast.weather.gov/MapClick.php?lat=44.2706&lon=-71.3033"],
  ];
  function renderAbout() {
    $("method").innerHTML = `<h3>Three scales of weather</h3>
      <p><b>The storm.</b> A grid of the GFS model over New England shows where precipitation, warm and cold air and the low-pressure center are, frame by frame. The dashed line is 0°C about 5,000 ft up: snow north and west of it, mixed or rain south and east.</p>
      <p><b>The range.</b> The Presidentials rise 1,300 m above the valleys. Air forced up the windward side cools, condenses and drops extra snow; the lee side dries out. The page runs a linear model of mountain precipitation (Smith and Barstad, 2004) on 500 m terrain: it takes the wind, how stable the air is and how moist, and computes where air rises and how fast it rains out. Weather models already see a blurred mountain, so the page compares fine and blurred terrain and only adds the difference. On its own this linear model gives the summit two to three times what the weather models do, so the map is calibrated: its summit is pinned to the model blend, and how sharply snow varies across the range is fitted so Hermit Lake, Pinkham and Crawford Notch land near their own forecasts. When the air is too stable to climb (Froude number under 1), the flow goes around and through the notches instead, which the airflow card and the animated streaks show.</p>
      <p><b>The ravine.</b> The 5 m lidar maps of Tuckerman, Huntington and the Gulf of Slides show where wind-blown snow settles, for past wind events and those the forecast brings.</p>
      <h4>The blend</h4>
      <p>Six models are scored against the summit readings of the last two days. Each gets a weight from its temperature error, its bias is removed, and its wind is scaled by how much harder the summit actually blew. High-resolution models get more say for precipitation in the first two days. Snow comes from the liquid amount with a snow-to-liquid ratio that depends on temperature and is cut by strong wind, which packs and breaks flakes.</p>
      <h4>Limits</h4>
      <p>This is a forecasting aid, not an avalanche forecast. The mountain model is linear: it can miss convective snow squalls and over-sharpen narrow ridges. Summit wind estimates are best in steady flow. Always read the Mount Washington Avalanche Center's bulletin and the Higher Summits Forecast before heading out.</p>`;
    $("sources").innerHTML = `<h3>Sources</h3>` + SOURCES.map(([k, name, url]) => {
      const live = S.live[k], err = S.err[k];
      const state = live ? "Live, " + ago(live) : S.raw[k] ? "Saved " + (S.takenAt ? F_MD.format(new Date(S.takenAt)) : "") : "Missing";
      return `<div class="kv"><span><a href="${esc(url)}" target="_blank" rel="noopener">${esc(name)}</a></span><b>${esc(state)}${err ? ` <span class="tag warn" title="${esc(err)}">error</span>` : ""}</b></div>`;
    }).join("") + `<div class="kv"><span><a href="https://www.mountwashington.org/" target="_blank" rel="noopener">Mount Washington Observatory: summit report, forecast, mesonet</a></span><b>${S.cond.live.cur ? "Live" : "Saved"}</b></div>
      <p class="note">Terrain: AWS Terrain Tiles and NH GRANIT lidar. Lines: Natural Earth.</p>
      <div class="row" style="margin-top:10px"><button id="refresh">Refresh now</button></div>`;
    $("refresh").onclick = () => loadLive(true);
  }

  // ------------------------------------------------------------------ tabs
  const TABS = ["now", "storm", "snow", "avalanche", "forecasts", "stations", "about"];
  const RENDER = { now: renderNow, storm: () => { renderStormControls(); showStorm(); }, snow: renderSnow, avalanche: renderAvalanche, forecasts: renderForecasts, stations: renderStations, about: renderAbout };
  const dirty = new Set(TABS);
  function route() {
    let t = (location.hash || "").replace("#", "");
    if (!TABS.includes(t)) t = "now";
    S.tab = t;
    for (const x of TABS) $("v-" + x).classList.toggle("on", x === t);
    document.querySelectorAll("#tabs a").forEach(a => a.setAttribute("aria-current", a.getAttribute("href") === "#" + t ? "page" : "false"));
    if (t !== "storm") for (const k of ["region", "local"]) if (S.maps[k]) S.maps[k].pause();
    if (dirty.has(t)) { dirty.delete(t); try { RENDER[t](); } catch (e) { console.error(t, e); } }
    setTimeout(() => { if (window.Plotly) document.querySelectorAll("#v-" + t + " .js-plotly-plot").forEach(el => Plotly.Plots.resize(el)); }, 30);
  }
  function renderAll() {
    derive();
    renderHeader();
    statusLine();
    for (const k in ACC) delete ACC[k];
    LOC.frames = {}; LOC.flows = {};
    if (S.maps.region && S.D.gridR) { S.maps.region.setGrid(S.D.gridR); S.maps.region.setTrack(stormy(S.D.lows) ? S.D.lows : []); }
    if (S.maps.local && S.D.gridL) { S.maps.local.setGrid(S.D.gridL); S.maps.local.setTrack(stormy(S.D.lows) ? S.D.lows : []); }
    TABS.forEach(t => dirty.add(t));
    dirty.delete(S.tab);
    try { RENDER[S.tab](); } catch (e) { console.error(S.tab, e); }
    desktopUpdate();
  }
  function rerenderPlots() { // theme change
    for (const t of ["snow", "stations"]) dirty.add(t);
    if (S.tab === "storm") renderRegimeChart();
    else if (S.tab === "snow" || S.tab === "stations") { dirty.delete(S.tab); RENDER[S.tab](); }
  }

  // ------------------------------------------------------------------ live data
  const OBJ = "Pull Mount Washington weather models, observations and avalanche bulletins for a mountain snow and avalanche forecast page.";
  async function scrape(url, staleMin, fmt, extra) {
    fmt = fmt || "rawHtml";
    const res = await S.mcp.callTool("Firecrawl", "firecrawl_scrape", Object.assign({ url, formats: [fmt], maxAge: 0, objective: OBJ }, extra || {}),
      { cache: { staleTime: staleMin * 60e3, gcTime: Math.max(staleMin * 60e3, 3 * 3600e3) } });
    const txt = Cond.field(res.payload, fmt) || Cond.field(res, fmt);
    if (!txt) throw { code: "tool_error", message: "empty page" };
    return txt;
  }
  async function scrapeKey(key, url, staleMin) {
    const txt = await scrape(url, staleMin);
    S.raw[key] = txt; S.live[key] = Date.now();
  }
  let loading = false, retried = false;
  async function loadLive(force) {
    if (!S.mcp || loading) return;
    loading = true;
    setStatus("Pulling live data…", false);
    const now = Date.now(), jobs = [];
    const add = (k, u, m) => jobs.push(scrapeKey(k, u, force ? 0.1 : m).catch(e => { S.err[k] = e && e.message || String(e); throw e; }));
    add("point_summit", Models.pointUrl("summit"), 30);
    add("point_base", Models.pointUrl("base"), 60);
    add("ens", Models.ensUrl(), 120);
    add("grid_region", Models.gridUrl("region"), 60);
    add("grid_local", Models.gridUrl("local"), 45);
    add("iem", Src.URLS.iemDays(now, 3), 15);
    add("mwac_layer", Src.URLS.mwacLayer, 30);
    add("mwac_fc", Src.URLS.mwacForecast, 30);
    add("nws_fc", Src.URLS.nwsForecast, 60);
    add("alerts", Src.URLS.alerts, 15);
    jobs.push(scrape(Src.URLS.afdList, force ? 0.1 : 60).then(t => { const id = Src.parseAFDList(t); return scrapeKey("afd", Src.URLS.afd(id), 360); }).catch(e => { S.err.afd = e && e.message; throw e; }));
    const results = await Promise.allSettled(jobs);
    const fails = results.filter(r => r.status === "rejected").map(r => r.reason);
    loading = false;
    if (fails.length === results.length) {
      const e = fails[0] || {};
      if (e.retryable && !retried) { retried = true; setTimeout(() => loadLive(), (e.retryAfterMs || 3000) + Math.random() * 2000); }
      const msg = { server_not_connected: "Add the Firecrawl connector in Settings → Connectors for live data.", needs_reauth: "Reconnect Firecrawl in Settings → Connectors for live data." }[e.code];
      setStatus(msg || "Live data failed, showing saved data", false);
      return;
    }
    S.now = Date.now();
    renderAll();
    if (fails.length) setStatus("Live · " + fails.length + " source" + (fails.length > 1 ? "s" : "") + " failed (see About)", true);
    loadConditions();
  }
  const ym = (y, m) => y + "-" + String(m).padStart(2, "0");
  async function loadConditions() {
    if (!S.mcp) return;
    const C = S.cond, now = new Date(), jobs = [];
    jobs.push(scrape(Cond.URLS.current, 10, "markdown", { waitFor: 4000 }).then(t => { const c = Cond.parseCurrent(t); if (c.temp != null || c.windMph != null) { C.cur = c; C.live.cur = Date.now(); } }));
    jobs.push(scrape(Cond.URLS.forecast, 60, "markdown", { onlyMainContent: true }).then(t => { const f = Cond.parseForecast(t); if (f) { C.fc = f; C.live.fc = Date.now(); } }));
    jobs.push(scrape(Cond.URLS.mesonet, 10).then(t => { C.mes = Cond.parseMesonet(t); C.live.mes = Date.now(); }));
    const months = Cond.seasonMonths(now).map(([y, m]) => [y, m, true]).concat([[now.getUTCFullYear(), now.getUTCMonth() + 1, false]]);
    for (const [y, m, done] of months) {
      const key = ym(y, m);
      if (done && C.f6[key] && C.f6[key].total != null && key !== ym(now.getUTCFullYear(), now.getUTCMonth())) continue;
      jobs.push(scrape(Cond.URLS.f6(y, m), done ? 360 : 180, "markdown", { parsers: ["pdf"] }).then(t => { const f = Cond.parseF6(t); if (f.days.length || f.total != null) C.f6[key] = f; }).catch(() => {}));
    }
    await Promise.allSettled(jobs);
    renderHeader();
    for (const t of ["forecasts", "stations", "snow", "avalanche"]) dirty.add(t);
    if (dirty.has(S.tab)) { dirty.delete(S.tab); try { RENDER[S.tab](); } catch (e) { console.error(e); } }
  }

  // ------------------------------------------------------------------ desktop app
  let DESK = null;
  async function desktopInit() {
    try { DESK = await window.claude.use("desktop"); } catch (e) { DESK = null; }
    const el = $("install");
    if (!DESK) return;
    if (!DESK.tray) {
      let st = "unavailable";
      try { st = await DESK.install.state(); } catch (e) { /* no install */ }
      if (st !== "available") return;
      el.style.display = "block";
      el.innerHTML = `<h3>Get it as a Mac app</h3><p class="note">Its own window, the summit numbers in your menu bar, and a heads-up when the snow forecast jumps or the avalanche danger changes.</p><button class="primary" id="instBtn">Install as app</button>`;
      $("instBtn").onclick = async () => {
        const r = await DESK.install.request().catch(() => "failed");
        if (r === "installed") el.innerHTML = `<p>Installing. Open it from your Applications folder or Dock.</p>`;
      };
      return;
    }
    // inside the installed app
    try { const icon = dockIcon(); if (icon) await DESK.app.dock.setIcon(icon); } catch (e) { /* fine */ }
    let ps = {};
    try { ps = await DESK.permissions.state(); } catch (e) { ps = {}; }
    if (ps["menu-bar"] === "granted") desktopUpdate();
    if (ps["menu-bar"] !== "granted" || ps.notifications !== "granted") {
      el.style.display = "block";
      el.innerHTML = `<h3>Menu bar and alerts</h3><p class="note">Show summit temperature, wind and the 3-day snow total in the menu bar, and get a notification when the snow forecast jumps by 2 inches or the avalanche danger changes.</p><button class="primary" id="deskBtn">Turn on</button>`;
      $("deskBtn").onclick = async () => {
        try { await DESK.permissions.request(["menu-bar", "notifications"]); } catch (e) { /* refused */ }
        el.style.display = "none";
        desktopUpdate();
      };
    }
    setInterval(() => loadLive(), 30 * 60e3);
  }
  function dockIcon() {
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const g = c.getContext("2d");
    const grd = g.createLinearGradient(0, 0, 0, 256); grd.addColorStop(0, "#1d3d6b"); grd.addColorStop(1, "#0f1b2b");
    g.fillStyle = grd; g.beginPath(); g.roundRect(8, 8, 240, 240, 54); g.fill();
    g.fillStyle = "#e9f1fb"; g.beginPath(); g.moveTo(28, 200); g.lineTo(108, 78); g.lineTo(140, 118); g.lineTo(166, 92); g.lineTo(228, 200); g.closePath(); g.fill();
    g.fillStyle = "#8fb3de"; g.beginPath(); g.moveTo(108, 78); g.lineTo(126, 150); g.lineTo(140, 118); g.closePath(); g.fill();
    return c.toDataURL("image/png");
  }
  async function desktopUpdate() {
    if (!DESK || !DESK.tray || !S.D) return;
    const D = S.D, c = D.cur, s72 = D.snow[72];
    const tF = S.cond.cur && S.cond.live.cur ? S.cond.cur.temp : c ? U.cToF(c.tC) : null;
    const w = S.cond.cur && S.cond.live.cur ? S.cond.cur.windMph : c ? U.msToMph(c.windMs) : null;
    const title = (isNum(tF) ? Math.round(tF) + "° " : "") + (isNum(w) ? Math.round(w) + "mph " : "") + (isNum(s72) ? "❄" + fmtIn(s72, false) + "″" : "");
    try { await DESK.app.dock.setBadge(isNum(s72) && U.cmToIn(s72) >= 1 ? fmtIn(s72, false) + "″" : ""); } catch (e) { /* not from dock */ }
    let ps = {};
    try { ps = await DESK.permissions.state(); } catch (e) { return; }
    if (ps["menu-bar"] === "granted") {
      DESK.tray.set({
        title: title.slice(0, 30), toolTip: $("verdict").textContent.slice(0, 100),
        menu: [{ label: $("verdict").textContent.slice(0, 60), enabled: false }, { type: "separator" },
          { label: "Open forecast", click: () => DESK.window.show().catch(() => {}) },
          { label: "Refresh", click: () => loadLive(true) },
          { label: "Avalanche center", href: "https://www.mountwashingtonavalanchecenter.org/" }],
      }).catch(() => {});
    }
    if (ps.notifications === "granted" && Object.keys(S.live).length) {
      let prev = null; try { prev = JSON.parse(localStorage.getItem("pr-notify") || "null"); } catch (e) { prev = null; }
      const cur = { s72: isNum(s72) ? U.cmToIn(s72) : 0, danger: D.danger.level || 0, at: Date.now() };
      const msgs = [];
      if (prev && cur.s72 - prev.s72 >= 2) msgs.push("Snow forecast up to " + cur.s72.toFixed(1) + " in for the next 3 days (was " + prev.s72.toFixed(1) + ").");
      if (prev && cur.danger !== prev.danger && cur.danger) msgs.push("Avalanche danger now " + cur.danger + " (" + DANGER[cur.danger][0] + ").");
      if (msgs.length) DESK.notification.show({ body: ("Mt Washington: " + msgs.join(" ")).slice(0, 300) }).catch(() => {});
      try { localStorage.setItem("pr-notify", JSON.stringify(cur)); } catch (e) { /* off */ }
    }
  }

  // ------------------------------------------------------------------ boot
  async function boot() {
    window.addEventListener("hashchange", route);
    try {
      const r = await fetch("wx_snapshot.json");
      const j = await r.json();
      S.raw = j.raw || {}; S.takenAt = Date.parse(j.takenAt);
    } catch (e) { console.error("snapshot", e); }
    S.now = S.takenAt || Date.now(); // saved data: the forecast clock is when it was taken
    S.tab = (location.hash || "#now").slice(1);
    if (!TABS.includes(S.tab)) S.tab = "now";
    renderAll();
    route();
    const mq = matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener && mq.addEventListener("change", rerenderPlots);
    // capabilities light up later
    if (window.claude && window.claude.use) {
      window.claude.use("mcp").then(m => { S.mcp = m; statusLine(); if (m) { loadLive(); setInterval(() => { if (!document.hidden) loadLive(); }, 30 * 60e3); } }).catch(() => {});
      window.claude.use("sample").then(s => { SAMPLE = s; renderBriefing(); }).catch(() => {});
      desktopInit();
    }
  }
  boot();
})();
