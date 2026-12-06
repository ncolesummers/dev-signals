import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Build } from "azure-devops-node-api/interfaces/BuildInterfaces";
import {
  type GitPullRequest,
  PullRequestStatus,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { asc } from "drizzle-orm";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { toDeploymentRecord } from "@/lib/deployments/record";
import {
  DEFAULT_DEPLOYMENT_RULE,
  deriveDeployments,
  toLikePattern,
} from "@/lib/ingestion/deployments";
import { transformCIRun } from "@/lib/ingestion/transformers/transform-ci-run";
import { transformPullRequest } from "@/lib/ingestion/transformers/transform-pr";
import {
  calculateChangeFailureRate,
  calculateDeploymentFrequency,
  calculateLeadTimeForChanges,
  calculateMTTR,
} from "@/lib/metrics/dora-metrics";
import {
  createCancelledBuild,
  createFailedBuild,
  createInProgressBuild,
  createPartiallySucceededBuild,
  createSuccessfulBuild,
} from "../../unit/ingestion/fixtures/azure-pipelines-api-responses";

// Stores pipeline runs and pull requests through the real transformers,
// runs the derivation job against PGlite, and reads back the deployments.

const T0 = new Date("2026-03-02T09:00:00Z"); // a Monday
const HOUR = 60 * 60 * 1000;
const RUN_MINUTES = 10;

function at(hours: number) {
  return new Date(T0.getTime() + hours * HOUR);
}

let nextBuildId = 1;

/** A run of the deploy pipeline on main that starts at `hours` */
function deployRun(hours: number, overrides: Partial<Build> = {}): Build {
  const startTime = at(hours);
  return createSuccessfulBuild({
    id: nextBuildId++,
    definition: { id: 9, name: "service-deploy" },
    repository: { id: "r1", name: "service", type: "TfsGit" },
    sourceBranch: "refs/heads/main",
    sourceVersion: "a".repeat(40),
    startTime,
    finishTime: new Date(startTime.getTime() + RUN_MINUTES * 60 * 1000),
    ...overrides,
  });
}

async function storeRuns(builds: Build[], projectName = "project-a") {
  await db
    .insert(ciRuns)
    .values(
      builds.map((build) => transformCIRun(build, projectName, "test-org")),
    );
}

/** A pull request merged into main at `mergedAtHours`, opened 5 hours earlier */
async function storeMergedPR(
  id: number,
  mergedAtHours: number,
  overrides: Partial<GitPullRequest> = {},
  projectName = "project-a",
) {
  const pr: GitPullRequest = {
    pullRequestId: id,
    title: `Change ${id}`,
    status: PullRequestStatus.Completed,
    creationDate: at(mergedAtHours - 5),
    closedDate: at(mergedAtHours),
    repository: { id: "r1", name: "service" },
    sourceRefName: `refs/heads/change-${id}`,
    targetRefName: "refs/heads/main",
    ...overrides,
  };
  await db
    .insert(pullRequests)
    .values(transformPullRequest(pr, projectName, "test-org"));
}

function derivedRows() {
  return db.select().from(deployments).orderBy(asc(deployments.startedAt));
}

describe("deriveDeployments", () => {
  beforeAll(async () => {
    await initializeTestSchema();
  });

  beforeEach(async () => {
    await db.delete(deployments);
    await db.delete(ciRuns);
    await db.delete(pullRequests);
    nextBuildId = 1;
  });

  describe("which runs are deployments", () => {
    test("records a completed run of a deploy pipeline on main", async () => {
      await storeRuns([deployRun(1)]);

      const result = await deriveDeployments();

      expect(result).toEqual({
        deployments: 1,
        deploymentsAdded: 1,
        pullRequestsLinked: 0,
        failuresRecovered: 0,
      });
      const [row] = await derivedRows();
      expect(row).toMatchObject({
        deploymentId: "azure-pipelines:project-a-1",
        environment: "production",
        orgName: "test-org",
        projectName: "project-a",
        repoName: "service",
        commitSha: "a".repeat(40),
        status: "success",
        isFailed: false,
        startedAt: at(1),
        completedAt: new Date(at(1).getTime() + RUN_MINUTES * 60 * 1000),
        relatedPRs: [],
        recoveredAt: null,
      });
    });

    test.each([
      ["failed", createFailedBuild],
      ["partially succeeded", createPartiallySucceededBuild],
    ])("records a %s run as a failed deployment", async (_label, create) => {
      const { status, result } = create();
      await storeRuns([deployRun(1, { status, result })]);

      await deriveDeployments();

      const [row] = await derivedRows();
      expect(row.status).toBe("failure");
      expect(row.isFailed).toBe(true);
    });

    test.each<[string, Partial<Build>]>([
      [
        "a run of a pipeline that does not deploy",
        { definition: { id: 1, name: "service-ci" } },
      ],
      ["a pull request validation run", { sourceBranch: "refs/pull/12/merge" }],
      ["a run on a feature branch", { sourceBranch: "refs/heads/feature/x" }],
      [
        "a run that is still in progress",
        {
          status: createInProgressBuild().status,
          result: undefined,
          finishTime: undefined,
        },
      ],
      ["a cancelled run", { result: createCancelledBuild().result }],
      ["a run with no commit", { sourceVersion: undefined }],
    ])("ignores %s", async (_label, overrides) => {
      await storeRuns([deployRun(1, overrides)]);

      const result = await deriveDeployments();

      expect(result.deployments).toBe(0);
      expect(await derivedRows()).toHaveLength(0);
    });

    test("matches pipeline names with wildcards, ignoring case", async () => {
      await storeRuns([
        deployRun(1, { definition: { id: 1, name: "Prod-Release" } }),
        deployRun(2, { definition: { id: 2, name: "release-notes" } }),
        deployRun(3, { definition: { id: 3, name: "nightly" } }),
      ]);

      const result = await deriveDeployments({
        pipelines: ["*-release"],
        branches: ["main"],
      });

      expect(result.deployments).toBe(1);
      expect((await derivedRows())[0].deploymentId).toBe(
        "azure-pipelines:project-a-1",
      );
    });

    test("matches branches with wildcards, and any branch when none are given", async () => {
      await storeRuns([
        deployRun(1, { sourceBranch: "refs/heads/release/2026.03" }),
        deployRun(2, { sourceBranch: "refs/heads/feature/x" }),
      ]);

      const releaseOnly = await deriveDeployments({
        pipelines: ["*deploy*"],
        branches: ["release/*"],
      });
      expect(releaseOnly.deployments).toBe(1);

      const anyBranch = await deriveDeployments({
        pipelines: ["*deploy*"],
        branches: [],
      });
      expect(anyBranch.deployments).toBe(2);
    });

    test("treats % and _ in a pattern as literal characters", async () => {
      await storeRuns([
        deployRun(1, { definition: { id: 1, name: "deploy_prod" } }),
        deployRun(2, { definition: { id: 2, name: "deployXprod" } }),
      ]);

      const result = await deriveDeployments({
        pipelines: ["deploy_prod"],
        branches: [],
      });

      expect(result.deployments).toBe(1);
    });

    test("derives nothing when no pipelines are configured", async () => {
      await storeRuns([deployRun(1)]);

      const result = await deriveDeployments({ pipelines: [], branches: [] });

      expect(result.deployments).toBe(0);
    });

    test("uses the default rule: deploy and release pipelines on main or master", () => {
      expect(DEFAULT_DEPLOYMENT_RULE).toEqual({
        pipelines: ["*deploy*", "*release*"],
        branches: ["main", "master"],
      });
    });
  });

  describe("running it again", () => {
    test("adds and changes nothing over the same data", async () => {
      await storeRuns([deployRun(1), deployRun(5), deployRun(9)]);
      await storeMergedPR(100, 3);

      const first = await deriveDeployments();
      const rowsAfterFirst = await derivedRows();
      const second = await deriveDeployments();

      expect(first.deploymentsAdded).toBe(3);
      expect(second).toEqual({ ...first, deploymentsAdded: 0 });
      expect(await derivedRows()).toEqual(rowsAfterFirst);
    });

    test("removes derived deployments the rule no longer selects", async () => {
      await storeRuns([
        deployRun(1),
        deployRun(2, { definition: { id: 2, name: "docs-release" } }),
      ]);
      expect((await deriveDeployments()).deployments).toBe(2);

      const narrowed = await deriveDeployments({
        pipelines: ["*deploy*"],
        branches: ["main"],
      });

      expect(narrowed.deployments).toBe(1);
      expect((await derivedRows())[0].deploymentId).toBe(
        "azure-pipelines:project-a-1",
      );
    });

    test("never changes or removes a deployment recorded through the API", async () => {
      const recorded = toDeploymentRecord(
        {
          environment: "production",
          commitSha: "b".repeat(40),
          deployedAt: at(2).toISOString(),
          projectName: "project-a",
          orgName: "test-org",
          repoName: "service",
          status: "failure",
        },
        "deploy_manual_1",
      );
      await db.insert(deployments).values(recorded);
      await storeRuns([deployRun(1), deployRun(5)]);
      await storeMergedPR(100, 1.5);

      await deriveDeployments();
      await deriveDeployments({ pipelines: [], branches: [] });

      const rows = await derivedRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        deploymentId: "deploy_manual_1",
        relatedPRs: [],
        recoveredAt: null,
      });
    });
  });

  describe("linking pull requests", () => {
    test("links the pull requests merged since the previous successful deployment", async () => {
      await storeRuns([deployRun(0), deployRun(10), deployRun(20)]);
      await storeMergedPR(101, 4);
      await storeMergedPR(102, 8);
      await storeMergedPR(103, 15);

      const result = await deriveDeployments();

      const rows = await derivedRows();
      expect(rows.map((row) => row.relatedPRs)).toEqual([
        [],
        [101, 102],
        [103],
      ]);
      expect(result.pullRequestsLinked).toBe(3);
    });

    test("links nothing to a repository's first deployment", async () => {
      await storeMergedPR(101, -40);
      await storeMergedPR(102, -2);
      await storeRuns([deployRun(0)]);

      await deriveDeployments();

      expect((await derivedRows())[0].relatedPRs).toEqual([]);
    });

    test("includes a pull request merged at the moment the deployment started", async () => {
      await storeRuns([deployRun(0), deployRun(10)]);
      await storeMergedPR(101, 10);

      await deriveDeployments();

      expect((await derivedRows())[1].relatedPRs).toEqual([101]);
    });

    test("carries pull requests behind a failed deployment to the next success", async () => {
      const failed = createFailedBuild();
      await storeRuns([
        deployRun(0),
        deployRun(10, { status: failed.status, result: failed.result }),
        deployRun(20),
      ]);
      await storeMergedPR(101, 5);
      await storeMergedPR(102, 15);

      await deriveDeployments();

      const rows = await derivedRows();
      expect(rows.map((row) => row.relatedPRs)).toEqual([[], [], [101, 102]]);
    });

    test("links only pull requests from the deployment's own repository and project", async () => {
      await storeRuns([deployRun(0), deployRun(10)]);
      await storeMergedPR(101, 5);
      await storeMergedPR(102, 5, { repository: { id: "r2", name: "other" } });
      await storeMergedPR(103, 5, {}, "project-b");

      await deriveDeployments();

      expect((await derivedRows())[1].relatedPRs).toEqual([101]);
    });

    test("ignores pull requests that were abandoned or are still open", async () => {
      await storeRuns([deployRun(0), deployRun(10)]);
      await storeMergedPR(101, 5, { status: PullRequestStatus.Abandoned });
      await storeMergedPR(102, 5, {
        status: PullRequestStatus.Active,
        closedDate: undefined,
      });

      await deriveDeployments();

      expect((await derivedRows())[1].relatedPRs).toEqual([]);
    });

    test("ignores pull requests merged into a branch that is not deployed", async () => {
      await storeRuns([deployRun(0), deployRun(10)]);
      await storeMergedPR(101, 5, { targetRefName: "refs/heads/experiment" });

      await deriveDeployments();

      expect((await derivedRows())[1].relatedPRs).toEqual([]);
    });

    test("links a pull request that is ingested after its deployment was derived", async () => {
      await storeRuns([deployRun(0), deployRun(10)]);
      await deriveDeployments();

      await storeMergedPR(101, 5);
      const result = await deriveDeployments();

      expect(result.deploymentsAdded).toBe(0);
      expect((await derivedRows())[1].relatedPRs).toEqual([101]);
    });
  });

  describe("recovery from failed deployments", () => {
    const failed = createFailedBuild();
    const failure = { status: failed.status, result: failed.result };

    test("records the completion of the next successful deployment as the recovery", async () => {
      await storeRuns([deployRun(0, failure), deployRun(2)]);

      const result = await deriveDeployments();

      const [failedRow, successRow] = await derivedRows();
      expect(failedRow.recoveredAt).toEqual(successRow.completedAt);
      expect(successRow.recoveredAt).toBeNull();
      expect(result.failuresRecovered).toBe(1);
    });

    test("recovers consecutive failures at the same later success", async () => {
      await storeRuns([
        deployRun(0, failure),
        deployRun(1, failure),
        deployRun(3),
      ]);

      await deriveDeployments();

      const rows = await derivedRows();
      expect(rows[0].recoveredAt).toEqual(rows[2].completedAt);
      expect(rows[1].recoveredAt).toEqual(rows[2].completedAt);
    });

    test("leaves a failure unrecovered until a later deployment succeeds", async () => {
      await storeRuns([deployRun(0), deployRun(5, failure)]);
      expect((await deriveDeployments()).failuresRecovered).toBe(0);
      expect((await derivedRows())[1].recoveredAt).toBeNull();

      await storeRuns([deployRun(6)]);
      expect((await deriveDeployments()).failuresRecovered).toBe(1);
    });

    test("does not count a success in another repository as the recovery", async () => {
      await storeRuns([
        deployRun(0, failure),
        deployRun(2, {
          repository: { id: "r2", name: "other", type: "TfsGit" },
        }),
      ]);

      await deriveDeployments();

      expect((await derivedRows())[0].recoveredAt).toBeNull();
    });
  });

  describe("metrics calculated from derived deployments", () => {
    const failed = createFailedBuild();
    const weekStart = new Date("2026-03-02T00:00:00Z");
    const weekEnd = new Date("2026-03-08T23:59:59.999Z");

    beforeEach(async () => {
      // Deploys at 0h, 10h (fails) and 12h. One pull request opened at 3h
      // and merged at 8h ships with the deployment that completes at
      // 12h10m, a lead time of 9h10m.
      await storeRuns([
        deployRun(0),
        deployRun(10, { status: failed.status, result: failed.result }),
        deployRun(12),
      ]);
      await storeMergedPR(101, 8);
      await deriveDeployments();
    });

    test("deployment frequency counts the successful deployments", async () => {
      const frequency = await calculateDeploymentFrequency(weekStart, weekEnd);

      expect(frequency.count).toBe(2);
    });

    test("lead time runs from the pull request opening to the deployment completing", async () => {
      const leadTime = await calculateLeadTimeForChanges(weekStart, weekEnd);

      expect(leadTime.count).toBe(1);
      expect(leadTime.p50_hours).toBeCloseTo(9 + RUN_MINUTES / 60, 5);
    });

    test("change failure rate is the share of deployments that failed", async () => {
      const failureRate = await calculateChangeFailureRate(weekStart, weekEnd);

      expect(failureRate.percentage).toBeCloseTo(100 / 3, 5);
    });

    test("time to recovery runs from the failure completing to the next success completing", async () => {
      const recovery = await calculateMTTR(weekStart, weekEnd);

      expect(recovery.count).toBe(1);
      expect(recovery.p50_hours).toBeCloseTo(2, 5);
    });
  });
});

describe("toLikePattern", () => {
  test.each([
    ["*deploy*", "%deploy%"],
    ["release-prod", "release-prod"],
    ["deploy_prod", "deploy\\_prod"],
    ["100%*", "100\\%%"],
    ["back\\slash", "back\\\\slash"],
  ])("turns %s into %s", (pattern, expected) => {
    expect(toLikePattern(pattern)).toBe(expected);
  });
});
