import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { NextRequest } from "next/server";
import { DEMO_CACHE_CONTROL, GET } from "@/app/api/metrics/weekly/route";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { generateDemoDataset } from "@/lib/demo/dataset";
import { loadDataset } from "@/lib/demo/seed";
import { getCurrentWeek } from "@/lib/utils/week";

const NOW = new Date("2026-03-12T15:00:00Z");

function get(query = "") {
  return GET(new NextRequest(`http://localhost/api/metrics/weekly${query}`));
}

async function clearTables() {
  await db.delete(deployments);
  await db.delete(ciRuns);
  await db.delete(pullRequests);
}

describe("GET /api/metrics/weekly", () => {
  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
    await loadDataset(generateDemoDataset({ now: NOW }), NOW);
  });

  afterAll(clearTables);

  afterEach(() => {
    delete process.env.DEMO_MODE;
  });

  test("does not ask a CDN to cache responses from a real database", async () => {
    const response = await get("?end=2026-W10");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBeNull();
  });

  test("lets a CDN cache demo responses and serve them stale while it refetches", async () => {
    process.env.DEMO_MODE = "true";

    const response = await get("?end=2026-W10");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(DEMO_CACHE_CONTROL);
    expect(DEMO_CACHE_CONTROL).toContain("s-maxage=3600");
    expect(DEMO_CACHE_CONTROL).toContain("stale-while-revalidate=604800");
  });

  test("never marks an error response as cacheable", async () => {
    process.env.DEMO_MODE = "true";

    const response = await get("?weeks=0");

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBeNull();
  });

  test("returns twelve weeks ending with the current week by default", async () => {
    const response = await get();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.end).toBe(getCurrentWeek());
    expect(body.project).toBeNull();
    expect(body.weeks).toHaveLength(12);
    expect(body.weeks.at(-1).week).toBe(getCurrentWeek());
  });

  test("returns the requested number of weeks ending with the requested week", async () => {
    const response = await get("?end=2026-W10&weeks=4");
    const body = await response.json();

    expect(body.end).toBe("2026-W10");
    expect(body.weeks.map((point: { week: string }) => point.week)).toEqual([
      "2026-W07",
      "2026-W08",
      "2026-W09",
      "2026-W10",
    ]);
    expect(body.weeks[3].deployments.successful).toBeGreaterThan(0);
    expect(body.weeks[3].cycleTime.p50Hours).toBeGreaterThan(0);
  });

  test("lists the projects that have data", async () => {
    const body = await (await get("?end=2026-W10&weeks=1")).json();

    expect(body.projects).toEqual(["data-platform", "payments", "storefront"]);
  });

  test("limits the series to one project", async () => {
    const all = await (await get("?end=2026-W10&weeks=1")).json();
    const one = await (
      await get("?end=2026-W10&weeks=1&project=storefront")
    ).json();

    expect(one.project).toBe("storefront");
    expect(one.weeks[0].pipelines.runs).toBeGreaterThan(0);
    expect(one.weeks[0].pipelines.runs).toBeLessThan(
      all.weeks[0].pipelines.runs,
    );
    // The project list is not narrowed by the filter
    expect(one.projects).toEqual(all.projects);
  });

  test.each([
    ["a malformed week", "?end=2026-10", "end"],
    ["a week 53 in a year that has 52", "?end=2025-W53", "end"],
    ["zero weeks", "?weeks=0", "weeks"],
    ["too many weeks", "?weeks=27", "weeks"],
    ["a fractional number of weeks", "?weeks=2.5", "weeks"],
    ["weeks that is not a number", "?weeks=many", "weeks"],
    ["an empty project", "?project=", "project"],
  ])(
    "rejects %s with a 400 that names the parameter",
    async (_label, query, parameter) => {
      const response = await get(query);
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.error).toBe("Invalid query parameters");
      expect(body.details[0].parameter).toBe(parameter);
    },
  );

  test("accepts week 53 of a year that has one", async () => {
    const response = await get("?end=2026-W53&weeks=1");

    expect(response.status).toBe(200);
  });
});
