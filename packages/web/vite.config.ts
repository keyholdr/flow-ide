import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the UI runs on Vite (5173) and talks to a running `flow` server on 4317.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/ws": { target: "ws://127.0.0.1:4317", ws: true } },
  },
});
