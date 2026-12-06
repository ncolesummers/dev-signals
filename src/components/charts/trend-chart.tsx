"use client";

import {
  axisFor,
  labelStride,
  linePath,
  type Point,
  runsOf,
  separate,
  slotCenter,
  valueToY,
} from "@/lib/charts/scale";
import {
  Axes,
  CHART_HEIGHT,
  type ChartCategory,
  FALLBACK_WIDTH,
  Legend,
  plotFor,
  Tooltip,
} from "./chart-parts";
import { useElementWidth } from "./use-element-width";
import { useScrubber } from "./use-scrubber";

export interface TrendSeries {
  key: string;
  /** Name in the legend and tooltip, for example "Median" */
  label: string;
  /** Short name drawn at the end of the line, for example "p50" */
  shortLabel?: string;
  /** CSS colour of the line */
  color: string;
  /** One value per category. Null is a gap. */
  values: (number | null)[];
}

export interface TrendChartProps {
  /** What the chart shows, for assistive technology */
  label: string;
  categories: ChartCategory[];
  series: TrendSeries[];
  /** Formats a value for the tooltip and the screen reader text */
  formatValue: (value: number) => string;
  /** Formats an axis tick */
  formatTick: (value: number) => string;
  /** Extra line for a category's readout, such as its sample size */
  note?: (index: number) => string | undefined;
}

/**
 * Line chart of one or more series over ordered categories.
 *
 * All series share one axis that starts at zero. Missing values break the
 * line. The chart can be explored with a pointer or, when focused, with the
 * arrow keys.
 */
export function TrendChart({
  label,
  categories,
  series,
  formatValue,
  formatTick,
  note,
}: TrendChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>(FALLBACK_WIDTH);
  const labelEnds = series.some((item) => item.shortLabel);
  const plot = plotFor(width, labelEnds ? 40 : 16);
  const count = categories.length;
  const scrubber = useScrubber(count, plot);

  const largest = Math.max(
    0,
    ...series.flatMap((item) => item.values.filter((v) => v !== null)),
  );
  const axis = axisFor(largest);

  const pointsOf = (item: TrendSeries): (Point | null)[] =>
    item.values.map((value, index) =>
      value === null
        ? null
        : {
            x: slotCenter(plot, index, count),
            y: valueToY(plot, value, axis.max),
          },
    );

  const drawn = series.map((item) => {
    const points = pointsOf(item);
    const runs = runsOf(points);
    return { item, points, runs, end: runs.at(-1)?.at(-1) };
  });

  // End labels of two series that finish close together are moved apart
  const endLabelY = drawn.map((line) => line.end?.y ?? 0);
  if (drawn.length === 2 && drawn[0].end && drawn[1].end) {
    [endLabelY[0], endLabelY[1]] = separate(endLabelY[0], endLabelY[1], 13);
  }

  const active = scrubber.active;
  const readout = (index: number) =>
    series
      .map((item) => {
        const value = item.values[index];
        return `${item.label} ${value === null ? "no data" : formatValue(value)}`;
      })
      .join(", ");
  const described = active ?? count - 1;
  const valueText =
    count > 0
      ? [
          categories[described].description,
          readout(described),
          note?.(described),
        ]
          .filter(Boolean)
          .join(". ")
      : "No data";

  return (
    <div className="min-w-0 space-y-2">
      {series.length > 1 && <Legend series={series} />}
      <div
        ref={ref}
        {...scrubber.handlers}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, count - 1)}
        aria-valuenow={scrubber.position}
        role="slider"
        tabIndex={0}
        aria-label={`${label}. Use the arrow keys to step through the weeks.`}
        aria-valuetext={valueText}
        className="relative w-full min-w-0 touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <svg
          width={width}
          height={CHART_HEIGHT}
          viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
          aria-hidden="true"
          className="block max-w-full"
        >
          <Axes
            plot={plot}
            axis={axis}
            categories={categories}
            stride={labelStride(plot.width, count, 44)}
            formatTick={formatTick}
          />

          {active !== null && (
            <line
              data-testid="crosshair"
              x1={slotCenter(plot, active, count)}
              x2={slotCenter(plot, active, count)}
              y1={plot.top}
              y2={plot.top + plot.height}
              stroke="var(--chart-crosshair)"
              strokeWidth={1}
            />
          )}

          {drawn.map(({ item, points, runs, end }, seriesIndex) => (
            <g key={item.key} data-series={item.key}>
              {runs.map((run) =>
                run.length === 1 ? (
                  // A week with gaps on both sides has no line to belong to
                  <circle
                    key={run[0].x}
                    cx={run[0].x}
                    cy={run[0].y}
                    r={3}
                    fill={item.color}
                  />
                ) : (
                  <path
                    key={run[0].x}
                    d={linePath(run)}
                    fill="none"
                    stroke={item.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ),
              )}
              {end && (
                <>
                  <circle
                    cx={end.x}
                    cy={end.y}
                    r={4}
                    fill={item.color}
                    stroke="var(--chart-surface)"
                    strokeWidth={2}
                  />
                  {item.shortLabel && (
                    <text
                      x={end.x + 9}
                      y={endLabelY[seriesIndex]}
                      dominantBaseline="middle"
                      className="fill-foreground text-[11px]"
                    >
                      {item.shortLabel}
                    </text>
                  )}
                </>
              )}
              {active !== null && points[active] && (
                <circle
                  cx={points[active].x}
                  cy={points[active].y}
                  r={4}
                  fill={item.color}
                  stroke="var(--chart-surface)"
                  strokeWidth={2}
                />
              )}
            </g>
          ))}
        </svg>

        {active !== null && (
          <Tooltip
            x={slotCenter(plot, active, count)}
            chartWidth={width}
            title={categories[active].description}
            rows={series.map((item) => {
              const value = item.values[active];
              return {
                label: item.label,
                value: value === null ? "No data" : formatValue(value),
                color: item.color,
              };
            })}
            note={note?.(active)}
          />
        )}
      </div>
    </div>
  );
}
