import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { formatHours } from "../src/lib/dashboard/format";
import { DEMO_NOW } from "./demo";

/**
 * End-to-end tests for the dashboard, run against the demo server.
 *
 * Expected values are read from the API in each test rather than hard-coded,
 * so the suite checks that the page shows what the API returns without
 * depending on the exact synthetic numbers.
 */

const CURRENT_WEEK = "2026-W11";
// The dashboard opens on the last complete week
const LAST_WEEK = "2026-W10";

const CARD_NAMES = [
  "Deployment Frequency",
  "Lead Time for Changes",
  "Change Failure Rate",
  "Time to Recovery",
  "PR Cycle Time",
  "Review Wait",
  "Small Pull Requests",
  "Flaky Pipeline Runs",
];

const CHART_TITLES = [
  "Deployments per week",
  "Change failure rate",
  "Lead time for changes",
  "PR cycle time",
  "Review wait",
  "PR size distribution",
];

function card(page: Page, name: string) {
  return page.getByRole("article", { name: `${name} metric card` });
}

function chart(page: Page, name: RegExp) {
  return page.getByRole("slider", { name });
}

/** The weekly series the dashboard reads, straight from the API */
async function weeklyMetrics(page: Page, end: string, project?: string) {
  const query = new URLSearchParams({ end, weeks: "12" });
  if (project) query.set("project", project);
  const response = await page.request.get(`/api/metrics/weekly?${query}`);
  expect(response.ok()).toBe(true);
  const body = await response.json();
  return { ...body, selected: body.weeks.at(-1) };
}

async function loaded(page: Page, week = LAST_WEEK) {
  await expect(page.getByText(`Showing metrics for ${week}`)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  // Pin the browser clock to the moment the demo data was generated for
  await page.clock.setFixedTime(new Date(DEMO_NOW));
});

test.describe("dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard");
    await loaded(page);
  });

  test("shows the heading and says the data is synthetic", async ({ page }) => {
    await expect(
      page.getByRole("heading", { level: 1, name: "Engineering Metrics" }),
    ).toBeVisible();
    await expect(page.getByText("Demo mode.")).toBeVisible();
  });

  test("shows one card per metric, each with a status", async ({ page }) => {
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);
    for (const name of CARD_NAMES) {
      await expect(card(page, name)).toBeVisible();
      await expect(card(page, name).getByLabel(/^Status:/)).toHaveText(
        /On Target|Needs Attention|Off Target/,
      );
    }
  });

  test("shows the delivery figures the API reports for the week", async ({
    page,
  }) => {
    const { selected } = await weeklyMetrics(page, LAST_WEEK);
    expect(selected.deployments.successful).toBeGreaterThan(0);

    await expect(
      card(page, "Deployment Frequency").getByLabel(/^Value:/),
    ).toHaveText(String(selected.deployments.successful));
    await expect(
      card(page, "Change Failure Rate").getByLabel(/^Value:/),
    ).toHaveText(selected.deployments.failureRate.toFixed(1));
    await expect(
      card(page, "Lead Time for Changes").getByLabel(/^Value:/),
    ).toHaveText(formatHours(selected.leadTime.p50Hours));
  });

  test("shows the pull request cycle and review times the API reports", async ({
    page,
  }) => {
    const { selected } = await weeklyMetrics(page, LAST_WEEK);
    expect(selected.cycleTime.count).toBeGreaterThan(0);

    const cycle = card(page, "PR Cycle Time");
    await expect(cycle.getByLabel(/^Value:/)).toHaveText(
      formatHours(selected.cycleTime.p50Hours),
    );
    await expect(cycle).toContainText(
      `p90 ${formatHours(selected.cycleTime.p90Hours)} across ${selected.cycleTime.count} merged pull requests`,
    );

    const review = card(page, "Review Wait");
    await expect(review.getByLabel(/^Value:/)).toHaveText(
      formatHours(selected.reviewWait.p50Hours),
    );
    await expect(review).toContainText(
      `p90 ${formatHours(selected.reviewWait.p90Hours)}`,
    );
  });

  test("opens on the last complete week and lists 12 weeks", async ({
    page,
  }) => {
    const selector = page.getByRole("combobox", { name: "Week" });
    await expect(selector).toContainText("Week 10, 2026 (Mar 2 - Mar 8)");

    await selector.click();
    await expect(page.getByRole("option")).toHaveCount(12);
    await expect(page.getByRole("option").first()).toHaveText(
      "Current Week, in progress (Mar 9 - Mar 15)",
    );
  });

  test("loads the selected week's metrics", async ({ page }) => {
    const { selected } = await weeklyMetrics(page, CURRENT_WEEK);

    await page.getByRole("combobox", { name: "Week" }).click();
    await page.getByRole("option").first().click();

    await loaded(page, CURRENT_WEEK);
    await expect(
      card(page, "Deployment Frequency").getByLabel(/^Value:/),
    ).toHaveText(String(selected.deployments.successful));
  });

  test("lets a keyboard user change the week", async ({ page }) => {
    const selector = page.getByRole("combobox", { name: "Week" });
    await selector.focus();
    await page.keyboard.press("Enter");
    // The list opens with focus on the selected week, the second option
    await expect(page.getByRole("option").nth(1)).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option").nth(2)).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("option")).toHaveCount(0);
    await loaded(page, "2026-W09");
  });

  test("narrows every figure to one project", async ({ page }) => {
    const all = await weeklyMetrics(page, LAST_WEEK);
    const one = await weeklyMetrics(page, LAST_WEEK, "storefront");
    expect(one.selected.pipelines.runs).toBeLessThan(
      all.selected.pipelines.runs,
    );

    await page.getByRole("combobox", { name: "Project" }).click();
    await expect(page.getByRole("option")).toHaveText([
      "All projects",
      ...all.projects,
    ]);
    await page.getByRole("option", { name: "storefront" }).click();

    await expect(page.getByText("in storefront.")).toBeVisible();
    await expect(
      card(page, "Deployment Frequency").getByLabel(/^Value:/),
    ).toHaveText(String(one.selected.deployments.successful));
    await expect(card(page, "Flaky Pipeline Runs")).toContainText(
      `of ${one.selected.pipelines.runs} runs`,
    );
  });

  test("stacks the cards in one column on a phone without sideways scrolling", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);

    const boxes = await Promise.all(
      CARD_NAMES.map((name) => card(page, name).boundingBox()),
    );
    const lefts = new Set(boxes.map((box) => Math.round(box?.x ?? -1)));
    expect(lefts.size).toBe(1);

    // Charts resize to the screen instead of pushing the page wider
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBe(375);
  });

  test("lays the cards out four across on a desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);

    const boxes = await Promise.all(
      CARD_NAMES.map((name) => card(page, name).boundingBox()),
    );
    const tops = new Set(boxes.map((box) => Math.round(box?.y ?? -1)));
    expect(tops.size).toBe(2);
  });
});

