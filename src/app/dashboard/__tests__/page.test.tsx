import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { weekOf } from "@/__tests__/helpers/weekly-metrics";
import type { WeeklyMetricsResponse } from "@/lib/dashboard/use-weekly-metrics";
import { getCurrentWeek, shiftWeek, weeksEndingAt } from "@/lib/utils/week";
import DashboardPage from "../page";

// The page under test with the API replaced by canned responses

const LAST_WEEK = shiftWeek(getCurrentWeek(), -1);

function response(
  overrides: Partial<WeeklyMetricsResponse> = {},
): WeeklyMetricsResponse {
  const [before, last] = weeksEndingAt(LAST_WEEK, 2);
  return {
    end: LAST_WEEK,
    project: null,
    projects: ["payments", "storefront"],
    weeks: [
      weekOf(before, {
        deployments: { successful: 4, failed: 1, total: 5, failureRate: 20 },
        leadTime: { p50Hours: 20, p90Hours: 60, count: 9 },
        cycleTime: { p50Hours: 3, p90Hours: 30, count: 14 },
        reviewWait: { p50Hours: 1, p90Hours: 6, count: 14 },
        prSize: { xs: 4, s: 4, m: 2, l: 2, xl: 2, total: 14 },
        pipelines: {
          runs: 50,
          flaky: 5,
          successful: 40,
          flakyRate: 10,
          successRate: 80,
        },
      }),
      weekOf(last, {
        deployments: { successful: 8, failed: 2, total: 10, failureRate: 20 },
        leadTime: { p50Hours: 30, p90Hours: 100, count: 17 },
        cycleTime: { p50Hours: 2, p90Hours: 40, count: 20 },
        reviewWait: { p50Hours: 3, p90Hours: 10, count: 18 },
        prSize: { xs: 10, s: 5, m: 3, l: 1, xl: 1, total: 20 },
        pipelines: {
          runs: 100,
          flaky: 4,
          successful: 90,
          flakyRate: 4,
          successRate: 90,
        },
      }),
    ],
    ...overrides,
  };
}

let requests: string[];
let respond: (url: string) => Response | Promise<Response>;
const realFetch = globalThis.fetch;
const realConsoleError = console.error;

const json = (body: unknown) => Response.json(body);

