import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Build } from "azure-devops-node-api/interfaces/BuildInterfaces";
import { eq } from "drizzle-orm";
import { ciRuns } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { detectFlakyRuns } from "@/lib/ingestion/flaky-detection";
import { transformCIRun } from "@/lib/ingestion/transformers/transform-ci-run";
import {
  createAllFailingScenario,
  createAllPassingScenario,
  createDifferentBranchesScenario,
  createDifferentCommitsScenario,
  createFailedBuild,
  createFlakyBuildScenario,
  createInProgressScenario,
  createMultipleRetryFlakyScenario,
  createOutsideTimeWindowScenario,
  createPartiallySucceededScenario,
  createSingleBuildScenario,
  createSuccessfulBuild,
} from "../../unit/ingestion/fixtures/azure-pipelines-api-responses";

// Stores builds through the real transformer, runs the real detection job
// against PGlite, and reads back which runs were marked.

const NOW = new Date("2026-03-12T15:00:00Z");
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let nextId = 1;

async function store(builds: Build[], projectName = "project-a") {
  const rows = builds.map((build) =>
    transformCIRun({ ...build, id: nextId++ }, projectName, "test-org"),
  );
  for (let i = 0; i < rows.length; i += 200) {
    await db.insert(ciRuns).values(rows.slice(i, i + 200));
  }
}

async function flakyCount() {
  const rows = await db.select().from(ciRuns).where(eq(ciRuns.isFlaky, true));
  return rows.length;
}

function at(minutesAgo: number) {
  return new Date(NOW.getTime() - minutesAgo * MINUTE);
}

describe("detectFlakyRuns", () => {
  beforeAll(async () => {
    await initializeTestSchema();
  });

  beforeEach(async () => {
    await db.delete(ciRuns);
  });

  describe("marks every run of a commit that both failed and passed", () => {
    const scenarios = [
      createFlakyBuildScenario,
      createMultipleRetryFlakyScenario,
      createPartiallySucceededScenario,
      createDifferentBranchesScenario,
    ];

    for (const createScenario of scenarios) {
      const scenario = createScenario();
      test(scenario.description, async () => {
        await store(scenario.builds);

        expect(await detectFlakyRuns()).toBe(scenario.builds.length);
        expect(await flakyCount()).toBe(scenario.builds.length);
      });
    }
  });

  describe("leaves consistent or unrelated runs alone", () => {
    const scenarios = [
      createAllPassingScenario,
      createAllFailingScenario,
      createSingleBuildScenario,
      createOutsideTimeWindowScenario,
      createDifferentCommitsScenario,
      createInProgressScenario,
    ];

    for (const createScenario of scenarios) {
      const scenario = createScenario();
      test(scenario.description, async () => {
        await store(scenario.builds);

        expect(await detectFlakyRuns()).toBe(0);
        expect(await flakyCount()).toBe(0);
      });
    }
  });

  test("sets the pipeline-level flaky count on marked runs", async () => {
    await store(createFlakyBuildScenario().builds);
    await detectFlakyRuns();

    const rows = await db.select().from(ciRuns);
    expect(rows.map((row) => row.flakyTestCount)).toEqual([1, 1]);
  });

  test("does not group runs of different pipelines on one commit", async () => {
    const sourceVersion = "a".repeat(40);
    await store([
      createFailedBuild({
        sourceVersion,
        startTime: at(60),
        definition: { id: 1, name: "build" },
      }),
      createSuccessfulBuild({
        sourceVersion,
        startTime: at(30),
        definition: { id: 2, name: "deploy" },
      }),
    ]);

    expect(await detectFlakyRuns(NOW)).toBe(0);
  });

  test("does not group runs of one commit in different projects", async () => {
    const sourceVersion = "b".repeat(40);
    await store(
      [createFailedBuild({ sourceVersion, startTime: at(60) })],
      "project-a",
    );
    await store(
      [createSuccessfulBuild({ sourceVersion, startTime: at(30) })],
      "project-b",
    );

    expect(await detectFlakyRuns(NOW)).toBe(0);
  });

  test("ignores runs with no commit", async () => {
    await store([
      createFailedBuild({ sourceVersion: undefined, startTime: at(60) }),
      createSuccessfulBuild({ sourceVersion: undefined, startTime: at(30) }),
    ]);

    expect(await detectFlakyRuns(NOW)).toBe(0);
  });

  test("ignores runs older than 90 days", async () => {
    const sourceVersion = "c".repeat(40);
    const longAgo = new Date(NOW.getTime() - 100 * DAY);
    await store([
      createFailedBuild({ sourceVersion, startTime: longAgo }),
      createSuccessfulBuild({
        sourceVersion,
        startTime: new Date(longAgo.getTime() + 30 * MINUTE),
      }),
    ]);

    expect(await detectFlakyRuns(NOW)).toBe(0);
  });

  test("marks a retry only if it started within 24 hours of the first run", async () => {
    const sourceVersion = "d".repeat(40);
    const first = new Date(NOW.getTime() - 3 * DAY);
    await store([
      createFailedBuild({ sourceVersion, startTime: first }),
      createSuccessfulBuild({
        sourceVersion,
        startTime: new Date(first.getTime() + 60 * MINUTE),
      }),
      createFailedBuild({
        sourceVersion,
        startTime: new Date(first.getTime() + 30 * 60 * MINUTE),
      }),
    ]);

    expect(await detectFlakyRuns(NOW)).toBe(2);
  });

  test("returns only newly marked runs, so a second pass marks nothing", async () => {
    await store(createFlakyBuildScenario().builds);

    expect(await detectFlakyRuns()).toBe(2);
    expect(await detectFlakyRuns()).toBe(0);
    expect(await flakyCount()).toBe(2);
  });

  test("marks a late retry of a commit whose earlier runs are already marked", async () => {
    const sourceVersion = "e".repeat(40);
    await store([
      createFailedBuild({ sourceVersion, startTime: at(120) }),
      createSuccessfulBuild({ sourceVersion, startTime: at(90) }),
    ]);
    expect(await detectFlakyRuns(NOW)).toBe(2);

    await store([createSuccessfulBuild({ sourceVersion, startTime: at(10) })]);
    expect(await detectFlakyRuns(NOW)).toBe(1);
    expect(await flakyCount()).toBe(3);
  });

  // The job used to page through runs 500 at a time and compare runs only
  // within a page, so a failure and its retry in different pages were missed.
  test("finds a flaky pair separated by more than 500 other runs", async () => {
    const sourceVersion = "f".repeat(40);
    const filler = Array.from({ length: 600 }, (_, i) =>
      createSuccessfulBuild({
        sourceVersion: i.toString(16).padStart(40, "0"),
        startTime: at(600 - i),
      }),
    );

    await store([createFailedBuild({ sourceVersion, startTime: at(700) })]);
    await store(filler);
    await store([createSuccessfulBuild({ sourceVersion, startTime: at(5) })]);

    expect(await detectFlakyRuns(NOW)).toBe(2);
    const flaky = await db
      .select()
      .from(ciRuns)
      .where(eq(ciRuns.isFlaky, true));
    expect(flaky.map((row) => row.commitSha)).toEqual([
      sourceVersion,
      sourceVersion,
    ]);
  });
});
