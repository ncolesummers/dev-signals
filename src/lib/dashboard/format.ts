/**
 * Formatting and comparison helpers for the dashboard.
 */

/** A duration in hours as minutes, hours or days: "45m", "5.2h", "2.1d" */
export function formatHours(hours: number | null): string {
  if (hours === null) return "N/A";
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  if (hours < 24) return `${hours.toFixed(1)}h`;
  return `${(hours / 24).toFixed(1)}d`;
}

/** A percentage to one decimal place, without the sign: "12.5" */
export function formatPercentage(value: number | null): string {
  return value === null ? "N/A" : value.toFixed(1);
}

/** "1 deployment", "3 deployments" */
export function countOf(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`;
}

/** "W10" from "2026-W10" */
export function shortWeek(week: string): string {
  return week.slice(5);
}

export type Direction = "up" | "down" | "same";
export type Sentiment = "good" | "bad" | "neutral";

export interface Change {
  direction: Direction;
  /** Whether the movement is an improvement for this metric */
  sentiment: Sentiment;
}

/**
 * Compares a value with the previous period.
 *
 * Direction and sentiment are separate because "up" is good for deployment
 * frequency and bad for lead time. Changes under 5% count as no change.
 *
 * @returns undefined when either value is missing or the previous value is
 *   zero, since there is nothing to compare against
 */
export function compare(
  current: number | null,
  previous: number | null,
  higherIsBetter: boolean,
): Change | undefined {
  if (current === null || previous === null || previous === 0) {
    return undefined;
  }

  if (Math.abs((current - previous) / previous) < 0.05) {
    return { direction: "same", sentiment: "neutral" };
  }

  const direction = current > previous ? "up" : "down";
  const improved = (direction === "up") === higherIsBetter;
  return { direction, sentiment: improved ? "good" : "bad" };
}
