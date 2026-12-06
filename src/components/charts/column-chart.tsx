"use client";

import {
  axisFor,
  columnPath,
  labelStride,
  slotCenter,
  valueToY,
} from "@/lib/charts/scale";
import {
  Axes,
  CHART_HEIGHT,
  type ChartCategory,
  FALLBACK_WIDTH,
  plotFor,
  Tooltip,
} from "./chart-parts";
import { useElementWidth } from "./use-element-width";
import { useScrubber } from "./use-scrubber";

const MAX_COLUMN_WIDTH = 24;
/** Surface left between neighbouring columns */
const COLUMN_GAP = 2;

export interface ColumnChartProps {
  /** What the chart shows, for assistive technology */
  label: string;
  /** What one unit of the value is, for example "deployments" */
  valueLabel: string;
  categories: ChartCategory[];
  /** One value per category */
  values: number[];
  /** CSS colour of the columns */
  color: string;
  formatValue: (value: number) => string;
  formatTick: (value: number) => string;
  /** Print each value above its column. For charts with few columns. */
  showValues?: boolean;
  /** Extra line for a category's readout */
  note?: (index: number) => string | undefined;
}

/**
 * Column chart of one series over ordered categories, from a zero baseline.
 * Explored with a pointer or the arrow keys, like the trend chart.
 */
export function ColumnChart({
  label,
  valueLabel,
  categories,
  values,
  color,
  formatValue,
  formatTick,
  showValues = false,
  note,
}: ColumnChartProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>(FALLBACK_WIDTH);
  const plot = plotFor(width, 16);
  const count = categories.length;
  const scrubber = useScrubber(count, plot);

  const axis = axisFor(Math.max(0, ...values));
  const baseline = plot.top + plot.height;
  const columnWidth = Math.max(
    1,
    Math.min(MAX_COLUMN_WIDTH, plot.width / Math.max(1, count) - COLUMN_GAP),
  );

  const active = scrubber.active;
  const described = active ?? count - 1;
  const valueText =
    count > 0
      ? [
          categories[described].description,
          `${formatValue(values[described])} ${valueLabel}`,
          note?.(described),
        ]
          .filter(Boolean)
          .join(". ")
      : "No data";

  return (
    <div
      ref={ref}
      {...scrubber.handlers}
      aria-valuemin={0}
      aria-valuemax={Math.max(0, count - 1)}
      aria-valuenow={scrubber.position}
      role="slider"
      tabIndex={0}
      aria-label={`${label}. Use the arrow keys to step through the columns.`}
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

        {values.map((value, index) => {
          const center = slotCenter(plot, index, count);
          const top = valueToY(plot, value, axis.max);
          return (
            <g key={categories[index].key}>
              {value > 0 && (
                <path
                  data-testid="column"
                  d={columnPath(
                    center - columnWidth / 2,
                    top,
                    columnWidth,
                    baseline,
                  )}
                  fill={color}
                  opacity={active === null || active === index ? 1 : 0.45}
                />
              )}
              {showValues && (
                <text
                  x={center}
                  y={top - 6}
                  textAnchor="middle"
                  className="fill-foreground text-[11px] tabular-nums"
                >
                  {formatValue(value)}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {active !== null && (
        <Tooltip
          x={slotCenter(plot, active, count)}
          chartWidth={width}
          title={categories[active].description}
          rows={[{ label: valueLabel, value: formatValue(values[active]) }]}
          note={note?.(active)}
        />
      )}
    </div>
  );
}
