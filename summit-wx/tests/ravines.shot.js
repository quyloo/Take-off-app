// Usage: node tests/ravines.shot.js   (screenshots to the scratchpad shots dir)
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
const OUT = "/tmp/claude-0/s/487763243206/scratchpad/shots/";
const LOCAL = "/tmp/claude-0/s/487763243206/scratchpad/plotly/package/plotly.min.js";
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const errors = [];
  for (const [name, w, h] of [["desktop", 1280, 900], ["phone", 390, 844]]) {
    for (const theme of ["light", "dark"]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      page.on("pageerror", e => errors.push(`${name}/${theme} pageerror: ${e.message}`));
      page.on("console", m => { if (m.type() === "error") errors.push(`${name}/${theme} console: ${m.text()}`); });
      // route the CDN to the local copy when it is unreachable
      await page.route("https://cdn.plot.ly/**", r => r.fulfill({ path: LOCAL, contentType: "application/javascript" }));
      await page.goto("file://" + path.resolve(__dirname, "ravines.html") + "?theme=" + theme);
      await page.waitForFunction(() => window.__ready, null, { timeout: 30000 });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-r="busy"]')).display === "none", null, { timeout: 120000 });
      await page.waitForTimeout(800);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (overflow > 0) errors.push(`${name}/${theme}: horizontal overflow ${overflow}px`);
      const events = await page.evaluate(() => JSON.stringify(R.events()));
      console.log(`${name}/${theme} events:`, events);
      await page.screenshot({ path: `${OUT}ravines_${name}_${theme}.png`, fullPage: true });
      await ctx.close();
    }
  }
  await browser.close();
  console.log(errors.length ? "ERRORS:\n" + errors.join("\n") : "No console/page errors.");
})();