test.describe("dashboard charts", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard");
    await loaded(page);
  });

  test("draws a chart for each trend", async ({ page }) => {
    const trends = page.getByRole("region", { name: "12-week trends" });

    await expect(trends.getByRole("heading", { level: 3 })).toHaveText(
      CHART_TITLES,
    );
    await expect(trends.getByRole("slider")).toHaveCount(CHART_TITLES.length);
  });

  test("shows a week's percentiles and sample size under the pointer", async ({
    page,
  }) => {
    const { weeks } = await weeklyMetrics(page, LAST_WEEK);
    const cycleTime = chart(page, /^PR cycle time by week/);
    await cycleTime.scrollIntoViewIfNeeded();
    const box = await cycleTime.boundingBox();
    if (!box) throw new Error("The PR cycle time chart is not on screen");

    // The plot starts 40px in and leaves 40px for end labels, and holds
    // twelve equal slots. This aims at the middle of the fourth.
    const index = 3;
    const x = 40 + ((index + 0.5) * (box.width - 80)) / 12;
    await cycleTime.hover({ position: { x, y: box.height / 2 } });

    const { cycleTime: expected } = weeks[index];
    const tooltip = cycleTime.getByTestId("chart-tooltip");
    await expect(tooltip).toContainText(
      `${formatHours(expected.p50Hours)}Median`,
    );
    await expect(tooltip).toContainText(
      `${formatHours(expected.p90Hours)}90th percentile`,
    );
    await expect(tooltip).toContainText(
      `${expected.count} merged pull requests`,
    );

    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
  });

  test("lets a keyboard user step through a chart", async ({ page }) => {
    const { weeks } = await weeklyMetrics(page, LAST_WEEK);
    const deployments = chart(page, /^Deployments per week/);

    await deployments.focus();
    await expect(deployments).toHaveAttribute("aria-valuenow", "11");
    await expect(deployments).toHaveAttribute(
      "aria-valuetext",
      `Week 10 (Mar 2 - Mar 8). ${weeks[11].deployments.successful} successful deployments. ${weeks[11].deployments.failed} failed`,
    );

    await page.keyboard.press("ArrowLeft");
    await expect(deployments).toHaveAttribute(
      "aria-valuetext",
      `Week 9 (Feb 23 - Mar 1). ${weeks[10].deployments.successful} successful deployments. ${weeks[10].deployments.failed} failed`,
    );
    await expect(deployments.getByTestId("chart-tooltip")).toContainText(
      "Week 9 (Feb 23 - Mar 1)",
    );

    await page.keyboard.press("Home");
    await expect(deployments).toHaveAttribute("aria-valuenow", "0");
  });

  test("offers each chart's numbers as a table", async ({ page }) => {
    const { weeks } = await weeklyMetrics(page, LAST_WEEK);

    await page
      .getByRole("button", { name: "Show table for Review wait" })
      .click();

    const table = page.getByRole("table", { name: "Review wait" });
    await expect(table.getByRole("columnheader")).toHaveText([
      "Week",
      "Median",
      "90th percentile",
      "Sample size",
    ]);
    await expect(table.getByRole("rowheader")).toHaveCount(12);
    const last = table.getByRole("row").last();
    await expect(last.getByRole("rowheader")).toHaveText(
      "Week 10 (Mar 2 - Mar 8)",
    );
    await expect(last.getByRole("cell").last()).toHaveText(
      String(weeks[11].reviewWait.count),
    );
  });

  test("sizes add up to the pull requests the chart says it covers", async ({
    page,
  }) => {
    const { weeks } = await weeklyMetrics(page, LAST_WEEK);
    const total = weeks.reduce(
      (sum: number, week: { prSize: { total: number } }) =>
        sum + week.prSize.total,
      0,
    );
    expect(total).toBeGreaterThan(0);

    await expect(
      page.getByText(`Files changed in the ${total} pull requests`),
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Show table for PR size distribution" })
      .click();
    const counts = await page
      .getByRole("table", { name: "PR size distribution" })
      .getByRole("row")
      .evaluateAll((rows) =>
        rows.slice(1).map((row) => Number(row.children[1].textContent)),
      );
    expect(counts).toHaveLength(5);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(total);
  });
});

