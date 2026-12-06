import type { WeeklyMetrics } from "@/lib/metrics/weekly-series";
import { getWeekBoundaries } from "@/lib/utils/week";

type DeepPartial<T> = { [K in keyof T]?: DeepPartial<T[K]> };

/**
 * One week of metrics for dashboard tests. A week with no data unless
 * values are given.
 */
export function weekOf(
  week: string,
  values: DeepPartial<Omit<WeeklyMetrics, "week">> = {},
): WeeklyMetrics {
  const { startDate, endDate } = getWeekBoundaries(week);
  const duration = { p50Hours: null, p90Hours: null, count: 0 };

  return {
    week,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    deployments: {
      successful: 0,
      failed: 0,
      total: 0,
      failureRate: null,
      ...values.deployments,
    },
    leadTime: { ...duration, ...values.leadTime },
    timeToRecovery: { ...duration, ...values.timeToRecovery },
    cycleTime: { ...duration, ...values.cycleTime },
    reviewWait: { ...duration, ...values.reviewWait },
    prSize: { xs: 0, s: 0, m: 0, l: 0, xl: 0, total: 0, ...values.prSize },
    pipelines: {
      runs: 0,
      flaky: 0,
      successful: 0,
      flakyRate: null,
      successRate: null,
      ...values.pipelines,
    },
  };
}
