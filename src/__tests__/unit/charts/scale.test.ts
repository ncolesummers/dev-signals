import { describe, expect, test } from "bun:test";
import {
  axisFor,
  columnPath,
  labelStride,
  linePath,
  type Plot,
  runsOf,
  separate,
  slotAt,
  slotCenter,
  valueToY,
} from "@/lib/charts/scale";

const plot: Plot = { left: 40, top: 10, width: 400, height: 200 };

describe("axisFor", () => {
  test.each([
    [37, 40, [0, 10, 20, 30, 40]],
    [20, 20, [0, 5, 10, 15, 20]],
    [129, 150, [0, 50, 100, 150]],
    [7.3, 8, [0, 2, 4, 6, 8]],
    [1, 1, [0, 0.25, 0.5, 0.75, 1]],
    [0.3, 0.3, [0, 0.1, 0.2, 0.3]],
    [100, 100, [0, 25, 50, 75, 100]],
    [4, 4, [0, 1, 2, 3, 4]],
  ])("axisFor(%p) tops out at %p", (largest, max, ticks) => {
    expect(axisFor(largest)).toEqual({ max, ticks });
  });

  test("never tops out below the largest value", () => {
    for (let largest = 0.07; largest < 5000; largest *= 1.37) {
      const axis = axisFor(largest);
      expect(axis.max).toBeGreaterThanOrEqual(largest);
      expect(axis.ticks.at(-1)).toBe(axis.max);
      expect(axis.ticks.length).toBeLessThanOrEqual(6);
    }
  });

  test.each([0, -5, Number.NaN, Number.NEGATIVE_INFINITY])(
    "falls back to a 0 to 1 axis for %p",
    (largest) => {
      expect(axisFor(largest)).toEqual({ max: 1, ticks: [0, 1] });
    },
  );
});

describe("slotCenter and slotAt", () => {
  test("centres each slot in its share of the plot", () => {
    expect(slotCenter(plot, 0, 4)).toBe(90);
    expect(slotCenter(plot, 3, 4)).toBe(390);
  });

  test("finds the slot under a position", () => {
    expect(slotAt(plot, 41, 4)).toBe(0);
    expect(slotAt(plot, 139, 4)).toBe(0);
    expect(slotAt(plot, 141, 4)).toBe(1);
    expect(slotAt(plot, 439, 4)).toBe(3);
  });

  test("agrees with slotCenter for every slot", () => {
    for (let i = 0; i < 12; i++) {
      expect(slotAt(plot, slotCenter(plot, i, 12), 12)).toBe(i);
    }
  });

  test("clamps positions in the margins to the nearest slot", () => {
    expect(slotAt(plot, 0, 4)).toBe(0);
    expect(slotAt(plot, 10_000, 4)).toBe(3);
  });

  test("returns -1 when there are no slots", () => {
    expect(slotAt(plot, 100, 0)).toBe(-1);
  });
});

describe("valueToY", () => {
  test("puts zero on the baseline and the maximum at the top", () => {
    expect(valueToY(plot, 0, 50)).toBe(210);
    expect(valueToY(plot, 50, 50)).toBe(10);
    expect(valueToY(plot, 25, 50)).toBe(110);
  });
});

describe("runsOf", () => {
  const p = (x: number) => ({ x, y: x });

  test("keeps an unbroken series as one run", () => {
    expect(runsOf([p(1), p(2), p(3)])).toEqual([[p(1), p(2), p(3)]]);
  });

  test("breaks at nulls, wherever they are", () => {
    expect(runsOf([null, p(1), p(2), null, null, p(5), null])).toEqual([
      [p(1), p(2)],
      [p(5)],
    ]);
  });

  test("returns no runs for an empty or all-null series", () => {
    expect(runsOf([])).toEqual([]);
    expect(runsOf([null, null])).toEqual([]);
  });
});

describe("linePath", () => {
  test("moves to the first point and draws lines to the rest", () => {
    expect(
      linePath([
        { x: 1, y: 2 },
        { x: 3.25, y: 4 },
        { x: 5, y: 6.049 },
      ]),
    ).toBe("M1.0,2.0 L3.3,4.0 L5.0,6.0");
  });
});

describe("columnPath", () => {
  test("is square at the baseline and rounded at the top", () => {
    expect(columnPath(10, 50, 20, 100)).toBe(
      "M10.0,100.0 V54.0 Q10.0,50.0 14.0,50.0 H26.0 Q30.0,50.0 30.0,54.0 V100.0 Z",
    );
  });

  test("shrinks the corner for a column shorter than the radius", () => {
    expect(columnPath(10, 98, 20, 100)).toBe(
      "M10.0,100.0 V100.0 Q10.0,98.0 12.0,98.0 H28.0 Q30.0,98.0 30.0,100.0 V100.0 Z",
    );
  });

  test("shrinks the corner for a column narrower than twice the radius", () => {
    expect(columnPath(0, 0, 4, 100)).toContain("Q0.0,0.0 2.0,0.0");
  });
});

describe("labelStride", () => {
  test("labels every category when they all fit", () => {
    expect(labelStride(600, 12, 44)).toBe(1);
  });

  test("skips categories when the plot is too narrow", () => {
    expect(labelStride(250, 12, 44)).toBe(3);
    expect(labelStride(30, 12, 44)).toBe(12);
  });

  test("handles an empty chart", () => {
    expect(labelStride(600, 0, 44)).toBe(1);
  });
});

describe("separate", () => {
  test("leaves positions that are far enough apart", () => {
    expect(separate(10, 40, 13)).toEqual([10, 40]);
  });

  test("pushes close positions apart symmetrically, keeping their order", () => {
    expect(separate(20, 24, 14)).toEqual([15, 29]);
    expect(separate(24, 20, 14)).toEqual([29, 15]);
  });

  test("separates identical positions", () => {
    expect(separate(50, 50, 10)).toEqual([45, 55]);
  });
});
