import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
const assetRoot = fileURLToPath(new URL("../../../../CubicWave/out_sand3d", import.meta.url));

export default defineConfig({
  root: projectRoot,
  plugins: [react()],
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "three",
      "@react-three/fiber",
      "@react-three/rapier",
      "@dimforge/rapier3d-compat",
      "@pinkaphant/ecctrl",
    ],
  },
  server: {
    host: "0.0.0.0",
    allowedHosts: true,
    fs: { allow: [projectRoot, assetRoot] },
  },
  build: {
    target: "es2022",
    sourcemap: true,
    emptyOutDir: true,
    outDir: "dist/urban-mechanisms",
    rollupOptions: {
      input: resolve(projectRoot, "urban-mechanisms.html"),
    },
  },
});
