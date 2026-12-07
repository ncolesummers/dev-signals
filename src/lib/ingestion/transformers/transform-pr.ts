/**
 * Pull Request Transformer
 *
 * Transforms Azure DevOps PR API responses into database schema format.
 * Includes review timestamp enrichment logic.
 */

import type { IGitApi } from "azure-devops-node-api/GitApi";
import type { IdentityRef } from "azure-devops-node-api/interfaces/common/VSSInterfaces";
import {
  CommentType,
  type GitPullRequest,
  type GitPullRequestChange,
  type GitPullRequestCommentThread,
  type IdentityRefWithVote,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { callApi } from "../azure-devops-client";
import type { IngestionContext } from "../types";

// ============================================================================
// Type Definitions
// ============================================================================

/**
 * Transformed PR data ready for database insertion
 */
export interface TransformedPullRequest {
  prNumber: number;
  repoName: string;
  orgName: string;
  projectName: string;
  title: string;
  author: string;
  state: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  mergedAt: Date | null;
  firstReviewAt: Date | null;
  approvedAt: Date | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: string[];
  isDraft: boolean;
  baseBranch: string;
  headBranch: string | null;
}

/**
 * Fields that need extra API calls per pull request
 */
export interface PullRequestEnrichment {
  firstReviewAt: Date | null;
  approvedAt: Date | null;
  /** 0 when the size is not known */
  changedFiles: number;
}

// ============================================================================
// Review Timestamp Calculation
// ============================================================================

const VOTE_APPROVED = 10;

/**
 * Reads the vote recorded by a system "vote update" thread.
 *
 * When a reviewer votes, Azure DevOps adds a system thread whose properties
 * carry the vote. The property bag is untyped in the SDK, so this reads it
 * defensively and returns null for anything that is not a vote thread.
 */
function voteOf(thread: GitPullRequestCommentThread): number | null {
  const properties = thread.properties as
    | Record<string, { $value?: unknown } | undefined>
    | undefined;
  if (properties?.CodeReviewThreadType?.$value !== "VoteUpdate") return null;

  const vote = Number(properties.CodeReviewVoteResult?.$value);
  return Number.isFinite(vote) ? vote : null;
}

/**
 * The time of the first comment in a thread written by a person other than
 * the pull request's author, or null if there is none.
 */
function firstReviewerCommentAt(
  thread: GitPullRequestCommentThread,
  author?: IdentityRef,
): Date | null {
  const times = (thread.comments ?? [])
    .filter(
      (comment) =>
        !comment.isDeleted &&
        comment.commentType !== CommentType.System &&
        !(author?.id && comment.author?.id === author.id),
    )
    .map((comment) => comment.publishedDate ?? thread.publishedDate)
    .filter((time): time is Date => time !== undefined);

  return earliest(times);
}

function earliest(times: Date[]): Date | null {
  if (times.length === 0) return null;
  return new Date(Math.min(...times.map((time) => time.getTime())));
}

/**
 * Calculate first review timestamp from PR comment threads
 *
 * A review is the first thing a reviewer does: a comment from someone other
 * than the author, or a vote. System messages (reviewer added, policy
 * status, new push) and the author's own comments do not count, because
 * they would make the wait look shorter than it was.
 *
 * @param threads - Array of PR comment threads
 * @param author - The pull request's author. When omitted, comments from
 *   anyone count.
 * @returns Earliest review timestamp or null if no reviews found
 */
export function calculateFirstReviewAt(
  threads: GitPullRequestCommentThread[],
  author?: IdentityRef,
): Date | null {
  const times: Date[] = [];

  for (const thread of threads) {
    if (thread.isDeleted) continue;

    const vote = voteOf(thread);
    if (vote !== null) {
      // A vote of 0 is a reset, not a review
      if (vote !== 0 && thread.publishedDate) times.push(thread.publishedDate);
      continue;
    }

    const commentAt = firstReviewerCommentAt(thread, author);
    if (commentAt) times.push(commentAt);
  }

  return earliest(times);
}

/**
 * Calculate approval timestamp from PR reviewers and threads
 *
 * Uses the time of the earliest approving vote when the threads include vote
 * updates. Otherwise it falls back to an approximation: the earliest comment
 * thread that a reviewer who currently has an approving vote took part in.
 *
 * @param reviewers - Array of PR reviewers with votes
 * @param threads - Array of PR comment threads
 * @returns Earliest approval timestamp or null if no approvals found
 */
export function calculateApprovedAt(
  reviewers: IdentityRefWithVote[],
  threads: GitPullRequestCommentThread[],
): Date | null {
  const approvers = reviewers.filter((r) => r.vote === VOTE_APPROVED);
  if (approvers.length === 0) return null;

  const liveThreads = threads.filter((thread) => !thread.isDeleted);

  const approvalVotes = liveThreads
    .filter((thread) => voteOf(thread) === VOTE_APPROVED)
    .map((thread) => thread.publishedDate)
    .filter((time): time is Date => time !== undefined);
  if (approvalVotes.length > 0) return earliest(approvalVotes);

  const approverThreads = liveThreads
    .filter(
      (thread) =>
        voteOf(thread) === null &&
        thread.publishedDate !== undefined &&
        (thread.comments ?? []).some((comment) =>
          approvers.some(
            (approver) =>
              comment.author !== undefined &&
              ((approver.id !== undefined &&
                comment.author.id === approver.id) ||
                (approver.uniqueName !== undefined &&
                  comment.author.uniqueName === approver.uniqueName) ||
                (approver.displayName !== undefined &&
                  comment.author.displayName === approver.displayName)),
          ),
        ),
    )
    .map((thread) => thread.publishedDate as Date);

  return earliest(approverThreads);
}

// ============================================================================
// Size
// ============================================================================

/** Stop counting changed files here. Anything this large is XL many times over. */
export const MAX_COUNTED_FILES = 1000;
const CHANGES_PAGE_SIZE = 100;

/**
 * Number of files in a list of pull request changes.
 *
 * Folder entries are skipped, and a file is counted once however many
 * entries mention it.
 */
export function countChangedFiles(entries: GitPullRequestChange[]): number {
  const paths = new Set<string>();
  let unnamed = 0;
  for (const entry of entries) {
    if (entry.item?.isFolder) continue;
    const path = entry.item?.path ?? entry.originalPath;
    if (path) paths.add(path);
    else unnamed++;
  }
  return paths.size + unnamed;
}

/**
 * Counts the files a pull request changes, from its latest iteration.
 *
 * An iteration is one push to the pull request. The changes of the latest
 * iteration are the whole difference from the target branch, which is what
 * a reviewer sees.
 */
async function fetchChangedFileCount(
  context: IngestionContext,
  gitApi: IGitApi,
  repoId: string,
  prId: number,
  projectName: string,
): Promise<number> {
  const iterations = await callApi(
    context,
    `list iterations for pull request ${prId}`,
    () => gitApi.getPullRequestIterations(repoId, prId, projectName),
  );
  const latest = Math.max(0, ...iterations.map((i) => i.id ?? 0));
  if (latest === 0) return 0;

  const entries: GitPullRequestChange[] = [];
  let skip = 0;
  while (entries.length < MAX_COUNTED_FILES) {
    const from = skip;
    const page = await callApi(
      context,
      `list changes for pull request ${prId}`,
      () =>
        gitApi.getPullRequestIterationChanges(
          repoId,
          prId,
          latest,
          projectName,
          CHANGES_PAGE_SIZE,
          from,
        ),
    );
    entries.push(...(page.changeEntries ?? []));
    // The response says where the next page starts, and 0 when there is none
    if (!page.nextSkip || page.nextSkip <= skip) break;
    skip = page.nextSkip;
  }

  return Math.min(countChangedFiles(entries), MAX_COUNTED_FILES);
}

// ============================================================================
// Enrichment
// ============================================================================

/**
 * Fetch what the pull request listing does not include: review timestamps,
 * from threads and reviewers, and size, from the latest iteration.
 *
 * @throws If an API call fails after retries. The caller decides whether to
 *   store the pull request without these fields.
 */
export async function enrichPullRequest(
  context: IngestionContext,
  pr: GitPullRequest,
  projectName: string,
): Promise<PullRequestEnrichment> {
  const repoId = pr.repository?.id;
  const prId = pr.pullRequestId;
  if (!repoId || !prId) {
    return { firstReviewAt: null, approvedAt: null, changedFiles: 0 };
  }

  const gitApi = await context.connection.getGitApi();
  const [threads, reviewers, changedFiles] = await Promise.all([
    callApi(context, `list threads for pull request ${prId}`, () =>
      gitApi.getThreads(repoId, prId, projectName),
    ),
    callApi(context, `list reviewers for pull request ${prId}`, () =>
      gitApi.getPullRequestReviewers(repoId, prId, projectName),
    ),
    fetchChangedFileCount(context, gitApi, repoId, prId, projectName),
  ]);

  return {
    firstReviewAt: calculateFirstReviewAt(threads, pr.createdBy),
    approvedAt: calculateApprovedAt(reviewers, threads),
    changedFiles,
  };
}

// ============================================================================
// Data Transformation
// ============================================================================

/**
 * Transform Azure DevOps PR into database schema format
 *
 * Maps Azure DevOps GitPullRequest to the database pull_requests table schema.
 * Note: This does not include review timestamp enrichment - call enrichPullRequests
 * separately to populate firstReviewAt and approvedAt.
 *
 * @param pr - Azure DevOps pull request object
 * @param projectName - Name of the project containing the PR
 * @param orgName - Name of the Azure DevOps organization
 * @returns Transformed PR data ready for database insertion
 */
export function transformPullRequest(
  pr: GitPullRequest,
  projectName: string,
  orgName: string,
): TransformedPullRequest {
  // Extract repository name from repository object
  const repoName = pr.repository?.name || "unknown";

  // Map PR status to state
  // Azure DevOps PullRequestStatus enum: 0=notSet, 1=active, 2=abandoned, 3=completed
  let state = "open";
  if (pr.status === 3) {
    // Completed
    state = "merged";
  } else if (pr.status === 2) {
    // Abandoned
    state = "closed";
  }

  // Azure DevOps does not report lines added or deleted. Size is the number
  // of files changed, which enrichment fills in.
  const additions = 0;
  const deletions = 0;
  const changedFiles = 0;

  // Extract labels from PR (if available)
  const labels: string[] = pr.labels?.map((label) => label.name || "") || [];

  // Determine if PR is draft
  const isDraft = pr.isDraft || false;

  // Extract branch names
  const baseBranch = pr.targetRefName?.replace("refs/heads/", "") || "main";
  const headBranch = pr.sourceRefName?.replace("refs/heads/", "") || null;

  // Map timestamps
  const createdAt = pr.creationDate ? new Date(pr.creationDate) : new Date();

  // FIX: Use creationDate as fallback instead of new Date() to avoid creating fresh timestamps
  // This ensures the smart merge logic works correctly by comparing actual PR update times
  const updatedAt = pr.closedDate
    ? new Date(pr.closedDate)
    : new Date(pr.creationDate || new Date());

  const closedAt = pr.closedDate ? new Date(pr.closedDate) : null;

  // mergedAt approximation: use closedDate when status=3 (completed)
  const mergedAt =
    pr.status === 3 && pr.closedDate ? new Date(pr.closedDate) : null;

  // Review timestamps not available in basic API (deferred to enrichment)
  const firstReviewAt = null;
  const approvedAt = null;

  return {
    prNumber: pr.pullRequestId || 0,
    repoName,
    orgName,
    projectName,
    title: pr.title || "Untitled PR",
    author: pr.createdBy?.displayName || "Unknown",
    state,
    createdAt,
    updatedAt,
    closedAt,
    mergedAt,
    firstReviewAt,
    approvedAt,
    additions,
    deletions,
    changedFiles,
    labels,
    isDraft,
    baseBranch,
    headBranch,
  };
}
