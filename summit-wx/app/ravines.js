// Ravines: 3D lidar wind-loading map for Tuckerman / Huntington / Gulf of Slides,
// driven by observed AND forecast summit wind and snow. DOM module.
// Needs: window.Plotly, window.TERRAIN, window.Core.
(function (root) {
  const COLORS = ["#f59e0b", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#2563eb", "#a16207", "#0d9488"];
  const OVERLAP = [220, 38, 38];
  const TZ = "America/New_York";
  const H = 3600e3;
  // key, label, past hours, future hours
  const WINDOWS = [
    ["p24", "Past 24h", 24, 0], ["p72", "Past 72h", 72, 0], ["p168", "Past 7d", 168, 0],
    ["n24", "Next 24h", 0, 24], ["n48", "Next 48h", 0, 48], ["n72", "Next 72h", 0, 72],
    ["pn72", "Past 72h + next 72h", 72, 72],
  ];
  const VIEWS = [["events", "Events"], ["combined", "Combined"], ["slope", "Slope angle"]];
  const HEAD_E = 316399, HEAD_N = 4903337;

  const CSS = `
.rv{--rv-bg:var(--bg,#f6f5f2);--rv-panel:var(--panel,#fff);--rv-ink:var(--ink,#1c1c1c);--rv-mute:var(--mute,#6b6b6b);--rv-line:var(--line,#e3e1dc);--rv-acc:var(--acc,#1f3a5f);--rv-warn:var(--warn,#b45309);
 color:var(--rv-ink);font:inherit;font-size:14px;line-height:1.4;box-sizing:border-box;min-width:0}
.rv *{box-sizing:border-box}
.rv-main{display:grid;grid-template-columns:minmax(0,1fr);gap:0;background:var(--rv-bg)}
@media (min-width:900px){.rv-main{grid-template-columns:360px minmax(0,1fr)}}
.rv-side{padding:12px 14px;background:var(--rv-panel);border-bottom:1px solid var(--rv-line);min-width:0}
@media (min-width:900px){.rv-side{border-right:1px solid var(--rv-line);border-bottom:0}}
.rv-right{display:flex;flex-direction:column;min-width:0}
.rv-sec{margin-bottom:16px;min-width:0}
.rv-sec h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--rv-mute);margin:0 0 6px;font-weight:600}
.rv-seg{display:flex;flex-wrap:wrap;gap:4px}
.rv button{font:inherit;font-size:13px;padding:5px 10px;border:1px solid var(--rv-line);background:var(--rv-panel);color:var(--rv-ink);border-radius:6px;cursor:pointer}
.rv button.on{background:var(--rv-acc);color:var(--rv-panel);border-color:var(--rv-acc)}
.rv input[type=datetime-local]{font:inherit;font-size:12px;padding:3px;border:1px solid var(--rv-line);border-radius:5px;background:var(--rv-panel);color:var(--rv-ink);width:100%;min-width:0}
.rv-row{display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap}
.rv-row input[type=range]{flex:1;min-width:80px}
.rv-ck{display:flex;gap:6px;align-items:center;font-size:13px;margin-top:6px;cursor:pointer}
.rv details>summary{cursor:pointer;color:var(--rv-mute);font-size:12.5px;margin-top:8px}
.rv-ev{display:grid;grid-template-columns:18px 16px minmax(0,1fr);gap:6px;align-items:start;padding:7px 0;border-top:1px solid var(--rv-line);font-size:13px;cursor:pointer}
.rv-chip{width:14px;height:14px;border-radius:3px;margin-top:2px;flex:none;display:inline-block}
.rv-chip.fc{background:transparent!important;border:2px dashed currentColor}
.rv-tag{display:inline-block;font-size:10.5px;font-weight:600;padding:0 6px;border-radius:99px;border:1px dashed var(--rv-acc);color:var(--rv-acc);margin-left:4px;vertical-align:1px}
.rv-sub{color:var(--rv-mute);font-size:12px}
.rv-empty{color:var(--rv-mute);font-size:13px;padding:8px 0}
.rv-note{font-size:12px;color:var(--rv-mute)}
.rv-lbl{width:110px;flex:none}
.rv-rose{height:230px;width:100%}
.rv-view{position:relative;min-height:420px;height:62vh;max-height:760px}
@media (min-width:900px){.rv-view{height:68vh;min-height:480px}}
.rv-map{width:100%;height:100%}
.rv-busy{position:absolute;top:10px;right:10px;background:var(--rv-panel);border:1px solid var(--rv-line);padding:5px 10px;border-radius:6px;font-size:12.5px;display:none;z-index:3}
.rv-readout{position:absolute;left:10px;bottom:10px;background:var(--rv-panel);border:1px solid var(--rv-line);padding:7px 10px;border-radius:6px;font-size:12.5px;max-width:min(300px,62%);opacity:.95;z-index:2}
.rv-legend{position:absolute;right:10px;bottom:10px;background:var(--rv-panel);border:1px solid var(--rv-line);padding:7px 10px;border-radius:6px;font-size:12px;max-width:min(240px,44%);opacity:.95;z-index:2}
.rv-legend:has(.rv-lg-long){}
@media (max-width:600px){.rv-lg-long{display:none}.rv-legend:has(.rv-lg-long){display:none}.rv-readout{max-width:92%}}
.rv-lg{display:flex;gap:6px;align-items:center;margin:2px 0}
.rv-tl-wrap{padding:8px 12px 12px;border-top:1px solid var(--rv-line);background:var(--rv-panel)}
.rv-tl-wrap h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.06em;color:var(--rv-mute);margin:0 0 4px;font-weight:600}
.rv-timeline{height:220px;width:100%}
.rv-eddy{margin-top:6px;padding:6px 8px;border-left:3px solid var(--rv-warn);background:var(--rv-bg);font-size:12.5px;display:none}
.rv-foot{padding:10px 14px;border-top:1px solid var(--rv-line);background:var(--rv-panel)}
`;

  const hex = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
  const fmt = t => new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const nyStr = t => new Date(t).toLocaleString("sv-SE", { timeZone: TZ }).replace(" ", "T");
  const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function injectStyle() {
    if (document.getElementById("rv-style")) return;
    const s = document.createElement("style"); s.id = "rv-style"; s.textContent = CSS; document.head.appendChild(s);
  }

  function mount(container, opts) {
    opts = opts || {};
    injectStyle();
    const C = root.Core, P = root.Plotly;
    const S = {
      obs: opts.obs || [], forecast: opts.forecast || [], headwall: opts.headwall || null,
      summitDir: opts.summitDir == null ? null : opts.summitDir,
      ravine: "tuck", win: null, userWin: false, custom: null, memoryH: 24, thr: 15, ignoreSnow: false,
      view: "events", lines: true, top: false, disabled: new Set(), weather: { hours: [], events: [] },
      series: [], nowT: Date.now(),
    };
    const terrains = {}, meshes = {}; let loadCache = {}, loadCount = 0;
    let token = 0, destroyed = false, mapReady = false, pulling = false;

    // ---------- DOM ----------
    const rootEl = document.createElement("div");
    rootEl.className = "rv";
    rootEl.innerHTML = `
<div class="rv-main">
 <div class="rv-side">
  <div class="rv-sec"><h2>Ravine</h2><div class="rv-seg" data-r="ravines"></div></div>
  <div class="rv-sec"><h2>Time window</h2>
   <div class="rv-seg" data-r="windows"></div>
   <details data-r="customBox"><summary>Custom dates</summary>
    <div class="rv-row"><span class="rv-note" style="width:38px">From</span><input type="datetime-local" data-r="cStart"></div>
    <div class="rv-row"><span class="rv-note" style="width:38px">To</span><input type="datetime-local" data-r="cEnd"></div>
    <div class="rv-row"><button data-r="cApply">Show this range</button><span class="rv-note" data-r="cMsg"></span></div>
   </details>
  </div>
  <div class="rv-sec"><h2>Loading events</h2>
   <div data-r="events"></div>
   <div data-r="roseBox" style="display:none"><div class="rv-rose" data-r="rose"></div>
    <div class="rv-note">Slope aspects the enabled events load (wind from NW loads slopes facing SE). Dashed bars: forecast.</div></div>
   <details><summary>How events are found</summary>
    <p class="rv-note">An hour counts as a loading hour when there's snow available to move and the summit wind is above the threshold. Snow is "available" if KMWN reported (or the model forecasts) snow, snow grains or ice pellets within the snow memory window, or blowing or drifting snow that hour, with temps at or below 34°F. Loading hours are grouped into events. A new event starts after a 6-hour lull or when the wind swings more than 50° and stays there.</p>
    <div class="rv-row"><span class="rv-note rv-lbl">Snow memory</span><input type="range" data-r="mem" min="6" max="72" step="6" value="24"><span data-r="memV" class="rv-note">24 h</span></div>
    <div class="rv-row"><span class="rv-note rv-lbl">Wind threshold</span><input type="range" data-r="thr" min="8" max="30" step="1" value="15"><span data-r="thrV" class="rv-note">15 kt</span></div>
    <label class="rv-ck"><input type="checkbox" data-r="ignoreSnow"> Ignore snow, show wind-only loading</label>
   </details>
  </div>
  <div class="rv-sec"><h2>Map</h2>
   <div class="rv-seg" data-r="views"></div>
   <label class="rv-ck"><input type="checkbox" data-r="lines" checked> Drift lines (rollovers, gully walls, crests)</label>
   <div class="rv-row"><button data-r="cam3d" class="on">3D view</button><button data-r="camTop">Top view</button></div>
   <div class="rv-eddy" data-r="eddy"></div>
  </div>
 </div>
 <div class="rv-right">
  <div class="rv-view"><div class="rv-map" data-r="map"></div>
   <div class="rv-busy" data-r="busy">Computing…</div>
   <div class="rv-readout rv-note" data-r="readout">Hover the terrain for slope, aspect and loading.</div>
   <div class="rv-legend" data-r="legend"></div></div>
  <div class="rv-tl-wrap"><h2>Summit wind (KMWN observed, model forecast)</h2><div class="rv-timeline" data-r="timeline"></div>
   <p class="rv-note" style="margin:4px 0 0">Dots: wind direction each hour, colored by event, sized by speed (open dots = forecast). Grey line: speed (dashed = forecast). Blue bands: snow reported or forecast. Vertical line: now. Times are Eastern.</p></div>
  <div class="rv-foot"><p class="rv-note" style="margin:0">Terrain: USGS 1 m lidar (2016), shown at 5 m. Wind: Mount Washington Observatory's summit obs (KMWN) via Iowa Environmental Mesonet, plus model winds. Summit wind is not ravine wind; terrain steers flow. Forecast loading uses model winds at summit level and is a planning aid only. MWAC's forecast and your own observations make the call.</p></div>
 </div>
</div>`;
    container.appendChild(rootEl);
    const q = k => rootEl.querySelector(`[data-r="${k}"]`);
    const el = {};
    ["ravines", "windows", "customBox", "cStart", "cEnd", "cApply", "cMsg", "events", "roseBox", "rose", "mem", "memV", "thr", "thrV",
      "ignoreSnow", "views", "lines", "cam3d", "camTop", "eddy", "map", "busy", "readout", "legend", "timeline"].forEach(k => el[k] = q(k));

    // ---------- helpers ----------
    function isDark() {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(rootEl).color || "");
      return m ? (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) > 140 : false;
    }
    const inkColor = () => getComputedStyle(rootEl).color || "#333";
    const busy = on => { el.busy.style.display = on ? "block" : "none"; };
    function terrain(k) { return terrains[k] || (terrains[k] = C.decodeTerrain(root.TERRAIN[k])); }
    const hasFc = () => S.forecast.length > 0;
    function curWin() { return S.win || (hasFc() ? "pn72" : "p72"); }

    function recomputeSeries() {
      const lastObs = S.obs.length ? S.obs[S.obs.length - 1].t : -Infinity;
      const fc = S.forecast.filter(r => r.t > lastObs).map(r => Object.assign({}, r, { fc: true }));
      S.series = S.obs.concat(fc);
      // "now": real now, held between the last obs and the first forecast hour
      const firstFc = fc.length ? fc[0].t : Infinity;
      if (!S.obs.length && !fc.length) S.nowT = Date.now();
      else if (fc.length) S.nowT = Math.max(lastObs === -Infinity ? firstFc : lastObs, Math.min(Date.now(), firstFc));
      else S.nowT = lastObs;
    }
    function windowRange() {
      if (S.custom) return S.custom;
      const w = WINDOWS.find(x => x[0] === curWin()) || WINDOWS[1];
      return { start: S.nowT - w[2] * H, end: S.nowT + w[3] * H };
    }

    // ---------- terrain mesh ----------
    function buildMesh(T) {
      const { nx, ny, res, z } = T, n = T.n;
      const x = new Float32Array(n), y = new Float32Array(n);
      for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) { const i = r * nx + c; x[i] = c * res; y[i] = (ny - 1 - r) * res; }
      const tri = (nx - 1) * (ny - 1) * 2, I = new Int32Array(tri), J = new Int32Array(tri), K = new Int32Array(tri);
      let t = 0;
      for (let r = 0; r < ny - 1; r++) for (let c = 0; c < nx - 1; c++) {
        const a = r * nx + c, b = a + 1, d = a + nx, e = d + 1;
        I[t] = a; J[t] = d; K[t] = b; t++;
        I[t] = b; J[t] = d; K[t] = e; t++;
      }
      return { x, y, z, I, J, K };
    }

    // ---------- loading (cached, lazy, yields) ----------
    const evKey = e => `${S.ravine}|${e.hours.map(h => h.t + ":" + h.dir + ":" + h.w.toFixed(3)).join(",")}`;
    async function getLoad(T, e) {
      const key = "L" + evKey(e);
      if (loadCache[key]) return loadCache[key];
      const bins = new Set(e.hours.map(h => Math.round(h.dir / 10) * 10 % 360));
      for (const k of bins) { await frame(); C.sx(T, k); await frame(); C.sb(T, k); }  // warm per-direction caches, one chunk each
      await frame();
      if (loadCount > 60) { loadCache = {}; loadCount = 0; }
      const L = C.eventLoad(T, e);
      loadCount++;
      return (loadCache[key] = { L, p99: C.percentile(L, 0.99) || 1 });
    }
    function getLines(T, e) {
      const key = "D" + S.ravine + "|" + Math.round(e.dir / 10);
      return loadCache[key] || (loadCache[key] = C.driftLines(T, e));
    }

    function colors(T, evs, loads) {
      const n = T.n, out = new Array(n), view = S.view;
      const lines = S.lines && view !== "slope" ? evs.map(o => getLines(T, o.e)) : [];
      const cols = evs.map(o => hex(COLORS[o.k % COLORS.length]));
      const maxW = Math.max(1e-9, ...evs.map(o => o.e.wsum));
      const rel = evs.map(o => Math.max(0.35, Math.sqrt(o.e.wsum / maxW)));
      for (let i = 0; i < n; i++) {
        const g = 70 + 170 * T.shade[i];
        let r = g, gg = g, b = g * 0.98, a = 0, cr = 0, cg = 0, cb = 0;
        if (view === "slope") {
          const s = T.slope[i];
          const c = s >= 45 ? [126, 34, 206] : s >= 40 ? [220, 38, 38] : s >= 35 ? [234, 88, 12] : s >= 30 ? [234, 179, 8] : null;
          if (c) { cr = c[0]; cg = c[1]; cb = c[2]; a = 0.7; }
        } else if (view === "combined") {
          let tot = 0; loads.forEach(L => { tot += L.L[i] / L.p99; });
          if (tot > 0.3) { const v = Math.min(1, (tot - 0.3) / 1.2); cr = 255; cg = Math.round(220 - 190 * v); cb = Math.round(80 - 60 * v); a = 0.35 + 0.55 * v; }
        } else {
          let best = -1, bestI = 0, s1 = -1, cross = false;
          for (let k = 0; k < loads.length; k++) {
            const v = loads[k].L[i] / loads[k].p99;
            if (v > 0.55) { if (s1 < 0) s1 = k; else if (C.angDiff(evs[k].e.dir, evs[s1].e.dir) > 40) cross = true; }
            if (v > 0.45 && v >= bestI * 0.8) { bestI = Math.max(v, bestI); best = k; }
          }
          if (cross) { cr = OVERLAP[0]; cg = OVERLAP[1]; cb = OVERLAP[2]; a = 0.85; }
          else if (best >= 0) { cr = cols[best][0]; cg = cols[best][1]; cb = cols[best][2]; a = (0.3 + 0.55 * Math.min(1, (bestI - 0.45) / 0.55)) * rel[best]; }
        }
        for (let k = 0; k < lines.length; k++) if (lines[k][i] && loads[k].L[i] / loads[k].p99 > 0.45) {
          const c = view === "events" ? cols[k] : [120, 20, 20];
          cr = c[0] * 0.55; cg = c[1] * 0.55; cb = c[2] * 0.55; a = 0.95 * (view === "events" ? rel[k] : 1); break;
        }
        r = r * (1 - a) + cr * a; gg = gg * (1 - a) + cg * a; b = b * (1 - a) + cb * a;
        out[i] = `rgb(${r | 0},${gg | 0},${b | 0})`;
      }
      return out;
    }

    // ---------- map ----------
    const camera = () => S.top ? { eye: { x: 0, y: 0, z: 2.2 }, up: { x: 0, y: 1, z: 0 } } : { eye: { x: 1.55, y: -0.35, z: 0.95 }, up: { x: 0, y: 0, z: 1 } };
    function drawMap(T, evs, loads) {
      const M = meshes[S.ravine] || (meshes[S.ravine] = buildMesh(T));
      const dark = isDark(), ink = inkColor();
      const trace = { type: "mesh3d", x: M.x, y: M.y, z: M.z, i: M.I, j: M.J, k: M.K, vertexcolor: colors(T, evs, loads), flatshading: false,
        lighting: { ambient: 0.9, diffuse: 0.25, specular: 0.02, roughness: 1, fresnel: 0 }, hoverinfo: "none" };
      const ax = { showgrid: false, zeroline: false, showticklabels: false, title: { text: "" }, showbackground: false, showspikes: false };
      let zmax = -1e9; for (let i = 0; i < T.n; i += 97) if (T.z[i] > zmax) zmax = T.z[i];
      const layout = {
        margin: { l: 0, r: 0, t: 0, b: 0 }, paper_bgcolor: "rgba(0,0,0,0)",
        scene: { xaxis: ax, yaxis: ax, zaxis: Object.assign({}, ax), aspectmode: "data", camera: camera(), dragmode: "orbit",
          annotations: [{ x: T.nx * T.res * 0.5, y: T.ny * T.res, z: zmax + 40, text: "N ↑", showarrow: false, font: { color: ink } }] },
        uirevision: S.ravine + (S.top ? "t" : "3"),
      };
      const traces = [trace], hs = S.headwall;
      if (S.ravine === "tuck" && hs) {
        const c = Math.round((HEAD_E - T.x0) / T.res), r = Math.round((T.y1 - HEAD_N) / T.res);
        if (c >= 0 && c < T.nx && r >= 0 && r < T.ny) {
          const zz = T.z[r * T.nx + c] + 25, w = hs.wind != null ? `${C.compass(hs.dir || 0)} ${Math.round(hs.wind)} mph` : "no wind";
          traces.push({ type: "scatter3d", mode: "markers+text", x: [c * T.res], y: [(T.ny - 1 - r) * T.res], z: [zz],
            marker: { size: 5, color: dark ? "#fff" : "#111", line: { color: dark ? "#111" : "#fff", width: 2 } },
            text: [`Headwall stn ${hs.temp != null ? Math.round(hs.temp) + "°F" : ""} · ${w}`], textposition: "top center",
            textfont: { size: 12, color: ink }, hoverinfo: "skip" });
        }
      }
      P.react(el.map, traces, layout, { displaylogo: false, responsive: true, modeBarButtonsToRemove: ["toImage"] });
      if (!mapReady) {
        mapReady = true;
        el.map.on("plotly_hover", ev => {
          const p = ev.points && ev.points[0]; if (!p || p.pointNumber == null) return;
          const i = p.pointNumber, T2 = terrain(S.ravine);
          const parts = [];
          S.weather.events.forEach((e, k) => {
            if (S.disabled.has(k)) return;
            const L = loadCache["L" + evKey(e)]; if (!L) return;
            const v = L.L[i] / L.p99;
            parts.push(`<span style="color:${COLORS[k % COLORS.length]}">${isFc(e) ? "◩" : "■"}</span> ${Math.round(Math.min(v, 1.5) * 100)}`);
          });
          el.readout.innerHTML = `<b>${Math.round(T2.z[i] * 3.281)} ft</b> · slope <b>${T2.slope[i].toFixed(0)}°</b> · faces <b>${C.compass(T2.aspect[i])}</b> (${T2.aspect[i].toFixed(0)}°)` +
            (parts.length ? `<br>Loading score by event: ${parts.join(" &nbsp;")}` : "");
        });
      }
    }
    function drawLegend() {
      const L = el.legend, W = S.weather;
      if (S.view === "slope") L.innerHTML = [["#eab308", "30–35°"], ["#ea580c", "35–40°"], ["#dc2626", "40–45°"], ["#7e22ce", "45°+"]].map(([c, t]) => `<div class="rv-lg"><span class="rv-chip" style="background:${c}"></span>${t}</div>`).join("");
      else if (S.view === "combined") L.innerHTML = `<div class="rv-lg"><span class="rv-chip" style="background:#ffd250"></span>light</div><div class="rv-lg"><span class="rv-chip" style="background:#ff2010"></span>heavy, all events summed</div>`;
      else L.innerHTML = W.events.length ? `<div class="rv-note rv-lg-long">Color = which event loaded it (forecast events too: that is what's coming). Small, short events show fainter. Red = events from different directions loaded the same spot. Darker strokes = drift lines.</div>` : `<div class="rv-note">Nothing loading in this window.</div>`;
    }

    async function render() {
      const my = ++token;
      busy(true);
      try {
        await frame();
        if (my !== token || destroyed) return;
        const T = terrain(S.ravine);
        const evs = S.weather.events.map((e, k) => ({ e, k })).filter(o => !S.disabled.has(o.k));
        const loads = [];
        for (const o of evs) {
          const L = await getLoad(T, o.e);
          if (my !== token || destroyed) return;
          loads.push(L);
        }
        await frame();
        if (my !== token || destroyed) return;
        drawMap(T, evs, loads); drawLegend(); drawRose(); drawTimeline();
        busy(false);
      } catch (err) { busy(false); throw err; }
    }

    // ---------- events UI ----------
    const isFc = e => e.hours.filter(h => h.fc).length > e.hours.length * 0.5;
    function drawEvents() {
      const W = S.weather, box = el.events, rg = windowRange();
      if (!W.events.length) {
        const futureOnly = rg.start >= S.nowT - 1;
        const spanH = Math.round((rg.end - rg.start) / H);
        let msg;
        if (futureOnly && !hasFc()) msg = "No forecast loaded yet, so there is nothing to show for the future.";
        else if (futureOnly) msg = `No loading forecast in the next ${spanH} h: light winds or no new snow expected.`;
        else msg = `No loading in this window. ${S.ignoreSnow ? "Wind stayed under the threshold." : "Either no recent snow or the wind stayed light, so nothing was moving. Try a longer window, or tick “Ignore snow” under How events are found."}`;
        box.innerHTML = `<div class="rv-empty">${msg}</div>`;
        return;
      }
      box.innerHTML = W.events.map((e, k) => {
        const f = isFc(e), col = COLORS[k % COLORS.length];
        return `<label class="rv-ev"><input type="checkbox" data-k="${k}" ${S.disabled.has(k) ? "" : "checked"}>
      <span class="rv-chip${f ? " fc" : ""}" style="background:${col};color:${col}"></span>
      <span><b>${C.compass(e.dir)} ${Math.round(e.dir)}°</b> · avg ${Math.round(e.meanKt)} kt (${Math.round(e.meanKt * 1.151)} mph)${f ? '<span class="rv-tag">Forecast</span>' : ""}
      <div class="rv-sub">${fmt(e.start)} → ${fmt(e.end)} · ${e.n} h loading${e.snowHours ? `, snowing ${e.snowHours} h` : ", no new snow, moving what was there"}</div></span>
    </label>`;
      }).join("") + (W.events.length > 1 ? `<div class="rv-lg" style="margin-top:8px"><span class="rv-chip" style="background:rgb(${OVERLAP})"></span><span class="rv-note">Red: loaded by two or more events from different directions (40°+ apart). Same-direction events just stack. Darker strokes are drift lines.</span></div>` : `<div class="rv-note" style="margin-top:6px">Darker strokes are drift lines.</div>`);
      box.querySelectorAll("input[data-k]").forEach(cb => cb.onchange = () => {
        const k = +cb.dataset.k; cb.checked ? S.disabled.delete(k) : S.disabled.add(k); render();
      });
    }

    // ---------- aspect rose ----------
    function drawRose() {
      const W = S.weather, N = 16, step = 360 / N;
      const obsW = new Array(N).fill(0), fcW = new Array(N).fill(0);
      let any = false;
      W.events.forEach((e, k) => {
        if (S.disabled.has(k)) return;
        const asp = (e.dir + 180) % 360, w = e.wsum != null ? e.wsum : e.n * e.meanKt;
        const pos = asp / step, i0 = Math.floor(pos) % N, i1 = (i0 + 1) % N, f = pos - Math.floor(pos);
        const arr = isFc(e) ? fcW : obsW;
        arr[i0] += w * (1 - f); arr[i1] += w * f; any = true;
      });
      el.roseBox.style.display = any ? "block" : "none";
      if (!any) { try { P.purge(el.rose); } catch (e) { } return; }
      const theta = Array.from({ length: N }, (_, i) => i * step), dark = isDark(), ink = inkColor();
      const lbl = theta.map(t => C.compass(t));
      const acc = dark ? "#8fb3e0" : "#1f3a5f";
      P.react(el.rose, [
        { type: "barpolar", theta, r: obsW, width: step * 0.92, name: "Observed", marker: { color: acc, line: { color: acc, width: 1 } }, text: lbl, hovertemplate: "Faces %{text}<br>load %{r:.1f}<extra>observed</extra>" },
        { type: "barpolar", theta, r: fcW, width: step * 0.92, name: "Forecast", marker: { color: "rgba(245,158,11,0.35)", line: { color: "#f59e0b", width: 1.5 } }, text: lbl, hovertemplate: "Faces %{text}<br>load %{r:.1f}<extra>forecast</extra>" },
      ], {
        margin: { l: 30, r: 30, t: 28, b: 28 }, paper_bgcolor: "rgba(0,0,0,0)", showlegend: false, font: { size: 11, color: ink },
        title: { text: "Loaded aspects", font: { size: 12 }, x: 0.02, y: 0.98, xanchor: "left" },
        polar: { bgcolor: "rgba(0,0,0,0)", barmode: "stack", radialaxis: { showticklabels: false, ticks: "", gridcolor: dark ? "#3a3a3a" : "#ddd", linecolor: "rgba(0,0,0,0)" },
          angularaxis: { direction: "clockwise", rotation: 90, tickmode: "array", tickvals: [0, 45, 90, 135, 180, 225, 270, 315], ticktext: ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], gridcolor: dark ? "#3a3a3a" : "#ddd", linecolor: dark ? "#555" : "#bbb" } },
      }, { displayModeBar: false, responsive: true });
    }

    // ---------- timeline ----------
    function drawTimeline() {
      const hs = S.weather.hours, dark = isDark(), ink = inkColor();
      const obsH = hs.filter(h => !h.fc), fcH = hs.filter(h => h.fc);
      const colOf = h => h.event >= 0 && !S.disabled.has(h.event) ? COLORS[h.event % COLORS.length] : (dark ? "#6a6a6a" : "#c4c4c4");
      const grey = dark ? "#8a8a8a" : "#9a9a9a";
      const shapes = hs.filter(h => h.snowing).map(h => ({ type: "rect", xref: "x", yref: "paper", x0: nyStr(h.t - 30 * 60e3), x1: nyStr(h.t + 30 * 60e3), y0: 0, y1: 1,
        fillcolor: h.fc ? "rgba(96,165,250,0.10)" : "rgba(96,165,250,0.20)", line: h.fc ? { color: "rgba(96,165,250,0.5)", width: 1, dash: "dot" } : { width: 0 }, layer: "below" }));
      const rg = windowRange();
      const annotations = [];
      if (S.nowT >= rg.start && S.nowT <= rg.end) {
        shapes.push({ type: "line", xref: "x", yref: "paper", x0: nyStr(S.nowT), x1: nyStr(S.nowT), y0: 0, y1: 1, line: { color: dark ? "#fca5a5" : "#dc2626", width: 1.5, dash: "dash" } });
        annotations.push({ x: nyStr(S.nowT), xref: "x", y: 1, yref: "paper", text: "now", showarrow: false, yanchor: "bottom", font: { size: 10, color: dark ? "#fca5a5" : "#dc2626" } });
      }
      const xs = a => a.map(h => nyStr(h.t));
      const dirTrace = (arr, open) => ({ x: xs(arr), y: arr.map(h => h.dir), type: "scatter", mode: "markers", name: open ? "forecast dir" : "dir",
        marker: { symbol: open ? "circle-open" : "circle", color: arr.map(colOf), size: arr.map(h => 4 + (h.kt || 0) / 9), line: { width: open ? 1.6 : 0, color: arr.map(colOf) } },
        customdata: arr.map(h => [C.compass(h.dir || 0), h.kt, h.wx || "—", h.tmpf, open ? "forecast" : "observed"]),
        hovertemplate: "%{customdata[0]} %{y}° · %{customdata[1]} kt · %{customdata[3]}°F<br>%{customdata[2]} (%{customdata[4]})<extra></extra>" });
      const fcLine = obsH.length && fcH.length ? [obsH[obsH.length - 1]].concat(fcH) : fcH;
      P.react(el.timeline, [
        { x: xs(obsH), y: obsH.map(h => h.kt), yaxis: "y2", type: "scatter", mode: "lines", line: { color: grey, width: 1.5 }, name: "kt", hovertemplate: "%{y} kt<extra></extra>" },
        { x: xs(fcLine), y: fcLine.map(h => h.kt), yaxis: "y2", type: "scatter", mode: "lines", line: { color: grey, width: 1.5, dash: "dash" }, opacity: 0.8, name: "kt forecast", hovertemplate: "%{y} kt (forecast)<extra></extra>" },
        dirTrace(obsH, false), dirTrace(fcH, true),
      ], {
        margin: { l: 30, r: 46, t: 14, b: 30 }, showlegend: false, shapes, annotations, paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
        font: { size: 10.5, color: ink },
        xaxis: { type: "date", showgrid: false, range: [nyStr(rg.start), nyStr(rg.end)], tickformat: "%a %-I%p" },
        yaxis: { range: [0, 360], tickvals: [0, 90, 180, 270, 360], ticktext: ["N", "E", "S", "W", "N"], gridcolor: dark ? "#333" : "#eee" },
        yaxis2: { overlaying: "y", side: "right", rangemode: "tozero", showgrid: false, tickformat: "d", ticksuffix: " kt" },
      }, { displayModeBar: false, responsive: true });
    }

    // ---------- analysis + controls ----------
    function drawEddy() {
      const h = S.headwall;
      if (h && h.dir != null && S.summitDir != null && C.angDiff(h.dir, S.summitDir) > 90) {
        el.eddy.style.display = "block";
        el.eddy.textContent = `Ravine wind is ${Math.round(C.angDiff(h.dir, S.summitDir))}° off the summit wind right now. Eddy flow in the bowl.`;
      } else el.eddy.style.display = "none";
    }
    function recompute() {
      recomputeSeries();
      const r = windowRange();
      S.weather = C.analyseWeather(S.series, { start: r.start, end: r.end, memoryH: S.memoryH, thresholdKt: S.thr, ignoreSnow: S.ignoreSnow });
      S.disabled = new Set([...S.disabled].filter(k => k < S.weather.events.length));
      drawEvents(); drawEddy(); buildWindowButtons();
      render();
    }
    function segButtons(box, items, cur, onPick) {
      box.innerHTML = "";
      items.forEach(([v, label]) => {
        const b = document.createElement("button"); b.textContent = label; b.className = v === cur() ? "on" : "";
        b.onclick = () => onPick(v);
        box.appendChild(b);
      });
    }
    function buildWindowButtons() {
      segButtons(el.windows, WINDOWS.map(w => [w[0], w[1]]), () => (S.custom ? null : curWin()), v => { S.custom = null; S.win = v; S.userWin = true; S.disabled.clear(); recompute(); });
    }
    function init() {
      segButtons(el.ravines, Object.keys(root.TERRAIN).map(k => [k, root.TERRAIN[k].name]), () => S.ravine, v => {
        S.ravine = v; [...el.ravines.children].forEach((c, i) => c.className = Object.keys(root.TERRAIN)[i] === v ? "on" : ""); render();
      });
      segButtons(el.views, VIEWS, () => S.view, v => {
        S.view = v; [...el.views.children].forEach((c, i) => c.className = VIEWS[i][0] === v ? "on" : ""); render();
      });
      el.lines.onchange = e => { S.lines = e.target.checked; render(); };
      const cam = top => { S.top = top; el.cam3d.className = top ? "" : "on"; el.camTop.className = top ? "on" : ""; render(); };
      el.cam3d.onclick = () => cam(false); el.camTop.onclick = () => cam(true);
      const toLocalInput = t => nyStr(t).slice(0, 16);
      const syncInputs = () => { const r = windowRange(); el.cStart.value = toLocalInput(r.start); el.cEnd.value = toLocalInput(r.end); };
      syncInputs();
      el.cApply.onclick = async () => {
        const parse = v => { const guess = Date.parse(v + ":00Z"); const off = nyStr(guess); return guess - (Date.parse(off + "Z") - guess); };
        if (!el.cStart.value || !el.cEnd.value) return;
        const start = parse(el.cStart.value), end = parse(el.cEnd.value);
        if (!(end > start)) { el.cMsg.textContent = "End must be after start."; return; }
        S.custom = { start, end }; S.disabled.clear(); el.cMsg.textContent = "";
        const lastObs = S.obs.length ? S.obs[S.obs.length - 1].t : -Infinity;
        const have = S.obs.length && S.obs[0].t <= start - S.memoryH * H && lastObs >= Math.min(end, Date.now() - 2 * H);
        if (!have && typeof opts.onPullRange === "function") {
          el.cMsg.textContent = "Pulling older obs…";
          try { await opts.onPullRange(start - (S.memoryH + 24) * H, end); } catch (e) { }
          el.cMsg.textContent = "";
        } else if (!have) el.cMsg.textContent = "That range is outside the loaded obs.";
        recompute();
      };
      const sl = (k, key, unit) => { el[k].oninput = e => { S[key] = +e.target.value; el[k + "V"].textContent = e.target.value + unit; }; el[k].onchange = () => { S.disabled.clear(); recompute(); }; };
      sl("mem", "memoryH", " h"); sl("thr", "thr", " kt");
      el.ignoreSnow.onchange = e => { S.ignoreSnow = e.target.checked; S.disabled.clear(); recompute(); };
      el._sync = syncInputs;
    }

    // ---------- theme + resize ----------
    let themeRaf = 0;
    const redrawTheme = () => { cancelAnimationFrame(themeRaf); themeRaf = requestAnimationFrame(() => { if (!destroyed && S.weather) { drawRose(); drawTimeline(); if (mapReady) render(); } }); };
    const mo = new MutationObserver(redrawTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const mq = matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", redrawTheme);
    let ro = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => { [el.map, el.timeline, el.rose].forEach(d => { if (d && d.data && d.offsetWidth) try { P.Plots.resize(d); } catch (e) { } }); });
      ro.observe(rootEl);
    }

    // ---------- API ----------
    init();
    recompute();
    return {
      update(u) {
        if (destroyed || !u) return;
        if ("obs" in u && u.obs) S.obs = u.obs;
        if ("forecast" in u && u.forecast) S.forecast = u.forecast;
        if ("headwall" in u) S.headwall = u.headwall;
        if ("summitDir" in u) S.summitDir = u.summitDir == null ? null : u.summitDir;
        if (!S.userWin) S.win = null;
        el._sync();
        recompute();
      },
      events() {
        return S.weather.events.map(e => ({ dir: e.dir, meanKt: e.meanKt, start: e.start, end: e.end, n: e.n, snowHours: e.snowHours, fc: isFc(e) }));
      },
      destroy() {
        destroyed = true; token++;
        mo.disconnect(); if (mq.removeEventListener) mq.removeEventListener("change", redrawTheme); if (ro) ro.disconnect();
        [el.map, el.timeline, el.rose].forEach(d => { try { P.purge(d); } catch (e) { } });
        rootEl.remove();
      },
    };
  }

  const api = { mount };
  if (typeof module !== "undefined") module.exports = api; else root.Ravines = api;
})(typeof window !== "undefined" ? window : globalThis);
