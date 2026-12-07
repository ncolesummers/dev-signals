import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { NextRequest } from "next/server";
import * as latestRoute from "@/app/api/metrics/weekly/latest/[weeks]/route";
import { GET as queryWeekly } from "@/app/api/metrics/weekly/route";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { DEMO_PROJECTS, generateDemoDataset } from "@/lib/demo/dataset";
import { loadDataset } from "@/lib/demo/seed";
import * as weeklySeries from "@/lib/metrics/weekly-series";
import { getLastCompleteWeek } from "@/lib/utils/week";

const NOW = new Date("2026-03-12T15:00:00Z"); // Thursday of 2026-W11

function getLatest(weeks: string) {
  return latestRoute.GET(
    new Request(`http://localhost/api/metrics/weekly/latest/${weeks}`),
    { params: Promise.resolve({ weeks }) },
  );
}

async function clearTables() {
  await db.delete(deployments);
  await db.delete(ciRuns);
  await db.delete(pullRequests);
}

describe("GET /api/metrics/weekly/latest/[weeks]", () => {
  beforeAll(async () => {
    await initializeTestSchema();
    await clearTables();
    await loadDataset(generateDemoDataset({ now: NOW }), NOW);
  });

  afterAll(clearTables);

  afterEach(() => {
    delete process.env.DEMO_MODE;
    delete process.env.DEMO_NOW;
  });

  test("ends with the last complete week by the real clock", async () => {
    const response = await getLatest("12");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.end).toBe(getLastCompleteWeek());
    expect(body.project).toBeNull();
    expect(body.weeks).toHaveLength(12);
    expect(body.weeks.at(-1).week).toBe(getLastCompleteWeek());
  });

  test("in demo mode, ends with the last complete week by the demo's clock", async () => {
    process.env.DEMO_MODE = "true";
    process.env.DEMO_NOW = NOW.toISOString();

    const body = await (await getLatest("4")).json();

    expect(body.end).toBe("2026-W10");
    expect(body.weeks.map((week: { week: string }) => week.week)).toEqual([
      "2026-W07",
      "2026-W08",
      "2026-W09",
      "2026-W10",
    ]);
    expect(body.projects).toEqual(
      DEMO_PROJECTS.map((project) => project.name).sort(),
    );
  });

  test("returns exactly what the query endpoint returns for that week", async () => {
    process.env.DEMO_MODE = "true";
    process.env.DEMO_NOW = NOW.toISOString();

    const latest = await (await getLatest("12")).json();
    const queried = await (
      await queryWeekly(
        new NextRequest(
          "http://localhost/api/metrics/weekly?end=2026-W10&weeks=12",
        ),
      )
    ).json();

    expect(latest).toEqual(queried);
    expect(latest.weeks.at(-1).deployments.total).toBeGreaterThan(0);
  });

  test.each([
    ["0", "weeks must be at least 1"],
    ["27", "weeks must be at most 26"],
    ["2.5", "weeks must be a whole number"],
    ["many", "weeks must be a whole number"],
  ])("rejects %s weeks", async (weeks, message) => {
    const response = await getLatest(weeks);
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.details).toEqual([{ parameter: "weeks", message }]);
  });

  test("answers 500 without leaking the cause when the query fails", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    const failing = spyOn(
      weeklySeries,
      "calculateWeeklySeries",
    ).mockRejectedValue(new Error("connection refused at 10.0.0.5"));

    const response = await getLatest("12");

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Failed to calculate weekly metrics",
    });

    failing.mockRestore();
    error.mockRestore();
  });

  test("is configured to be cached and regenerated hourly, and not built ahead of time", () => {
    expect(latestRoute.dynamic).toBe("force-static");
    expect(latestRoute.revalidate).toBe(3600);
    expect(latestRoute.generateStaticParams()).toEqual([]);
  });
});
