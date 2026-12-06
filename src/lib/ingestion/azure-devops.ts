/**
 * Pull request ingestion from Azure DevOps.
 *
 * For every project in the organization: list repositories, page through
 * the pull requests created in the last 90 days, fetch review timestamps and
 * size for each one that can still change, and upsert the result.
 *
 * A failure in one repository, pull request or project is recorded and the
 * run continues with the rest.
 */

import {
  type GitPullRequest,
  PullRequestStatus,
  PullRequestTimeRangeType,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { and, eq, gt, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { pullRequests } from "@/lib/db/schema";
import {
  callApi,
  createIngestionContext,
  describeError,
  discoverProjects,
  inBatches,
} from "./azure-devops-client";
import { deriveDeployments } from "./deployments";
import {
  enrichPullRequest,
  type TransformedPullRequest,
  transformPullRequest,
} from "./transformers/transform-pr";
import {
  INGESTION_WINDOW_DAYS,
  type IngestionContext,
  type IngestionError,
  type IngestionResult,
  type ProjectIngestionResult,
} from "./types";

export type { IngestionResult };

const PAGE_SIZE = 100;
const REPO_CONCURRENCY = 10;
const PROJECT_CONCURRENCY = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================================================
// Fetching
// ============================================================================

interface FetchedPullRequests {
  prs: GitPullRequest[];
  errors: IngestionError[];
}

async function fetchPullRequestsForProject(
  context: IngestionContext,
  projectName: string,
): Promise<FetchedPullRequests> {
  const gitApi = await context.connection.getGitApi();
  const since = new Date(
    context.now.getTime() - INGESTION_WINDOW_DAYS * DAY_MS,
  );
  const prs: GitPullRequest[] = [];
  const errors: IngestionError[] = [];

  const repos = await callApi(
    context,
    `list repositories in ${projectName}`,
    () => gitApi.getRepositories(projectName),
  );

  await inBatches(repos, REPO_CONCURRENCY, async (repo) => {
    const repoId = repo.id;
    if (!repoId || !repo.name) return;

    try {
      for (let skip = 0; ; skip += PAGE_SIZE) {
        const page = await callApi(
          context,
          `list pull requests in ${projectName}/${repo.name}`,
          () =>
            gitApi.getPullRequests(
              repoId,
              {
                status: PullRequestStatus.All,
                minTime: since,
                queryTimeRangeType: PullRequestTimeRangeType.Created,
              },
              projectName,
              undefined, // maxCommentLength
              skip,
              PAGE_SIZE,
            ),
        );
        prs.push(...page);
        if (page.length < PAGE_SIZE) break;
      }
    } catch (error) {
      // One unreadable repository should not lose the rest of the project
      errors.push({
        message: `Failed to fetch pull requests for repository ${repo.name}`,
        error: describeError(error),
      });
    }
  });

  return { prs, errors };
}

// ============================================================================
// Upsert
// ============================================================================

/**
 * Inserts a pull request, or updates it when the source has changed or
 * review timestamps or size have become available. Re-running ingestion over
 * the same data writes nothing.
 *
 * @param enriched - Whether this run fetched the review timestamps and size.
 *   When it could not, the stored values are kept: a failed call must not
 *   erase what an earlier run learned.
 */
async function upsertPullRequest(
  prData: TransformedPullRequest,
  enriched: boolean,
): Promise<"inserted" | "updated" | "skipped"> {
  const identity = and(
    eq(pullRequests.prNumber, prData.prNumber),
    eq(pullRequests.repoName, prData.repoName),
    eq(pullRequests.projectName, prData.projectName),
  );

  const [existing] = await db
    .select()
    .from(pullRequests)
    .where(identity)
    .limit(1);

  if (!existing) {
    await db.insert(pullRequests).values(prData);
    return "inserted";
  }

  const hasNewData =
    enriched &&
    ((prData.firstReviewAt !== null && existing.firstReviewAt === null) ||
      (prData.approvedAt !== null && existing.approvedAt === null) ||
      prData.changedFiles !== existing.changedFiles);

  if (prData.updatedAt > existing.updatedAt || hasNewData) {
    const {
      firstReviewAt: _firstReviewAt,
      approvedAt: _approvedAt,
      changedFiles: _changedFiles,
      ...fromListing
    } = prData;
    await db
      .update(pullRequests)
      .set(enriched ? prData : fromListing)
      .where(identity);
    return "updated";
  }

  return "skipped";
}

/**
 * Stored pull requests of a project that are closed and have a size, keyed
 * by repository and number, with the update time they were stored at.
 */
async function loadSettledPullRequests(
  projectName: string,
): Promise<Map<string, Date>> {
  const rows = await db
    .select({
      repoName: pullRequests.repoName,
      prNumber: pullRequests.prNumber,
      updatedAt: pullRequests.updatedAt,
    })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.projectName, projectName),
        inArray(pullRequests.state, ["merged", "closed"]),
        gt(pullRequests.changedFiles, 0),
      ),
    );

  return new Map(
    rows.map((row) => [`${row.repoName}#${row.prNumber}`, row.updatedAt]),
  );
}

