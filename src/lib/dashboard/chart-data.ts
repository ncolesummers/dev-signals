/**
 * Turns the weekly series from the API into what the dashboard's cards and
 * charts display. Pure functions, no React.
 */

import type { ChartCategory } from "@/components/charts/chart-parts";
import { PR_SIZES } from "@/lib/metrics/pr-size";
import type { DurationStat, WeeklyMetrics } from "@/lib/metrics/weekly-series";
import { formatWeekRange } from "@/lib/utils/week";
import { countOf, formatHours, shortWeek } from "./format";

/** "Week 10 (Mar 2 - Mar 8)" */
export function describeWeek(week: string): string {
  return `Week ${Number(shortWeek(week).slice(1))} (${formatWeekRange(week)})`;
}

export function weekCategories(weeks: WeeklyMetrics[]): ChartCategory[] {
  return weeks.map(({ week }) => ({
    key: week,
    label: shortWeek(week),
    description: describeWeek(week),
  }));
}

/** Percentage of sized, merged pull requests that are M or smaller */
export function smallShare(size: WeeklyMetrics["prSize"]): number | null {
  if (size.total === 0) return null;
  return ((size.xs + size.s + size.m) / size.total) * 100;
}

/** "p90 2.1d across 42 pull requests", or why there is no value */
export function percentileDetail(
  stat: DurationStat,
  noun: string,
  whenEmpty: string,
): string {
  if (stat.count === 0) return whenEmpty;
  return `p90 ${formatHours(stat.p90Hours)} across ${countOf(stat.count, noun)}`;
}

export interface DurationChart {
  /** Median per week, in `unit`. Null where the week has no data. */
  p50: (number | null)[];
  /** 90th percentile per week, in `unit` */
  p90: (number | null)[];
  /** Sample size per week */
  counts: number[];
  /** Axis unit. Days once the largest value reaches two days. */
  unit: "h" | "d";
  /** Formats a value given in `unit` */
  formatValue: (value: number) => string;
}

/**
 * Median and 90th percentile of one duration metric across the weeks, on an
 * axis in hours or days, whichever suits the largest value.
 */
export function durationChart(
  weeks: WeeklyMetrics[],
  pick: (week: WeeklyMetrics) => DurationStat,
): DurationChart {
  const stats = weeks.map(pick);
  const largest = Math.max(0, ...stats.map((stat) => stat.p90Hours ?? 0));
  const hoursPerUnit = largest >= 48 ? 24 : 1;
  const scale = (hours: number | null) =>
    hours === null ? null : hours / hoursPerUnit;

  return {
    p50: stats.map((stat) => scale(stat.p50Hours)),
    p90: stats.map((stat) => scale(stat.p90Hours)),
    counts: stats.map((stat) => stat.count),
    unit: hoursPerUnit === 24 ? "d" : "h",
    formatValue: (value) => formatHours(value * hoursPerUnit),
  };
}

export interface SizeChart {
  categories: ChartCategory[];
  /** Merged pull requests per bucket, XS to XL */
  values: number[];
  total: number;
  /** Share of the total per bucket, as a percentage */
  shares: number[];
}

/** Merged pull requests by size, summed over all the weeks given */
export function sizeChart(weeks: WeeklyMetrics[]): SizeChart {
  const values = PR_SIZES.map(({ key }) =>
    weeks.reduce((sum, week) => sum + week.prSize[key], 0),
  );
  const total = values.reduce((sum, value) => sum + value, 0);

  return {
    categories: PR_SIZES.map(({ key, label, files }) => ({
      key,
      label,
      description: `${label}: ${files}`,
    })),
    values,
    total,
    shares: values.map((value) => (total > 0 ? (value / total) * 100 : 0)),
  };
}
