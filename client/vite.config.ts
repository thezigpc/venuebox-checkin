import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: the client runs on :5196 and talks to the server on :3016 (proxied).
export default defineConfig({
  // Relative asset URLs, so the built page works at the root and under a prefix (/checkin/;
  // the server injects <base href="/checkin/">).
  base: "./",
  plugins: [react()],
  server: {
    host: true,
    port: 5196,
    proxy: {
      "/api": "http://localhost:3016",
      "/__bargames": "http://localhost:3016",
    },
  },
});
