// Mount Washington snow stake: next-3-day summit snowfall (3-model blend), summit obs now, MWAC danger.
const OM = "https://api.open-meteo.com/v1/forecast?latitude=44.27&longitude=-71.3&elevation=1917&hourly=precipitation,temperature_2m,temperature_850hPa,temperature_700hPa,wind_speed_850hPa,wind_direction_850hPa,wind_speed_700hPa,wind_direction_700hPa&models=gfs_seamless,ecmwf_ifs025,gem_seamless&forecast_days=7&timezone=America%2FNew_York&timeformat=unixtime&wind_speed_unit=ms";
const OBS = "https://api.weather.gov/stations/KMWN/observations/latest";
const AV = "https://api.avalanche.org/v2/public/products/map-layer/MWAC";
const APP = "https://claude.ai/artifact/H9heQYeW6VVZWNM4ijUMHV";
const ZONE = "America/New_York";
const MODELS = [["gfs_seamless", "GFS / HRRR"], ["ecmwf_ifs025", "ECMWF"], ["gem_seamless", "Canadian"]];
const DANGER = { 1: ["Low", "#50B848", "#0B2A10"], 2: ["Moderate", "#FFF200", "#2E2A00"], 3: ["Considerable", "#F7941E", "#2E1700"], 4: ["High", "#ED1C24", "#FFFFFF"], 5: ["Extreme", "#231F20", "#FFFFFF"] };

const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const P = (light, dark) => ({ light, dark });
const GROUND = P("#1554A0", "#0C2442"), INK = "#FFFFFF", GRAY = "#FFFFFFC8", TRACK = "#FFFFFF2E", SNOW = "#FFFFFF";
const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: INK, lineLimit: 1, ...o });
const second = (s, font = 15, o = {}) => t(s, font, "regular", { color: GRAY, ...o });

// DATES (from start.js, as they are)
const DAY = 86400000;
const dayAt = (year, month, day) => Date.UTC(year, month - 1, day) / DAY;
const FORMATS = new Map(), formatOf = (locale, options) => { const key = locale + JSON.stringify(options); if (!FORMATS.has(key)) FORMATS.set(key, new Intl.DateTimeFormat(locale, options)); return FORMATS.get(key); };
const dayOf = (when, zone) => {
  if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+)?$/.test(when)) return dayAt(+when.slice(0, 4), +when.slice(5, 7), +when.slice(8, 10));
  if (typeof when === "number" && Math.abs(when) < 1e7) return when;
  const date = new Date(typeof when === "number" && when >= 1e9 && when < 4e9 ? when * 1000 : when ?? NaN), p = {};
  if (isNaN(date)) return NaN;
  for (const { type, value } of formatOf("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date)) p[type] = +value;
  return dayAt(p.year, p.month, p.day);
};
const sayDay = (day, locale, options = { weekday: "short", month: "short", day: "numeric" }) => formatOf(locale, { ...options, timeZone: "UTC" }).format(new Date(day * DAY));
const daysFrom = (first, n) => Array.from({ length: n }, (_, i) => first + i);

// Snow physics, same as the full app: Kuchera snow ratio, wind packing, rain/snow by temperature.
const slr = (t8, t7, t2, ws) => { const tk = Math.max(t8 ?? -99, t7 ?? -99, t2 ?? -99) + 273.15, r = tk > 271.16 ? 12 + (271.16 - tk) : 12 + 2 * (271.16 - tk);
  return Math.min(25, Math.max(5, r)) * Math.min(1, Math.max(0.6, 1 - (ws - 10) / 60)); };
const frac = c => (c == null || c <= 0.5 ? 1 : c >= 2.5 ? 0 : (2.5 - c) / 2);
const R = Math.PI / 180, uv = (s, d) => [-s * Math.sin(d * R), -s * Math.cos(d * R)];
const compass = d => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(d / 45) % 8];
const metric = ctx => ctx.units.system !== "us";
const snowTxt = (ctx, cm, unit = true) => (metric(ctx) ? Math.round(cm) + (unit ? " cm" : "") : (cm / 2.54 < 9.95 ? (cm / 2.54).toFixed(1) : Math.round(cm / 2.54)) + (unit ? "\u2033" : ""));
const tempTxt = (ctx, c) => (c == null ? "–" : ctx.units.temperature === "fahrenheit" ? Math.round(c * 1.8 + 32) + "°F" : Math.round(c) + "°C");
const windTxt = (ctx, ms) => (ms == null ? "–" : ctx.units.system === "metric" ? Math.round(ms * 3.6) + " km/h" : Math.round(ms * 2.237) + " mph");

