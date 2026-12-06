import { expect, type Page, test } from "@playwright/test";
import { DEMO_NOW } from "./demo";

/**
 * End-to-end tests for the dashboard, run against the demo server.
 *
 * Expected values are read from the API in each test rather than hard-coded,
 * so the suite checks that the page shows what the API returns without
 * depending on the exact synthetic numbers.
 */

const CURRENT_WEEK = "2026-W11";
const PREVIOUS_WEEK = "2026-W10";

const CARD_NAMES = [
  "Deployment Frequency",
  "Lead Time for Changes",
  "Change Failure Rate",
  "Mean Time to Recovery",
];

function card(page: Page, name: string) {
  return page.getByRole("article").filter({ hasText: name });
}

async function doraMetrics(page: Page, week: string) {
  const response = await page.request.get(`/api/metrics/dora?week=${week}`);
  expect(response.ok()).toBe(true);
  return response.json();
}

test.beforeEach(async ({ page }) => {
  // Pin the browser clock to the moment the demo data was generated for
  await page.clock.setFixedTime(new Date(DEMO_NOW));
});

test.describe("dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard");
  });

  test("shows the heading and says the data is synthetic", async ({ page }) => {
    await expect(
      page.getByRole("heading", { level: 1, name: "DORA Metrics Dashboard" }),
    ).toBeVisible();
    await expect(page.getByText("Demo mode.")).toBeVisible();
  });

  test("shows one card per deployment metric with a status", async ({
    page,
  }) => {
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);
    for (const name of CARD_NAMES) {
      await expect(card(page, name)).toBeVisible();
      await expect(card(page, name).getByLabel(/^Status:/)).toHaveText(
        /On Target|Needs Attention|Off Target/,
      );
    }
  });

  test("shows the deployment count the API reports for the current week", async ({
    page,
  }) => {
    const metrics = await doraMetrics(page, CURRENT_WEEK);
    expect(metrics.deploymentFrequency.count).toBeGreaterThan(0);

    await expect(
      card(page, "Deployment Frequency").getByLabel(/^Value:/),
    ).toHaveText(String(metrics.deploymentFrequency.count));
    await expect(
      page.getByText(`Showing metrics for ${CURRENT_WEEK}`),
    ).toBeVisible();
  });

  test("shows the change failure rate the API reports", async ({ page }) => {
    const metrics = await doraMetrics(page, CURRENT_WEEK);

    await expect(
      card(page, "Change Failure Rate").getByLabel(/^Value:/),
    ).toHaveText(metrics.changeFailureRate.percentage.toFixed(1));
  });

  test("defaults the week selector to the current week and lists 12 weeks", async ({
    page,
  }) => {
    const selector = page.getByRole("combobox");
    await expect(selector).toContainText("Current Week");

    await selector.click();
    await expect(page.getByRole("option")).toHaveCount(12);
    await expect(page.getByRole("option").nth(1)).toHaveText(
      /^Week 10, 2026 \(Mar 2 - Mar 8\)$/,
    );
  });

  test("loads the selected week's metrics", async ({ page }) => {
    const previous = await doraMetrics(page, PREVIOUS_WEEK);

    await page.getByRole("combobox").click();
    await page.getByRole("option").nth(1).click();

    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(
      page.getByText(`Showing metrics for ${PREVIOUS_WEEK}`),
    ).toBeVisible();
    await expect(
      card(page, "Deployment Frequency").getByLabel(/^Value:/),
    ).toHaveText(String(previous.deploymentFrequency.count));
  });

  test("lets a keyboard user change the week", async ({ page }) => {
    const selector = page.getByRole("combobox");
    await selector.focus();
    await page.keyboard.press("Enter");
    // The list opens with focus on the selected (current) week
    await expect(page.getByRole("option").first()).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option").nth(1)).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(
      page.getByText(`Showing metrics for ${PREVIOUS_WEEK}`),
    ).toBeVisible();
  });

  test("stacks the cards in one column on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);

    const boxes = await Promise.all(
      CARD_NAMES.map((name) => card(page, name).boundingBox()),
    );
    const lefts = new Set(boxes.map((box) => Math.round(box?.x ?? -1)));
    expect(lefts.size).toBe(1);
    for (const box of boxes) {
      expect(box?.width).toBeLessThanOrEqual(375);
    }
  });

  test("lays the cards out side by side on a desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("article")).toHaveCount(CARD_NAMES.length);

    const boxes = await Promise.all(
      CARD_NAMES.map((name) => card(page, name).boundingBox()),
    );
    const tops = new Set(boxes.map((box) => Math.round(box?.y ?? -1)));
    expect(tops.size).toBe(1);
  });
});

test.describe("dashboard when the API is unavailable", () => {
  test("shows an error with a retry on every card, and recovers", async ({
    page,
  }) => {
    let failing = true;
    await page.route("**/api/metrics/dora*", (route) =>
      failing ? route.abort("failed") : route.continue(),
    );

    await page.goto("/dashboard");

    await expect(page.getByRole("article").getByRole("alert")).toHaveCount(
      CARD_NAMES.length,
    );
    await expect(page.getByLabel(/^Status:/)).toHaveCount(0);

    failing = false;
    await page.getByRole("button", { name: "Retry" }).first().click();

    await expect(page.getByRole("article").getByRole("alert")).toHaveCount(0);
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
