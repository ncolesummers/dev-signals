/**
 * Synthetic Azure DevOps data for demo mode.
 *
 * Everything here is invented: the organization, the projects, the
 * repositories and the people. Nothing is copied from a real system.
 *
 * The generator produces objects in the shape the Azure DevOps REST API
 * returns (pull requests, comment threads, reviewers, builds) rather than
 * database rows. The seeder then pushes them through the same transformers
 * the real ingestion uses, so the demo can only show what real ingestion
 * could produce.
 *
 * Output is deterministic for a given seed and calendar day. Timestamps are
 * laid out relative to `now`, so the demo always has data up to today.
 */

import { en, Faker } from "@faker-js/faker";
import type { Build } from "azure-devops-node-api/interfaces/BuildInterfaces";
import type {
  GitPullRequest,
  GitPullRequestChange,
  GitPullRequestCommentThread,
  IdentityRefWithVote,
} from "azure-devops-node-api/interfaces/GitInterfaces";

export const DEMO_ORG = "demo-org";

/** Days of history to generate, matching the real ingestion window. */
export const DEMO_HISTORY_DAYS = 90;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Azure DevOps enum values used by the transformers
const PR_ACTIVE = 1;
const PR_ABANDONED = 2;
const PR_COMPLETED = 3;
const BUILD_IN_PROGRESS = 1;
const BUILD_COMPLETED = 2;
const RESULT_SUCCEEDED = 2;
const RESULT_FAILED = 8;
const VOTE_APPROVED = 10;
const COMMENT_SYSTEM = 3;
const MAX_DEMO_FILES = 80;

// Ids are derived from the calendar day, so they do not depend on `now`
const ID_EPOCH = Date.UTC(2024, 0, 1);
const PR_IDS_PER_SLOT = 12;
const BUILD_IDS_PER_SLOT = 200;

export interface DemoProjectProfile {
  name: string;
  repos: string[];
  /** Typical pull requests opened per week. */
  prsPerWeek: number;
  /** Median hours from open to merge. */
  cycleMedianHours: number;
  /** Median hours from open to first review. */
  reviewMedianHours: number;
  /** Median number of files a pull request changes. */
  filesMedian: number;
  /** Share of pipeline runs that fail for a real reason. */
  buildFailureRate: number;
  /** Share of pipeline runs that fail, then pass on a retry of the same commit. */
  flakyRate: number;
  /** Typical production deployments per week. */
  deploysPerWeek: number;
  /** Share of production deployments that fail. */
  deployFailureRate: number;
  /** Median hours from a failed deployment to the one that fixes it. */
  recoveryMedianHours: number;
}

/**
 * Three invented teams with deliberately different delivery habits, so the
 * dashboard has something to compare.
 */
export const DEMO_PROJECTS: DemoProjectProfile[] = [
  {
    name: "storefront",
    repos: ["storefront-web", "storefront-api"],
    prsPerWeek: 16,
    cycleMedianHours: 5,
    reviewMedianHours: 1.2,
    filesMedian: 3,
    buildFailureRate: 0.07,
    flakyRate: 0.03,
    deploysPerWeek: 7,
    deployFailureRate: 0.06,
    recoveryMedianHours: 0.5,
  },
  {
    name: "payments",
    repos: ["payments-service", "ledger"],
    prsPerWeek: 11,
    cycleMedianHours: 16,
    reviewMedianHours: 4,
    filesMedian: 5,
    buildFailureRate: 0.1,
    flakyRate: 0.05,
    deploysPerWeek: 4,
    deployFailureRate: 0.12,
    recoveryMedianHours: 1.5,
  },
  {
    name: "data-platform",
    repos: ["pipelines", "warehouse-models"],
    prsPerWeek: 7,
    cycleMedianHours: 34,
    reviewMedianHours: 9,
    filesMedian: 8,
    buildFailureRate: 0.14,
    flakyRate: 0.08,
    deploysPerWeek: 2,
    deployFailureRate: 0.18,
    recoveryMedianHours: 4,
  },
];

/** Placeholder identities. Deliberately not realistic names. */
const ENGINEERS = Array.from({ length: 14 }, (_, i) => {
  const n = String(i + 1).padStart(2, "0");
  return {
    id: `00000000-0000-4000-8000-0000000000${n}`,
    displayName: `Demo Engineer ${n}`,
    uniqueName: `engineer-${n}@demo-org.example`,
  };
});

