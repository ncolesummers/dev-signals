import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { eq, sql } from "drizzle-orm";
import { prepareDatabase } from "@/lib/db/prepare";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { DEMO_PROJECTS, generateDemoDataset } from "@/lib/demo/dataset";
import {
  loadDataset,
  resolveDemoNow,
  type SeedResult,
  seedDemoDatabase,
} from "@/lib/demo/seed";
import {
  calculateDeploymentFrequency,
  calculateLeadTimeForChanges,
} from "@/lib/metrics/dora-metrics";
import { calculateFlakyTestRate } from "@/lib/metrics/flaky-tests";
import {
  calculatePRCycleTime,
  calculatePRCycleTimeByProject,
  calculatePRReviewWaitTime,
  calculatePRSizeDistribution,
} from "@/lib/metrics/pr-metrics";
import { getWeekBoundaries } from "@/lib/utils/week";

// Loads the synthetic dataset into PGlite through the real transformers and
// checks that the real metric queries produce sensible results from it.

const NOW = new Date("2026-03-12T15:00:00Z"); // Thursday of 2026-W11
const LAST_FULL_WEEK = getWeekBoundaries("2026-W10");

async function clearTables() {
  await db.delete(pullRequests);
  await db.delete(ciRuns);
  await db.delete(deployments);
}

describe("demo seeding", () => {
  const dataset = generateDemoDataset({ now: NOW });
  let result: SeedResult;

  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
    result = await loadDataset(dataset, NOW);
  });

  afterAll(clearTables);

  test("writes every generated record", async () => {
    expect(result.pullRequests).toBe(dataset.pullRequests.length);
    expect(result.ciRuns).toBe(dataset.builds.length);

    // One deployment per completed run of a deploy pipeline
    const deployRuns = dataset.builds.filter(
      ({ build }) =>
        build.definition?.name?.endsWith("-deploy") && build.finishTime,
    );
    expect(result.deployments).toBe(deployRuns.length);
    expect(await db.$count(deployments)).toBe(deployRuns.length);

    const [prs] = await db
      .select({ count: sql<number>`cast(count(*) as integer)` })
      .from(pullRequests);
    expect(prs.count).toBe(dataset.pullRequests.length);
  });

  test("finds flaky runs with the real detection job", async () => {
    expect(result.flakyRuns).toBeGreaterThan(0);
    const flaky = await db
      .select()
      .from(ciRuns)
      .where(eq(ciRuns.isFlaky, true));
    expect(flaky).toHaveLength(result.flakyRuns);
  });

  test("leaves line counts empty, because Azure DevOps does not report them", async () => {
    const [sizes] = await db
      .select({
        lines: sql<number>`cast(coalesce(sum(${pullRequests.additions} + ${pullRequests.deletions}), 0) as integer)`,
      })
      .from(pullRequests);
    expect(sizes.lines).toBe(0);
  });

  test("gives every pull request a size in files, mostly small", async () => {
    // Wider than the history window, so nothing generated falls outside it
    const from = new Date(NOW.getTime() - 100 * 24 * 60 * 60 * 1000);
    const sizes = await calculatePRSizeDistribution(from, NOW);

    const merged = dataset.pullRequests.filter(
      ({ pr }) => pr.status === 3 && !pr.isDraft,
    );
    expect(sizes.total).toBe(merged.length);
    expect(sizes.xs + sizes.s).toBeGreaterThan(sizes.l + sizes.xl);
    for (const bucket of ["xs", "s", "m", "l", "xl"] as const) {
      expect(sizes[bucket]).toBeGreaterThan(0);
    }
  });

  test("derives deployments, their pull requests and recoveries from pipeline runs", async () => {
    const rows = await db.select().from(deployments);
    expect(
      rows.every((row) => row.deploymentId.startsWith("azure-pipelines:")),
    ).toBe(true);

    const linked = rows.filter(
      (row) => (row.relatedPRs as number[]).length > 0,
    );
    expect(linked.length).toBeGreaterThan(rows.length * 0.4);

    const failed = rows.filter((row) => row.isFailed);
    expect(failed.length).toBeGreaterThan(3);
    const recovered = failed.filter((row) => row.recoveredAt !== null);
    expect(recovered.length).toBeGreaterThanOrEqual(failed.length - 1);
  });

  test("gives the metric queries data for a full week", async () => {
    const { startDate, endDate } = LAST_FULL_WEEK;

    const cycle = await calculatePRCycleTime(startDate, endDate);
    expect(cycle.count).toBeGreaterThan(15);
    expect(cycle.p50_hours).toBeGreaterThan(0);
    expect(cycle.p90_hours).toBeGreaterThan(cycle.p50_hours ?? 0);

    const review = await calculatePRReviewWaitTime(startDate, endDate);
    expect(review.count).toBeGreaterThan(10);
    expect(review.p50_hours).toBeLessThan(cycle.p50_hours ?? 0);

    const frequency = await calculateDeploymentFrequency(startDate, endDate);
    expect(frequency.count).toBeGreaterThan(5);

    // A change cannot be deployed before its pull request merges
    const leadTime = await calculateLeadTimeForChanges(startDate, endDate);
    expect(leadTime.count).toBeGreaterThan(10);
    expect(leadTime.p50_hours).toBeGreaterThan(cycle.p50_hours ?? 0);

    const flakyRate = await calculateFlakyTestRate(startDate, endDate);
    expect(flakyRate).toBeGreaterThan(0);
    expect(flakyRate).toBeLessThan(40);
  });

  test("keeps the projects distinguishable", async () => {
    // Over the whole window, so one noisy week cannot flip the order
    const from = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
    const byProject = await calculatePRCycleTimeByProject(from, NOW);

    const [fast, middle, slow] = DEMO_PROJECTS.map(
      (project) => byProject.get(project.name)?.p50_hours ?? 0,
    );
    expect(fast).toBeGreaterThan(0);
    expect(middle).toBeGreaterThan(fast);
    expect(slow).toBeGreaterThan(middle);
  });
});

