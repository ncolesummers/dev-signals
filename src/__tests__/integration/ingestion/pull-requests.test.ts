import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  type GitPullRequest,
  type GitPullRequestSearchCriteria,
  PullRequestStatus,
  PullRequestTimeRangeType,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { asc } from "drizzle-orm";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";
import { testDb as db, initializeTestSchema } from "@/lib/db/test-client";
import { ingestPullRequests } from "@/lib/ingestion/azure-devops";
import { transformCIRun } from "@/lib/ingestion/transformers/transform-ci-run";
import { MAX_COUNTED_FILES } from "@/lib/ingestion/transformers/transform-pr";
import {
  type FakeOrganization,
  fakeConnection,
  TEST_CONFIG,
} from "../../helpers/fake-azure-devops";
import {
  createApprover,
  createComment,
  createThread,
} from "../../unit/ingestion/fixtures/azure-devops-api-responses";
import { createSuccessfulBuild } from "../../unit/ingestion/fixtures/azure-pipelines-api-responses";

// Runs the real pull request ingestion against a fake Azure DevOps
// connection and a PGlite database.

const NOW = new Date("2026-03-12T15:00:00Z");
const HOUR = 60 * 60 * 1000;
const REPO_ID = "repo-1";
const AUTHOR = { id: "author-1", displayName: "Test Author" };

function hoursAgo(hours: number) {
  return new Date(NOW.getTime() - hours * HOUR);
}

function pullRequest(
  id: number,
  overrides: Partial<GitPullRequest> = {},
): GitPullRequest {
  return {
    pullRequestId: id,
    title: `Change ${id}`,
    status: PullRequestStatus.Active,
    creationDate: hoursAgo(48),
    createdBy: AUTHOR,
    repository: { id: REPO_ID, name: "service" },
    sourceRefName: `refs/heads/change-${id}`,
    targetRefName: "refs/heads/main",
    isDraft: false,
    ...overrides,
  };
}

function organization(
  prs: GitPullRequest[],
  extra: Partial<FakeOrganization> = {},
): FakeOrganization {
  return {
    projects: [
      {
        name: "project-a",
        repos: [{ id: REPO_ID, name: "service", pullRequests: prs }],
      },
    ],
    ...extra,
  };
}

function ingest(org: FakeOrganization, config = TEST_CONFIG) {
  const fake = fakeConnection(org);
  const run = () =>
    ingestPullRequests({
      connection: fake.connection,
      config,
      now: NOW,
      retryDelayMs: 1,
    });
  return { ...fake, run };
}