const TITLE_VERBS = [
  "Add",
  "Fix",
  "Refactor",
  "Remove",
  "Update",
  "Speed up",
  "Simplify",
  "Document",
];

const TITLE_SUBJECTS = [
  "retry handling",
  "pagination",
  "input validation",
  "cache invalidation",
  "error messages",
  "request timeouts",
  "feature flag cleanup",
  "date parsing",
  "empty states",
  "audit logging",
  "schema migration",
  "rate limiting",
  "search filters",
  "background job scheduling",
];

export interface DemoPullRequest {
  projectName: string;
  pr: GitPullRequest;
  threads: GitPullRequestCommentThread[];
  reviewers: IdentityRefWithVote[];
  /** Changes in the pull request's latest iteration, one entry per file */
  changes: GitPullRequestChange[];
}

export interface DemoBuild {
  projectName: string;
  build: Build;
}

export interface DemoDataset {
  org: string;
  pullRequests: DemoPullRequest[];
  /** Includes runs of each repository's deploy pipeline */
  builds: DemoBuild[];
}

export interface DemoDatasetOptions {
  /** The moment the demo is "running at". Nothing is generated after it. */
  now: Date;
  /**
   * Seed for the random generator. Each day of each project is generated
   * from its own seed, so a given day's events are the same whenever the
   * demo runs. `now` only decides what has happened yet.
   */
  seed?: number;
}

/**
 * How much slower than its profile a team was `weeksAgo` weeks before now.
 *
 * Teams improve gradually over the window, with one rough week in the middle
 * (a release freeze) so trend charts have a visible feature.
 */
