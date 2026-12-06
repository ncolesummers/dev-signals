import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { BuildQueryOrder } from "azure-devops-node-api/interfaces/BuildInterfaces";
import { eq } from "drizzle-orm";
import { ciRuns, deployments } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { ingestCIRuns } from "@/lib/ingestion/azure-pipelines";
import {
  type FakeOrganization,
  fakeConnection,
  TEST_CONFIG,
} from "../../helpers/fake-azure-devops";
import {
  createFailedBuild,
  createInProgressBuild,
  createSuccessfulBuild,
} from "../../unit/ingestion/fixtures/azure-pipelines-api-responses";

// Runs the real pipeline ingestion against a fake Azure DevOps connection
// and a PGlite database.

const NOW = new Date("2026-03-12T15:00:00Z");
const MINUTE = 60 * 1000;

function at(minutesAgo: number) {
  return new Date(NOW.getTime() - minutesAgo * MINUTE);
}

function ingest(org: FakeOrganization, config = TEST_CONFIG) {
  const fake = fakeConnection(org);
  const run = () =>
    ingestCIRuns({
      connection: fake.connection,
      config,
      now: NOW,
      retryDelayMs: 1,
    });
  return { ...fake, run };
}

/** Builds queued one minute apart, the last of them one minute ago */
function builds(count: number, firstId = 1) {
  return Array.from({ length: count }, (_, i) =>
    queued(firstId + i, at(count - i)),
  );
}

function queued(id: number, queueTime: Date) {
  return createSuccessfulBuild({
    id,
    sourceVersion: id.toString(16).padStart(40, "0"),
    queueTime,
    startTime: queueTime,
  });
}

