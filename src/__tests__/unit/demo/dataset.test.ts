import { describe, expect, test } from "bun:test";
import {
  DEMO_HISTORY_DAYS,
  DEMO_ORG,
  DEMO_PROJECTS,
  generateDemoDataset,
  slowdownFactor,
} from "@/lib/demo/dataset";

const NOW = new Date("2026-03-12T15:00:00Z"); // a Thursday
const DAY = 24 * 60 * 60 * 1000;

describe("generateDemoDataset", () => {
  const dataset = generateDemoDataset({ now: NOW });

  test("is deterministic for the same seed and time", () => {
    const again = generateDemoDataset({ now: NOW });
    expect(again).toEqual(dataset);
  });

  // A day's events come from that day's own seed, so running the demo later
  // adds to the history without reshuffling it.
  test("generates the same events however late in the day it runs", () => {
    const morning = new Date("2026-03-12T09:00:00Z");
    const earlier = generateDemoDataset({ now: morning });

    // Pull requests that were already closed by the morning are unchanged
    const closedByMorning = (p: (typeof dataset.pullRequests)[number]) =>
      p.pr.closedDate !== undefined && p.pr.closedDate <= morning;
    expect(earlier.pullRequests.filter(closedByMorning)).toEqual(
      dataset.pullRequests.filter(closedByMorning),
    );
    expect(earlier.pullRequests.filter(closedByMorning).length).toBeGreaterThan(
      300,
    );

    // So are pipeline runs that had finished by the morning
    const finishedByMorning = (b: (typeof dataset.builds)[number]) =>
      b.build.finishTime !== undefined && b.build.finishTime <= morning;
    expect(earlier.builds.filter(finishedByMorning)).toEqual(
      dataset.builds.filter(finishedByMorning),
    );

    // And the afternoon has strictly more history
    expect(dataset.pullRequests.length).toBeGreaterThan(
      earlier.pullRequests.length,
    );
  });

  test("changes when the seed changes", () => {
    const other = generateDemoDataset({ now: NOW, seed: 7 });
    expect(other.pullRequests.length).not.toBe(0);
    expect(other).not.toEqual(dataset);
  });

  test("generates a useful volume for every project", () => {
    for (const project of DEMO_PROJECTS) {
      const prs = dataset.pullRequests.filter(
        (p) => p.projectName === project.name,
      );
      const weeks = DEMO_HISTORY_DAYS / 7;
      expect(prs.length).toBeGreaterThan(project.prsPerWeek * weeks * 0.6);
      expect(prs.length).toBeLessThan(project.prsPerWeek * weeks * 1.4);
    }
    expect(dataset.builds.length).toBeGreaterThan(dataset.pullRequests.length);

    const deployRuns = dataset.builds.filter(({ build }) =>
      build.definition?.name?.endsWith("-deploy"),
    );
    expect(deployRuns.length).toBeGreaterThan(50);
    for (const { build } of deployRuns) {
      expect(build.sourceBranch).toBe("refs/heads/main");
    }
  });

  test("never generates anything after now", () => {
    const limit = NOW.getTime();
    for (const { pr, threads } of dataset.pullRequests) {
      expect(pr.creationDate?.getTime()).toBeLessThanOrEqual(limit);
      if (pr.closedDate) {
        expect(pr.closedDate.getTime()).toBeLessThanOrEqual(limit);
      }
      for (const thread of threads) {
        expect(thread.publishedDate?.getTime()).toBeLessThanOrEqual(limit);
      }
    }
    for (const { build } of dataset.builds) {
      expect(build.startTime?.getTime()).toBeLessThanOrEqual(limit);
      if (build.finishTime) {
        expect(build.finishTime.getTime()).toBeLessThanOrEqual(limit);
      }
    }
  });

  test("stays inside the history window", () => {
    const earliest = NOW.getTime() - (DEMO_HISTORY_DAYS + 1) * DAY;
    for (const { pr } of dataset.pullRequests) {
      expect(pr.creationDate?.getTime()).toBeGreaterThan(earliest);
    }
  });

  test("opens pull requests on weekdays only", () => {
    for (const { pr } of dataset.pullRequests) {
      const day = pr.creationDate?.getUTCDay();
      expect(day).not.toBe(0);
      expect(day).not.toBe(6);
    }
  });

  test("keeps pull request lifecycles consistent", () => {
    for (const { pr, threads, reviewers } of dataset.pullRequests) {
      const created = pr.creationDate?.getTime() ?? 0;
      if (pr.status === 1) {
        expect(pr.closedDate).toBeUndefined();
      } else {
        expect(pr.closedDate?.getTime()).toBeGreaterThan(created);
      }
      for (const thread of threads) {
        expect(thread.publishedDate?.getTime()).toBeGreaterThan(created);
        if (pr.closedDate) {
          expect(thread.publishedDate?.getTime()).toBeLessThan(
            pr.closedDate.getTime(),
          );
        }
      }
      // Draft pull requests are never reviewed or closed
      if (pr.isDraft) {
        expect(threads).toHaveLength(0);
        expect(pr.status).toBe(1);
      }
      // Nobody reviews their own pull request
      for (const reviewer of reviewers) {
        expect(reviewer.id).not.toBe(pr.createdBy?.id);
      }
    }
  });

  test("follows a failed deployment with one that succeeds", () => {
    const deployRuns = dataset.builds
      .filter(({ build }) => build.definition?.name?.endsWith("-deploy"))
      .map(({ build }) => build);
    const failures = deployRuns.filter((build) => build.result === 8);
    expect(failures.length).toBeGreaterThan(3);

    // The newest failure may not have been fixed yet
    const recovered = failures.filter((failure) =>
      deployRuns.some(
        (build) =>
          build.result === 2 &&
          build.definition?.name === failure.definition?.name &&
          (build.startTime ?? 0) > (failure.startTime ?? 0),
      ),
    );
    expect(recovered.length).toBeGreaterThanOrEqual(failures.length - 1);
  });

  test("records an approval as a vote after the first review", () => {
    const approved = dataset.pullRequests.filter(({ reviewers }) =>
      reviewers.some((reviewer) => reviewer.vote === 10),
    );
    expect(approved.length).toBeGreaterThan(100);
    for (const { pr, threads } of approved) {
      const [review, vote] = threads;
      expect(vote.properties?.CodeReviewThreadType?.$value).toBe("VoteUpdate");
      expect(vote.publishedDate?.getTime()).toBeGreaterThanOrEqual(
        review.publishedDate?.getTime() ?? Number.POSITIVE_INFINITY,
      );
      expect(vote.publishedDate?.getTime()).toBeLessThanOrEqual(
        pr.closedDate?.getTime() ?? 0,
      );
    }
  });

  test("gives every pull request a unique id", () => {
    const ids = dataset.pullRequests.map((p) => p.pr.pullRequestId);
    expect(new Set(ids).size).toBe(ids.length);
    const buildIds = dataset.builds.map((b) => b.build.id);
    expect(new Set(buildIds).size).toBe(buildIds.length);
  });

  test("includes commits that failed and then passed on retry", () => {
    const outcomesByCommit = new Map<string, Set<number | undefined>>();
    for (const { build } of dataset.builds) {
      const sha = build.sourceVersion ?? "";
      if (!outcomesByCommit.has(sha)) outcomesByCommit.set(sha, new Set());
      outcomesByCommit.get(sha)?.add(build.result);
    }
    const mixed = [...outcomesByCommit.values()].filter(
      (results) => results.has(2) && results.has(8),
    );
    expect(mixed.length).toBeGreaterThan(5);
  });

  test("uses only the synthetic organization, projects and placeholder people", () => {
    expect(dataset.org).toBe(DEMO_ORG);
    const projects = new Set(DEMO_PROJECTS.map((p) => p.name));
    const repos = new Set(DEMO_PROJECTS.flatMap((p) => p.repos));
    for (const { projectName, pr, reviewers } of dataset.pullRequests) {
      expect(projects.has(projectName)).toBe(true);
      expect(repos.has(pr.repository?.name ?? "")).toBe(true);
      expect(pr.createdBy?.displayName).toMatch(/^Demo Engineer \d{2}$/);
      for (const reviewer of reviewers) {
        expect(reviewer.displayName).toMatch(/^Demo Engineer \d{2}$/);
        expect(reviewer.uniqueName).toEndWith("@demo-org.example");
      }
    }
    for (const { projectName, build } of dataset.builds) {
      expect(projects.has(projectName)).toBe(true);
      expect(repos.has(build.repository?.name ?? "")).toBe(true);
      expect(build.requestedFor).toBeUndefined();
    }
  });
});

describe("slowdownFactor", () => {
  test("is 1 for the current week", () => {
    expect(slowdownFactor(0)).toBe(1);
  });

  test("grows with age, so teams improve toward the present", () => {
    expect(slowdownFactor(10)).toBeGreaterThan(slowdownFactor(2));
  });

  test("has one rough week five weeks back", () => {
    expect(slowdownFactor(5)).toBeGreaterThan(slowdownFactor(6));
    expect(slowdownFactor(5)).toBeGreaterThan(slowdownFactor(4) * 1.5);
  });

  test("is capped beyond the generated window", () => {
    expect(slowdownFactor(40)).toBe(slowdownFactor(13));
    expect(slowdownFactor(-3)).toBe(1);
  });
});
