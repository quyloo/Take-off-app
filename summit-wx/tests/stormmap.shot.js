// node tests/stormmap.shot.js  -> screenshots in the scratchpad shots dir
const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
const OUT = "/tmp/claude-0/s/487763243206/scratchpad/shots/";
fs.mkdirSync(OUT, { recursive: true });
const url = "file://" + path.resolve(__dirname, "stormmap.html");

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  for (const theme of ["light", "dark"]) {
    for (const [w, h, tag] of [[1200, 800, "desk"], [390, 844, "phone"]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(url + "?theme=" + theme + "&frame=12");
      await page.waitForTimeout(2500);
      await page.screenshot({ path: OUT + `${tag}-${theme}-precip.png`, fullPage: true });
      if (tag === "desk") {
        for (const layer of ["temp", "wind", "clouds"]) {
          await page.click(`button[data-layer=${layer}]`);
          await page.waitForTimeout(1200);
          await page.screenshot({ path: OUT + `${tag}-${theme}-${layer}.png`, fullPage: true });
        }
        await page.click("button[data-layer=precip]");
        await page.evaluate(() => { mR.setFrame(6); mL.setFrame(6); });
        await page.waitForTimeout(1000);
        await page.screenshot({ path: OUT + `${tag}-${theme}-f6.png`, fullPage: true });
      }
      await ctx.close();
    }
  }
  console.log("errors:", errors.length ? errors : "none");
  await browser.close();
})();
