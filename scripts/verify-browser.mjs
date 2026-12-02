import { chromium } from "@playwright/test";
import fs from "node:fs/promises";

const outputDir = new URL("../.verification/", import.meta.url);
await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  args: ["--enable-webgl", "--ignore-gpu-blocklist", "--use-angle=metal"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
const errors = [];
const badResponses = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(`console: ${message.text()}`);
});
page.on("response", (response) => {
  if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
});

const shot = async (name) => page.screenshot({ path: new URL(`${name}.png`, outputDir).pathname, fullPage: true });
const probe = async () => page.evaluate(() => window.__KHR3_PROBE__ ?? null);

try {
  await page.goto("http://127.0.0.1:4175", { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForFunction(() => window.KHR3?.ready === true, { timeout: 30000 });
  await page.waitForTimeout(2500);
  await shot("01-island");

  const recipeResult = await page.evaluate(() => {
    const api = window.KHR3;
    const source = api.recipes.get("c12-courtyard");
    const recipe = { ...source, id: "mcp-smoke", name: "MCP Smoke House" };
    api.recipes.save(recipe);
    const exported = api.recipes.export("mcp-smoke");
    const roundTrip = api.recipes.import(exported);
    return { count: api.recipes.list().length, id: roundTrip.id, modules: roundTrip.modules.length };
  });
  if (recipeResult.id !== "mcp-smoke" || recipeResult.modules < 5) throw new Error("Recipe API round trip failed");

  await page.evaluate(() => {
    window.KHR3.setMode("c12");
    window.KHR3.setTool("house");
  });
  await page.waitForTimeout(2500);
  await page.evaluate(() => window.KHR3.recipes.placeAtMetres("mcp-smoke", -96, 6.4, -80, 0));
  await page.waitForTimeout(1500);
  const houseState = await page.evaluate(() => window.KHR3.getState());
  if (houseState.operationCount < 1) throw new Error("House placement did not create an operation");
  await shot("02-c12-house");

  await page.evaluate(() => window.KHR3.setTool("road"));
  const beforeRoad = await page.evaluate(() => window.KHR3.getState().operationCount);
  await page.mouse.move(520, 400);
  await page.mouse.down();
  await page.mouse.move(930, 620, { steps: 24 });
  await page.mouse.up();
  await page.waitForTimeout(1800);
  const afterRoad = await page.evaluate(() => window.KHR3.getState().operationCount);
  if (afterRoad <= beforeRoad) throw new Error(`Road drag did not commit: ${beforeRoad} -> ${afterRoad}`);
  await shot("03-road-editor");

  await page.evaluate(() => {
    window.KHR3.setMode("planet");
    window.KHR3.setTool("view");
  });
  await page.waitForTimeout(2200);
  await shot("04-planet");
  const planetState = await page.evaluate(() => window.KHR3.getState());
  if (planetState.mode !== "planet") throw new Error("Planet mode switch failed");

  await page.evaluate(() => window.KHR3.setMode("highway"));
  await page.waitForTimeout(2500);
  await shot("05-infinite-highway");
  const highwayState = await page.evaluate(() => window.KHR3.getState());
  if (highwayState.mode !== "highway") throw new Error("Highway mode switch failed");

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(800);
  await shot("06-resize");
  await page.setViewportSize({ width: 1440, height: 960 });

  await page.evaluate(() => {
    document.activeElement?.blur();
    window.KHR3.setMode("island");
    window.KHR3.setDriveMode("boat");
    window.KHR3.setTool("play");
  });
  await page.waitForTimeout(2200);
  const boatBefore = await page.evaluate(() => ({ ...window.__KHR3_BOAT_DEBUG__ }));
  await page.keyboard.down("w");
  await page.waitForTimeout(1000);
  await page.keyboard.up("w");
  await shot("07-boat-play");
  const boatState = await page.evaluate(() => window.KHR3.getState());
  const boatDebug = await page.evaluate(() => window.__KHR3_BOAT_DEBUG__);
  if (boatState.driveMode !== "boat" || boatState.tool !== "play") throw new Error("Boat play state failed");

  await page.evaluate(() => window.KHR3.setDriveMode("foot"));
  await page.waitForTimeout(500);
  await page.keyboard.down("w");
  await page.waitForTimeout(400);
  await page.keyboard.up("w");

  await page.evaluate(() => {
    window.KHR3.setMode("highway");
    window.KHR3.setDriveMode("car");
    window.KHR3.setTool("play");
  });
  await page.waitForTimeout(1800);
  await page.keyboard.down("w");
  await page.waitForTimeout(900);
  await page.keyboard.up("w");
  await shot("08-car-play");

  await page.evaluate(() => window.KHR3.setDriveMode("vtol"));
  await page.waitForTimeout(500);
  await page.keyboard.down("Space");
  await page.waitForTimeout(400);
  await page.keyboard.up("Space");
  await page.waitForTimeout(500);

  const finalProbe = await probe();
  console.log(JSON.stringify({ recipeResult, houseState, beforeRoad, afterRoad, boatBefore, boatDebug, finalProbe, errors, badResponses }, null, 2));
  if (errors.length || badResponses.length) process.exitCode = 1;
} finally {
  await browser.close();
}
