// Parsers for Mount Washington Observatory pages and the MWOBS mesonet API. No DOM.
(function (root) {
  const URLS = {
    current: "https://xmountwashington.appspot.com/newcsc.html",
    forecast: "https://mountwashington.org/weather/higher-summits-forecast/",
    mesonet: "https://xmountwashington.appspot.com/api/v2/stations/latest",
    f6: (y, m) => `https://mountwashington.org/uploads/pdf/forms/${y}/${String(m).padStart(2, "0")}.pdf`,
  };

  // first string found under a given key anywhere in a nested payload
  function field(obj, name) {
    if (!obj || typeof obj !== "object") return null;
    if (typeof obj[name] === "string") return obj[name];
    for (const v of Object.values(obj)) { const r = field(v, name); if (r) return r; }
    if (Array.isArray(obj.content)) for (const b of obj.content) if (b && typeof b.text === "string") {
      try { const r = field(JSON.parse(b.text), name); if (r) return r; } catch (e) {}
    }
    return null;
  }

  const num = s => { const m = String(s || "").match(/-?\d+(\.\d+)?/); return m ? +m[0] : null; };

  // newcsc.html rendered to markdown: two-column "| key | value |" tables
  function parseCurrent(md) {
    const kv = {};
    for (const line of md.split("\n")) {
      const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/);
      if (m && m[1] !== "---" && !/^\s*$/.test(m[1])) kv[m[1].replace(/\[|\]\(.*?\)/g, "").trim()] = m[2];
    }
    const time = (md.match(/Current Conditions\s*[—-]\s*([0-9:]+\s*[AP]M)/) || [])[1] || null;
    const wxCell = kv["Weather"] || "";
    const metar = (wxCell.match(/KMWN[^|]*/) || [""])[0].trim();
    const wx = wxCell.split("<br>")[0].trim();
    return {
      time, metar, wx,
      windMph: num(kv["Wind"]), gustMph: num(kv["10 Min Gust"]), dir: num(kv["Dir"]),
      dirTxt: (String(kv["Dir"] || "").match(/[NSEW]{1,3}/) || [""])[0],
      chill: num(kv["Wind Chill"]), temp: num(kv["Temp"]), hi24: num(kv["24hr High"]), lo24: num(kv["24hr Low"]),
      pressure: num(kv["Pressure"]), rh: num(kv["RH"]), vis: kv["Visibility"] || null,
      precip24: num(kv["Precip/24hr"]), snow24: num(kv["Snowfall/24hr"]), snowMonth: num(kv["Snow/Mo"]),
      peak24: num((md.match(/24h Peak:\s*([\d.]+)/) || [])[1]),
    };
  }

  // Higher Summits Forecast page
  function parseForecast(md) {
    const a = md.indexOf("### Summit Forecast Summary");
    if (a < 0) return null;
    let body = md.slice(a + "### Summit Forecast Summary".length);
    const cut = body.search(/\[!\[\]\(|MORNING SUMMIT REPORT/);
    if (cut > 0) body = body.slice(0, cut);
    const updated = (body.match(/Updated at ([^\n]+)/) || [])[1] || null;
    const author = (body.match(/\n([A-Z][^\n]+--\s*[^\n]+)\n/) || [])[1] || null;
    const periods = [];
    const re = /\*\*([A-Za-z ]+):\*\*\s*\n\n([^\n]+)\n\n((?:- [^\n]+\n?)+)/g;
    let m;
    while ((m = re.exec(body))) {
      const items = {};
      m[3].trim().split("\n").forEach(l => { const k = l.replace(/^- /, "").split(":"); items[k[0].trim()] = k.slice(1).join(":").trim(); });
      periods.push({ name: m[1].trim(), text: m[2].trim(), ...items });
    }
    const summary = body.split(/\n[A-Z][a-z]+ [A-Z][a-z]+ -- /)[0].trim();
    return { summary, updated, author, periods };
  }

  // F-6 monthly climate sheet (PDF rendered to markdown)
  function parseF6(md) {
    const days = [];
    let total = null, precip = null;
    for (const line of md.split("\n")) {
      const c = line.split("|").map(s => s.trim()).filter((s, i, a) => i > 0 && i < a.length - 1);
      if (!c.length) continue;
      if (c[0] === "SUM") { precip = c[8] === "T" ? 0 : num(c[8]); total = c[9] === "T" ? 0 : num(c[9]); continue; }
      if (/^\d{1,2}$/.test(c[0]) && c.length > 10) {
        const v = x => (x === "T" ? 0.01 : num(x));
        days.push({ day: +c[0], max: num(c[1]), min: num(c[2]), precip: v(c[8]), snow: v(c[9]), depth: c[10] === "T" ? 0 : num(c[10]) });
      }
    }
    const month = (md.match(/MONTH\s+([A-Z]+)/) || [])[1] || null;
    if (total == null && days.length) total = Math.round(days.reduce((s, d) => s + (d.snow || 0), 0) * 10) / 10;
    return { month, total, precip, days };
  }

  // MWOBS mesonet /api/v2/stations/latest
  function parseMesonet(raw) {
    let list = raw;
    if (typeof raw === "string") { const i = raw.indexOf("["); list = JSON.parse(raw.slice(i, raw.lastIndexOf("]") + 1)); }
    const get = (ms, key) => {
      const m = ms.find(x => x && x.measurement_key === key); if (!m) return null;
      const s = (m.sensors || []).find(x => x && x.qa_flag === 0 && x.value != null); if (!s) return null;
      return { v: +s.value, u: String(m.unitSymbol || "").toLowerCase() };
    };
    const mph = m => m == null ? null : m.u === "kt" ? m.v * 1.15078 : m.u === "mph" ? m.v : m.v * 2.23694;
    const F = m => m == null ? null : m.u === "degf" ? m.v : m.v * 9 / 5 + 32;
    const inch = m => m == null ? null : m.v / 25.4;
    const out = [];
    for (const s of list) {
      const md = s.metadata || {}; if (md.stationDecommissionDate) continue;
      const ms = (s.latest && s.latest.measurements) || [];
      out.push({
        id: md.stationName || s.stationId, name: md.stationLongName || md.stationName,
        lat: md.latitude, lon: md.longitude, elevFt: md.elevationMasl != null ? md.elevationMasl / 0.3048 : null,
        updated: s.latest && s.latest.date ? Date.parse(s.latest.date) : null,
        temp: F(get(ms, "air_temperature") || get(ms, "air_temperature_2")),
        wind: mph(get(ms, "wind_speed")), gust: mph(get(ms, "wind_speed_peak")),
        dir: (get(ms, "wind_direction") || {}).v ?? null, rh: (get(ms, "relative_humidity") || {}).v ?? null,
        precip: inch(get(ms, "precipitation_accumulated")),
        snowDepth: inch(get(ms, "snow_depth")), dailySnow: inch(get(ms, "daily_snowfall")),
        snowAccum: inch(get(ms, "snowfall_accumulated")),
      });
    }
    return out;
  }

  const WX = { SN: "snow", SG: "snow grains", PL: "ice pellets", GS: "graupel", GR: "hail", RA: "rain", DZ: "drizzle",
    FG: "fog", BR: "mist", HZ: "haze", UP: "unknown precip", IC: "ice crystals" };
  function decodeWx(code) {
    if (!code) return "";
    return code.split(/\s+/).map(tok => {
      let t = tok, pre = "";
      if (t[0] === "-") { pre = "light "; t = t.slice(1); } else if (t[0] === "+") { pre = "heavy "; t = t.slice(1); }
      if (t.startsWith("VC")) { pre += "nearby "; t = t.slice(2); }
      let desc = "";
      for (const [k, v] of [["FZ", "freezing "], ["BL", "blowing "], ["DR", "drifting "], ["SH", "showers of "], ["BC", "patchy "], ["PR", "partial "], ["TS", "thunderstorm with "]])
        if (t.startsWith(k)) { desc += v; t = t.slice(2); }
      const parts = []; for (let i = 0; i < t.length; i += 2) parts.push(WX[t.slice(i, i + 2)] || t.slice(i, i + 2));
      return (pre + desc + parts.join(" and ")).trim();
    }).join(", ");
  }

  // ski season runs July 1 to June 30
  function seasonMonths(now) {
    const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1, startY = m >= 7 ? y : y - 1, out = [];
    for (let k = 0; k < 12; k++) {
      const mm = ((6 + k) % 12) + 1, yy = startY + (mm < 7 ? 1 : 0);
      if (yy > y || (yy === y && mm >= m)) break;
      out.push([yy, mm]);
    }
    return out; // completed months only
  }

  const api = { URLS, field, parseCurrent, parseForecast, parseF6, parseMesonet, decodeWx, seasonMonths };
  if (typeof module !== "undefined") module.exports = api; else root.Cond = api;
})(typeof window !== "undefined" ? window : globalThis);
