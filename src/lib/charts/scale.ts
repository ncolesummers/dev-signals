/**
 * Geometry for the dashboard's SVG charts.
 *
 * Everything here is a pure function of numbers, so the charts can be
 * tested without a browser layout engine.
 */

export interface Axis {
  /** Top of the axis: a round number at or above the largest value */
  max: number;
  /** Tick values from 0 to max, evenly spaced */
  ticks: number[];
}

/**
 * Picks a round upper bound and evenly spaced ticks for values from 0 to
 * `largest`. Steps are 1, 2, 2.5 or 5 times a power of ten.
 *
 * @example
 * axisFor(37) // { max: 40, ticks: [0, 10, 20, 30, 40] }
 */
export function axisFor(largest: number, targetTicks = 4): Axis {
  if (!Number.isFinite(largest) || largest <= 0) {
    return { max: 1, ticks: [0, 1] };
  }

  const roughStep = largest / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step =
    [1, 2, 2.5, 5, 10]
      .map((multiple) => multiple * magnitude)
      .find((candidate) => candidate >= roughStep) ?? 10 * magnitude;

  const count = Math.max(1, Math.ceil(largest / step - 1e-9));
  const ticks = Array.from({ length: count + 1 }, (_, i) =>
    // Multiplying by a decimal step leaves float noise such as 0.30000000000000004
    Number((i * step).toPrecision(12)),
  );
  return { max: ticks[count], ticks };
}

/** The rectangle inside a chart where marks are drawn */
export interface Plot {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Horizontal centre of slot `index` when the plot is split into `count` equal slots */
export function slotCenter(plot: Plot, index: number, count: number): number {
  return plot.left + ((index + 0.5) * plot.width) / count;
}

/** Vertical position of `value` on an axis that runs from 0 at the bottom to `max` at the top */
export function valueToY(plot: Plot, value: number, max: number): number {
  return plot.top + plot.height - (value / max) * plot.height;
}

/**
 * The slot under a horizontal position, clamped to the first and last slot
 * so that a pointer in the margins still selects the nearest one.
 */
export function slotAt(plot: Plot, x: number, count: number): number {
  if (count <= 0) return -1;
  const slot = Math.floor(((x - plot.left) / plot.width) * count);
  return Math.min(count - 1, Math.max(0, slot));
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Splits a series into runs of consecutive points, breaking at nulls.
 * A line is drawn through each run, so a missing week is a visible gap and
 * never a line through zero.
 */
export function runsOf(points: (Point | null)[]): Point[][] {
  const runs: Point[][] = [];
  let current: Point[] = [];
  for (const point of points) {
    if (point) {
      current.push(point);
    } else if (current.length > 0) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length > 0) runs.push(current);
  return runs;
}

/** SVG path through the points of one run */
export function linePath(run: Point[]): string {
  return run
    .map(
      (point, i) =>
        `${i === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`,
    )
    .join(" ");
}

/**
 * SVG path for a column that is square at the baseline and rounded at the
 * data end. The radius shrinks for columns too short or narrow to fit it.
 */
export function columnPath(
  x: number,
  top: number,
  width: number,
  baseline: number,
  radius = 4,
): string {
  const r = Math.max(0, Math.min(radius, width / 2, baseline - top));
  const f = (n: number) => n.toFixed(1);
  return [
    `M${f(x)},${f(baseline)}`,
    `V${f(top + r)}`,
    `Q${f(x)},${f(top)} ${f(x + r)},${f(top)}`,
    `H${f(x + width - r)}`,
    `Q${f(x + width)},${f(top)} ${f(x + width)},${f(top + r)}`,
    `V${f(baseline)}`,
    "Z",
  ].join(" ");
}

/**
 * How many slots to skip between x-axis labels so that neighbours do not
 * collide. Returns 1 when every label fits.
 */
export function labelStride(
  plotWidth: number,
  count: number,
  minLabelWidth: number,
): number {
  if (count <= 0) return 1;
  const fits = Math.max(1, Math.floor(plotWidth / minLabelWidth));
  return Math.max(1, Math.ceil(count / fits));
}

/**
 * Moves two label positions apart, symmetrically, until they are at least
 * `gap` apart. Positions further apart than that are returned unchanged.
 */
export function separate(a: number, b: number, gap: number): [number, number] {
  const distance = Math.abs(a - b);
  if (distance >= gap) return [a, b];
  const push = (gap - distance) / 2;
  return a <= b ? [a - push, b + push] : [a + push, b - push];
}
