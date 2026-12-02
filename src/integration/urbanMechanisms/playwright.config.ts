import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));

export default defineConfig({
  testDir: resolve(projectRoot, "tests"),
  testMatch: "urbanMechanisms.browser.spec.ts",
  outputDir: resolve(projectRoot, "test-results/urban-mechanisms"),
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4177",
    headless: true,
    viewport: { width: 1280, height: 900 },
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: "npm run dev -- --config src/integration/urbanMechanisms/vite.config.ts --host 127.0.0.1 --port 4177 --strictPort",
    url: "http://127.0.0.1:4177/urban-mechanisms.html",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
