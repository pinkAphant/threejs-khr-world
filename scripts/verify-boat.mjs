import { chromium } from "@playwright/test";
const browser = await chromium.launch({ headless: true, args: ["--enable-webgl", "--ignore-gpu-blocklist", "--use-angle=metal"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
try {
  await page.goto("http://127.0.0.1:4175", { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.KHR3?.ready);
  await page.evaluate(() => {
    window.KHR3.setMode("island");
    window.KHR3.setDriveMode("boat");
    window.KHR3.setTool("play");
  });
  const samples = [];
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(2000);
    samples.push(await page.evaluate(() => ({ ...window.__KHR3_BOAT_DEBUG__ })));
  }
  await page.screenshot({ path: ".verification/boat-soak.png" });
  console.log(JSON.stringify({ first: samples[0], samples: samples.map((s) => ({ active: s.active, velocity: s.velocity, time: s.simulationTime })), errors }, null, 2));
} finally {
  await browser.close();
}