beforeEach(() => {
  requests = [];
  respond = () => json(response());
  globalThis.fetch = mock(async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return respond(String(input));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
});

const card = (name: string) => screen.getByRole("article", { name });

// The select component positions and scrolls its list with DOM methods the
// test DOM does not implement. They only need to exist.
const elementPrototype = window.Element.prototype as unknown as Record<
  string,
  unknown
>;
elementPrototype.hasPointerCapture ??= () => false;
elementPrototype.releasePointerCapture ??= () => {};
elementPrototype.scrollIntoView ??= () => {};

/** Picks a project in the project selector */
async function chooseProject(
  user: ReturnType<typeof userEvent.setup>,
  project: string,
) {
  // Found, not got: right after a choice the list is still closing, and
  // the rest of the page is hidden from assistive technology until it has
  await user.click(await screen.findByRole("combobox", { name: "Project" }));
  await user.click(await screen.findByRole("option", { name: project }));
}

describe("DashboardPage", () => {
  test("opens by asking the server for the latest twelve weeks", async () => {
    render(<DashboardPage />);

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toBe("/api/metrics/weekly/latest/12");
  });

  test("selects the week the server names, without asking for it again", async () => {
    // A week the browser's own clock would never pick
    respond = () => json(response({ end: "2031-W07" }));
    render(<DashboardPage />);

    await screen.findByText(/^Showing metrics for 2031-W07/);
    expect(screen.getByRole("combobox", { name: /week/i })).toBeInTheDocument();
    // Give a second request the chance to happen before counting
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual(["/api/metrics/weekly/latest/12"]);
  });

  test("offers no week or project to choose until the opening view has loaded", async () => {
    respond = () => new Promise(() => {});
    render(<DashboardPage />);

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  test("shows a spinner in every card until the data arrives", async () => {
    let release: (value: Response) => void = () => {};
    respond = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    render(<DashboardPage />);

    expect(
      screen.getAllByRole("status", { name: "Loading metric data" }),
    ).toHaveLength(8);
    expect(screen.getByText("Loading trends")).toBeInTheDocument();

    release(json(response()));
    await waitFor(() =>
      expect(screen.queryByText("Loading trends")).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("shows the selected week's value, status and detail on each card", async () => {
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    const expected = [
      [
        "Deployment Frequency",
        "8 deployments",
        "On Target",
        "Target: 5 or more a week",
      ],
      [
        "Lead Time for Changes",
        "1.3d median",
        "Needs Attention",
        "p90 4.2d across 17 changes",
      ],
      [
        "Change Failure Rate",
        "20.0 %",
        "Needs Attention",
        "2 of 10 deployments",
      ],
      [
        "PR Cycle Time",
        "2.0h median",
        "On Target",
        "p90 1.7d across 20 merged pull requests",
      ],
      [
        "Review Wait",
        "3.0h median",
        "Needs Attention",
        "p90 10.0h across 18 reviewed pull requests",
      ],
      [
        "Small Pull Requests",
        "90.0 %",
        "On Target",
        "18 of 20 merged pull requests",
      ],
      ["Flaky Pipeline Runs", "4.0 %", "On Target", "4 of 100 runs"],
    ];
    for (const [name, value, status, detail] of expected) {
      const article = within(card(`${name} metric card`));
      expect(article.getByLabelText(`Value: ${value}`)).toBeInTheDocument();
      expect(article.getByLabelText(`Status: ${status}`)).toBeInTheDocument();
      expect(article.getByText(detail)).toBeInTheDocument();
    }
  });

  test("shows a metric with no data without a status", async () => {
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    const recovery = within(card("Time to Recovery metric card"));
    expect(recovery.getByLabelText("Value: N/A median")).toBeInTheDocument();
    expect(recovery.queryByLabelText(/^Status:/)).not.toBeInTheDocument();
    expect(
      recovery.getByText("No failed deployments were recovered this week"),
    ).toBeInTheDocument();
    expect(recovery.queryByLabelText(/^Trend:/)).not.toBeInTheDocument();
  });

  test("judges each change by whether up is good for that metric", async () => {
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    const trend = (name: string) =>
      within(card(`${name} metric card`)).getByLabelText(/^Trend:/);

    // 4 to 8 deployments
    expect(trend("Deployment Frequency")).toHaveTextContent(
      "Trending up from the week before, an improvement",
    );
    // 20h to 30h
    expect(trend("Lead Time for Changes")).toHaveTextContent(
      "Trending up from the week before, a regression",
    );
    // 3h to 2h
    expect(trend("PR Cycle Time")).toHaveTextContent(
      "Trending down from the week before, an improvement",
    );
    // 10% to 4%
    expect(trend("Flaky Pipeline Runs")).toHaveTextContent(
      "Trending down from the week before, an improvement",
    );
    // 20% both weeks
    expect(trend("Change Failure Rate")).toHaveTextContent(/^No change$/);
  });

  test("draws the six trend charts", async () => {
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    const trends = within(
      screen.getByRole("region", { name: "2-week trends" }),
    );
    expect(
      trends.getAllByRole("heading", { level: 3 }).map((h) => h.textContent),
    ).toEqual([
      "Deployments per week",
      "Change failure rate",
      "Lead time for changes",
      "PR cycle time",
      "Review wait",
      "PR size distribution",
    ]);
    expect(trends.getAllByRole("slider")).toHaveLength(6);
    expect(
      trends.getByRole("slider", { name: /^PR cycle time by week/ }),
    ).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining(
        "Median 2.0h, 90th percentile 1.7d. 20 merged pull requests",
      ),
    );
  });

  test("offers each chart's numbers as a table", async () => {
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    await user.click(
      screen.getByRole("button", {
        name: "Show table for PR size distribution",
      }),
    );

    const rows = within(screen.getByRole("table"))
      .getAllByRole("row")
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "SizePull requestsShare",
      "XS: 1 to 2 files1441.2%",
      "S: 3 to 5 files926.5%",
      "M: 6 to 10 files514.7%",
      "L: 11 to 20 files38.8%",
      "XL: more than 20 files38.8%",
    ]);
  });

  test("replaces a chart with a message when it has nothing to plot", async () => {
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    respond = () => json(response({ weeks: [weekOf(LAST_WEEK)] }));
    cleanup();
    render(<DashboardPage />);
    await screen.findByText(/^Showing metrics for/);

    expect(screen.getAllByText("No data for these weeks.")).toHaveLength(6);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
  });

  test("refetches for the chosen project and says which one is shown", async () => {
    const user = userEvent.setup();
    respond = (url) =>
      json(
        response({
          project: url.includes("project=payments") ? "payments" : null,
        }),
      );
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    await chooseProject(user, "payments");

    await screen.findByText(/in payments\./);
    expect(requests.at(-1)).toBe(
      `/api/metrics/weekly?end=${LAST_WEEK}&weeks=12&project=payments`,
    );
  });

  test("shows one error with a retry when the API fails, and recovers", async () => {
    console.error = () => {};
    const user = userEvent.setup();
    respond = () => new Response("nope", { status: 500 });
    render(<DashboardPage />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The metrics could not be loaded.");
    expect(alert).toHaveTextContent("The metrics API responded with 500");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();

    respond = () => json(response());
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText(/^Showing metrics for/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(8);
    // The failed opening view is what gets retried
    expect(requests).toEqual([
      "/api/metrics/weekly/latest/12",
      "/api/metrics/weekly/latest/12",
    ]);
  });

  test("retries a failed selection, not the opening view", async () => {
    console.error = () => {};
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    respond = () => new Response("nope", { status: 500 });
    await chooseProject(user, "payments");
    await screen.findByRole("alert");

    respond = () => json(response({ project: "payments" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText(/in payments\./);
    const selection = `/api/metrics/weekly?end=${LAST_WEEK}&weeks=12&project=payments`;
    expect(requests.slice(1)).toEqual([selection, selection]);
  });

  test("going back to all projects asks the query endpoint for the selected week", async () => {
    const user = userEvent.setup();
    respond = (url) =>
      json(
        response({
          project: url.includes("project=payments") ? "payments" : null,
        }),
      );
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    await chooseProject(user, "payments");
    await screen.findByText(/in payments\./);
    await chooseProject(user, "All projects");

    await screen.findByText(/across all projects/);
    expect(requests.at(-1)).toBe(
      `/api/metrics/weekly?end=${LAST_WEEK}&weeks=12`,
    );
  });

  test("stops loading when the selection returns to data it already holds", async () => {
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    // The project request never answers
    respond = () => new Promise(() => {});
    await chooseProject(user, "payments");
    // The previous figures stay on screen, marked as busy
    const busy = () => document.querySelector('[aria-busy="true"]');
    await waitFor(() => expect(busy()).not.toBeNull());

    await chooseProject(user, "All projects");

    await waitFor(() => expect(busy()).toBeNull());
    expect(screen.getByText(/across all projects/)).toBeInTheDocument();
    expect(screen.getAllByRole("slider")).toHaveLength(6);
  });

  test("clears a selection's error when the selection returns to data it already holds", async () => {
    console.error = () => {};
    const user = userEvent.setup();
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    respond = () => new Response("nope", { status: 500 });
    await chooseProject(user, "payments");
    await screen.findByRole("alert");

    await chooseProject(user, "All projects");

    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(screen.getAllByRole("article")).toHaveLength(8);
  });

  test("ignores a response for a selection that has since changed", async () => {
    const user = userEvent.setup();
    const pending: Record<string, (value: Response) => void> = {};
    render(<DashboardPage />);
    await screen.findByText(/across all projects/);

    respond = (url) =>
      new Promise((resolve) => {
        pending[url.includes("payments") ? "payments" : "storefront"] = resolve;
      });

    await chooseProject(user, "payments");
    await chooseProject(user, "storefront");
    await waitFor(() => expect(Object.keys(pending)).toHaveLength(2));

    // The newer request answers first, then the older one arrives late
    pending.storefront(json(response({ project: "storefront" })));
    await screen.findByText(/in storefront\./);
    pending.payments(json(response({ project: "payments" })));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(screen.getByText(/in storefront\./)).toBeInTheDocument();
    expect(screen.queryByText(/in payments\./)).not.toBeInTheDocument();
  });
});
