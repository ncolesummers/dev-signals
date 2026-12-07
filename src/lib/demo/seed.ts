/**
 * Loads the synthetic dataset into the demo database.
 *
 * Generated Azure DevOps objects go through the real transformers, and flaky
 * runs are found by the real detection job rather than being flagged by the
 * generator. Deployments are derived from pipeline runs by the same job that
 * runs after real ingestion. Columns that real ingestion cannot fill stay
 * empty here too.
 */

import { sql } from "drizzle-orm";
// The raw connection: this code runs while the demo database is being seeded.
import { db } from "@/lib/db/connection";
import { isDemoMode } from "@/lib/db/environment";
import { ciRuns, pullRequests } from "@/lib/db/schema";
import {
  DEFAULT_DEPLOYMENT_RULE,
  deriveDeployments,
} from "@/lib/ingestion/deployments";
import { detectFlakyRuns } from "@/lib/ingestion/flaky-detection";
import { transformCIRun } from "@/lib/ingestion/transformers/transform-ci-run";
import {
  calculateApprovedAt,
  calculateFirstReviewAt,
  countChangedFiles,
  transformPullRequest,
} from "@/lib/ingestion/transformers/transform-pr";
import { type DemoDataset, generateDemoDataset } from "./dataset";

const BATCH_SIZE = 200;

export interface SeedResult {
  pullRequests: number;
  ciRuns: number;
  flakyRuns: number;
  deployments: number;
}

function batches<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    out.push(rows.slice(i, i + BATCH_SIZE));
  }
  return out;
}

/**
 * The moment the demo treats as "now". DEMO_NOW pins it, which the
 * end-to-end tests use to get the same data on every run.
 */
export function resolveDemoNow(
  env: Record<string, string | undefined> = process.env,
): Date {
  if (env.DEMO_NOW) {
    const pinned = new Date(env.DEMO_NOW);
    if (Number.isNaN(pinned.getTime())) {
      throw new Error(
        `DEMO_NOW is not a valid date: "${env.DEMO_NOW}". Use ISO 8601, for example 2026-03-12T15:00:00Z.`,
      );
    }
    return pinned;
  }
  return new Date();
}

/**
 * Writes a dataset to the database through the ingestion transformers.
 *
 * @param now - The demo's current time, used as the end of the flaky
 *   detection window.
 */
export async function loadDataset(
  dataset: DemoDataset,
  now: Date,
): Promise<SeedResult> {
  const prRows = dataset.pullRequests.map(
    ({ projectName, pr, threads, reviewers, changes }) => ({
      ...transformPullRequest(pr, projectName, dataset.org),
      firstReviewAt: calculateFirstReviewAt(threads, pr.createdBy),
      approvedAt: calculateApprovedAt(reviewers, threads),
      changedFiles: countChangedFiles(changes),
    }),
  );
  for (const batch of batches(prRows)) {
    await db.insert(pullRequests).values(batch);
  }

  const runRows = dataset.builds.map(({ projectName, build }) =>
    transformCIRun(build, projectName, dataset.org),
  );
  for (const batch of batches(runRows)) {
    await db.insert(ciRuns).values(batch);
  }
  const flakyRuns = await detectFlakyRuns(now);

  // Deployments are not seeded directly. They are derived from the deploy
  // pipeline runs above, exactly as they are after real ingestion.
  const derived = await deriveDeployments(DEFAULT_DEPLOYMENT_RULE);

  return {
    pullRequests: prRows.length,
    ciRuns: runRows.length,
    flakyRuns,
    deployments: derived.deployments,
  };
}

const seedKey = Symbol.for("devsignals.demo.seed");

/**
 * Seeds the demo database once per process.
 *
 * Refuses to run outside demo mode, so it can never write synthetic rows to
 * a real database. Safe to call more than once: later calls return the first
 * call's promise.
 */
export function seedDemoDatabase(
  now: Date = resolveDemoNow(),
): Promise<SeedResult> {
  if (!isDemoMode()) {
    throw new Error("seedDemoDatabase can only run with DEMO_MODE=true.");
  }

  const holder = globalThis as { [seedKey]?: Promise<SeedResult> };
  holder[seedKey] ??= (async () => {
    const existing = await db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(pullRequests);
    if (existing[0].count > 0) {
      throw new Error("The demo database already contains data.");
    }
    return loadDataset(generateDemoDataset({ now }), now);
  })();
  return holder[seedKey];
}
