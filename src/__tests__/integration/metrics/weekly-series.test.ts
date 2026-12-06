import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { generateDemoDataset } from "@/lib/demo/dataset";
import { loadDataset } from "@/lib/demo/seed";
import {
  calculateChangeFailureRate,
  calculateDeploymentFrequency,
  calculateLeadTimeForChanges,
  calculateMTTR,
} from "@/lib/metrics/dora-metrics";
import {
  calculateFlakyTestRate,
  getCISuccessRate,
} from "@/lib/metrics/flaky-tests";
import {
  calculatePRCycleTime,
  calculatePRReviewWaitTime,
  calculatePRSizeDistribution,
} from "@/lib/metrics/pr-metrics";
import {
  calculateWeeklySeries,
  type DurationStat,
  listProjects,
} from "@/lib/metrics/weekly-series";
import { getWeekBoundaries } from "@/lib/utils/week";

// The weekly series is a second query path for values the single-week
// functions already define. These tests load the demo dataset and check
// that the two paths agree for every week.

const NOW = new Date("2026-03-12T15:00:00Z"); // Thursday of 2026-W11
const END_WEEK = "2026-W11";
const WEEKS = 14; // one more than the 13 weeks the dataset touches

async function clearTables() {
  await db.delete(deployments);
  await db.delete(ciRuns);
  await db.delete(pullRequests);
}

// The single-week rate functions round to two decimal places
function twoDecimals(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100;
}

function expectSameDuration(
  actual: DurationStat,
  expected: {
    p50_hours: number | null;
    p90_hours: number | null;
    count: number;
  },
) {
  expect(actual.count).toBe(expected.count);
  if (expected.p50_hours === null) {
    expect(actual.p50Hours).toBeNull();
    expect(actual.p90Hours).toBeNull();
  } else {
    expect(actual.p50Hours).toBeCloseTo(expected.p50_hours, 6);
    expect(actual.p90Hours).toBeCloseTo(expected.p90_hours ?? Number.NaN, 6);
  }
}

