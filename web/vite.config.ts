import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { env } from "../src/core/env.js";
import { thirdPartyNotices } from "../scripts/third-party-notices.mjs";

// `npm run dev:web` forwards /api to a running daemon, on SAMEBOARD_PORT like the daemon.
const daemon = `http://127.0.0.1:${env("PORT") || 4747}`;

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwindcss(), thirdPartyNotices()],
  build: {
    outDir: fileURLToPath(new URL("../dist/web", import.meta.url)),
    emptyOutDir: true,
  },
  // changeOrigin: the daemon accepts only its own address as Host.
  server: { proxy: { "/api": { target: daemon, changeOrigin: true } } },
});
