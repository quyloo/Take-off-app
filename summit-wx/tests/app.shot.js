// Usage: node tests/app.shot.js [tabs...]   needs `python3 -m http.server 8765` in app/
const { chromium } = require("playwright");
const fs = require("fs");
const OUT = "/tmp/claude-0/s/487763243206/scratchpad/shots/app/";
const PLOTLY = "/tmp/claude-0/s/487763243206/scratchpad/plotly/package/plotly.min.js";
const TABS = process.argv.slice(2).length ? process.argv.slice(2) : ["now", "storm", "snow", "avalanche", "forecasts", "stations", "about"];
const SIZES = (process.env.SIZES || "desk:1280x900,phone:360x780").split(",").map(s => { const [n, d] = s.split(":"); const [w, h] = d.split("x").map(Number); return [n, w, h]; });
const THEMES = (process.env.THEMES || "light,dark").split(",");
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const errors = [];
  for (const [name, w, h] of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: theme });
    const page = await ctx.newPage();
    page.on("pageerror", e => errors.push(`${name}/${theme} pageerror: ${e.message}`));
    page.on("console", m => { if (m.type() === "error" || m.type() === "warning") errors.push(`${name}/${theme} ${m.type()}: ${m.text()}`); });
    await page.route("https://cdn.plot.ly/**", r => r.fulfill({ path: PLOTLY, contentType: "application/javascript" }));
    await page.route("https://cdn.jsdelivr.net/**", r => r.fulfill({ body: "", contentType: "text/css" }));
    for (const tab of TABS) {
      const t0 = Date.now();
      await page.goto("http://localhost:8765/index.html#" + tab);
      await page.waitForTimeout(tab === "avalanche" ? 9000 : 2500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (overflow > 0) errors.push(`${name}/${theme}/${tab}: horizontal overflow ${overflow}px`);
      await page.screenshot({ path: `${OUT}${tab}_${name}_${theme}.png`, fullPage: true });
      console.log(tab, name, theme, Date.now() - t0, "ms");
    }
    await ctx.close();
  }
  await browser.close();
  console.log(errors.length ? "ERRORS:\n" + [...new Set(errors)].join("\n") : "No console/page errors.");
})();
