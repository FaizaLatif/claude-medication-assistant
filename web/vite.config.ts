// Vite = the development server for the web app (http://localhost:5173).
// The proxy sends every /api/... request on to my backend (src/server.ts),
// so the page and the API look like ONE website to the browser, and the API
// key stays in the server (.env). The browser never sees it.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Listen on the local network too, so my phone on the same Wi-Fi can open
    // the app. Vite prints the address at startup ("Network: http://...").
    // The backend still only listens on 127.0.0.1: the phone talks to Vite,
    // and Vite (on this PC) forwards /api to the backend.
    // Anyone on the same Wi-Fi can open the page, but the API needs the access
    // code (APP_ACCESS_CODE). The connection is still plain http (no HTTPS yet),
    // so only run `npm run dev` on a network I trust, like home.
    host: true,
    proxy: {
      "/api": {
        // 127.0.0.1, not "localhost": the server only listens on 127.0.0.1, and
        // Node may try the IPv6 address (::1) first for "localhost".
        target: "http://127.0.0.1:3001",
        // Add X-Forwarded-For / -Proto, so the server knows which device is
        // asking (rate limiting wrong codes) and whether it came over HTTPS.
        xfwd: true,
      },
    },
  },
});
