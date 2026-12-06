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

  test("produces the same data at any time within a day, up to that time", () => {
    const earlier = generateDemoDataset({
      now: new Date("2026-03-12T09:00:00Z"),
    });
    const earlierIds = earlier.pullRequests.map((p) => p.pr.pullRequestId);
    const laterIds = new Set(
      dataset.pullRequests.map((p) => p.pr.pullRequestId),
    );
    // Everything that existed in the morning still exists in the afternoon
    expect(earlierIds.every((id) => laterIds.has(id))).toBe(true);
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
    expect(dataset.deployments.length).toBeGreaterThan(50);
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
    for (const deployment of dataset.deployments) {
      expect(new Date(deployment.deployedAt).getTime()).toBeLessThanOrEqual(
        limit,
      );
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
    for (const deployment of dataset.deployments) {
      expect(deployment.orgName).toBe(DEMO_ORG);
      expect(projects.has(deployment.projectName)).toBe(true);
      expect(deployment.deployedBy).toBe("release-pipeline");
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
