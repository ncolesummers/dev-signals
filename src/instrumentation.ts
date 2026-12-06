/**
 * Next.js instrumentation hook.
 *
 * Runs once when the server starts, before it accepts requests. It registers
 * OpenTelemetry and, in demo mode, fills the in-memory database with
 * synthetic data.
 *
 * Database migrations for real databases are not run here. They are applied
 * by the GitHub Actions workflows at deploy time.
 */

import { registerOTel } from "@vercel/otel";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  registerOTel("dev-signals");

  if (process.env.DEMO_MODE === "true") {
    const { seedDemoDatabase } = await import("@/lib/demo/seed");
    const seeded = await seedDemoDatabase();
    console.log(
      `[Demo] Seeded synthetic data: ${seeded.pullRequests} pull requests, ${seeded.ciRuns} pipeline runs (${seeded.flakyRuns} flaky), ${seeded.deployments} deployments`,
    );
  }
}
