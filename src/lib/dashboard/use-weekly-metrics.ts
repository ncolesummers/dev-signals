"use client";

import * as React from "react";
import type { WeeklyMetrics } from "@/lib/metrics/weekly-series";

export interface WeeklyMetricsResponse {
  end: string;
  project: string | null;
  projects: string[];
  weeks: WeeklyMetrics[];
}

export const TREND_WEEKS = 12;

/**
 * Loads the weekly series the dashboard is drawn from.
 *
 * While a new selection loads, the previous data stays available so the
 * page can keep its shape. A response that arrives after the selection has
 * changed again is discarded.
 *
 * @param endWeek - Last week of the series. Nothing loads while it is null.
 * @param project - Limit to one project, or null for all
 */
export function useWeeklyMetrics(
  endWeek: string | null,
  project: string | null,
) {
  const [data, setData] = React.useState<WeeklyMetricsResponse | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is a dependency so that retry refetches
  React.useEffect(() => {
    if (!endWeek) return;

    const controller = new AbortController();
    const query = new URLSearchParams({
      end: endWeek,
      weeks: String(TREND_WEEKS),
    });
    if (project) query.set("project", project);

    setIsLoading(true);
    setError(null);

    fetch(`/api/metrics/weekly?${query}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`The metrics API responded with ${response.status}`);
        }
        const body = (await response.json()) as WeeklyMetricsResponse;
        // The selection may have changed while this response was in flight
        if (controller.signal.aborted) return;
        setData(body);
        setIsLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        console.error("Error fetching weekly metrics:", cause);
        setError(
          cause instanceof Error ? cause.message : "Failed to load metrics",
        );
        setIsLoading(false);
      });

    return () => controller.abort();
  }, [endWeek, project, attempt]);

  return {
    data,
    isLoading,
    error,
    retry: () => setAttempt((count) => count + 1),
  };
}
