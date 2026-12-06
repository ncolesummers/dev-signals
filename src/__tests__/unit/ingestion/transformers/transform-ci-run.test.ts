import { describe, expect, test } from "bun:test";
import {
  pullRequestNumberOf,
  transformCIRun,
} from "@/lib/ingestion/transformers/transform-ci-run";
import {
  createBuild,
  createCancelledBuild,
  createFailedBuild,
  createInProgressBuild,
  createPartiallySucceededBuild,
  createSuccessfulBuild,
} from "../fixtures/azure-pipelines-api-responses";

const START = new Date("2026-03-02T09:00:00Z");
const FINISH = new Date("2026-03-02T09:12:00Z");

describe("transformCIRun", () => {
  test("maps a completed build to a run row", () => {
    const build = createSuccessfulBuild({
      id: 12345,
      sourceBranch: "refs/heads/feature/checkout",
      sourceVersion: "abc123def456",
      startTime: START,
      finishTime: FINISH,
      definition: { id: 4, name: "build-and-test" },
      repository: { id: "r1", name: "storefront-web", type: "TfsGit" },
    });

    expect(transformCIRun(build, "storefront", "test-org")).toEqual({
      runId: "storefront-12345",
      workflowName: "build-and-test",
      repoName: "storefront-web",
      orgName: "test-org",
      projectName: "storefront",
      branch: "feature/checkout",
      commitSha: "abc123def456",
      prNumber: null,
      status: "completed",
      conclusion: "success",
      startedAt: START,
      completedAt: FINISH,
      isFlaky: false,
      flakyTestCount: 0,
      failureReason: null,
      jobsCount: 0,
      failedJobsCount: 0,
    });
  });

  test("includes the project in the run id, because build ids repeat across projects", () => {
    const build = createBuild({ id: 7 });

    expect(transformCIRun(build, "project-a", "org").runId).toBe("project-a-7");
    expect(transformCIRun(build, "project-b", "org").runId).toBe("project-b-7");
  });

  test.each([
    ["succeeded", createSuccessfulBuild, "success"],
    ["failed", createFailedBuild, "failure"],
    [
      "partially succeeded",
      createPartiallySucceededBuild,
      "partially_succeeded",
    ],
    ["cancelled", createCancelledBuild, "cancelled"],
  ] as const)(
    "maps a %s build to its conclusion",
    (_label, create, conclusion) => {
      const run = transformCIRun(create(), "project", "org");

      expect(run.status).toBe("completed");
      expect(run.conclusion).toBe(conclusion);
    },
  );

  test("maps a running build to in_progress with no conclusion or end time", () => {
    const run = transformCIRun(createInProgressBuild(), "project", "org");

    expect(run.status).toBe("in_progress");
    expect(run.conclusion).toBeNull();
    expect(run.completedAt).toBeNull();
  });

  test.each([
    [4, "cancelling"],
    [32, "unknown"],
    [undefined, "unknown"],
  ])("maps build status %p to %s", (status, expected) => {
    const run = transformCIRun(createBuild({ status }), "project", "org");

    expect(run.status).toBe(expected);
  });

  test("uses the queue time for a build that has not started", () => {
    const build = createBuild({ startTime: undefined, queueTime: START });

    expect(transformCIRun(build, "project", "org").startedAt).toEqual(START);
  });

  test("falls back to placeholders when the build omits optional fields", () => {
    const run = transformCIRun(
      createBuild({
        definition: undefined,
        repository: undefined,
        sourceBranch: undefined,
        sourceVersion: undefined,
        finishTime: undefined,
      }),
      "project",
      "org",
    );

    expect(run.workflowName).toBe("unknown-pipeline");
    expect(run.repoName).toBe("unknown");
    expect(run.branch).toBeNull();
    expect(run.commitSha).toBeNull();
    expect(run.completedAt).toBeNull();
  });
});

describe("pullRequestNumberOf", () => {
  test("reads the number from a pull request merge ref", () => {
    const build = createBuild({ sourceBranch: "refs/pull/482/merge" });

    expect(pullRequestNumberOf(build)).toBe(482);
  });

  test("prefers the trigger info when it is present", () => {
    const build = createBuild({
      sourceBranch: "refs/pull/482/merge",
      triggerInfo: { "pr.number": "483" },
    });

    expect(pullRequestNumberOf(build)).toBe(483);
  });

  test.each([
    ["a branch build", "refs/heads/main"],
    [
      "a branch whose name contains a pull-like path",
      "refs/heads/pull/12/merge",
    ],
    ["a tag build", "refs/tags/v1.2.0"],
    ["a build with no ref", undefined],
  ])("returns null for %s", (_label, sourceBranch) => {
    expect(pullRequestNumberOf(createBuild({ sourceBranch }))).toBeNull();
  });

  test("ignores trigger info that is not a positive whole number", () => {
    const build = createBuild({
      sourceBranch: "refs/heads/main",
      triggerInfo: { "pr.number": "abc" },
    });

    expect(pullRequestNumberOf(build)).toBeNull();
  });
});