// ============================================================================
// Project-Level Ingestion
// ============================================================================

async function ingestProjectPRs(
  context: IngestionContext,
  projectName: string,
): Promise<ProjectIngestionResult> {
  const result: ProjectIngestionResult = {
    projectName,
    prsIngested: 0,
    prsUpdated: 0,
    prsEnriched: 0,
    prsWithReviews: 0,
    prsWithApprovals: 0,
    prsUnchanged: 0,
    enrichmentErrors: 0,
    errors: [],
  };

  let prs: GitPullRequest[];
  try {
    const fetched = await fetchPullRequestsForProject(context, projectName);
    prs = fetched.prs;
    result.errors.push(...fetched.errors);
  } catch (error) {
    result.errors.push({
      message: `Failed to fetch pull requests for project ${projectName}`,
      error: describeError(error),
    });
    return result;
  }

  const settled = await loadSettledPullRequests(projectName);

  for (const pr of prs) {
    try {
      const prData = transformPullRequest(pr, projectName, context.config.org);

      // A pull request that was stored after it closed, with its size, will
      // not change again. Skipping it saves four API calls per pull request
      // on every run after the first.
      const settledAt = settled.get(`${prData.repoName}#${prData.prNumber}`);
      if (settledAt !== undefined && prData.updatedAt <= settledAt) {
        result.prsUnchanged++;
        continue;
      }

      let enriched = false;
      try {
        const extra = await enrichPullRequest(context, pr, projectName);
        enriched = true;
        prData.firstReviewAt = extra.firstReviewAt;
        prData.approvedAt = extra.approvedAt;
        prData.changedFiles = extra.changedFiles;

        if (extra.firstReviewAt !== null || extra.approvedAt !== null) {
          result.prsEnriched++;
        }
        if (extra.firstReviewAt !== null) result.prsWithReviews++;
        if (extra.approvedAt !== null) result.prsWithApprovals++;
      } catch {
        // The pull request is still worth storing without the extra fields.
        // It is not settled, so the next run tries again.
        result.enrichmentErrors++;
      }

      const action = await upsertPullRequest(prData, enriched);
      if (action === "inserted") result.prsIngested++;
      if (action === "updated") result.prsUpdated++;
    } catch (error) {
      result.errors.push({
        message: `Failed to process pull request ${pr.pullRequestId}`,
        error: describeError(error),
      });
    }
  }

  console.log(
    `[PR Ingestion] ${projectName}: ${result.prsIngested} inserted, ${result.prsUpdated} updated, ${result.prsWithReviews} with a review, ${result.enrichmentErrors} enrichment errors, ${result.errors.length} errors`,
  );

  return result;
}

// ============================================================================
// Entry Point
// ============================================================================

/**
 * Ingests pull requests for every project in the organization.
 *
 * @param overrides - Replace the connection, config or clock. Used by tests.
 */
export async function ingestPullRequests(
  overrides: Partial<IngestionContext> = {},
): Promise<IngestionResult> {
  const result: IngestionResult = {
    success: true,
    projectsProcessed: 0,
    prsIngested: 0,
    prsUpdated: 0,
    prsEnriched: 0,
    prsWithReviews: 0,
    prsWithApprovals: 0,
    prsUnchanged: 0,
    enrichmentErrors: 0,
    errors: [],
  };

  try {
    const context = await createIngestionContext(overrides);
    const projects = await callApi(context, "list projects", () =>
      discoverProjects(context.connection, context.config.excludeProjects),
    );

    await inBatches(projects, PROJECT_CONCURRENCY, async (project) => {
      const projectResult = await ingestProjectPRs(
        context,
        project.name ?? "Unknown",
      );

      result.projectsProcessed++;
      result.prsIngested += projectResult.prsIngested;
      result.prsUpdated += projectResult.prsUpdated;
      result.prsEnriched += projectResult.prsEnriched;
      result.prsWithReviews += projectResult.prsWithReviews;
      result.prsWithApprovals += projectResult.prsWithApprovals;
      result.prsUnchanged += projectResult.prsUnchanged;
      result.enrichmentErrors += projectResult.enrichmentErrors;
      for (const error of projectResult.errors) {
        result.errors.push({ project: projectResult.projectName, ...error });
      }
    });

    // Newly merged pull requests may belong to deployments already stored
    result.deployments = await deriveDeployments(context.config.deployment);
  } catch (error) {
    result.errors.push({
      message: "Pull request ingestion could not start",
      error: describeError(error),
    });
    console.error("[PR Ingestion] Fatal error:", describeError(error));
  }

  result.success = result.errors.length === 0;
  return result;
}