describe("ingestPullRequests", () => {
  beforeAll(async () => {
    await initializeTestSchema();
  });

  beforeEach(async () => {
    await db.delete(deployments);
    await db.delete(ciRuns);
    await db.delete(pullRequests);
  });

  test("stores pull requests from every repository of every project", async () => {
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          repos: [
            { id: "r1", name: "api", pullRequests: [pullRequest(1)] },
            { id: "r2", name: "web", pullRequests: [pullRequest(2)] },
          ],
        },
        {
          name: "project-b",
          repos: [{ id: "r3", name: "jobs", pullRequests: [pullRequest(3)] }],
        },
      ],
    });

    const result = await run();

    expect(result).toEqual({
      success: true,
      projectsProcessed: 2,
      prsIngested: 3,
      prsUpdated: 0,
      prsEnriched: 0,
      prsWithReviews: 0,
      prsWithApprovals: 0,
      prsUnchanged: 0,
      enrichmentErrors: 0,
      errors: [],
      deployments: {
        deployments: 0,
        deploymentsAdded: 0,
        pullRequestsLinked: 0,
        failuresRecovered: 0,
      },
    });
    const rows = await db.select().from(pullRequests);
    expect(
      rows
        .map((row) => `${row.orgName}/${row.projectName}#${row.prNumber}`)
        .sort(),
    ).toEqual([
      "test-org/project-a#1",
      "test-org/project-a#2",
      "test-org/project-b#3",
    ]);
  });

  test("pages through a repository with more than one page of pull requests", async () => {
    const prs = Array.from({ length: 205 }, (_, i) => pullRequest(i + 1));
    const { run, callsTo } = ingest(organization(prs));

    const result = await run();

    expect(result.prsIngested).toBe(205);
    expect(await db.$count(pullRequests)).toBe(205);
    // Positional arguments 4 and 5 of getPullRequests are skip and top
    expect(callsTo("getPullRequests").map((call) => call.args[4])).toEqual([
      0, 100, 200,
    ]);
    expect(callsTo("getPullRequests").map((call) => call.args[5])).toEqual([
      100, 100, 100,
    ]);
  });

  test("asks for pull requests in any state created in the last 90 days", async () => {
    const { run, callsTo } = ingest(organization([pullRequest(1)]));

    await run();

    const criteria = callsTo("getPullRequests")[0]
      .args[1] as GitPullRequestSearchCriteria;
    expect(criteria).toEqual({
      status: PullRequestStatus.All,
      minTime: new Date("2025-12-12T15:00:00Z"),
      queryTimeRangeType: PullRequestTimeRangeType.Created,
    });
  });

  test("derives first review and approval times from threads and reviewers", async () => {
    const approver = createApprover();
    const reviewedAt = hoursAgo(40);
    const { run } = ingest(
      organization([pullRequest(1)], {
        threads: {
          1: [
            createThread({
              publishedDate: reviewedAt,
              comments: [
                createComment({ publishedDate: reviewedAt, author: approver }),
              ],
            }),
          ],
        },
        reviewers: { 1: [approver] },
      }),
    );

    const result = await run();

    expect(result.prsEnriched).toBe(1);
    expect(result.prsWithReviews).toBe(1);
    expect(result.prsWithApprovals).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.firstReviewAt).toEqual(reviewedAt);
    expect(row.approvedAt).toEqual(reviewedAt);
  });

  test("does not count the author's own comment as a review", async () => {
    const { run } = ingest(
      organization([pullRequest(1)], {
        threads: {
          1: [
            createThread({
              comments: [createComment({ author: AUTHOR })],
            }),
          ],
        },
      }),
    );

    const result = await run();

    expect(result.prsWithReviews).toBe(0);
    const [row] = await db.select().from(pullRequests);
    expect(row.firstReviewAt).toBeNull();
  });

  test("links a newly merged pull request to the deployment that shipped it", async () => {
    // Two deployments are already stored from an earlier pipeline ingestion
    const deployRun = (id: number, hours: number) =>
      transformCIRun(
        createSuccessfulBuild({
          id,
          definition: { id: 9, name: "service-deploy" },
          repository: { id: REPO_ID, name: "service", type: "TfsGit" },
          sourceBranch: "refs/heads/main",
          startTime: hoursAgo(hours),
          finishTime: hoursAgo(hours - 0.25),
        }),
        "project-a",
        "test-org",
      );
    await db.insert(ciRuns).values([deployRun(1, 30), deployRun(2, 10)]);

    const { run } = ingest(
      organization([
        pullRequest(7, {
          status: PullRequestStatus.Completed,
          closedDate: hoursAgo(20),
        }),
      ]),
    );
    const result = await run();

    expect(result.deployments).toEqual({
      deployments: 2,
      deploymentsAdded: 2,
      pullRequestsLinked: 1,
      failuresRecovered: 0,
    });
    const rows = await db
      .select()
      .from(deployments)
      .orderBy(asc(deployments.startedAt));
    expect(rows.map((row) => row.relatedPRs)).toEqual([[], [7]]);
  });

  test("stores the number of files changed in the latest iteration", async () => {
    const { run, callsTo } = ingest(
      organization([pullRequest(1), pullRequest(2)], {
        changedFiles: { 1: 7 },
      }),
    );

    await run();

    const rows = await db
      .select()
      .from(pullRequests)
      .orderBy(asc(pullRequests.prNumber));
    expect(rows.map((row) => row.changedFiles)).toEqual([7, 3]);
    // Positional argument 2 of getPullRequestIterationChanges is the iteration
    expect(
      new Set(callsTo("getPullRequestIterationChanges").map((c) => c.args[2])),
    ).toEqual(new Set([2]));
  });

  test("pages through the changes of a pull request with many files", async () => {
    const { run, callsTo } = ingest(
      organization([pullRequest(1)], { changedFiles: { 1: 250 } }),
    );

    await run();

    const [row] = await db.select().from(pullRequests);
    expect(row.changedFiles).toBe(250);
    // Positional argument 5 is skip
    expect(
      callsTo("getPullRequestIterationChanges").map((c) => c.args[5]),
    ).toEqual([0, 100, 200]);
  });

  test("stops counting files at 1000", async () => {
    const { run, callsTo } = ingest(
      organization([pullRequest(1)], { changedFiles: { 1: 5000 } }),
    );

    await run();

    const [row] = await db.select().from(pullRequests);
    expect(row.changedFiles).toBe(MAX_COUNTED_FILES);
    expect(callsTo("getPullRequestIterationChanges")).toHaveLength(10);
  });

  test("does not call the API again for a closed pull request it has stored in full", async () => {
    const merged = pullRequest(1, {
      status: PullRequestStatus.Completed,
      closedDate: hoursAgo(20),
    });
    const org = organization([merged, pullRequest(2)]);
    await ingest(org).run();

    const { run, callsTo } = ingest(org);
    const second = await run();

    expect(second.prsUnchanged).toBe(1);
    expect(second.prsIngested).toBe(0);
    expect(second.prsUpdated).toBe(0);
    // Only the open pull request is looked at again
    for (const method of [
      "getThreads",
      "getPullRequestReviewers",
      "getPullRequestIterations",
      "getPullRequestIterationChanges",
    ]) {
      expect(callsTo(method).map((call) => call.args[1])).toEqual([2]);
    }
  });

  test("fetches a closed pull request again when it was stored without a size", async () => {
    const merged = pullRequest(1, {
      status: PullRequestStatus.Completed,
      closedDate: hoursAgo(20),
    });
    let failing = true;
    const org = organization([merged], {
      changedFiles: { 1: 4 },
      beforeCall: ({ method }) => {
        if (failing && method === "getPullRequestIterations") {
          throw new Error("404 Not Found");
        }
      },
    });
    const first = await ingest(org).run();
    expect(first.enrichmentErrors).toBe(1);

    failing = false;
    const second = await ingest(org).run();

    expect(second.prsUnchanged).toBe(0);
    expect(second.prsUpdated).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.changedFiles).toBe(4);
  });

  test("fetches a closed pull request again when it has been reopened and changed", async () => {
    const closedAt = hoursAgo(20);
    await ingest(
      organization([
        pullRequest(1, {
          status: PullRequestStatus.Abandoned,
          closedDate: closedAt,
        }),
      ]),
    ).run();

    const { run } = ingest(
      organization(
        [
          pullRequest(1, {
            status: PullRequestStatus.Completed,
            closedDate: hoursAgo(1),
          }),
        ],
        { changedFiles: { 1: 9 } },
      ),
    );
    const second = await run();

    expect(second.prsUnchanged).toBe(0);
    expect(second.prsUpdated).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.state).toBe("merged");
    expect(row.changedFiles).toBe(9);
  });

  test("writes nothing when run again over the same pull requests", async () => {
    const { run } = ingest(organization([pullRequest(1), pullRequest(2)]));

    await run();
    const second = await run();

    expect(second.prsIngested).toBe(0);
    expect(second.prsUpdated).toBe(0);
    expect(await db.$count(pullRequests)).toBe(2);
  });

  test("updates a pull request that has been merged since it was stored", async () => {
    await ingest(organization([pullRequest(1)])).run();

    const mergedAt = hoursAgo(2);
    const result = await ingest(
      organization([
        pullRequest(1, {
          status: PullRequestStatus.Completed,
          closedDate: mergedAt,
        }),
      ]),
    ).run();

    expect(result.prsIngested).toBe(0);
    expect(result.prsUpdated).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.state).toBe("merged");
    expect(row.mergedAt).toEqual(mergedAt);
  });

  test("updates a stored pull request when its first review arrives", async () => {
    await ingest(organization([pullRequest(1)])).run();

    const reviewedAt = hoursAgo(1);
    const result = await ingest(
      organization([pullRequest(1)], {
        threads: {
          1: [
            createThread({
              publishedDate: reviewedAt,
              comments: [createComment({ publishedDate: reviewedAt })],
            }),
          ],
        },
      }),
    ).run();

    expect(result.prsUpdated).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.firstReviewAt).toEqual(reviewedAt);
  });

  test("stores a pull request without review times when its threads cannot be read", async () => {
    const { run } = ingest(
      organization([pullRequest(1), pullRequest(2)], {
        beforeCall: ({ method, args }) => {
          if (method === "getThreads" && args[1] === 2) {
            throw new Error("404 Not Found");
          }
        },
      }),
    );

    const result = await run();

    expect(result.prsIngested).toBe(2);
    expect(result.enrichmentErrors).toBe(1);
    expect(await db.$count(pullRequests)).toBe(2);
  });

  test("keeps stored review times and size when a later enrichment fails", async () => {
    const reviewedAt = hoursAgo(40);
    const org = organization([pullRequest(1)], {
      threads: {
        1: [
          createThread({
            publishedDate: reviewedAt,
            comments: [createComment({ publishedDate: reviewedAt })],
          }),
        ],
      },
      changedFiles: { 1: 6 },
    });
    await ingest(org).run();

    const result = await ingest({
      ...org,
      beforeCall: ({ method }) => {
        if (method === "getThreads") throw new Error("404 Not Found");
      },
    }).run();

    expect(result.enrichmentErrors).toBe(1);
    expect(result.prsUpdated).toBe(0);
    const [row] = await db.select().from(pullRequests);
    expect(row.firstReviewAt).toEqual(reviewedAt);
    expect(row.changedFiles).toBe(6);
  });

  test("still records a merge when the enrichment of that run fails", async () => {
    const reviewedAt = hoursAgo(40);
    const threads = {
      1: [
        createThread({
          publishedDate: reviewedAt,
          comments: [createComment({ publishedDate: reviewedAt })],
        }),
      ],
    };
    await ingest(organization([pullRequest(1)], { threads })).run();

    const mergedAt = hoursAgo(2);
    const result = await ingest(
      organization(
        [
          pullRequest(1, {
            status: PullRequestStatus.Completed,
            closedDate: mergedAt,
          }),
        ],
        {
          threads,
          beforeCall: ({ method }) => {
            if (method === "getPullRequestIterations") {
              throw new Error("503 Service Unavailable");
            }
          },
        },
      ),
    ).run();

    expect(result.prsUpdated).toBe(1);
    const [row] = await db.select().from(pullRequests);
    expect(row.state).toBe("merged");
    expect(row.mergedAt).toEqual(mergedAt);
    expect(row.firstReviewAt).toEqual(reviewedAt);
    expect(row.changedFiles).toBe(3);
  });

  test("retries a listing that fails with a server error", async () => {
    let failures = 2;
    const { run, callsTo } = ingest(
      organization([pullRequest(1)], {
        beforeCall: ({ method }) => {
          if (method === "getPullRequests" && failures-- > 0) {
            throw new Error("502 Bad Gateway");
          }
        },
      }),
    );

    const result = await run();

    expect(result.success).toBe(true);
    expect(result.prsIngested).toBe(1);
    expect(callsTo("getPullRequests")).toHaveLength(3);
  });

  test("reports a repository it cannot read and still ingests the others", async () => {
    const { run } = ingest({
      projects: [
        {
          name: "project-a",
          repos: [
            { id: "r1", name: "api", pullRequests: [pullRequest(1)] },
            { id: "r2", name: "locked", pullRequests: [pullRequest(2)] },
          ],
        },
      ],
      beforeCall: ({ method, args }) => {
        if (method === "getPullRequests" && args[0] === "r2") {
          throw new Error("403 Forbidden");
        }
      },
    });

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.prsIngested).toBe(1);
    expect(result.errors).toEqual([
      {
        project: "project-a",
        message: "Failed to fetch pull requests for repository locked",
        error: "403 Forbidden",
      },
    ]);
  });

  test("reports a project whose repositories cannot be listed and still ingests the others", async () => {
    const { run } = ingest({
      projects: [
        { name: "locked", repos: [] },
        {
          name: "project-b",
          repos: [{ id: "r3", name: "jobs", pullRequests: [pullRequest(3)] }],
        },
      ],
      beforeCall: ({ method, args }) => {
        if (method === "getRepositories" && args[0] === "locked") {
          throw new Error("403 Forbidden");
        }
      },
    });

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.prsIngested).toBe(1);
    expect(result.errors).toEqual([
      {
        project: "locked",
        message: "Failed to fetch pull requests for project locked",
        error: "403 Forbidden",
      },
    ]);
  });

  test("reports a pull request it cannot store and keeps the rest", async () => {
    const { run } = ingest(
      organization([
        pullRequest(1),
        pullRequest(2, { creationDate: new Date("not a date") }),
        pullRequest(3),
      ]),
    );

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.prsIngested).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      project: "project-a",
      message: "Failed to process pull request 2",
    });
  });

  test("skips a repository that has no id", async () => {
    const { run, callsTo } = ingest({
      projects: [
        {
          name: "project-a",
          repos: [{ name: "broken", pullRequests: [pullRequest(1)] }],
        },
      ],
    });

    const result = await run();

    expect(result.success).toBe(true);
    expect(result.prsIngested).toBe(0);
    expect(callsTo("getPullRequests")).toHaveLength(0);
  });

  test("skips excluded projects without calling the API for them", async () => {
    const { run, callsTo } = ingest(
      {
        projects: [
          {
            name: "project-a",
            repos: [{ id: "r1", name: "api", pullRequests: [pullRequest(1)] }],
          },
          {
            name: "archived",
            repos: [{ id: "r2", name: "old", pullRequests: [pullRequest(2)] }],
          },
        ],
      },
      { ...TEST_CONFIG, excludeProjects: ["archived"] },
    );

    const result = await run();

    expect(result.projectsProcessed).toBe(1);
    expect(callsTo("getRepositories").map((call) => call.args[0])).toEqual([
      "project-a",
    ]);
  });

  test("reports failure when the project list cannot be read", async () => {
    const { run } = ingest(
      organization([pullRequest(1)], {
        beforeCall: ({ method }) => {
          if (method === "getProjects") throw new Error("401 Unauthorized");
        },
      }),
    );

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.errors).toEqual([
      {
        message: "Pull request ingestion could not start",
        error: "401 Unauthorized",
      },
    ]);
    expect(await db.$count(pullRequests)).toBe(0);
  });
});
