import type { WebApi } from "azure-devops-node-api";
import {
  type Build,
  BuildQueryOrder,
} from "azure-devops-node-api/interfaces/BuildInterfaces";
import type {
  GitPullRequest,
  GitPullRequestCommentThread,
  GitPullRequestSearchCriteria,
  IdentityRefWithVote,
} from "azure-devops-node-api/interfaces/GitInterfaces";
import { DEFAULT_DEPLOYMENT_RULE } from "@/lib/ingestion/deployments";
import type { AzureDevOpsConfig } from "@/lib/ingestion/types";

/**
 * An in-memory stand-in for the Azure DevOps API connection.
 *
 * It implements only the methods ingestion calls, with the same argument
 * order and paging behavior as the SDK, and records every call so tests can
 * assert on what was requested.
 */

export const TEST_CONFIG: AzureDevOpsConfig = {
  pat: "unit-test-token",
  org: "test-org",
  excludeProjects: [],
  requestTimeout: 5000,
  maxRetries: 2,
  rateLimitPerMinute: 1000,
  deployment: DEFAULT_DEPLOYMENT_RULE,
};

export interface FakeRepository {
  id?: string;
  name: string;
  pullRequests?: GitPullRequest[];
}

export interface FakeProject {
  name: string;
  repos?: FakeRepository[];
  builds?: Build[];
}

export interface ApiCall {
  method: string;
  args: unknown[];
}

export interface FakeOrganization {
  projects: FakeProject[];
  /** Comment threads by pull request id */
  threads?: Record<number, GitPullRequestCommentThread[]>;
  /** Reviewers by pull request id */
  reviewers?: Record<number, IdentityRefWithVote[]>;
  /**
   * Treat the build listing's minTime as "strictly after" instead of "at or
   * after". The API documentation does not say which it is.
   */
  exclusiveMinTime?: boolean;
  /** Runs before each call. Throw from it to simulate an API failure. */
  beforeCall?: (call: ApiCall) => void;
}

export function fakeConnection(org: FakeOrganization): {
  connection: WebApi;
  calls: ApiCall[];
  callsTo: (method: string) => ApiCall[];
} {
  const calls: ApiCall[] = [];

  function record(method: string, args: unknown[]) {
    const call = { method, args };
    calls.push(call);
    org.beforeCall?.(call);
  }

  function project(name: string): FakeProject {
    const found = org.projects.find((p) => p.name === name);
    if (!found) throw new Error(`404: project ${name} not found`);
    return found;
  }

  const coreApi = {
    async getProjects(_stateFilter?: unknown, top = 100, skip = 0) {
      record("getProjects", [_stateFilter, top, skip]);
      return org.projects
        .slice(skip, skip + top)
        .map((p) => ({ name: p.name }));
    },
  };

  const gitApi = {
    async getRepositories(projectName: string) {
      record("getRepositories", [projectName]);
      return (project(projectName).repos ?? []).map(({ id, name }) => ({
        id,
        name,
      }));
    },

    async getPullRequests(
      repositoryId: string,
      searchCriteria: GitPullRequestSearchCriteria,
      projectName: string,
      maxCommentLength: number | undefined,
      skip = 0,
      top = 100,
    ) {
      record("getPullRequests", [
        repositoryId,
        searchCriteria,
        projectName,
        maxCommentLength,
        skip,
        top,
      ]);
      const repo = project(projectName).repos?.find(
        (r) => r.id === repositoryId,
      );
      return (repo?.pullRequests ?? []).slice(skip, skip + top);
    },

    async getThreads(
      repositoryId: string,
      pullRequestId: number,
      projectName: string,
    ) {
      record("getThreads", [repositoryId, pullRequestId, projectName]);
      return org.threads?.[pullRequestId] ?? [];
    },

    async getPullRequestReviewers(
      repositoryId: string,
      pullRequestId: number,
      projectName: string,
    ) {
      record("getPullRequestReviewers", [
        repositoryId,
        pullRequestId,
        projectName,
      ]);
      return org.reviewers?.[pullRequestId] ?? [];
    },
  };

  const buildApi = {
    // Same positional signature as BuildApi.getBuilds. Like the SDK, it
    // never returns a continuation token. It honors the parameters ingestion
    // relies on: minTime against queue time, top, and ascending queue order.
    async getBuilds(projectName: string, ...rest: unknown[]) {
      record("getBuilds", [projectName, ...rest]);
      const minTime = rest[3] as Date | undefined;
      const top = (rest[11] as number | undefined) ?? 1000;
      const queryOrder = rest[15];
      if (queryOrder !== BuildQueryOrder.QueueTimeAscending) {
        throw new Error("400: this fake only supports QueueTimeAscending");
      }

      const queuedAt = (build: Build) => build.queueTime?.getTime() ?? 0;
      const after = (build: Build) =>
        minTime === undefined ||
        (org.exclusiveMinTime
          ? queuedAt(build) > minTime.getTime()
          : queuedAt(build) >= minTime.getTime());

      return (project(projectName).builds ?? [])
        .filter(after)
        .sort((a, b) => queuedAt(a) - queuedAt(b))
        .slice(0, top);
    },
  };

  const connection = {
    getCoreApi: async () => coreApi,
    getGitApi: async () => gitApi,
    getBuildApi: async () => buildApi,
  } as unknown as WebApi;

  return {
    connection,
    calls,
    callsTo: (method) => calls.filter((call) => call.method === method),
  };
}