describe("seedDemoDatabase", () => {
  afterEach(() => {
    delete process.env.DEMO_MODE;
  });

  test("refuses to run outside demo mode", () => {
    delete process.env.DEMO_MODE;
    expect(() => seedDemoDatabase(NOW)).toThrow("DEMO_MODE=true");
  });

  test("refuses to add to a database that already has data", async () => {
    await initializeTestSchema();
    await clearTables();
    await loadDataset(generateDemoDataset({ now: NOW }), NOW);
    process.env.DEMO_MODE = "true";

    await expect(seedDemoDatabase(NOW)).rejects.toThrow(
      "already contains data",
    );

    await clearTables();
  });
});

describe("prepareDatabase with the real seeder", () => {
  const seedKey = Symbol.for("devsignals.demo.seed");
  const holder = globalThis as Record<symbol, unknown>;
  const log = spyOn(console, "log").mockImplementation(() => {});

  // seedDemoDatabase remembers its first call for the life of the process
  const forgetSeeding = () => {
    delete holder[seedKey];
  };

  beforeEach(async () => {
    await initializeTestSchema();
    await clearTables();
    forgetSeeding();
    process.env.DEMO_MODE = "true";
    process.env.DEMO_NOW = NOW.toISOString();
  });

  afterEach(async () => {
    delete process.env.DEMO_MODE;
    delete process.env.DEMO_NOW;
    forgetSeeding();
    log.mockClear();
    await clearTables();
  });

  afterAll(() => {
    log.mockRestore();
  });

  test("loads the demo dataset", async () => {
    await prepareDatabase("demo");

    const rows = await db.select().from(pullRequests);
    expect(rows).toHaveLength(
      generateDemoDataset({ now: NOW }).pullRequests.length,
    );
  });

  test("seeds once however many times it is asked", async () => {
    await prepareDatabase("demo");
    const afterFirst = (await db.select().from(pullRequests)).length;

    await prepareDatabase("demo");

    expect((await db.select().from(pullRequests)).length).toBe(afterFirst);
  });
});

describe("resolveDemoNow", () => {
  test("uses DEMO_NOW when it is set", () => {
    expect(resolveDemoNow({ DEMO_NOW: "2026-03-12T15:00:00Z" })).toEqual(NOW);
  });

  test("rejects a DEMO_NOW that is not a date", () => {
    expect(() => resolveDemoNow({ DEMO_NOW: "next tuesday" })).toThrow(
      "not a valid date",
    );
  });

  test("falls back to the current time", () => {
    const before = Date.now();
    const now = resolveDemoNow({}).getTime();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });
});