function snowBetween(h, a, b, list = h.cm) { let s = 0; h.at.forEach((at, i) => { if (at >= a && at < b) s += list[i] ?? 0; }); return s; }

widget = {
  layout: 2,
  initialState: { h: null, now: null, av: null },
  refreshMinutes: 60,
  async load(ctx) {
    const [a, b, c] = await Promise.all([fetch(OM), fetch(OBS, { headers: { Accept: "application/geo+json" } }), fetch(AV)]);
    if (!a.ok) throw new Error("HTTP " + a.status + " for summit forecast: " + (await a.text()).slice(0, 200));
    const H = (await a.json()).hourly, g = (k, m, i) => H[k + "_" + m]?.[i] ?? null;
    const h = { at: H.time.map(x => x * 1000), cm: [], tC: [], ws: [], dir: [], per: MODELS.map(() => []) };
    H.time.forEach((_, i) => {
      let s = 0, k = 0, ts = 0, tk = 0, us = 0, vs = 0, wk = 0;
      MODELS.forEach(([m], j) => {
        const t2 = g("temperature_2m", m, i), w8 = g("wind_speed_850hPa", m, i), d8 = g("wind_direction_850hPa", m, i), w7 = g("wind_speed_700hPa", m, i), d7 = g("wind_direction_700hPa", m, i);
        let ws = 15;
        if (w8 != null && d8 != null && w7 != null && d7 != null) { const [u8, v8] = uv(w8, d8), [u7, v7] = uv(w7, d7), u = u8 + (u7 - u8) * 0.31, v = v8 + (v7 - v8) * 0.31; ws = Math.hypot(u, v) * 1.3; us += u; vs += v; wk++; }
        if (t2 != null) { ts += t2; tk++; }
        const p = g("precipitation", m, i), cm = p == null ? null : p * frac(t2) * slr(g("temperature_850hPa", m, i), g("temperature_700hPa", m, i), t2, ws) / 10;
        h.per[j].push(cm == null ? null : Math.round(cm * 100) / 100);
        if (cm != null) { s += cm; k++; }
      });
      h.cm.push(k ? Math.round(s / k * 100) / 100 : 0);
      h.tC.push(tk ? Math.round(ts / tk * 10) / 10 : null);
      h.ws.push(wk ? Math.round(Math.hypot(us / wk, vs / wk) * 13) / 10 : null);
      h.dir.push(wk ? Math.round((Math.atan2(-us, -vs) / R + 360) % 360) : null);
    });
    ctx.state.h = h;
    if (b.ok) {
      const p = (await b.json()).properties ?? {}, raw = p.rawMessage ?? "", mt = raw.match(/\s(M?\d{2})\/(M?\d{2})?\s/), mw = raw.match(/\s(\d{3}|VRB)(\d{2,3})(?:G\d{2,3})?KT\s/);
      const tc = p.temperature?.value ?? (mt ? +mt[1].replace("M", "-") : null), ws = p.windSpeed?.value != null ? p.windSpeed.value / 3.6 : mw ? +mw[2] * 0.5144 : null;
      const dir = p.windDirection?.value ?? (mw && mw[1] !== "VRB" ? +mw[1] : null);
      ctx.state.now = { at: Date.parse(p.timestamp), tC: tc, ws, dir };
    }
    if (c.ok) {
      const f = (await c.json()).features?.[0]?.properties;
      ctx.state.av = f ? { level: f.danger_level ?? -1, name: f.danger ?? "", advice: f.travel_advice ?? "", link: String(f.link ?? "").trim(), off: !!f.off_season } : null;
    }
  },
  actions: { async refresh(ctx) { await widget.load(ctx); } },
  leftOut: { small: ["refresh"] },
  timeline(ctx) { const next = Math.ceil((ctx.now + 1000) / 14400000) * 14400000; return Array.from({ length: 6 }, (_, i) => ({ at: next + i * 14400000, state: {} })); },

  render(ctx) {
    const f = ctx.family, W = ctx.width, Hh = ctx.height, h = ctx.state.h, nowObs = ctx.state.now, av = ctx.state.av;
    const root = { containerBackground: { linear: [GROUND, GROUND] }, tint: SNOW, color: INK, lineGap: 3, padding: 4, design: "rounded", ...FULL };
    const next3 = h ? snowBetween(h, ctx.now - 1800000, ctx.now + 3 * DAY) : 0;
    const top = metric(ctx) ? [15, 30, 60, 90, 150] : [15.24, 30.48, 60.96, 91.44, 152.4];
    const scale = top.find(x => x >= next3) ?? top[4], fill = Math.min(1, next3 / scale);
    const i0 = h ? Math.max(0, h.at.findIndex(a => a > ctx.now) - 1) : -1;
    const obs = nowObs && nowObs.tC != null ? nowObs : h && i0 >= 0 ? { tC: h.tC[i0], ws: h.ws[i0], dir: h.dir[i0], model: true } : null;
    const nowLine = obs ? tempTxt(ctx, obs.tC) + ", " + (obs.dir != null ? compass(obs.dir) + " " : "") + windTxt(ctx, obs.ws) : "No reading yet";
    const lvl = av ? DANGER[av.level] : null, avName = av ? (lvl ? lvl[0] : av.off ? "Off season" : "No rating") : "Not loaded";

    // The motif: a snow stake. White snow fills the ruler to the forecast depth; ticks mark the scale.
    const stake = (w, hgt, ticks) => ZStack({ align: "bottom", width: w + (ticks ? 8 : 0), height: hgt, label: "Snow stake, " + snowTxt(ctx, next3) },
      ZStack({ align: "bottom", width: w, height: hgt, clip: "capsule", frameAlign: "leading" }, Rectangle({ fill: TRACK, width: w, height: hgt }), Rectangle({ fill: SNOW, width: w, height: fill * hgt })),
      ticks ? Path({ d: [1, 2, 3].flatMap(k => [["M", 0.72, k / 4], ["L", 1, k / 4]]), width: w + 8, height: hgt, stroke: GRAY, lineWidth: 2, lineCap: "round" }) : null);
    const hero = (font = 34) => VStack({ align: "leading", spacing: 2 }, second("Summit snow", 15), t(h ? snowTxt(ctx, next3) : "–", font, "bold", { contentTransition: "numericText", accentable: true }), second("next 3 days", 15));
    const chip = (o = {}) => t(avName, 13, "bold", { color: lvl ? lvl[2] : INK, background: lvl ? lvl[1] : TRACK, cornerRadius: 8, padding: { horizontal: 8 }, height: 24, ...o });
    const again = Button({ action: "refresh" }, Icon("arrow-clockwise", { label: "Refresh", font: 17, color: GRAY, width: 32, height: 32, frameAlign: "topTrailing" }));
    const pair = (a, b) => VStack({ align: "leading", spacing: 4, maxWidth: "infinity", frameAlign: "leading" }, second(a, 13), b);

    if (f === "small") return HStack({ ...root, spacing: 10, align: "top" }, stake(10, 122), VStack({ align: "leading", spacing: 4, ...FULL, frameAlign: "topLeading" }, hero(), Spacer({ minLength: 0 }), t(obs ? tempTxt(ctx, obs.tC) + ", " + windTxt(ctx, obs.ws) : "–", 13, "semibold")));
    if (f === "medium") return HStack({ ...root, spacing: 12, align: "top" }, stake(14, 122, true), VStack({ align: "leading", spacing: 0, width: 112, maxHeight: "infinity", frameAlign: "topLeading" }, hero()),
      ZStack({ align: "topTrailing", ...FULL }, VStack({ align: "leading", spacing: 12, ...FULL, frameAlign: "topLeading" }, pair("Summit now", t(nowLine, 13, "semibold")), pair("Avalanche", chip())), again));

    // Large and up: the week's daily snow as bars on one base line, then the rows.
    const days = daysFrom(dayOf(ctx.now, ZONE), 7).map(d => ({ d, cm: h ? h.at.reduce((s, a, i) => (dayOf(a, ZONE) === d ? s + (h.cm[i] ?? 0) : s), 0) : 0 }));
    const cw = f === "extraWide" ? (W - 72) / 2 : W - 40, maxD = Math.max(1, ...days.map(x => x.cm)), colW = Math.floor(cw / 7), barH = f === "large" ? 24 : 40;
    const bars = HStack({ spacing: 0, maxWidth: "infinity" }, days.map((x, i) => VStack({ spacing: 4, width: colW },
      t(x.cm >= 0.25 ? snowTxt(ctx, x.cm, false) : "0", 13, "semibold", { color: x.cm >= 0.25 ? INK : GRAY }),
      ZStack({ align: "bottom", width: colW, height: barH }, Capsule({ fill: x.cm >= 0.25 ? SNOW : TRACK, width: 14, height: Math.max(14, x.cm / maxD * barH) })),
      second(i === 0 ? "Today" : sayDay(x.d, ctx.locale, { weekday: "short" }), 13))));
    const peak = h ? h.ws.reduce((m, w, i) => (h.at[i] >= ctx.now && h.at[i] < ctx.now + DAY && w > m ? w : m), 0) : null;
    const rows = [pair("Summit now", t(nowLine + (obs && obs.model ? " (forecast)" : ""), 15, "semibold")),
      pair("Peak summit wind, next 24 h", t(h ? windTxt(ctx, peak) : "–", 15, "semibold")),
      pair("Avalanche, Presidential Range", chip())];
    const head = HStack({ align: "top", spacing: 12, maxWidth: "infinity" }, Link(APP, HStack({ align: "top", spacing: 12 }, stake(14, 76, true), hero())), Spacer({ minLength: 0 }), f === "extraWide" ? null : again);
    const models = VStack({ align: "leading", spacing: 6, maxWidth: "infinity" }, second("Each model, next 3 days", 13),
      MODELS.map(([, name], j) => { const v = h ? snowBetween(h, ctx.now - 1800000, ctx.now + 3 * DAY, h.per[j]) : 0;
        return HStack({ spacing: 8, height: 24 }, t(name, 15, "semibold", { width: 104, frameAlign: "leading" }),
          ZStack({ align: "leading", maxWidth: "infinity", height: 10 }, Capsule({ fill: TRACK, height: 10 }), Capsule({ fill: SNOW, width: Math.max(10, (cw - 104 - 64 - 16) * Math.min(1, v / Math.max(1, scale))), height: 10 })),
          t(snowTxt(ctx, v), 15, "semibold", { width: 64, frameAlign: "trailing", monospacedDigit: true })); }));
    if (f === "extraWide") return HStack({ ...root, spacing: 32, align: "top" }, VStack({ align: "leading", spacing: 16, ...FULL, frameAlign: "topLeading" }, head, bars, models),
      ZStack({ align: "topTrailing", ...FULL }, VStack({ align: "leading", spacing: 12, ...FULL, frameAlign: "topLeading" }, rows, Spacer({ minLength: 0 })), again));
    return VStack({ ...root, align: "leading", spacing: f === "extraLarge" ? 16 : 10 }, head, bars, rows, f === "extraLarge" ? models : null, Spacer({ minLength: 0 }));
  },
  extraWide: ctx => widget.render(ctx),
  lockScreen: {
    circular: ctx => { const h = ctx.state.h, v = h ? snowBetween(h, ctx.now - 1800000, ctx.now + 3 * DAY) : 0;
      return VStack({ spacing: 0 }, Icon("snowflake", { font: 15, label: "Snow, next 3 days" }), Text(h ? snowTxt(ctx, v, false) : "–", { font: 20, weight: "bold", lineLimit: 1, minScale: 0.6 })); },
    rectangular: ctx => { const h = ctx.state.h, v = h ? snowBetween(h, ctx.now - 1800000, ctx.now + 3 * DAY) : 0, o = ctx.state.now;
      return VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" }, Text("Mt Washington", { font: 15, weight: "semibold", lineLimit: 1 }),
        Text(h ? snowTxt(ctx, v) + " snow, 3 days" : "Snow forecast", { font: 15, lineLimit: 1, minScale: 0.6 }),
        Text(o && o.tC != null ? tempTxt(ctx, o.tC) + ", " + windTxt(ctx, o.ws) : "Summit", { font: 15, lineLimit: 1, minScale: 0.6, color: "secondary" })); },
    inline: ctx => { const h = ctx.state.h, v = h ? snowBetween(h, ctx.now - 1800000, ctx.now + 3 * DAY) : 0; return Text(h ? "Mt Wash " + snowTxt(ctx, v) + " snow" : "Mt Washington snow", { lineLimit: 1 }); },
  },
};
