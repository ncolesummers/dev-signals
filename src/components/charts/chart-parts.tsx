import type * as React from "react";
import { type Axis, type Plot, slotCenter, valueToY } from "@/lib/charts/scale";

/** One position along the x-axis */
export interface ChartCategory {
  key: string;
  /** Short label for the axis, for example "W10" */
  label: string;
  /** Full label for the tooltip and the table, for example "Week 10 (Mar 2 - Mar 8)" */
  description: string;
}

export const CHART_HEIGHT = 220;
export const FALLBACK_WIDTH = 520;

const AXIS_LABEL_WIDTH = 40;

/** The plot rectangle for a chart of the given size */
export function plotFor(width: number, rightMargin: number): Plot {
  const left = AXIS_LABEL_WIDTH;
  const top = 14;
  return {
    left,
    top,
    width: Math.max(1, width - left - rightMargin),
    height: CHART_HEIGHT - top - 26,
  };
}

interface AxesProps {
  plot: Plot;
  axis: Axis;
  categories: ChartCategory[];
  /** Label every nth category */
  stride: number;
  formatTick: (value: number) => string;
}

/** Horizontal gridlines with their values, and the category labels */
export function Axes({
  plot,
  axis,
  categories,
  stride,
  formatTick,
}: AxesProps) {
  const baseline = plot.top + plot.height;
  // Count labels back from the newest category so that it is always labelled
  const labelled = (index: number) =>
    (categories.length - 1 - index) % stride === 0;

  return (
    <g className="text-[11px] tabular-nums">
      {axis.ticks.map((tick) => {
        const y = valueToY(plot, tick, axis.max);
        return (
          <g key={tick}>
            <line
              x1={plot.left}
              x2={plot.left + plot.width}
              y1={y}
              y2={y}
              stroke="var(--chart-grid)"
              strokeWidth={1}
            />
            <text
              x={plot.left - 8}
              y={y}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-muted-foreground"
            >
              {formatTick(tick)}
            </text>
          </g>
        );
      })}
      {categories.map(
        (category, index) =>
          labelled(index) && (
            <text
              key={category.key}
              x={slotCenter(plot, index, categories.length)}
              y={baseline + 17}
              textAnchor="middle"
              className="fill-muted-foreground"
            >
              {category.label}
            </text>
          ),
      )}
    </g>
  );
}

export interface TooltipRow {
  label: string;
  value: string;
  /** Colour of the mark this row describes */
  color?: string;
}

interface TooltipProps {
  /** Horizontal position of the selected slot, in pixels from the left */
  x: number;
  chartWidth: number;
  title: string;
  rows: TooltipRow[];
  note?: string;
}

/**
 * Readout for the selected slot. Hidden from assistive technology, which
 * gets the same text through the chart's slider value.
 */
export function Tooltip({ x, chartWidth, title, rows, note }: TooltipProps) {
  // Sits beside the crosshair, on whichever side has room
  const onLeft = x > chartWidth / 2;
  const style: React.CSSProperties = onLeft
    ? { right: chartWidth - x + 10 }
    : { left: x + 10 };

  return (
    <div
      aria-hidden="true"
      data-testid="chart-tooltip"
      className="pointer-events-none absolute top-2 z-10 min-w-36 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
      style={style}
    >
      <p className="mb-1 text-muted-foreground">{title}</p>
      {rows.map((row) => (
        <p key={row.label} className="flex items-center gap-2">
          {row.color && (
            <span
              className="h-0.5 w-3 shrink-0 rounded-full"
              style={{ background: row.color }}
            />
          )}
          <span className="font-semibold tabular-nums">{row.value}</span>
          <span className="text-muted-foreground">{row.label}</span>
        </p>
      ))}
      {note && <p className="mt-1 text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Names each series beside a sample of its line */
export function Legend({
  series,
}: {
  series: { key: string; label: string; color: string }[];
}) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((item) => (
        <li key={item.key} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-0.5 w-4 rounded-full"
            style={{ background: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
