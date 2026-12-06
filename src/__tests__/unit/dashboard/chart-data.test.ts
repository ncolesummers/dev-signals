import { describe, expect, test } from "bun:test";
import {
  describeWeek,
  durationChart,
  percentileDetail,
  sizeChart,
  smallShare,
  weekCategories,
} from "@/lib/dashboard/chart-data";
import { weekOf } from "../../helpers/weekly-metrics";

describe("describeWeek and weekCategories", () => {
  test("names a week by its number and dates", () => {
    expect(describeWeek("2026-W10")).toBe("Week 10 (Mar 2 - Mar 8)");
    expect(describeWeek("2026-W02")).toBe("Week 2 (Jan 5 - Jan 11)");
  });

  test("builds one category per week, in order", () => {
    expect(weekCategories([weekOf("2026-W53"), weekOf("2027-W01")])).toEqual([
      {
        key: "2026-W53",
        label: "W53",
        description: "Week 53 (Dec 28 - Jan 3)",
      },
      { key: "2027-W01", label: "W01", description: "Week 1 (Jan 4 - Jan 10)" },
    ]);
  });
});

describe("smallShare", () => {
  test("is the share of pull requests that are M or smaller", () => {
    expect(smallShare({ xs: 2, s: 3, m: 3, l: 1, xl: 1, total: 10 })).toBe(80);
  });

  test("is null when no pull request has a known size", () => {
    expect(smallShare({ xs: 0, s: 0, m: 0, l: 0, xl: 0, total: 0 })).toBeNull();
  });
});

describe("percentileDetail", () => {
  test("gives the 90th percentile and the sample size", () => {
    expect(
      percentileDetail(
        { p50Hours: 5, p90Hours: 50, count: 42 },
        "pull request",
        "none",
      ),
    ).toBe("p90 2.1d across 42 pull requests");
  });

  test("uses the singular for a sample of one", () => {
    expect(
      percentileDetail(
        { p50Hours: 1, p90Hours: 1, count: 1 },
        "change",
        "none",
      ),
    ).toBe("p90 1.0h across 1 change");
  });

  test("explains an empty sample", () => {
    expect(
      percentileDetail(
        { p50Hours: null, p90Hours: null, count: 0 },
        "change",
        "Nothing was deployed",
      ),
    ).toBe("Nothing was deployed");
  });
});

describe("durationChart", () => {
  const stat = (p50Hours: number, p90Hours: number, count: number) => ({
    cycleTime: { p50Hours, p90Hours, count },
  });

  test("plots in hours while every value is under two days", () => {
    const chart = durationChart(
      [weekOf("2026-W09", stat(4, 30, 12)), weekOf("2026-W10", stat(6, 47, 9))],
      (week) => week.cycleTime,
    );

    expect(chart.unit).toBe("h");
    expect(chart.p50).toEqual([4, 6]);
    expect(chart.p90).toEqual([30, 47]);
    expect(chart.counts).toEqual([12, 9]);
    expect(chart.formatValue(30)).toBe("1.3d");
    expect(chart.formatValue(4)).toBe("4.0h");
  });

  test("plots in days once any value reaches two days", () => {
    const chart = durationChart(
      [weekOf("2026-W09", stat(12, 48, 5)), weekOf("2026-W10", stat(6, 24, 5))],
      (week) => week.cycleTime,
    );

    expect(chart.unit).toBe("d");
    expect(chart.p50).toEqual([0.5, 0.25]);
    expect(chart.p90).toEqual([2, 1]);
    // Values on the axis are days. The readout is still exact.
    expect(chart.formatValue(0.25)).toBe("6.0h");
    expect(chart.formatValue(2)).toBe("2.0d");
  });

  test("keeps a week with no data as a gap", () => {
    const chart = durationChart(
      [weekOf("2026-W09"), weekOf("2026-W10", stat(3, 9, 4))],
      (week) => week.cycleTime,
    );

    expect(chart.p50).toEqual([null, 3]);
    expect(chart.p90).toEqual([null, 9]);
    expect(chart.counts).toEqual([0, 4]);
  });

  test("handles weeks that are all empty", () => {
    const chart = durationChart([weekOf("2026-W10")], (week) => week.leadTime);

    expect(chart.unit).toBe("h");
    expect(chart.p50).toEqual([null]);
  });
});

describe("sizeChart", () => {
  test("sums each bucket across the weeks and gives its share", () => {
    const chart = sizeChart([
      weekOf("2026-W09", {
        prSize: { xs: 1, s: 2, m: 3, l: 0, xl: 0, total: 6 },
      }),
      weekOf("2026-W10", {
        prSize: { xs: 4, s: 0, m: 2, l: 6, xl: 2, total: 14 },
      }),
    ]);

    expect(chart.values).toEqual([5, 2, 5, 6, 2]);
    expect(chart.total).toBe(20);
    expect(chart.shares).toEqual([25, 10, 25, 30, 10]);
    expect(chart.categories.map((category) => category.label)).toEqual([
      "XS",
      "S",
      "M",
      "L",
      "XL",
    ]);
  });

  test("describes each bucket by the files it covers", () => {
    const { categories } = sizeChart([]);

    expect(categories.map((category) => category.description)).toEqual([
      "XS: 1 to 2 files",
      "S: 3 to 5 files",
      "M: 6 to 10 files",
      "L: 11 to 20 files",
      "XL: more than 20 files",
    ]);
  });

  test("has zero shares, not NaN, when there are no pull requests", () => {
    const chart = sizeChart([weekOf("2026-W10")]);

    expect(chart.total).toBe(0);
    expect(chart.shares).toEqual([0, 0, 0, 0, 0]);
  });
});
