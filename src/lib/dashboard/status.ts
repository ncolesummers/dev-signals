/**
 * Status of each metric against its target.
 *
 * "success" means the target in METRICS_DEFINITIONS.md is met. "warning" is
 * a band short of the target, and "critical" is anything beyond that. A
 * metric with no data has no status.
 */

export type MetricStatus = "success" | "warning" | "critical";

interface Bands {
  /** The target */
  target: number;
  /** Edge of the warning band */
  warning: number;
  higherIsBetter: boolean;
}

export const STATUS_BANDS = {
  /** Successful production deployments per week */
  deploymentFrequency: { target: 5, warning: 2, higherIsBetter: true },
  /** Median hours from pull request creation to deployment */
  leadTime: { target: 24, warning: 72, higherIsBetter: false },
  /** Percentage of deployments that failed */
  changeFailureRate: { target: 15, warning: 25, higherIsBetter: false },
  /** Median hours from a failed deployment to the next successful one */
  timeToRecovery: { target: 1, warning: 4, higherIsBetter: false },
  /** Median hours from pull request creation to merge */
  cycleTime: { target: 4, warning: 24, higherIsBetter: false },
  /** Median hours from pull request creation to first review */
  reviewWait: { target: 2, warning: 8, higherIsBetter: false },
  /** Percentage of merged pull requests that are size M or smaller */
  smallPullRequests: { target: 80, warning: 60, higherIsBetter: true },
  /** Percentage of pipeline runs marked flaky */
  flakyRate: { target: 5, warning: 10, higherIsBetter: false },
} as const satisfies Record<string, Bands>;

export type MetricKey = keyof typeof STATUS_BANDS;

/**
 * @returns null when there is no value. Targets for "lower is better"
 *   metrics are strict: a median of exactly the target does not meet it.
 */
export function statusOf(
  metric: MetricKey,
  value: number | null,
): MetricStatus | null {
  if (value === null) return null;
  const { target, warning, higherIsBetter } = STATUS_BANDS[metric];

  if (higherIsBetter) {
    if (value >= target) return "success";
    return value >= warning ? "warning" : "critical";
  }
  if (value < target) return "success";
  return value < warning ? "warning" : "critical";
}
