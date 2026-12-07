/**
 * Makes the database ready for queries.
 *
 * In demo mode that means loading the synthetic dataset. It happens the
 * first time something imports the database client, not when the server
 * starts. On a serverless host each function is its own process with its own
 * in-memory database, and a function that only renders a page never imports
 * the client, so it never pays for a database it does not use.
 */
import type { SeedResult } from "@/lib/demo/seed";
import type { DatabaseMode } from "./environment";

async function seedDemo(): Promise<SeedResult> {
  const { seedDemoDatabase } = await import("@/lib/demo/seed");
  return seedDemoDatabase();
}

/**
 * Resolves once the database for `mode` can be queried.
 *
 * @param seed - Loads the demo data. Replaced in tests.
 */
export async function prepareDatabase(
  mode: DatabaseMode,
  seed: () => Promise<SeedResult> = seedDemo,
): Promise<void> {
  if (mode !== "demo") return;

  const started = performance.now();
  const seeded = await seed();
  console.log(
    `[Demo] Seeded synthetic data in ${Math.round(performance.now() - started)}ms: ${seeded.pullRequests} pull requests, ${seeded.ciRuns} pipeline runs (${seeded.flakyRuns} flaky), ${seeded.deployments} deployments`,
  );
}
