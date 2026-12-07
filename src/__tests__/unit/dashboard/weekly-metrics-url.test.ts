import { describe, expect, test } from "bun:test";
import { weeklyMetricsUrl } from "@/lib/dashboard/use-weekly-metrics";

describe("weeklyMetricsUrl", () => {
  test("with nothing selected, it is the cacheable opening view", () => {
    expect(weeklyMetricsUrl(null, null)).toBe("/api/metrics/weekly/latest/12");
  });

  test("with a week selected, it is the query endpoint", () => {
    expect(weeklyMetricsUrl("2026-W10", null)).toBe(
      "/api/metrics/weekly?end=2026-W10&weeks=12",
    );
  });

  test("a project is added to the query, encoded", () => {
    expect(weeklyMetricsUrl("2026-W10", "data platform & co")).toBe(
      "/api/metrics/weekly?end=2026-W10&weeks=12&project=data+platform+%26+co",
    );
  });

  test("a project without a week has nothing to load yet", () => {
    expect(weeklyMetricsUrl(null, "payments")).toBeNull();
  });
});