export function slowdownFactor(weeksAgo: number): number {
  const gradual = 1 + Math.min(Math.max(weeksAgo, 0), 13) * 0.035;
  const roughWeek = weeksAgo === 5 ? 1.9 : 1;
  return gradual * roughWeek;
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function isWeekend(date: Date): boolean {
  const day = date.getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Generates the full synthetic dataset.
 */
export function generateDemoDataset({
  now,
  seed = 20250108,
}: DemoDatasetOptions): DemoDataset {
  const faker = new Faker({ locale: [en] });
  faker.seed(seed);

  const chance = (probability: number) =>
    faker.number.float({ min: 0, max: 1 }) < probability;

  /** Log-normal sample: right-skewed, like real durations and sizes. */
  const durationHours = (median: number, sigma = 0.9) => {
    const u1 = faker.number.float({ min: 1e-9, max: 1 });
    const u2 = faker.number.float({ min: 0, max: 1 });
    const standardNormal =
      Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return median * Math.exp(sigma * standardNormal);
  };

  /** Small non-negative integer scattered around `mean`. */
  const countAround = (mean: number) => {
    const whole = Math.floor(mean);
    const base = whole + (chance(mean - whole) ? 1 : 0);
    return Math.max(0, base + faker.number.int({ min: -1, max: 1 }));
  };

  const today = startOfUtcDay(now);
  const pullRequests: DemoPullRequest[] = [];
  const builds: DemoBuild[] = [];

  // Reassigned at the start of every project day
  let nextPrId = 0;
  let nextBuildId = 0;

  const addBuild = (
    project: DemoProjectProfile,
    repo: string,
    pipeline: string,
    branch: string,
    commitSha: string,
    startedAt: Date,
    outcome: "success" | "failure",
  ): Date => {
    const finishedAt = new Date(
      startedAt.getTime() + faker.number.int({ min: 4, max: 18 }) * 60 * 1000,
    );
    const id = nextBuildId++;
    // Nothing is recorded for a run that has not started. One that has
    // started but would finish after `now` is still running.
    if (startedAt > now) return finishedAt;
    const finished = finishedAt <= now;
    builds.push({
      projectName: project.name,
      build: {
        id,
        buildNumber: `${startedAt.toISOString().slice(0, 10).replaceAll("-", "")}.${id % 100}`,
        definition: { name: pipeline },
        repository: { name: repo },
        queueTime: startedAt,
        sourceBranch: branch,
        sourceVersion: commitSha,
        status: finished ? BUILD_COMPLETED : BUILD_IN_PROGRESS,
        result: finished
          ? outcome === "success"
            ? RESULT_SUCCEEDED
            : RESULT_FAILED
          : undefined,
        startTime: startedAt,
        finishTime: finished ? finishedAt : undefined,
      },
    });
    return finishedAt;
  };

  /**
   * One push to a branch: a pipeline run that may pass, fail for real, or
   * fail and then pass when retried on the same commit (flaky).
   */
  const addValidationRuns = (
    project: DemoProjectProfile,
    repo: string,
    pipeline: string,
    branch: string,
    startedAt: Date,
    weeksAgo: number,
  ) => {
    const pressure = weeksAgo === 5 ? 1.8 : 1;
    const commitSha = faker.git.commitSha();
    if (chance(project.flakyRate * pressure)) {
      const failedAt = addBuild(
        project,
        repo,
        pipeline,
        branch,
        commitSha,
        startedAt,
        "failure",
      );
      const retryAt = new Date(
        failedAt.getTime() + faker.number.int({ min: 2, max: 25 }) * 60 * 1000,
      );
      addBuild(project, repo, pipeline, branch, commitSha, retryAt, "success");
      return;
    }
    if (chance(project.buildFailureRate * pressure)) {
      const failedAt = addBuild(
        project,
        repo,
        pipeline,
        branch,
        commitSha,
        startedAt,
        "failure",
      );
      // The fix is a new commit, so this is an honest failure, not a flake
      const fixAt = new Date(
        failedAt.getTime() +
          faker.number.int({ min: 20, max: 120 }) * 60 * 1000,
      );
      addBuild(
        project,
        repo,
        pipeline,
        branch,
        faker.git.commitSha(),
        fixAt,
        "success",
      );
      return;
    }
    addBuild(project, repo, pipeline, branch, commitSha, startedAt, "success");
  };

  for (let daysAgo = DEMO_HISTORY_DAYS; daysAgo >= 0; daysAgo--) {
    const day = new Date(today.getTime() - daysAgo * DAY);
    if (isWeekend(day)) continue;
    const weeksAgo = Math.floor(daysAgo / 7);
    const slowdown = slowdownFactor(weeksAgo);

    const dayNumber = Math.round((day.getTime() - ID_EPOCH) / DAY);

    for (const [projectIndex, project] of DEMO_PROJECTS.entries()) {
      // Every random draw below happens whatever `now` is. Only whether a
      // record is kept depends on `now`, so the day comes out the same.
      const slot = dayNumber * DEMO_PROJECTS.length + projectIndex;
      faker.seed(seed + slot);
      nextPrId = 1000 + slot * PR_IDS_PER_SLOT;
      nextBuildId = 50000 + slot * BUILD_IDS_PER_SLOT;

      // Pull requests opened this day
      const opened = countAround(project.prsPerWeek / 5);
      for (let i = 0; i < opened; i++) {
        const createdAt = new Date(
          day.getTime() +
            faker.number.int({ min: 8 * 60, max: 17 * 60 + 30 }) * 60 * 1000,
        );
        const repo = faker.helpers.arrayElement(project.repos);
        const author = faker.helpers.arrayElement(ENGINEERS);
        const reviewer = faker.helpers.arrayElement(
          ENGINEERS.filter((engineer) => engineer.id !== author.id),
        );
        const prId = nextPrId++;
        const isDraft = chance(0.04);
        const abandoned = !isDraft && chance(0.05);

        const cycleHours = durationHours(
          project.cycleMedianHours * slowdown,
          0.95,
        );
        // A review, when there is one, lands somewhere before the close
        const reviewHours = Math.min(
          durationHours(project.reviewMedianHours * slowdown, 0.85),
          cycleHours * 0.9,
        );
        const reviewed = !isDraft && chance(0.88);
        // The approving vote comes some way between the review and the close
        const approvalHours =
          reviewHours +
          (cycleHours - reviewHours) * faker.number.float({ min: 0.1, max: 1 });

        const closedAt = new Date(createdAt.getTime() + cycleHours * HOUR);
        const reviewAt = new Date(createdAt.getTime() + reviewHours * HOUR);
        // Sizes are right-skewed too: mostly small, occasionally huge
        const fileCount = Math.min(
          Math.max(1, Math.round(durationHours(project.filesMedian, 0.8))),
          MAX_DEMO_FILES,
        );
        const changes: GitPullRequestChange[] = Array.from(
          { length: fileCount },
          (_, n) => ({
            changeTrackingId: n + 1,
            item: { path: `/src/module-${(n % 7) + 1}/file-${n + 1}.ts` },
          }),
        );

        const approvedAt = new Date(createdAt.getTime() + approvalHours * HOUR);
        const isClosed = !isDraft && closedAt <= now;
        const hasReview = reviewed && reviewAt <= now;

        const pr: GitPullRequest = {
          pullRequestId: prId,
          title: `${faker.helpers.arrayElement(TITLE_VERBS)} ${faker.helpers.arrayElement(TITLE_SUBJECTS)}`,
          repository: { id: `${project.name}/${repo}`, name: repo },
          createdBy: author,
          creationDate: createdAt,
          closedDate: isClosed ? closedAt : undefined,
          status: isClosed
            ? abandoned
              ? PR_ABANDONED
              : PR_COMPLETED
            : PR_ACTIVE,
          isDraft,
          sourceRefName: `refs/heads/feature/${prId}`,
          targetRefName: "refs/heads/main",
          labels: [],
        };

        const approved = hasReview && isClosed && !abandoned;
        const threads: GitPullRequestCommentThread[] = [];
        if (hasReview) {
          threads.push({
            id: prId * 10,
            publishedDate: reviewAt,
            isDeleted: false,
            comments: [{ id: 1, author: reviewer, publishedDate: reviewAt }],
          });
        }
        if (approved) {
          // Azure DevOps records a vote as a system thread
          threads.push({
            id: prId * 10 + 1,
            publishedDate: approvedAt,
            isDeleted: false,
            comments: [{ id: 1, commentType: COMMENT_SYSTEM }],
            properties: {
              CodeReviewThreadType: { $value: "VoteUpdate" },
              CodeReviewVoteResult: { $value: String(VOTE_APPROVED) },
            },
          });
        }

        const reviewers: IdentityRefWithVote[] = hasReview
          ? [{ ...reviewer, vote: approved ? VOTE_APPROVED : 0 }]
          : [];

        if (createdAt <= now) {
          pullRequests.push({
            projectName: project.name,
            pr,
            threads,
            reviewers,
            changes,
          });
        }

        // Pipeline runs for the pull request's pushes
        const pushes = faker.number.int({ min: 1, max: 3 });
        for (let push = 0; push < pushes; push++) {
          const pushAt = new Date(
            createdAt.getTime() + (push * cycleHours * HOUR) / pushes,
          );
          addValidationRuns(
            project,
            repo,
            `${repo}-ci`,
            `refs/pull/${prId}/merge`,
            pushAt,
            weeksAgo,
          );
        }

        // The run on main after the merge
        if (!isDraft && !abandoned) {
          addValidationRuns(
            project,
            repo,
            `${repo}-ci`,
            "refs/heads/main",
            closedAt,
            weeksAgo,
          );
        }
      }

      // Production deployments: runs of a repository's deploy pipeline on
      // main. A failed one is followed by a deployment that fixes it.
      const deployed = countAround(project.deploysPerWeek / 5);
      for (let i = 0; i < deployed; i++) {
        const repo = faker.helpers.arrayElement(project.repos);
        const startedAt = new Date(
          day.getTime() +
            faker.number.int({ min: 9 * 60, max: 18 * 60 }) * 60 * 1000,
        );
        const pressure = weeksAgo === 5 ? 2 : 1;
        const failed = chance(project.deployFailureRate * pressure);
        const recoveryHours = durationHours(
          project.recoveryMedianHours * slowdown,
          0.8,
        );

        const finishedAt = addBuild(
          project,
          repo,
          `${repo}-deploy`,
          "refs/heads/main",
          faker.git.commitSha(),
          startedAt,
          failed ? "failure" : "success",
        );
        if (failed) {
          addBuild(
            project,
            repo,
            `${repo}-deploy`,
            "refs/heads/main",
            faker.git.commitSha(),
            new Date(finishedAt.getTime() + recoveryHours * HOUR),
            "success",
          );
        }
      }
    }
  }

  return { org: DEMO_ORG, pullRequests, builds };
}
