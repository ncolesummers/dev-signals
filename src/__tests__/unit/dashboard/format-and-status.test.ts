import { describe, expect, test } from "bun:test";
import {
  compare,
  countOf,
  formatHours,
  formatPercentage,
  shortWeek,
} from "@/lib/dashboard/format";
import { STATUS_BANDS, statusOf } from "@/lib/dashboard/status";

describe("formatHours", () => {
  test.each([
    [null, "N/A"],
    [0, "0m"],
    [0.5, "30m"],
    [0.99, "59m"],
    [1, "1.0h"],
    [23.94, "23.9h"],
    [24, "1.0d"],
    [60, "2.5d"],
  ])("formatHours(%p) is %p", (hours, expected) => {
    expect(formatHours(hours)).toBe(expected);
  });
});

describe("formatPercentage, countOf and shortWeek", () => {
  test("formats a percentage to one decimal place", () => {
    expect(formatPercentage(12.345)).toBe("12.3");
    expect(formatPercentage(0)).toBe("0.0");
    expect(formatPercentage(null)).toBe("N/A");
  });

  test("pluralizes a count", () => {
    expect(countOf(1, "deployment")).toBe("1 deployment");
    expect(countOf(0, "deployment")).toBe("0 deployments");
    expect(countOf(3, "pull request")).toBe("3 pull requests");
  });

  test("shortens a week identifier", () => {
    expect(shortWeek("2026-W03")).toBe("W03");
  });
});

describe("compare", () => {
  test("a rise is good when higher is better", () => {
    expect(compare(12, 10, true)).toEqual({
      direction: "up",
      sentiment: "good",
    });
  });

  test("a rise is bad when lower is better", () => {
    expect(compare(12, 10, false)).toEqual({
      direction: "up",
      sentiment: "bad",
    });
  });

  test("a fall is good when lower is better", () => {
    expect(compare(8, 10, false)).toEqual({
      direction: "down",
      sentiment: "good",
    });
  });

  test("a fall is bad when higher is better", () => {
    expect(compare(8, 10, true)).toEqual({
      direction: "down",
      sentiment: "bad",
    });
  });

  test("a change under 5% is no change", () => {
    expect(compare(10.4, 10, true)).toEqual({
      direction: "same",
      sentiment: "neutral",
    });
    expect(compare(9.6, 10, false)).toEqual({
      direction: "same",
      sentiment: "neutral",
    });
  });

  test("a change of exactly 5% counts", () => {
    expect(compare(105, 100, true)?.direction).toBe("up");
  });

  test.each([
    [null, 10],
    [10, null],
    [10, 0],
  ])("has nothing to say about %p against %p", (current, previous) => {
    expect(compare(current, previous, true)).toBeUndefined();
  });
});

describe("statusOf", () => {
  test("has no status without a value", () => {
    for (const metric of Object.keys(STATUS_BANDS)) {
      expect(statusOf(metric as keyof typeof STATUS_BANDS, null)).toBeNull();
    }
  });

  test.each([
    ["deploymentFrequency", 5, "success"],
    ["deploymentFrequency", 4, "warning"],
    ["deploymentFrequency", 2, "warning"],
    ["deploymentFrequency", 1, "critical"],
    ["deploymentFrequency", 0, "critical"],
    ["smallPullRequests", 80, "success"],
    ["smallPullRequests", 79.9, "warning"],
    ["smallPullRequests", 59.9, "critical"],
  ] as const)(
    "%s of %p is %s (higher is better)",
    (metric, value, expected) => {
      expect(statusOf(metric, value)).toBe(expected);
    },
  );

  test.each([
    ["leadTime", 23.9, "success"],
    ["leadTime", 24, "warning"],
    ["leadTime", 71.9, "warning"],
    ["leadTime", 72, "critical"],
    ["changeFailureRate", 0, "success"],
    ["changeFailureRate", 15, "warning"],
    ["changeFailureRate", 25, "critical"],
    ["timeToRecovery", 0.9, "success"],
    ["timeToRecovery", 1, "warning"],
    ["timeToRecovery", 4, "critical"],
    ["cycleTime", 3.9, "success"],
    ["cycleTime", 4, "warning"],
    ["cycleTime", 24, "critical"],
    ["reviewWait", 1.9, "success"],
    ["reviewWait", 2, "warning"],
    ["reviewWait", 8, "critical"],
    ["flakyRate", 4.9, "success"],
    ["flakyRate", 5, "warning"],
    ["flakyRate", 10, "critical"],
  ] as const)("%s of %p is %s (lower is better)", (metric, value, expected) => {
    expect(statusOf(metric, value)).toBe(expected);
  });
});
