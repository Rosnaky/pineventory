import { defineConfig } from "@playwright/test";

const PORT = 8090;
const url = `http://localhost:${PORT}`;

// Needs `npm run build` and the test database (`make test-up`) first.
export default defineConfig({
  testDir: "e2e",
  timeout: 20_000,
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  use: { baseURL: url, trace: "retain-on-failure", viewport: { width: 1360, height: 800 } },
  webServer: {
    command: "python -m tests.dev_server",
    cwd: "..",
    url: `${url}/health`,
    env: { WEB_PORT: String(PORT), WEB_BASE_URL: url },
  },
});
