import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3219",
    headless: true,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node dist/server/index.js",
    url: "http://127.0.0.1:3219/api/health",
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      SCOUT_PORT: "3219",
      SCOUT_DATA_DIR: `.test-data/browser-${process.pid}`,
      SCOUT_TEST_OFFLINE: "1",
      KALSHI_API_KEY_ID: "",
      KALSHI_PRIVATE_KEY_PATH: "",
    },
  },
});