describe("ingestCIRuns", () => {
  beforeAll(async () => {
    await initializeTestSchema();
  });

  beforeEach(async () => {
    await db.delete(deployments);
    await db.delete(ciRuns);
  });

  test("stores the builds of every project", async () => {
    const { run } = ingest({
      projects: [
        { name: "project-a", builds: builds(3) },
        { name: "project-b", builds: builds(2, 10) },
      ],
    });

    const result = await run();

    expect(result).toEqual({
      success: true,
      projectsProcessed: 2,
      runsIngested: 5,
      runsUpdated: 0,
      flakyRunsDetected: 0,
      errors: [],
      deployments: {
        deployments: 0,
        deploymentsAdded: 0,
        pullRequestsLinked: 0,
        failuresRecovered: 0,
      },
    });
    const rows = await db.select().from(ciRuns);
    expect(rows.map((row) => row.runId).sort()).toEqual([
      "project-a-1",
      "project-a-2",
      "project-a-3",
      "project-b-10",
      "project-b-11",
    ]);
    expect(new Set(rows.map((row) => row.orgName))).toEqual(
      new Set(["test-org"]),
    );
  });

  test("pages through a project by queue time until a short page", async () => {
    const { run, callsTo } = ingest({
      projects: [{ name: "project-a", builds: builds(250) }],
    });

    const result = await run();

    expect(result.runsIngested).toBe(250);
    expect(await db.$count(ciRuns)).toBe(250);
    // Positional arguments of getBuilds: 4 minTime, 12 top, 16 queryOrder.
    // Each page starts 1ms before the last build of the page before.
    const calls = callsTo("getBuilds");
    expect(calls.map((call) => call.args[4])).toEqual([
      new Date("2025-12-12T15:00:00Z"),
      new Date(at(151).getTime() - 1),
      new Date(at(52).getTime() - 1),
    ]);
    expect(calls.map((call) => call.args[12])).toEqual([100, 100, 100]);
    expect(new Set(calls.map((call) => call.args[16]))).toEqual(
      new Set([BuildQueryOrder.QueueTimeAscending]),
    );
  });

  // The API documentation does not say whether minTime includes builds
  // queued at exactly that time, so paging must be complete either way.
  test.each([
    ["at or after", false],
    ["strictly after", true],
  ])(
    "loses no build queued at a page boundary when minTime means %s",
    async (_label, exclusiveMinTime) => {
      // Builds 99, 100 and 101 share a queue time and straddle the end of the
      // first page of 100
      const all = builds(150).map((build, i) =>
        i >= 98 && i <= 100 ? queued(build.id as number, at(52)) : build,
      );
      const { run } = ingest({
        projects: [{ name: "project-a", builds: all }],
        exclusiveMinTime,
      });

      const result = await run();

      expect(result.runsIngested).toBe(150);
      expect(await db.$count(ciRuns)).toBe(150);
    },
  );

  test("stops when a full page holds nothing new", async () => {
    // 150 builds queued in the same millisecond: the window cannot advance
    const sameInstant = Array.from({ length: 150 }, (_, i) =>
      queued(i + 1, at(10)),
    );
    const { run, callsTo } = ingest({
      projects: [{ name: "project-a", builds: sameInstant }],
    });

    const result = await run();

    expect(result.runsIngested).toBe(100);
    expect(callsTo("getBuilds")).toHaveLength(2);
  });

  test("asks only for builds from the last 90 days", async () => {
    const { run, callsTo } = ingest({
      projects: [{ name: "project-a", builds: builds(1) }],
    });

    await run();

    // Positional argument 4 of getBuilds is minTime
    expect(callsTo("getBuilds")[0].args[4]).toEqual(
      new Date("2025-12-12T15:00:00Z"),
    );
  });

  test("writes nothing when run again over the same builds", async () => {
    const { run } = ingest({
      projects: [{ name: "project-a", builds: builds(4) }],
    });

    await run();
    const second = await run();

    expect(second.runsIngested).toBe(0);
    expect(second.runsUpdated).toBe(0);
    expect(await db.$count(ciRuns)).toBe(4);
  });

  test("updates a run that has finished since it was first stored", async () => {
    const org: FakeOrganization = {
      projects: [
        {
          name: "project-a",
          builds: [createInProgressBuild({ id: 7, startTime: at(20) })],
        },
      ],
    };
    await ingest(org).run();

    org.projects[0].builds = [
      createSuccessfulBuild({ id: 7, startTime: at(20), finishTime: at(5) }),
    ];
    const result = await ingest(org).run();

    expect(result.runsIngested).toBe(0);
    expect(result.runsUpdated).toBe(1);
    const [row] = await db.select().from(ciRuns);
    expect(row.status).toBe("completed");
    expect(row.conclusion).toBe("success");
    expect(row.completedAt).toEqual(at(5));
  });

  test("marks flaky runs once all projects are stored", async () => {
    const sourceVersion = "a".repeat(40);
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          builds: [
            createFailedBuild({ id: 1, sourceVersion, startTime: at(60) }),
            createSuccessfulBuild({ id: 2, sourceVersion, startTime: at(30) }),
            createSuccessfulBuild({ id: 3, startTime: at(10) }),
          ],
        },
      ],
    });

    const result = await run();

    expect(result.flakyRunsDetected).toBe(2);
    const flaky = await db
      .select()
      .from(ciRuns)
      .where(eq(ciRuns.isFlaky, true));
    expect(flaky.map((row) => row.runId).sort()).toEqual([
      "project-a-1",
      "project-a-2",
    ]);
  });

  test("keeps the flaky mark when a marked run is updated", async () => {
    const sourceVersion = "b".repeat(40);
    const failed = createFailedBuild({
      id: 1,
      sourceVersion,
      startTime: at(60),
    });
    const passed = createSuccessfulBuild({
      id: 2,
      sourceVersion,
      startTime: at(40),
    });
    const org: FakeOrganization = {
      projects: [
        {
          name: "project-a",
          builds: [
            failed,
            passed,
            createInProgressBuild({ id: 3, sourceVersion, startTime: at(20) }),
          ],
        },
      ],
    };
    expect((await ingest(org).run()).flakyRunsDetected).toBe(3);

    org.projects[0].builds = [
      failed,
      passed,
      createSuccessfulBuild({ id: 3, sourceVersion, startTime: at(20) }),
    ];
    const result = await ingest(org).run();

    expect(result.runsUpdated).toBe(1);
    // Zero newly marked runs: the update did not clear the mark for
    // detection to set again
    expect(result.flakyRunsDetected).toBe(0);
    const [row] = await db
      .select()
      .from(ciRuns)
      .where(eq(ciRuns.runId, "project-a-3"));
    expect(row.conclusion).toBe("success");
    expect(row.isFlaky).toBe(true);
  });

  test("records the pull request a validation build ran for", async () => {
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          builds: [
            createSuccessfulBuild({
              id: 1,
              sourceBranch: "refs/pull/482/merge",
              startTime: at(10),
            }),
          ],
        },
      ],
    });

    await run();

    const [row] = await db.select().from(ciRuns);
    expect(row.prNumber).toBe(482);
  });

  test("derives deployments from the stored runs of a deploy pipeline", async () => {
    const deploy = (id: number, minutesAgo: number) =>
      createSuccessfulBuild({
        id,
        definition: { id: 9, name: "service-deploy" },
        sourceBranch: "refs/heads/main",
        sourceVersion: id.toString(16).padStart(40, "0"),
        queueTime: at(minutesAgo),
        startTime: at(minutesAgo),
        finishTime: at(minutesAgo - 5),
      });
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          builds: [...builds(2), deploy(10, 90), deploy(11, 30)],
        },
      ],
    });

    const result = await run();

    expect(result.deployments).toEqual({
      deployments: 2,
      deploymentsAdded: 2,
      pullRequestsLinked: 0,
      failuresRecovered: 0,
    });
    expect(await db.$count(deployments)).toBe(2);
  });

  test("honors the configured deploy pipeline names", async () => {
    const { run } = ingest(
      {
        projects: [
          {
            name: "project-a",
            builds: [
              createSuccessfulBuild({
                id: 1,
                definition: { id: 9, name: "ship-it" },
                sourceBranch: "refs/heads/trunk",
                queueTime: at(30),
                startTime: at(30),
              }),
            ],
          },
        ],
      },
      {
        ...TEST_CONFIG,
        deployment: { pipelines: ["ship-*"], branches: ["trunk"] },
      },
    );

    const result = await run();

    expect(result.deployments?.deployments).toBe(1);
  });

  test("skips excluded projects without calling the API for them", async () => {
    const { run, callsTo } = ingest(
      {
        projects: [
          { name: "project-a", builds: builds(1) },
          { name: "archived", builds: builds(1, 50) },
        ],
      },
      { ...TEST_CONFIG, excludeProjects: ["archived"] },
    );

    const result = await run();

    expect(result.projectsProcessed).toBe(1);
    expect(callsTo("getBuilds").map((call) => call.args[0])).toEqual([
      "project-a",
    ]);
  });

  test("retries a build listing that fails with a server error", async () => {
    let failures = 1;
    const { run, callsTo } = ingest({
      projects: [{ name: "project-a", builds: builds(2) }],
      beforeCall: ({ method }) => {
        if (method === "getBuilds" && failures-- > 0) {
          throw new Error("503 Service Unavailable");
        }
      },
    });

    const result = await run();

    expect(result.success).toBe(true);
    expect(result.runsIngested).toBe(2);
    expect(callsTo("getBuilds")).toHaveLength(2);
  });

  test("reports a project it cannot read and still ingests the others", async () => {
    const { run, callsTo } = ingest({
      projects: [
        { name: "project-a", builds: builds(2) },
        { name: "locked", builds: builds(2, 50) },
      ],
      beforeCall: ({ method, args }) => {
        if (method === "getBuilds" && args[0] === "locked") {
          throw new Error("403 Forbidden");
        }
      },
    });

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.runsIngested).toBe(2);
    expect(result.errors).toEqual([
      {
        project: "locked",
        message: "Failed to fetch pipeline runs for project locked",
        error: "403 Forbidden",
      },
    ]);
    // A permission error is not retried
    expect(
      callsTo("getBuilds").filter((call) => call.args[0] === "locked"),
    ).toHaveLength(1);
  });

  test("reports a build it cannot store and keeps the rest", async () => {
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          builds: [
            createSuccessfulBuild({ id: 1, startTime: at(30) }),
            createSuccessfulBuild({ id: 2, startTime: new Date("not a date") }),
            createSuccessfulBuild({ id: 3, startTime: at(10) }),
          ],
        },
      ],
    });

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.runsIngested).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      project: "project-a",
      message: "Failed to process build 2",
    });
  });

  test("reports failure when the project list cannot be read", async () => {
    const { run } = ingest({
      projects: [{ name: "project-a", builds: builds(1) }],
      beforeCall: ({ method }) => {
        if (method === "getProjects") throw new Error("401 Unauthorized");
      },
    });

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.projectsProcessed).toBe(0);
    expect(result.errors).toEqual([
      {
        message: "Pipeline run ingestion could not start",
        error: "401 Unauthorized",
      },
    ]);
    expect(await db.$count(ciRuns)).toBe(0);
  });

  test("reports failure when Azure DevOps is not configured", async () => {
    const saved = {
      pat: process.env.AZURE_DEVOPS_PAT,
      org: process.env.AZURE_DEVOPS_ORG,
    };
    delete process.env.AZURE_DEVOPS_PAT;
    delete process.env.AZURE_DEVOPS_ORG;

    try {
      const result = await ingestCIRuns();

      expect(result.success).toBe(false);
      expect(result.errors[0].message).toBe(
        "Pipeline run ingestion could not start",
      );
    } finally {
      if (saved.pat !== undefined) process.env.AZURE_DEVOPS_PAT = saved.pat;
      if (saved.org !== undefined) process.env.AZURE_DEVOPS_ORG = saved.org;
    }
  });
});
