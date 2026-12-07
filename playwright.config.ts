import { defineConfig, devices } from "@playwright/test";
import { DEMO_NOW, E2E_PORT } from "./e2e/demo";

/**
 * End-to-end tests run against a production build in demo mode.
 *
 * Demo mode uses an in-memory database seeded with synthetic data, so the
 * suite needs no external services. It always starts its own server on a
 * dedicated port and never reuses one that is already running, which rules
 * out pointing the tests at a server connected to a real database.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",

  use: {
    baseURL: `http://localhost:${E2E_PORT}`,
    trace: "on-first-retry",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: {
    // The build runs without demo mode and the server starts with it, the
    // way a deployment toggles an environment variable. Anything that reads
    // DEMO_MODE must do so at request time, not bake it in at build time.
    command: `DEMO_MODE= DATABASE_URL=postgresql://build:build@localhost:5432/build bun run build && bun run start -- --port ${E2E_PORT}`,
    url: `http://localhost:${E2E_PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 180000,
    env: {
      DEMO_MODE: "true",
      DEMO_NOW,
    },
  },
});
