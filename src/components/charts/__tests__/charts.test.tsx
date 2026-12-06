import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ChartCard } from "../chart-card";
import { type ChartCategory, FALLBACK_WIDTH, plotFor } from "../chart-parts";
import { ColumnChart } from "../column-chart";
import { TrendChart, type TrendChartProps } from "../trend-chart";

afterEach(cleanup);

// The test DOM has no layout, so charts render at their fallback width.
// Positions below are derived from the same plot the chart uses.
const weeks: ChartCategory[] = ["W07", "W08", "W09", "W10"].map((label, i) => ({
  key: label,
  label,
  description: `Week ${i + 7}`,
}));

/** A horizontal position inside slot `index` of a chart with `count` slots */
function xOfSlot(index: number, count: number, rightMargin: number) {
  const plot = plotFor(FALLBACK_WIDTH, rightMargin);
  return plot.left + ((index + 0.5) * plot.width) / count;
}

describe("TrendChart", () => {
  const props: TrendChartProps = {
    label: "PR cycle time by week",
    categories: weeks,
    series: [
      {
        key: "p50",
        label: "Median",
        shortLabel: "p50",
        color: "blue",
        values: [4, 5, null, 6],
      },
      {
        key: "p90",
        label: "90th percentile",
        shortLabel: "p90",
        color: "orange",
        values: [20, 30, null, 24],
      },
    ],
    formatValue: (value) => `${value}h`,
    formatTick: (value) => `${value}h`,
    note: (index) => `${index + 10} pull requests`,
  };

  const lines = (container: HTMLElement, key: string) =>
    container.querySelectorAll(`[data-series="${key}"] path`);
  const dots = (container: HTMLElement, key: string) =>
    container.querySelectorAll(`[data-series="${key}"] circle`);

  test("is a slider named after the chart, starting on the latest week", () => {
    render(<TrendChart {...props} />);

    const chart = screen.getByRole("slider", {
      name: /^PR cycle time by week\./,
    });
    expect(chart).toHaveAttribute("aria-valuemin", "0");
    expect(chart).toHaveAttribute("aria-valuemax", "3");
    expect(chart).toHaveAttribute("aria-valuenow", "3");
    expect(chart).toHaveAttribute(
      "aria-valuetext",
      "Week 10. Median 6h, 90th percentile 24h. 13 pull requests",
    );
  });

  test("breaks the line at a missing week instead of drawing through it", () => {
    const { container } = render(<TrendChart {...props} />);

    // W07 to W08 is a line. W10 stands alone after the gap, so it is a dot
    // (plus the end marker on the same point).
    const [line] = lines(container, "p50");
    expect(lines(container, "p50")).toHaveLength(1);
    expect(line.getAttribute("d")).toMatch(/^M[\d.]+,[\d.]+ L[\d.]+,[\d.]+$/);
    expect(dots(container, "p50")).toHaveLength(2);
  });

  test("draws one unbroken line when no week is missing", () => {
    const { container } = render(
      <TrendChart
        {...props}
        series={[{ ...props.series[0], values: [4, 5, 5, 6] }]}
      />,
    );

    expect(lines(container, "p50")).toHaveLength(1);
    expect(
      lines(container, "p50")[0].getAttribute("d")?.split(" "),
    ).toHaveLength(4);
    // Only the end marker
    expect(dots(container, "p50")).toHaveLength(1);
  });

  test("puts a larger value higher on a shared axis that starts at zero", () => {
    const { container } = render(<TrendChart {...props} />);

    const endY = (key: string) =>
      Number([...dots(container, key)].at(-1)?.getAttribute("cy"));
    expect(endY("p90")).toBeLessThan(endY("p50"));

    const ticks = [...container.querySelectorAll("text")].map(
      (text) => text.textContent,
    );
    expect(ticks).toContain("0h");
    expect(ticks).toContain("30h");
  });

  test("has a legend and end labels when there are two series", () => {
    const { container } = render(<TrendChart {...props} />);

    expect(screen.getByRole("list")).toHaveTextContent("Median90th percentile");
    const labels = [...container.querySelectorAll("svg text")].map(
      (text) => text.textContent,
    );
    expect(labels).toContain("p50");
    expect(labels).toContain("p90");
  });

  test("has no legend for a single series", () => {
    render(<TrendChart {...props} series={[props.series[0]]} />);

    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  test("labels the newest week on the axis", () => {
    const many: ChartCategory[] = Array.from({ length: 30 }, (_, i) => ({
      key: `w${i}`,
      label: `W${i}`,
      description: `Week ${i}`,
    }));
    const { container } = render(
      <TrendChart
        {...props}
        categories={many}
        series={[{ ...props.series[0], values: many.map((_, i) => i) }]}
      />,
    );

    const labels = [...container.querySelectorAll("svg text")].map(
      (text) => text.textContent,
    );
    expect(labels).toContain("W29");
    // Too narrow for all thirty
    expect(labels).not.toContain("W28");
  });

  test("steps through the weeks with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<TrendChart {...props} />);
    const chart = screen.getByRole("slider");

    expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();

    await user.tab();
    expect(chart).toHaveFocus();
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("Week 10");

    await user.keyboard("{ArrowLeft}");
    expect(chart).toHaveAttribute("aria-valuenow", "2");
    expect(chart).toHaveAttribute(
      "aria-valuetext",
      "Week 9. Median no data, 90th percentile no data. 12 pull requests",
    );
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("No data");

    await user.keyboard("{Home}");
    expect(chart).toHaveAttribute("aria-valuenow", "0");
    await user.keyboard("{ArrowLeft}");
    expect(chart).toHaveAttribute("aria-valuenow", "0");

    await user.keyboard("{ArrowRight}");
    expect(chart).toHaveAttribute("aria-valuenow", "1");
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent(
      "Week 85hMedian30h90th percentile11 pull requests",
    );

    await user.keyboard("{End}");
    await user.keyboard("{ArrowRight}");
    expect(chart).toHaveAttribute("aria-valuenow", "3");
  });

  test("hides the readout on Escape and when focus leaves", async () => {
    const user = userEvent.setup();
    render(<TrendChart {...props} />);

    await user.tab();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByTestId("chart-tooltip")).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();
  });

  test("shows the week under the pointer, with a crosshair", () => {
    render(<TrendChart {...props} />);
    const chart = screen.getByRole("slider");

    fireEvent.pointerMove(chart, { clientX: xOfSlot(1, 4, 40) });

    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("Week 8");
    expect(screen.getByTestId("crosshair")).toBeInTheDocument();

    fireEvent.pointerLeave(chart);
    expect(screen.queryByTestId("chart-tooltip")).not.toBeInTheDocument();
    expect(screen.queryByTestId("crosshair")).not.toBeInTheDocument();
  });

  test("hides its drawing and readout from assistive technology", () => {
    const { container } = render(<TrendChart {...props} />);
    fireEvent.pointerMove(screen.getByRole("slider"), { clientX: 100 });

    expect(container.querySelector("svg")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(screen.getByTestId("chart-tooltip")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
  });

  test("renders with no weeks at all", () => {
    render(
      <TrendChart
        {...props}
        categories={[]}
        series={[{ ...props.series[0], values: [] }]}
      />,
    );

    expect(screen.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      "No data",
    );
  });
});

describe("ColumnChart", () => {
  const props = {
    label: "Deployments per week",
    valueLabel: "successful deployments",
    categories: weeks,
    values: [12, 0, 20, 9],
    color: "blue",
    formatValue: String,
    formatTick: String,
    note: (index: number) => `${index} failed`,
  };

  test("describes the latest column until one is selected", () => {
    render(<ColumnChart {...props} />);

    expect(
      screen.getByRole("slider", { name: /^Deployments per week\./ }),
    ).toHaveAttribute(
      "aria-valuetext",
      "Week 10. 9 successful deployments. 3 failed",
    );
  });

  test("draws a column for each value above zero, taller for larger values", () => {
    render(<ColumnChart {...props} />);

    const columns = screen.getAllByTestId("column");
    expect(columns).toHaveLength(3);

    // "V<y>" is where the column's side stops below its rounded top
    const top = (column: HTMLElement) =>
      Number(column.getAttribute("d")?.match(/V([\d.]+)/)?.[1]);
    expect(top(columns[1])).toBeLessThan(top(columns[0]));
    expect(top(columns[0])).toBeLessThan(top(columns[2]));
  });

  test("keeps columns at most 24px wide", () => {
    render(<ColumnChart {...props} />);

    const d = screen.getAllByTestId("column")[0].getAttribute("d") ?? "";
    const left = Number(d.match(/^M([\d.]+)/)?.[1]);
    const right = Number(d.match(/H[\d.]+ Q([\d.]+)/)?.[1]);
    expect(right - left).toBe(24);
  });

  test("prints values above the columns only when asked", () => {
    const { container, rerender } = render(<ColumnChart {...props} />);
    const texts = () =>
      [...container.querySelectorAll("svg text")].map((t) => t.textContent);
    expect(texts()).not.toContain("12");

    rerender(<ColumnChart {...props} showValues />);
    expect(texts()).toContain("12");
    expect(texts()).toContain("9");
  });

  test("dims the other columns while one is selected", async () => {
    const user = userEvent.setup();
    render(<ColumnChart {...props} />);

    await user.tab();
    await user.keyboard("{Home}");

    const opacities = screen
      .getAllByTestId("column")
      .map((column) => column.getAttribute("opacity"));
    expect(opacities).toEqual(["1", "0.45", "0.45"]);
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent(
      "Week 712successful deployments0 failed",
    );
  });

  test("selects the column under the pointer", () => {
    render(<ColumnChart {...props} />);

    fireEvent.pointerMove(screen.getByRole("slider"), {
      clientX: xOfSlot(2, 4, 16),
    });

    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("Week 9");
  });
});

describe("ChartCard", () => {
  const table = {
    columns: ["Week", "Median", "Sample size"],
    rows: [
      ["Week 9", "4.0h", "12"],
      ["Week 10", "No data", "0"],
    ],
  };

  test("shows the chart under a heading, with a switch to a table", () => {
    render(
      <ChartCard title="PR cycle time" description="By week" table={table}>
        <p>the chart</p>
      </ChartCard>,
    );

    expect(
      screen.getByRole("heading", { level: 3, name: "PR cycle time" }),
    ).toBeInTheDocument();
    expect(screen.getByText("the chart")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Show table for PR cycle time" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  test("switches to a table of the same data, and back", async () => {
    const user = userEvent.setup();
    render(
      <ChartCard title="PR cycle time" description="By week" table={table}>
        <p>the chart</p>
      </ChartCard>,
    );

    await user.click(screen.getByRole("button", { name: /^Show table/ }));

    expect(screen.queryByText("the chart")).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("columnheader").map((cell) => cell.textContent),
    ).toEqual(["Week", "Median", "Sample size"]);
    expect(
      screen.getAllByRole("rowheader").map((cell) => cell.textContent),
    ).toEqual(["Week 9", "Week 10"]);
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
      ["4.0h", "12", "No data", "0"],
    );

    const back = screen.getByRole("button", {
      name: "Show chart for PR cycle time",
    });
    expect(back).toHaveAttribute("aria-expanded", "true");
    await user.click(back);
    expect(screen.getByText("the chart")).toBeInTheDocument();
  });

  test("says so when there is nothing to plot", () => {
    render(
      <ChartCard title="Lead time" description="By week" table={table} isEmpty>
        <p>the chart</p>
      </ChartCard>,
    );

    expect(screen.getByText("No data for these weeks.")).toBeInTheDocument();
    expect(screen.queryByText("the chart")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
