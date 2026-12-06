/**
 * Every metric, for a run of consecutive weeks, in one pass per table.
 *
 * The single-week functions in this directory answer "what was the value in
 * week W". Trend charts need that for a dozen weeks at once, and calling
 * those functions in a loop would cost a query per metric per week. These
 * queries group by ISO week instead, so a series of any length is four
 * queries.
 *
 * Each value is defined exactly as in the single-week functions. A test
 * compares the two for every week of the demo dataset.
 */

import { type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { rowsOf } from "@/lib/db/rows";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { getWeekBoundaries, weeksEndingAt } from "@/lib/utils/week";
import { PR_SIZE_LIMITS } from "./pr-metrics";

/** Median and 90th percentile of a duration, with the sample size */
export interface DurationStat {
  p50Hours: number | null;
  p90Hours: number | null;
  /** How many items the percentiles are taken over */
  count: number;
}

export interface WeeklyMetrics {
  /** ISO week, for example "2026-W10" */
  week: string;
  /** Monday 00:00 UTC */
  startDate: string;
  /** Sunday 23:59:59.999 UTC */
  endDate: string;
  deployments: {
    successful: number;
    failed: number;
    total: number;
    /** Percentage of deployments that failed, or null with no deployments */
    failureRate: number | null;
  };
  leadTime: DurationStat;
  timeToRecovery: DurationStat;
  cycleTime: DurationStat;
  reviewWait: DurationStat;
  /** Merged pull requests by files changed. See PR_SIZE_LIMITS. */
  prSize: {
    xs: number;
    s: number;
    m: number;
    l: number;
    xl: number;
    total: number;
  };
  pipelines: {
    runs: number;
    flaky: number;
    successful: number;
    /** Percentage of runs marked flaky, or null with no runs */
    flakyRate: number | null;
    /** Percentage of runs that succeeded, or null with no runs */
    successRate: number | null;
  };
}

type Row = Record<string, number | string | null> & { week: string };

/** ISO year and week of a timestamp column, formatted like "2026-W10" */
function isoWeek(column: SQL): SQL {
  return sql`to_char(${column}, 'IYYY-"W"IW')`;
}

/** p50, p90 and count of `end - start` in hours over rows matching `where` */
function durationColumns(prefix: string, start: SQL, end: SQL, where: SQL) {
  const hours = sql`extract(epoch from (${end} - ${start})) / 3600.0`;
  return sql`
    percentile_cont(0.5) within group (order by ${hours}) filter (where ${where}) as ${sql.raw(`${prefix}_p50`)},
    percentile_cont(0.9) within group (order by ${hours}) filter (where ${where}) as ${sql.raw(`${prefix}_p90`)},
    cast(count(*) filter (where ${where}) as integer) as ${sql.raw(`${prefix}_count`)}`;
}

function duration(row: Row | undefined, prefix: string): DurationStat {
  const value = (key: string) => {
    const raw = row?.[`${prefix}_${key}`];
    return raw === null || raw === undefined ? null : Number(raw);
  };
  return {
    p50Hours: value("p50"),
    p90Hours: value("p90"),
    count: value("count") ?? 0,
  };
}

function count(row: Row | undefined, key: string): number {
  return Number(row?.[key] ?? 0);
}

function percentage(part: number, whole: number): number | null {
  return whole > 0 ? (part / whole) * 100 : null;
}

/**
 * Calculates all metrics for `weeks` consecutive weeks ending with `endWeek`.
 *
 * Weeks with no data are still returned, with zero counts and null
 * percentiles and rates, so a chart can show the gap.
 *
 * @param endWeek - Last week of the series, as "YYYY-Wnn"
 * @param weeks - How many weeks to return
 * @param projectName - Limit to one project
 * @returns One entry per week, oldest first
 */
export async function calculateWeeklySeries(
  endWeek: string,
  weeks: number,
  projectName?: string,
): Promise<WeeklyMetrics[]> {
  const identifiers = weeksEndingAt(endWeek, weeks);
  const from = getWeekBoundaries(identifiers[0]).startDate.toISOString();
  const to = getWeekBoundaries(endWeek).endDate.toISOString();

  const between = (column: SQL) =>
    sql`${column} >= ${from}::timestamp and ${column} <= ${to}::timestamp`;
  const inProject = (column: SQL) =>
    projectName ? sql`and ${column} = ${projectName}` : sql``;

  const { xs: XS, s: S, m: M, l: L } = PR_SIZE_LIMITS;
  const sized = sql`merged_at is not null and changed_files > 0`;

  const [prRows, deploymentRows, leadTimeRows, runRows] = await Promise.all([
    db.execute(sql`
      select ${isoWeek(sql`created_at`)} as week,
        ${durationColumns("cycle", sql`created_at`, sql`merged_at`, sql`merged_at is not null`)},
        ${durationColumns("review", sql`created_at`, sql`first_review_at`, sql`first_review_at is not null`)},
        cast(count(*) filter (where ${sized} and changed_files <= ${XS}) as integer) as size_xs,
        cast(count(*) filter (where ${sized} and changed_files > ${XS} and changed_files <= ${S}) as integer) as size_s,
        cast(count(*) filter (where ${sized} and changed_files > ${S} and changed_files <= ${M}) as integer) as size_m,
        cast(count(*) filter (where ${sized} and changed_files > ${M} and changed_files <= ${L}) as integer) as size_l,
        cast(count(*) filter (where ${sized} and changed_files > ${L}) as integer) as size_xl,
        cast(count(*) filter (where ${sized}) as integer) as size_total
      from ${pullRequests}
      where ${between(sql`created_at`)}
        and is_draft = false
        ${inProject(sql`project_name`)}
      group by 1
    `),
    db.execute(sql`
      select ${isoWeek(sql`started_at`)} as week,
        cast(count(*) filter (where status = 'success') as integer) as successful,
        cast(count(*) filter (where is_failed = true or is_rollback = true) as integer) as failed,
        cast(count(*) as integer) as total,
        ${durationColumns(
          "recovery",
          sql`completed_at`,
          sql`recovered_at`,
          sql`is_failed = true and recovered_at is not null and completed_at is not null`,
        )}
      from ${deployments}
      where ${between(sql`started_at`)}
        and environment = 'production'
        ${inProject(sql`project_name`)}
      group by 1
    `),
    db.execute(sql`
      select ${isoWeek(sql`d.started_at`)} as week,
        ${durationColumns("lead", sql`pr.created_at`, sql`d.completed_at`, sql`true`)}
      from ${deployments} d
      join lateral jsonb_array_elements_text(d.related_prs::jsonb) as linked(pr_number) on true
      join ${pullRequests} pr
        on pr.pr_number::text = linked.pr_number
       and pr.project_name = d.project_name
      where ${between(sql`d.started_at`)}
        and d.environment = 'production'
        and d.status = 'success'
        ${inProject(sql`d.project_name`)}
      group by 1
    `),
    db.execute(sql`
      select ${isoWeek(sql`started_at`)} as week,
        cast(count(*) as integer) as runs,
        cast(count(*) filter (where is_flaky = true) as integer) as flaky,
        cast(count(*) filter (where conclusion = 'success') as integer) as successful
      from ${ciRuns}
      where ${between(sql`started_at`)}
        ${inProject(sql`project_name`)}
      group by 1
    `),
  ]);

  const byWeek = (result: unknown) =>
    new Map(rowsOf<Row>(result).map((row) => [row.week, row]));
  const prs = byWeek(prRows);
  const deploys = byWeek(deploymentRows);
  const leadTimes = byWeek(leadTimeRows);
  const runs = byWeek(runRows);

  return identifiers.map((week) => {
    const { startDate, endDate } = getWeekBoundaries(week);
    const pr = prs.get(week);
    const deploy = deploys.get(week);
    const run = runs.get(week);

    return {
      week,
      startDate: startDate.toISOString(),
      endDate: endDate.toISOString(),
      deployments: {
        successful: count(deploy, "successful"),
        failed: count(deploy, "failed"),
        total: count(deploy, "total"),
        failureRate: percentage(
          count(deploy, "failed"),
          count(deploy, "total"),
        ),
      },
      leadTime: duration(leadTimes.get(week), "lead"),
      timeToRecovery: duration(deploy, "recovery"),
      cycleTime: duration(pr, "cycle"),
      reviewWait: duration(pr, "review"),
      prSize: {
        xs: count(pr, "size_xs"),
        s: count(pr, "size_s"),
        m: count(pr, "size_m"),
        l: count(pr, "size_l"),
        xl: count(pr, "size_xl"),
        total: count(pr, "size_total"),
      },
      pipelines: {
        runs: count(run, "runs"),
        flaky: count(run, "flaky"),
        successful: count(run, "successful"),
        flakyRate: percentage(count(run, "flaky"), count(run, "runs")),
        successRate: percentage(count(run, "successful"), count(run, "runs")),
      },
    };
  });
}

/**
 * Names of every project that has any data, sorted.
 */
export async function listProjects(): Promise<string[]> {
  const result = await db.execute(sql`
    select project_name from ${pullRequests}
    union select project_name from ${ciRuns}
    union select project_name from ${deployments}
    order by 1
  `);
  return rowsOf<{ project_name: string }>(result).map(
    (row) => row.project_name,
  );
}
