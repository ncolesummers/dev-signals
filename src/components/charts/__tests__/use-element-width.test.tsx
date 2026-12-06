import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { useElementWidth } from "../use-element-width";

// The test DOM has no layout and no ResizeObserver, so these tests install
// one they can fire by hand.
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;

  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }

  observe(element: Element) {
    this.observed.push(element);
  }

  disconnect() {
    this.disconnected = true;
  }

  resize(width: number) {
    this.callback(
      [{ contentRect: { width } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

const globals = globalThis as { ResizeObserver?: unknown };

function Probe() {
  const [ref, width] = useElementWidth<HTMLDivElement>(520);
  return (
    <div ref={ref} data-testid="probe">
      {width}
    </div>
  );
}

afterEach(() => {
  cleanup();
  delete globals.ResizeObserver;
  FakeResizeObserver.instances = [];
});

describe("useElementWidth", () => {
  test("uses the fallback where ResizeObserver is unavailable", () => {
    render(<Probe />);

    expect(screen.getByTestId("probe")).toHaveTextContent("520");
  });

  test("follows the element's measured width, rounded", () => {
    globals.ResizeObserver = FakeResizeObserver;
    render(<Probe />);
    const [observer] = FakeResizeObserver.instances;

    expect(observer.observed).toEqual([screen.getByTestId("probe")]);
    expect(screen.getByTestId("probe")).toHaveTextContent("520");

    act(() => observer.resize(308.4));
    expect(screen.getByTestId("probe")).toHaveTextContent("308");

    act(() => observer.resize(686));
    expect(screen.getByTestId("probe")).toHaveTextContent("686");
  });

  test("keeps the last width when the element is hidden and measures zero", () => {
    globals.ResizeObserver = FakeResizeObserver;
    render(<Probe />);
    const [observer] = FakeResizeObserver.instances;

    act(() => observer.resize(400));
    act(() => observer.resize(0));

    expect(screen.getByTestId("probe")).toHaveTextContent("400");
  });

  test("stops observing when unmounted", () => {
    globals.ResizeObserver = FakeResizeObserver;
    const { unmount } = render(<Probe />);
    const [observer] = FakeResizeObserver.instances;

    unmount();

    expect(observer.disconnected).toBe(true);
  });
});
