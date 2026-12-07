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

function selectionKey(
  endWeek: string | null,
  project: string | null,
  attempt: number,
): string {
  return JSON.stringify([endWeek, project, attempt]);
}

/**
 * Where a selection's data comes from.
 *
 * With no week chosen yet, it is the opening view: the server names the last
 * complete week and can answer from its cache. Any explicit selection uses
 * the query endpoint.
 *
 * @returns The URL, or null when there is nothing to load yet
 */
export function weeklyMetricsUrl(
  endWeek: string | null,
  project: string | null,
): string | null {
  if (endWeek === null) {
    return project === null
      ? `/api/metrics/weekly/latest/${TREND_WEEKS}`
      : null;
  }

  const query = new URLSearchParams({
    end: endWeek,
    weeks: String(TREND_WEEKS),
  });
  if (project) query.set("project", project);
  return `/api/metrics/weekly?${query}`;
}

/**
 * Loads the weekly series the dashboard is drawn from.
 *
 * While a new selection loads, the previous data stays available so the
 * page can keep its shape. A response that arrives after the selection has
 * changed again is discarded.
 *
 * @param endWeek - Last week of the series, or null for the opening view,
 *   where the server chooses the last complete week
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
  // What the data on screen answers: the selection and the attempt number
  const loaded = React.useRef<string | null>(null);

  React.useEffect(() => {
    const url = weeklyMetricsUrl(endWeek, project);
    if (!url) return;

    // The opening view's response names its week, and the page then selects
    // that week. The data already on screen is the answer to that selection,
    // so it is not requested a second time.
    //
    // The same happens when a selection is abandoned for the one on screen.
    // The abandoned request was aborted and will never report back, so its
    // loading state and any error it left are cleared here.
    if (loaded.current === selectionKey(endWeek, project, attempt)) {
      setIsLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();

    setIsLoading(true);
    setError(null);

    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`The metrics API responded with ${response.status}`);
        }
        const body = (await response.json()) as WeeklyMetricsResponse;
        // The selection may have changed while this response was in flight
        if (controller.signal.aborted) return;
        loaded.current = selectionKey(body.end, body.project, attempt);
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
