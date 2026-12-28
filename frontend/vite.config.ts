import react from "@vitejs/plugin-react-swc";
import { defineConfig } from "vitest/config";

const backend = process.env.API_URL ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  build: {
    // The grid loads its cell editor on demand, and drops whatever is typed until it arrives.
    rolldownOptions: { output: { codeSplitting: false } },
  },
  server: {
    // Run the API with WEB_BASE_URL=http://localhost:5173 so logins and writes are accepted.
    proxy: {
      "/api": backend,
      "/auth": backend,
      // The fake Discord login page from tests/dev_server.py
      "/dev/login": backend,
      "/ws": { target: backend, ws: true },
    },
  },
  test: { include: ["src/**/*.test.ts"] },
});
