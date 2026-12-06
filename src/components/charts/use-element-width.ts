"use client";

import * as React from "react";

/**
 * Tracks the rendered width of an element so a chart can lay itself out in
 * real pixels and keep its text at a readable size on any screen.
 *
 * @param fallback - Width used before the element is measured, and where
 *   ResizeObserver is unavailable
 */
export function useElementWidth<T extends HTMLElement>(
  fallback: number,
): [React.RefObject<T | null>, number] {
  const ref = React.useRef<T | null>(null);
  const [width, setWidth] = React.useState(fallback);

  React.useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width];
}
