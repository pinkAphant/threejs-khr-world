import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const assetRoot = fileURLToPath(new URL("../CubicWave/out_sand3d", import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: [
      "react",
      "react-dom",
      "three",
      "@react-three/fiber",
      "@react-three/rapier",
      "@dimforge/rapier3d-compat",
      "@pinkaphant/ecctrl",
      "koota",
      "zustand",
    ],
  },
  server: {
    host: "0.0.0.0",
    port: 3003,
    allowedHosts: true,
    fs: { allow: [projectRoot, assetRoot] },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    emptyOutDir: true,
    chunkSizeWarningLimit: 2600,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "three", test: /node_modules[\\/]three/ },
            { name: "rapier", test: /node_modules[\\/](@dimforge[\\/]rapier3d-compat|@react-three[\\/]rapier)/ },
            { name: "r3f", test: /node_modules[\\/](@react-three[\\/]fiber|@react-three[\\/]drei)/ },
            { name: "khr3", test: /node_modules[\\/]@khr3[\\/]/ },
          ],
        },
      },
    },
  },
});
