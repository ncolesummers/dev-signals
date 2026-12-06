/**
 * PR Metrics Calculation
 * Calculates PR cycle time and review wait time using p50 and p90 aggregations.
 *
 * Metrics:
 * - PR Cycle Time: Time from PR creation to merge (mergedAt - createdAt)
 * - PR Review Wait Time: Time from PR creation to first review (firstReviewAt - createdAt)
 *
 * All metrics exclude draft PRs and return results in hours.
 */

import { and, eq, gt, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { pullRequests } from "@/lib/db/schema";

export interface PercentileMetric {
  p50_hours: number | null;
  p90_hours: number | null;
  count: number;
}

/**
 * Largest number of files changed for each size bucket. XL is anything
 * above the L limit.
 *
 * Size is measured in files because Azure DevOps does not report lines
 * added or deleted for a pull request.
 */
export const PR_SIZE_LIMITS = { xs: 2, s: 5, m: 10, l: 20 } as const;

export interface PRSizeDistribution {
  xs: number; // 1 to 2 files
  s: number; // 3 to 5 files
  m: number; // 6 to 10 files
  l: number; // 11 to 20 files
  xl: number; // more than 20 files
  /** Merged pull requests whose size is known */
  total: number;
  percentages: {
    xs: number;
    s: number;
    m: number;
    l: number;
    xl: number;
  };
}

const files = pullRequests.changedFiles;
const { xs: XS, s: S, m: M, l: L } = PR_SIZE_LIMITS;

/** One count per size bucket, shared by the two distribution queries */
const sizeBucketCounts = {
  xs: sql<number>`cast(count(*) filter (where ${files} <= ${XS}) as integer)`,
  s: sql<number>`cast(count(*) filter (where ${files} > ${XS} and ${files} <= ${S}) as integer)`,
  m: sql<number>`cast(count(*) filter (where ${files} > ${S} and ${files} <= ${M}) as integer)`,
  l: sql<number>`cast(count(*) filter (where ${files} > ${M} and ${files} <= ${L}) as integer)`,
  xl: sql<number>`cast(count(*) filter (where ${files} > ${L}) as integer)`,
  total: sql<number>`cast(count(*) as integer)`,
};

type SizeCounts = Omit<PRSizeDistribution, "percentages">;

function withPercentages(counts: SizeCounts): PRSizeDistribution {
  const share = (count: number) =>
    counts.total > 0 ? (count / counts.total) * 100 : 0;
  return {
    ...counts,
    percentages: {
      xs: share(counts.xs),
      s: share(counts.s),
      m: share(counts.m),
      l: share(counts.l),
      xl: share(counts.xl),
    },
  };
}

/**
 * Calculates PR cycle time (p50 and p90) for merged PRs within a time window.
 * Cycle time is measured from PR creation to merge.
 *
 * @param startDate - Start of time window (inclusive)
 * @param endDate - End of time window (inclusive)
 * @param projectName - Optional project filter
 * @returns Percentile metrics in hours
 *
 * @example
 * const metrics = await calculatePRCycleTime(
 *   new Date("2025-01-06T00:00:00Z"),
 *   new Date("2025-01-12T23:59:59Z"),
 *   "my-project"
 * );
 * // Returns: { p50_hours: 4.2, p90_hours: 24.5, count: 50 }
 */
export async function calculatePRCycleTime(
  startDate: Date,
  endDate: Date,
  projectName?: string,
): Promise<PercentileMetric> {
  try {
    const conditions = [
      gte(pullRequests.createdAt, startDate),
      lte(pullRequests.createdAt, endDate),
      isNotNull(pullRequests.mergedAt),
      eq(pullRequests.isDraft, false),
    ];

    if (projectName) {
      conditions.push(eq(pullRequests.projectName, projectName));
    }

    const result = await db
      .select({
        p50_ms: sql<
          number | null
        >`percentile_cont(0.5) within group (order by extract(epoch from (${pullRequests.mergedAt} - ${pullRequests.createdAt})) * 1000)`,
        p90_ms: sql<
          number | null
        >`percentile_cont(0.9) within group (order by extract(epoch from (${pullRequests.mergedAt} - ${pullRequests.createdAt})) * 1000)`,
        count: sql<number>`cast(count(*) as integer)`,
      })
      .from(pullRequests)
      .where(and(...conditions));

    const row = result[0];

    // Convert milliseconds to hours
    const p50_hours = row.p50_ms ? row.p50_ms / (1000 * 60 * 60) : null;
    const p90_hours = row.p90_ms ? row.p90_ms / (1000 * 60 * 60) : null;

    console.log(
      `[PR Metrics] Cycle Time ${projectName || "Organization"} (${startDate.toISOString()} to ${endDate.toISOString()}): p50=${p50_hours?.toFixed(2)}h, p90=${p90_hours?.toFixed(2)}h, count=${row.count}`,
    );

    return {
      p50_hours,
      p90_hours,
      count: row.count,
    };
  } catch (error) {
    console.error("[PR Metrics] Error calculating PR cycle time:", error);
    throw error;
  }
}

/**
 * Calculates PR review wait time (p50 and p90) for PRs with reviews within a time window.
 * Review wait time is measured from PR creation to first review.
 *
 * NOTE: firstReviewAt is currently null for most PRs (enrichment planned in US2.1b).
 * This function filters out PRs without review timestamps.
 *
 * @param startDate - Start of time window (inclusive)
 * @param endDate - End of time window (inclusive)
 * @param projectName - Optional project filter
 * @returns Percentile metrics in hours
 *
 * @example
 * const metrics = await calculatePRReviewWaitTime(
 *   new Date("2025-01-06T00:00:00Z"),
 *   new Date("2025-01-12T23:59:59Z")
 * );
 * // Returns: { p50_hours: 2.1, p90_hours: 8.3, count: 45 }
 */
export async function calculatePRReviewWaitTime(
  startDate: Date,
  endDate: Date,
  projectName?: string,
): Promise<PercentileMetric> {
  try {
    const conditions = [
      gte(pullRequests.createdAt, startDate),
      lte(pullRequests.createdAt, endDate),
      isNotNull(pullRequests.firstReviewAt),
      eq(pullRequests.isDraft, false),
    ];

    if (projectName) {
      conditions.push(eq(pullRequests.projectName, projectName));
    }

    const result = await db
      .select({
        p50_ms: sql<
          number | null
        >`percentile_cont(0.5) within group (order by extract(epoch from (${pullRequests.firstReviewAt} - ${pullRequests.createdAt})) * 1000)`,
        p90_ms: sql<
          number | null
        >`percentile_cont(0.9) within group (order by extract(epoch from (${pullRequests.firstReviewAt} - ${pullRequests.createdAt})) * 1000)`,
        count: sql<number>`cast(count(*) as integer)`,
      })
      .from(pullRequests)
      .where(and(...conditions));

    const row = result[0];

    // Convert milliseconds to hours
    const p50_hours = row.p50_ms ? row.p50_ms / (1000 * 60 * 60) : null;
    const p90_hours = row.p90_ms ? row.p90_ms / (1000 * 60 * 60) : null;

    console.log(
      `[PR Metrics] Review Wait Time ${projectName || "Organization"} (${startDate.toISOString()} to ${endDate.toISOString()}): p50=${p50_hours?.toFixed(2)}h, p90=${p90_hours?.toFixed(2)}h, count=${row.count}`,
    );

    return {
      p50_hours,
      p90_hours,
      count: row.count,
    };
  } catch (error) {
    console.error("[PR Metrics] Error calculating PR review wait time:", error);
    throw error;
  }
}

/**
 * Calculates PR cycle time by project for all projects within a time window.
 *
 * @param startDate - Start of time window (inclusive)
 * @param endDate - End of time window (inclusive)
 * @returns Map of project names to percentile metrics
 *
 * @example
 * const metrics = await calculatePRCycleTimeByProject(
 *   new Date("2025-01-06T00:00:00Z"),
 *   new Date("2025-01-12T23:59:59Z")
 * );
 * // Returns: Map {
 * //   "project-a" => { p50_hours: 3.5, p90_hours: 12.0, count: 25 },
 * //   "project-b" => { p50_hours: 5.2, p90_hours: 18.5, count: 30 }
 * // }
 */
export async function calculatePRCycleTimeByProject(
  startDate: Date,
  endDate: Date,
): Promise<Map<string, PercentileMetric>> {
  try {
    const result = await db
      .select({
        projectName: pullRequests.projectName,
        p50_ms: sql<
          number | null
        >`percentile_cont(0.5) within group (order by extract(epoch from (${pullRequests.mergedAt} - ${pullRequests.createdAt})) * 1000)`,
        p90_ms: sql<
          number | null
        >`percentile_cont(0.9) within group (order by extract(epoch from (${pullRequests.mergedAt} - ${pullRequests.createdAt})) * 1000)`,
        count: sql<number>`cast(count(*) as integer)`,
      })
      .from(pullRequests)
      .where(
        and(
          gte(pullRequests.createdAt, startDate),
          lte(pullRequests.createdAt, endDate),
          isNotNull(pullRequests.mergedAt),
          eq(pullRequests.isDraft, false),
        ),
      )
      .groupBy(pullRequests.projectName);

    const metrics = new Map<string, PercentileMetric>();

    for (const row of result) {
      const p50_hours = row.p50_ms ? row.p50_ms / (1000 * 60 * 60) : null;
      const p90_hours = row.p90_ms ? row.p90_ms / (1000 * 60 * 60) : null;

      metrics.set(row.projectName, {
        p50_hours,
        p90_hours,
        count: row.count,
      });

      console.log(
        `[PR Metrics] Cycle Time ${row.projectName} (${startDate.toISOString()} to ${endDate.toISOString()}): p50=${p50_hours?.toFixed(2)}h, p90=${p90_hours?.toFixed(2)}h, count=${row.count}`,
      );
    }

    return metrics;
  } catch (error) {
    console.error(
      "[PR Metrics] Error calculating PR cycle time by project:",
      error,
    );
    throw error;
  }
}

/**
 * Calculates PR review wait time by project for all projects within a time window.
 *
 * @param startDate - Start of time window (inclusive)
 * @param endDate - End of time window (inclusive)
 * @returns Map of project names to percentile metrics
 *
 * @example
 * const metrics = await calculatePRReviewWaitTimeByProject(
 *   new Date("2025-01-06T00:00:00Z"),
 *   new Date("2025-01-12T23:59:59Z")
 * );
 * // Returns: Map {
 * //   "project-a" => { p50_hours: 1.8, p90_hours: 6.5, count: 22 },
 * //   "project-b" => { p50_hours: 2.5, p90_hours: 9.0, count: 28 }
 * // }
 */
export async function calculatePRReviewWaitTimeByProject(
  startDate: Date,
  endDate: Date,
): Promise<Map<string, PercentileMetric>> {
  try {
    const result = await db
      .select({
        projectName: pullRequests.projectName,
        p50_ms: sql<
          number | null
        >`percentile_cont(0.5) within group (order by extract(epoch from (${pullRequests.firstReviewAt} - ${pullRequests.createdAt})) * 1000)`,
        p90_ms: sql<
          number | null
        >`percentile_cont(0.9) within group (order by extract(epoch from (${pullRequests.firstReviewAt} - ${pullRequests.createdAt})) * 1000)`,
        count: sql<number>`cast(count(*) as integer)`,
      })
      .from(pullRequests)
      .where(
        and(
          gte(pullRequests.createdAt, startDate),
          lte(pullRequests.createdAt, endDate),
          isNotNull(pullRequests.firstReviewAt),
          eq(pullRequests.isDraft, false),
        ),
      )
      .groupBy(pullRequests.projectName);

    const metrics = new Map<string, PercentileMetric>();

    for (const row of result) {
      const p50_hours = row.p50_ms ? row.p50_ms / (1000 * 60 * 60) : null;
      const p90_hours = row.p90_ms ? row.p90_ms / (1000 * 60 * 60) : null;

      metrics.set(row.projectName, {
        p50_hours,
        p90_hours,
        count: row.count,
      });

      console.log(
        `[PR Metrics] Review Wait Time ${row.projectName} (${startDate.toISOString()} to ${endDate.toISOString()}): p50=${p50_hours?.toFixed(2)}h, p90=${p90_hours?.toFixed(2)}h, count=${row.count}`,
      );
    }

    return metrics;
  } catch (error) {
    console.error(
      "[PR Metrics] Error calculating PR review wait time by project:",
      error,
    );
    throw error;
  }
}

/**
 * Calculates PR size distribution for merged PRs within a time window.
 *
 * Pull requests are bucketed by files changed (see PR_SIZE_LIMITS). A pull
 * request whose size has not been fetched is left out, not counted as small.
 *
 * @param startDate - Start of the time window (inclusive)
 * @param endDate - End of the time window (inclusive)
 * @param projectName - Optional project name to filter by
 */
export async function calculatePRSizeDistribution(
  startDate: Date,
  endDate: Date,
  projectName?: string,
): Promise<PRSizeDistribution> {
  try {
    const conditions = [...sizedAndMergedBetween(startDate, endDate)];
    if (projectName) {
      conditions.push(eq(pullRequests.projectName, projectName));
    }

    const [row] = await db
      .select(sizeBucketCounts)
      .from(pullRequests)
      .where(and(...conditions));

    return withPercentages(row);
  } catch (error) {
    console.error(
      "[PR Metrics] Error calculating PR size distribution:",
      error,
    );
    throw error;
  }
}

/**
 * Calculates PR size distribution by project for all projects within a time window.
 *
 * @param startDate - Start of the time window (inclusive)
 * @param endDate - End of the time window (inclusive)
 * @returns Map of project names to size distributions
 */
export async function calculatePRSizeDistributionByProject(
  startDate: Date,
  endDate: Date,
): Promise<Map<string, PRSizeDistribution>> {
  try {
    const rows = await db
      .select({ projectName: pullRequests.projectName, ...sizeBucketCounts })
      .from(pullRequests)
      .where(and(...sizedAndMergedBetween(startDate, endDate)))
      .groupBy(pullRequests.projectName);

    return new Map(
      rows.map(({ projectName, ...counts }) => [
        projectName,
        withPercentages(counts),
      ]),
    );
  } catch (error) {
    console.error(
      "[PR Metrics] Error calculating PR size distribution by project:",
      error,
    );
    throw error;
  }
}

function sizedAndMergedBetween(startDate: Date, endDate: Date) {
  return [
    gte(pullRequests.createdAt, startDate),
    lte(pullRequests.createdAt, endDate),
    isNotNull(pullRequests.mergedAt),
    eq(pullRequests.isDraft, false),
    gt(pullRequests.changedFiles, 0),
  ];
}