test.describe("dashboard accessibility", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`has no axe violations in ${colorScheme} mode`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto("/dashboard");
      await loaded(page);

      // Include a table view and an open readout in the scan
      await page
        .getByRole("button", { name: "Show table for Review wait" })
        .click();
      await chart(page, /^PR cycle time by week/).focus();

      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      expect(
        violations.map((violation) => ({
          rule: violation.id,
          nodes: violation.nodes.map((node) => node.html),
        })),
      ).toEqual([]);
    });
  }

  test("renders without console errors or hydration warnings", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(String(error)));

    await page.goto("/dashboard");
    await loaded(page);

    expect(errors).toEqual([]);
  });
});

test.describe("dashboard opening view", () => {
  test("loads from the cacheable endpoint with one request, and matches the query endpoint", async ({
    page,
  }) => {
    const metricsRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/metrics/")) {
        metricsRequests.push(url.pathname + url.search);
      }
    });

    await page.goto("/dashboard");
    await loaded(page);

    expect(metricsRequests).toEqual(["/api/metrics/weekly/latest/12"]);

    // The server chose the same week the tests expect, and returns the same
    // figures the query endpoint gives for it
    const latest = await (
      await page.request.get("/api/metrics/weekly/latest/12")
    ).json();
    const { selected: _selected, ...queried } = await weeklyMetrics(
      page,
      LAST_WEEK,
    );
    expect(latest).toEqual(queried);
  });

  test("rejects a number of weeks outside the allowed range", async ({
    page,
  }) => {
    for (const weeks of ["0", "27", "many"]) {
      const response = await page.request.get(
        `/api/metrics/weekly/latest/${weeks}`,
      );
      expect(response.status()).toBe(400);
    }
  });
});

test.describe("dashboard when the API is unavailable", () => {
  test("shows one error with a retry, and recovers", async ({ page }) => {
    let failing = true;
    await page.route("**/api/metrics/weekly**", (route) =>
      failing ? route.abort("failed") : route.continue(),
    );

    await page.goto("/dashboard");

    // Scoped to the page content: the framework adds an alert of its own
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toContainText("The metrics could not be loaded.");
    await expect(page.getByRole("article")).toHaveCount(0);

    failing = false;
    await page.getByRole("button", { name: "Retry" }).click();

    await loaded(page);
    await expect(alert).toHaveCount(0);
    await expect(page.getByLabel(/^Status:/)).toHaveCount(CARD_NAMES.length);
  });
});

test.describe("landing page", () => {
  test("links to the dashboard", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: "DevSignals" }),
    ).toBeVisible();

    await page.getByRole("link", { name: "View Dashboard" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe("write endpoints in demo mode", () => {
  test("ingestion still requires the cron secret", async ({ request }) => {
    for (const path of ["/api/ingest/pull-requests", "/api/ingest/ci-runs"]) {
      const anonymous = await request.get(path);
      expect(anonymous.status()).toBe(401);

      const guessed = await request.get(path, {
        headers: { Authorization: "Bearer demo" },
      });
      expect(guessed.status()).toBe(401);
    }
  });

  test("recording a deployment still requires the API key", async ({
    request,
  }) => {
    const response = await request.post("/api/deployments", {
      headers: { Authorization: "Bearer demo" },
      data: {
        environment: "production",
        commitSha: "a".repeat(40),
        deployedAt: DEMO_NOW,
        projectName: "storefront",
        orgName: "demo-org",
      },
    });
    expect(response.status()).toBe(401);
  });
});