describe("calculateWeeklySeries", () => {
  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
    await loadDataset(generateDemoDataset({ now: NOW }), NOW);
  });

  afterAll(clearTables);

  test("returns the requested weeks, oldest first, with their boundaries", async () => {
    const series = await calculateWeeklySeries(END_WEEK, 3);

    expect(series.map((point) => point.week)).toEqual([
      "2026-W09",
      "2026-W10",
      "2026-W11",
    ]);
    expect(series[2].startDate).toBe("2026-03-09T00:00:00.000Z");
    expect(series[2].endDate).toBe("2026-03-15T23:59:59.999Z");
  });

  describe.each([
    ["all projects", undefined],
    ["one project", "payments"],
  ])("agrees with the single-week functions for %s", (_label, project) => {
    test("in every week of the dataset", async () => {
      const series = await calculateWeeklySeries(END_WEEK, WEEKS, project);
      expect(series).toHaveLength(WEEKS);

      let weeksWithData = 0;
      for (const point of series) {
        const { startDate, endDate } = getWeekBoundaries(point.week);
        const args = [startDate, endDate, project] as const;

        const frequency = await calculateDeploymentFrequency(...args);
        expect(point.deployments.successful).toBe(frequency.count);

        const failures = await calculateChangeFailureRate(...args);
        expect(point.deployments.failed).toBe(failures.failed_count);
        expect(point.deployments.total).toBe(failures.total_count);
        if (failures.total_count > 0) {
          expect(point.deployments.failureRate).toBeCloseTo(
            failures.percentage,
            6,
          );
        }

        expectSameDuration(
          point.leadTime,
          await calculateLeadTimeForChanges(...args),
        );
        expectSameDuration(point.timeToRecovery, await calculateMTTR(...args));
        expectSameDuration(
          point.cycleTime,
          await calculatePRCycleTime(...args),
        );
        expectSameDuration(
          point.reviewWait,
          await calculatePRReviewWaitTime(...args),
        );

        const { percentages: _percentages, ...sizes } =
          await calculatePRSizeDistribution(...args);
        expect(point.prSize).toEqual(sizes);

        if (point.pipelines.runs > 0) {
          expect(twoDecimals(point.pipelines.flakyRate)).toBe(
            await calculateFlakyTestRate(...args),
          );
          expect(twoDecimals(point.pipelines.successRate)).toBe(
            await getCISuccessRate(...args),
          );
          weeksWithData++;
        }
      }

      // Guards against the loop passing because everything was empty
      expect(weeksWithData).toBeGreaterThanOrEqual(12);
    });
  });

  test("reports a week with no data as a gap, not as zero", async () => {
    // The dataset starts 90 days before NOW, so 2025-W48 is before it
    const [empty] = await calculateWeeklySeries("2025-W48", 1);

    expect(empty).toMatchObject({
      week: "2025-W48",
      deployments: { successful: 0, failed: 0, total: 0, failureRate: null },
      leadTime: { p50Hours: null, p90Hours: null, count: 0 },
      timeToRecovery: { p50Hours: null, p90Hours: null, count: 0 },
      cycleTime: { p50Hours: null, p90Hours: null, count: 0 },
      reviewWait: { p50Hours: null, p90Hours: null, count: 0 },
      prSize: { xs: 0, s: 0, m: 0, l: 0, xl: 0, total: 0 },
      pipelines: {
        runs: 0,
        flaky: 0,
        successful: 0,
        flakyRate: null,
        successRate: null,
      },
    });
  });

  test("returns only gaps for a project that does not exist", async () => {
    const series = await calculateWeeklySeries(END_WEEK, 4, "no-such-project");

    expect(series).toHaveLength(4);
    expect(series.every((point) => point.pipelines.runs === 0)).toBe(true);
    expect(series.every((point) => point.cycleTime.count === 0)).toBe(true);
  });

  test("treats a project name as data, not as SQL", async () => {
    const series = await calculateWeeklySeries(
      END_WEEK,
      1,
      "payments' or '1'='1",
    );

    expect(series[0].pipelines.runs).toBe(0);
  });

  test("crosses a year boundary into a 53-week year", async () => {
    const series = await calculateWeeklySeries("2027-W01", 3);

    expect(series.map((point) => point.week)).toEqual([
      "2026-W52",
      "2026-W53",
      "2027-W01",
    ]);
  });
});

describe("calculateWeeklySeries at week edges", () => {
  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
  });

  afterAll(clearTables);

  test("assigns a pull request to the ISO week it was created in, in UTC", async () => {
    const base = {
      repoName: "repo",
      orgName: "org",
      projectName: "project",
      title: "Edge",
      author: "someone",
      state: "merged",
      isDraft: false,
      changedFiles: 1,
    };
    await db.insert(pullRequests).values([
      {
        ...base,
        prNumber: 1,
        // Last millisecond of Sunday, 2026-W53
        createdAt: new Date("2027-01-03T23:59:59.999Z"),
        updatedAt: new Date("2027-01-04T02:00:00Z"),
        mergedAt: new Date("2027-01-04T01:59:59.999Z"),
      },
      {
        ...base,
        prNumber: 2,
        // First instant of Monday, 2027-W01
        createdAt: new Date("2027-01-04T00:00:00Z"),
        updatedAt: new Date("2027-01-04T04:00:00Z"),
        mergedAt: new Date("2027-01-04T04:00:00Z"),
      },
    ]);

    const [w53, w01] = await calculateWeeklySeries("2027-W01", 2);

    expect(w53.week).toBe("2026-W53");
    expect(w53.cycleTime).toEqual({ p50Hours: 2, p90Hours: 2, count: 1 });
    expect(w01.cycleTime).toEqual({ p50Hours: 4, p90Hours: 4, count: 1 });
  });
});

describe("listProjects", () => {
  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
  });

  afterAll(clearTables);

  test("returns an empty list when there is no data", async () => {
    expect(await listProjects()).toEqual([]);
  });

  test("lists each project once, sorted, whichever table it appears in", async () => {
    await loadDataset(generateDemoDataset({ now: NOW }), NOW);

    expect(await listProjects()).toEqual([
      "data-platform",
      "payments",
      "storefront",
    ]);
  });
});
