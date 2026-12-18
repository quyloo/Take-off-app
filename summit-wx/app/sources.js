// Parsers for the public data sources: avalanche.org (MWAC), National Weather Service (api.weather.gov),
// Iowa Environmental Mesonet ASOS. Input is always the raw response TEXT. No DOM. Browser and node.
// Fetched text is data only. Firecrawl strips some opening HTML tags inside JSON strings, so every
// text field goes through stripHtml / paragraphs.
(function (root) {
  const pad = n => String(n).padStart(2, "0");

  // IEM wants calendar days (UTC); day2 is exclusive, so pass "tomorrow" as end to include today.
  function iemUrl(start, end) {
    const a = new Date(start), b = new Date(end);
    const stations = ["MWN", "BML", "HIE", "IZG", "LCI", "CON", "PWM"].map(s => "station=" + s).join("&");
    const data = ["tmpf", "dwpf", "drct", "sknt", "gust", "vsby", "wxcodes", "p01i", "mslp"].map(s => "data=" + s).join("&");
    return "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?" + stations + "&" + data +
      "&year1=" + a.getUTCFullYear() + "&month1=" + (a.getUTCMonth() + 1) + "&day1=" + a.getUTCDate() +
      "&year2=" + b.getUTCFullYear() + "&month2=" + (b.getUTCMonth() + 1) + "&day2=" + b.getUTCDate() +
      "&tz=Etc/UTC&format=onlycomma&missing=M&trace=T&report_type=3&report_type=4";
  }
  // last `days` days up to and including today (UTC)
  function iemUrlDays(now, days) {
    now = now == null ? Date.now() : now;
    return iemUrl(now - (days || 3) * 86400e3, now + 86400e3);
  }

  const URLS = {
    mwacLayer: "https://api.avalanche.org/v2/public/products/map-layer/MWAC",
    mwacForecast: "https://api.avalanche.org/v2/public/product?type=forecast&center_id=MWAC&zone_id=2355",
    nwsPoints: "https://api.weather.gov/points/44.2706,-71.3033",
    nwsForecast: "https://api.weather.gov/gridpoints/GYX/33,80/forecast", // GYX grid 33,80 covers the summit
    nwsHourly: "https://api.weather.gov/gridpoints/GYX/33,80/forecast/hourly",
    alerts: "https://api.weather.gov/alerts/active?point=44.2706,-71.3033",
    afdList: "https://api.weather.gov/products/types/AFD/locations/GYX",
    afd: id => "https://api.weather.gov/products/" + id,
    iem: iemUrl,
    iemDays: iemUrlDays,
  };

  const STATIONS = {
    MWN: { id: "MWN", name: "Mount Washington (KMWN)", lat: 44.2703, lon: -71.3035, elev_ft: 6288 },
    BML: { id: "BML", name: "Berlin Regional", lat: 44.5758, lon: -71.1764, elev_ft: 1161 },
    HIE: { id: "HIE", name: "Whitefield, Mt Washington Regional", lat: 44.3676, lon: -71.5448, elev_ft: 1073 },
    IZG: { id: "IZG", name: "Fryeburg, Eastern Slopes Regional", lat: 43.9911, lon: -70.9478, elev_ft: 454 },
    LCI: { id: "LCI", name: "Laconia Municipal", lat: 43.5726, lon: -71.4189, elev_ft: 545 },
    CON: { id: "CON", name: "Concord", lat: 43.2027, lon: -71.5023, elev_ft: 342 },
    PWM: { id: "PWM", name: "Portland Jetport", lat: 43.6461, lon: -70.3093, elev_ft: 76 },
  };

  // ---------- text helpers ----------
  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c", ndash: "\u2013", mdash: "\u2014", deg: "\u00b0" };
  function decodeEntities(s) {
    return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const c = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return isFinite(c) && c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m;
      }
      const r = ENT[e.toLowerCase()];
      return r == null ? m : r;
    });
  }
  // remove tags (those still present), decode entities, tidy whitespace
  function stripHtml(text) {
    if (text == null) return "";
    return decodeEntities(String(text).replace(/<\/?[a-z][^>]*>/gi, "")).replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
  }
  // HTML-ish string -> paragraphs, split on </p>, </li>, <br> and newlines (closing tags survive Firecrawl)
  function paragraphs(text) {
    if (text == null) return [];
    const s = String(text).replace(/<\/(p|li|ul|ol|div|h\d)>|<br\s*\/?>/gi, "\n");
    return stripHtml(s).split("\n").map(x => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  }
  function parseJson(text, what) {
    if (text && typeof text === "object") return text;
    if (typeof text !== "string") throw new Error(what + ": expected the raw response text");
    try { return JSON.parse(text); } catch (e) {
      throw new Error(what + ": response is not JSON (" + text.slice(0, 80).replace(/\s+/g, " ") + ")");
    }
  }
  const ms = s => { const t = s ? Date.parse(s) : NaN; return isNaN(t) ? null : t; };
  const numOrNull = v => (v === "" || v == null || isNaN(+v) ? null : +v);

  // ---------- MWAC / avalanche.org ----------
  const LEVELS = { "no rating": -1, norating: -1, low: 1, moderate: 2, considerable: 3, high: 4, extreme: 5 };
  function level(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return v;
    const k = String(v).toLowerCase().trim();
    if (k in LEVELS) return LEVELS[k];
    const n = parseInt(k, 10);
    return isNaN(n) ? null : n;
  }

  // map-layer/MWAC: GeoJSON FeatureCollection, one feature per zone
  function parseMWACLayer(text) {
    const j = parseJson(text, "MWAC map layer");
    if (!j || j.type !== "FeatureCollection" || !Array.isArray(j.features)) throw new Error("MWAC map layer: expected a GeoJSON FeatureCollection");
    const zones = j.features.map(f => {
      const p = f.properties || {};
      const ring = f.geometry && f.geometry.coordinates && f.geometry.coordinates[0];
      return {
        id: f.id == null ? null : f.id, name: p.name || null, center: p.center || null, centerId: p.center_id || null,
        danger: p.danger || null, level: level(p.danger_level), offSeason: !!p.off_season, color: p.color || null,
        travelAdvice: stripHtml(p.travel_advice || ""), link: p.link ? String(p.link).trim() : null,
        start: p.start_date || null, end: p.end_date || null,
        startMs: ms(p.start_date && !/[Zz]|[+-]\d\d:?\d\d$/.test(p.start_date) ? p.start_date + "Z" : p.start_date),
        endMs: ms(p.end_date && !/[Zz]|[+-]\d\d:?\d\d$/.test(p.end_date) ? p.end_date + "Z" : p.end_date),
        polygon: ring || null,
      };
    });
    return { zones, zone: zones[0] || null };
  }

  const ASPECTS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
  const ASP_ABBR = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  function parseLocation(list) {
    const aspects = [], elevations = [];
    const arr = Array.isArray(list) ? list : list == null ? [] : [list];
    for (const raw of arr) {
      const s = String(raw).toLowerCase();
      // "northwest upper", "north middle", "NE alp", ...
      const a = s.match(/(north|south)(east|west)?|east|west|\b(ne|nw|se|sw|n|s|e|w)\b/);
      if (a) {
        let ab = null;
        if (/^(ne|nw|se|sw|n|s|e|w)$/.test(a[0])) ab = a[0].toUpperCase();
        else { const k = ASPECTS.indexOf(a[0]); ab = k >= 0 ? ASP_ABBR[k] : null; }
        if (ab && aspects.indexOf(ab) < 0) aspects.push(ab);
      }
      const e = s.match(/upper|alpine|alp\b|above treeline|middle|treeline|tln|lower|below treeline|btl/);
      if (e) {
        const k = /upper|alp|above/.test(e[0]) ? "upper" : /middle|treeline|tln/.test(e[0]) && !/below/.test(e[0]) ? "middle" : "lower";
        if (elevations.indexOf(k) < 0) elevations.push(k);
      }
    }
    return { aspects, elevations };
  }

  // product?type=forecast: either a full forecast (danger + problems) or an early-season "summary"
  function parseMWACForecast(text) {
    const j = parseJson(text, "MWAC forecast");
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("MWAC forecast: expected a JSON object");
    if (j.type === "FeatureCollection") throw new Error("MWAC forecast: this is the map layer, not a forecast product");
    if (!("published_time" in j) && !("bottom_line" in j) && !("danger" in j)) {
      throw new Error("MWAC forecast: not an avalanche.org product" + (j.message ? " (" + j.message + ")" : ""));
    }
    const danger = (Array.isArray(j.danger) ? j.danger : []).map(d => ({
      day: d.valid_day || d.day || null, lower: level(d.lower), middle: level(d.middle), upper: level(d.upper),
    }));
    const problems = (Array.isArray(j.forecast_avalanche_problems) ? j.forecast_avalanche_problems : []).map(p => {
      const loc = parseLocation(p.location);
      const size = Array.isArray(p.size) ? p.size.map(numOrNull).filter(x => x != null) : numOrNull(p.size) != null ? [+p.size] : [];
      return {
        name: stripHtml(p.name || (p.avalanche_problem_id != null ? "Problem " + p.avalanche_problem_id : "")),
        likelihood: p.likelihood == null ? null : stripHtml(p.likelihood),
        size, aspects: loc.aspects, elevations: loc.elevations,
        location: Array.isArray(p.location) ? p.location.map(String) : [],
        discussion: paragraphs(p.discussion), rank: numOrNull(p.rank),
      };
    }).sort((a, b) => (a.rank == null ? 99 : a.rank) - (b.rank == null ? 99 : b.rank));
    const all = danger.reduce((m, d) => Math.max(m, d.lower || 0, d.middle || 0, d.upper || 0), 0);
    return {
      type: j.product_type || null,
      id: j.id == null ? null : j.id,
      published: j.published_time || null, publishedMs: ms(j.published_time),
      expires: j.expires_time || null, expiresMs: ms(j.expires_time),
      author: j.author ? stripHtml(j.author) : null,
      center: j.avalanche_center && j.avalanche_center.name || null,
      zone: Array.isArray(j.forecast_zone) && j.forecast_zone[0] ? j.forecast_zone[0].name || null : null,
      bottomLine: paragraphs(j.bottom_line).join("\n\n"),
      discussion: paragraphs(j.hazard_discussion),
      weather: paragraphs(j.weather_discussion),
      announcement: paragraphs(j.announcement),
      danger, dangerMax: all || null, hasDanger: danger.some(d => d.lower != null || d.middle != null || d.upper != null),
      problems,
    };
  }

  // ---------- NWS ----------
  function parseAFDList(text) {
    const j = parseJson(text, "AFD list");
    const g = j && j["@graph"];
    if (!Array.isArray(g)) throw new Error("AFD list: no @graph array");
    let best = null;
    for (const p of g) if (p && p.id && (!best || (ms(p.issuanceTime) || 0) > (ms(best.issuanceTime) || 0))) best = p;
    if (!best) throw new Error("AFD list: no products");
    return best.id;
  }

  // lines of a section -> paragraphs: unwrap hard breaks, drop && and $$
  function afdParagraphs(lines) {
    const out = [];
    let cur = [];
    const flush = () => { if (cur.length) out.push(cur.join(" ").replace(/\s+/g, " ").trim()); cur = []; };
    for (const raw of lines) {
      const ln = raw.replace(/\s+$/, "");
      if (/^\s*(&&|\$\$)\s*$/.test(ln)) { flush(); continue; }
      if (!ln.trim()) { flush(); continue; }
      if (/^[A-Z0-9 \/\-,'&.]+\.\.\.$/.test(ln.trim())) { flush(); out.push(ln.trim()); continue; } // "KEY MESSAGE 1 DESCRIPTION..."
      cur.push(ln.trim());
    }
    flush();
    return out.filter(Boolean);
  }
  function parseAFD(text) {
    const j = parseJson(text, "AFD");
    const body = j && j.productText;
    if (typeof body !== "string") throw new Error("AFD: no productText");
    const lines = body.split(/\r?\n/);
    const sections = {}, titles = {}, order = [];
    let key = "header", buf = [];
    const head = [];
    const close = () => {
      if (key === "header") head.push.apply(head, buf);
      else { const p = afdParagraphs(buf); sections[key] = (sections[key] || []).concat(p); }
      buf = [];
    };
    for (const ln of lines) {
      const m = ln.match(/^\.([A-Z][A-Z0-9 \/\-,&'.]*?)\.\.\.(.*)$/);
      if (m && !/^\.\./.test(ln)) {
        close();
        const title = m[1].trim();
        key = title.toLowerCase().replace(/\s+\/[^/]*\/\s*$/, "").trim();
        if (!titles[key]) { titles[key] = title; order.push(key); }
        buf = m[2].trim() ? [m[2]] : [];
      } else buf.push(ln);
    }
    close();
    const hdr = head.map(s => s.trim()).filter(Boolean);
    const office = hdr.find(s => /^National Weather Service/i.test(s)) || null;
    const issuedLocal = hdr.find(s => /\d{3,4} (AM|PM) [A-Z]{3} /.test(s)) || null;
    return {
      id: j.id || null, office: office, issuer: j.issuingOffice || null,
      issued: j.issuanceTime || null, issuedMs: ms(j.issuanceTime), issuedLocal,
      sections, titles, order,
    };
  }

  function parseNWSForecast(text) {
    const j = parseJson(text, "NWS forecast");
    const per = j && j.properties && j.properties.periods;
    if (!Array.isArray(per)) throw new Error("NWS forecast: no properties.periods");
    return per.map(p => ({
      name: p.name, start: ms(p.startTime), end: ms(p.endTime), isDay: !!p.isDaytime,
      temp: p.temperature == null ? null : p.temperature, tempUnit: p.temperatureUnit || "F",
      pop: p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value != null ? p.probabilityOfPrecipitation.value : null,
      wind: p.windSpeed || "", windDir: p.windDirection || "",
      short: p.shortForecast || "", detailed: p.detailedForecast || "",
    }));
  }

  function parseAlerts(text) {
    const j = parseJson(text, "NWS alerts");
    if (!j || !Array.isArray(j.features)) throw new Error("NWS alerts: no features array");
    return j.features.map(f => {
      const p = f.properties || {};
      return {
        id: p.id || f.id || null, event: p.event || "", headline: p.headline || "", severity: p.severity || "Unknown",
        certainty: p.certainty || null, urgency: p.urgency || null,
        onset: ms(p.onset || p.effective), ends: ms(p.ends || p.expires), expires: ms(p.expires),
        areaDesc: p.areaDesc || "", description: p.description || "", instruction: p.instruction || "",
      };
    });
  }

  // ---------- IEM ----------
  // -> {MWN:[{t,tmpf,dwpf,drct,sknt,gust,vsby,wx,p01i,mslp}], ...} oldest first, one row per time
  function parseIEM(text) {
    if (typeof text !== "string") throw new Error("IEM: expected CSV text");
    let s = text.trim();
    if (s[0] === "<") s = stripHtml(s); // some fetchers wrap plain text in <pre>
    const lines = s.split(/\r?\n/);
    const head = lines[0].split(",");
    const ix = k => head.indexOf(k);
    if (ix("station") < 0 || ix("valid") < 0) throw new Error("IEM: not an ASOS CSV (no station,valid header)");
    const col = {}; for (const k of ["tmpf", "dwpf", "drct", "sknt", "gust", "vsby", "wxcodes", "p01i", "mslp"]) col[k] = ix(k);
    const num = v => (v === undefined || v === "M" || v === "" ? null : v === "T" ? 0.001 : isNaN(+v) ? null : +v);
    const out = {};
    for (let n = 1; n < lines.length; n++) {
      const f = lines[n].split(",");
      if (f.length < head.length) continue;
      const t = Date.parse(f[ix("valid")].replace(" ", "T") + ":00Z");
      if (isNaN(t)) continue;
      const wxv = col.wxcodes >= 0 ? f[col.wxcodes] : "";
      const row = { t };
      for (const k of ["tmpf", "dwpf", "drct", "sknt", "gust", "vsby", "p01i", "mslp"]) row[k] = col[k] >= 0 ? num(f[col[k]]) : null;
      row.wx = wxv === "M" ? "" : (wxv || "");
      (out[f[ix("station")]] || (out[f[ix("station")]] = [])).push(row);
    }
    for (const id in out) {
      out[id].sort((a, b) => a.t - b.t);
      out[id] = out[id].filter((r, i) => i === 0 || r.t !== out[id][i - 1].t);
    }
    return out;
  }
  // IEM rows -> the shape Core.parseCsv returns, {t, tmpf, dir, kt, wx}
  function toCoreRows(rows) {
    return (rows || []).map(r => ({ t: r.t, tmpf: r.tmpf, dir: r.drct, kt: r.sknt, wx: r.wx || "" }));
  }

  // avalanche.org field observations need an API key (401 "unauthorized" on 2026-12-18), so there is
  // no parseObservations.
  const api = {
    URLS, STATIONS, iemUrl, iemUrlDays, stripHtml, paragraphs,
    parseMWACLayer, parseMWACForecast, parseAFDList, parseAFD, parseNWSForecast, parseAlerts, parseIEM, toCoreRows,
  };
  if (typeof module !== "undefined") module.exports = api; else root.Src = api;
})(typeof window !== "undefined" ? window : globalThis);
