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
  GitPullRequestCommentThread,
  IdentityRefWithVote,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import type { DeploymentEvent } from "@/lib/deployments/record";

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

export interface DemoProjectProfile {
  name: string;
  repos: string[];
  /** Typical pull requests opened per week. */
  prsPerWeek: number;
  /** Median hours from open to merge. */
  cycleMedianHours: number;
  /** Median hours from open to first review. */
  reviewMedianHours: number;
  /** Share of pipeline runs that fail for a real reason. */
  buildFailureRate: number;
  /** Share of pipeline runs that fail, then pass on a retry of the same commit. */
  flakyRate: number;
  /** Typical production deployments per week. */
  deploysPerWeek: number;
  /** Share of production deployments that fail. */
  deployFailureRate: number;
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
    buildFailureRate: 0.07,
    flakyRate: 0.03,
    deploysPerWeek: 7,
    deployFailureRate: 0.06,
  },
  {
    name: "payments",
    repos: ["payments-service", "ledger"],
    prsPerWeek: 11,
    cycleMedianHours: 16,
    reviewMedianHours: 4,
    buildFailureRate: 0.1,
    flakyRate: 0.05,
    deploysPerWeek: 4,
    deployFailureRate: 0.12,
  },
  {
    name: "data-platform",
    repos: ["pipelines", "warehouse-models"],
    prsPerWeek: 7,
    cycleMedianHours: 34,
    reviewMedianHours: 9,
    buildFailureRate: 0.14,
    flakyRate: 0.08,
    deploysPerWeek: 2,
    deployFailureRate: 0.18,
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
}

export interface DemoBuild {
  projectName: string;
  build: Build;
}

export interface DemoDataset {
  org: string;
  pullRequests: DemoPullRequest[];
  builds: DemoBuild[];
  deployments: DeploymentEvent[];
}

export interface DemoDatasetOptions {
  /** The moment the demo is "running at". Nothing is generated after it. */
  now: Date;
  /** Seed for the random generator. Same seed and day, same data. */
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

  /** Log-normal sample: right-skewed, like real durations. */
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
  const deployments: DeploymentEvent[] = [];

  let nextPrId = 1000;
  let nextBuildId = 50000;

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
    // A run that has started but would finish after `now` is still running
    if (startedAt > now) return finishedAt;
    const finished = finishedAt <= now;
    const id = nextBuildId++;
    builds.push({
      projectName: project.name,
      build: {
        id,
        buildNumber: `${startedAt.toISOString().slice(0, 10).replaceAll("-", "")}.${id % 100}`,
        definition: { name: pipeline },
        repository: { name: repo },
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

    for (const project of DEMO_PROJECTS) {
      // Pull requests opened this day
      const opened = countAround(project.prsPerWeek / 5);
      for (let i = 0; i < opened; i++) {
        const createdAt = new Date(
          day.getTime() +
            faker.number.int({ min: 8 * 60, max: 17 * 60 + 30 }) * 60 * 1000,
        );
        if (createdAt > now) continue;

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

        const closedAt = new Date(createdAt.getTime() + cycleHours * HOUR);
        const reviewAt = new Date(createdAt.getTime() + reviewHours * HOUR);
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

        const threads: GitPullRequestCommentThread[] = hasReview
          ? [
              {
                id: prId * 10,
                publishedDate: reviewAt,
                isDeleted: false,
                comments: [{ id: 1, author: reviewer }],
              },
            ]
          : [];

        const approved = hasReview && isClosed && !abandoned;
        const reviewers: IdentityRefWithVote[] = hasReview
          ? [{ ...reviewer, vote: approved ? VOTE_APPROVED : 0 }]
          : [];

        pullRequests.push({
          projectName: project.name,
          pr,
          threads,
          reviewers,
        });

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
        if (isClosed && !abandoned) {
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

      // Production deployments recorded this day
      const deployed = countAround(project.deploysPerWeek / 5);
      for (let i = 0; i < deployed; i++) {
        const deployedAt = new Date(
          day.getTime() +
            faker.number.int({ min: 9 * 60, max: 18 * 60 }) * 60 * 1000,
        );
        if (deployedAt > now) continue;
        const pressure = weeksAgo === 5 ? 2 : 1;
        deployments.push({
          environment: "production",
          commitSha: faker.git.commitSha(),
          deployedAt: deployedAt.toISOString(),
          projectName: project.name,
          orgName: DEMO_ORG,
          repoName: faker.helpers.arrayElement(project.repos),
          status: chance(project.deployFailureRate * pressure)
            ? "failure"
            : "success",
          deployedBy: "release-pipeline",
        });
      }
    }
  }

  return { org: DEMO_ORG, pullRequests, builds, deployments };
}
