"use client";

import * as React from "react";
import { type Plot, slotAt } from "@/lib/charts/scale";

/**
 * Selection of one slot of a chart by pointer or keyboard.
 *
 * The chart exposes itself to assistive technology as a slider over its
 * slots: arrow keys move one slot, Home and End jump to the ends, and the
 * caller supplies the text read out for each position.
 */
export function useScrubber(count: number, plot: Plot) {
  const [active, setActive] = React.useState<number | null>(null);
  const last = count - 1;

  const onKeyDown = (event: React.KeyboardEvent) => {
    const from = active ?? last;
    const to = {
      ArrowLeft: Math.max(0, from - 1),
      ArrowDown: Math.max(0, from - 1),
      ArrowRight: Math.min(last, from + 1),
      ArrowUp: Math.min(last, from + 1),
      Home: 0,
      End: last,
    }[event.key];

    if (to !== undefined) {
      event.preventDefault();
      setActive(to);
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    setActive(slotAt(plot, event.clientX - bounds.left, count));
  };

  return {
    active,
    /** Slider position: the selected slot, or the last one when none is */
    position: active ?? Math.max(0, last),
    /** Event handlers for the element that wraps the chart */
    handlers: {
      onKeyDown,
      onPointerMove,
      onPointerLeave: () => setActive(null),
      onFocus: () => setActive((current) => current ?? last),
      onBlur: () => setActive(null),
    },
  };
}
