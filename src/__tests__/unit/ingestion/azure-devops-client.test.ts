import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type * as azdev from "azure-devops-node-api";
import {
  discoverProjects,
  getAzureDevOpsConfig,
  withRetry,
  withTimeout,
} from "@/lib/ingestion/azure-devops-client";
import type { AzureDevOpsConfig } from "@/lib/ingestion/types";

const ENV_KEYS = [
  "AZURE_DEVOPS_PAT",
  "AZURE_DEVOPS_ORG",
  "AZURE_DEVOPS_EXCLUDE_PROJECTS",
  "AZURE_DEVOPS_REQUEST_TIMEOUT",
  "AZURE_DEVOPS_MAX_RETRIES",
  "AZURE_DEVOPS_RATE_LIMIT_PER_MIN",
] as const;

describe("getAzureDevOpsConfig", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.AZURE_DEVOPS_PAT = "unit-test-token";
    process.env.AZURE_DEVOPS_ORG = "unit-test-org";
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test("applies defaults when only the required variables are set", () => {
    expect(getAzureDevOpsConfig()).toEqual({
      pat: "unit-test-token",
      org: "unit-test-org",
      excludeProjects: [],
      requestTimeout: 30000,
      maxRetries: 3,
      rateLimitPerMinute: 200,
    });
  });

  test("splits and trims the excluded project list", () => {
    process.env.AZURE_DEVOPS_EXCLUDE_PROJECTS =
      "archived-project, test-sandbox";
    expect(getAzureDevOpsConfig().excludeProjects).toEqual([
      "archived-project",
      "test-sandbox",
    ]);
  });

  test("parses numeric overrides", () => {
    process.env.AZURE_DEVOPS_REQUEST_TIMEOUT = "5000";
    process.env.AZURE_DEVOPS_MAX_RETRIES = "0";
    process.env.AZURE_DEVOPS_RATE_LIMIT_PER_MIN = "60";
    expect(getAzureDevOpsConfig()).toMatchObject({
      requestTimeout: 5000,
      maxRetries: 0,
      rateLimitPerMinute: 60,
    });
  });

  test.each([
    ["a missing token", "AZURE_DEVOPS_PAT", undefined],
    ["an empty organization", "AZURE_DEVOPS_ORG", ""],
    ["a timeout over five minutes", "AZURE_DEVOPS_REQUEST_TIMEOUT", "300001"],
    ["a negative retry count", "AZURE_DEVOPS_MAX_RETRIES", "-1"],
    ["a zero rate limit", "AZURE_DEVOPS_RATE_LIMIT_PER_MIN", "0"],
  ])("rejects %s", (_label, key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    expect(() => getAzureDevOpsConfig()).toThrow();
  });
});

describe("discoverProjects", () => {
  function connectionWith(names: (string | undefined)[]): azdev.WebApi {
    return {
      getCoreApi: async () => ({
        getProjects: async () => names.map((name) => ({ name })),
      }),
    } as unknown as azdev.WebApi;
  }

  test("returns every project when nothing is excluded", async () => {
    const projects = await discoverProjects(
      connectionWith(["project-1", "project-2"]),
      [],
    );
    expect(projects.map((p) => p.name)).toEqual(["project-1", "project-2"]);
  });

  test("leaves out excluded projects", async () => {
    const projects = await discoverProjects(
      connectionWith(["project-1", "archived-project", "project-2"]),
      ["archived-project"],
    );
    expect(projects.map((p) => p.name)).toEqual(["project-1", "project-2"]);
  });
});

describe("withRetry", () => {
  const config: AzureDevOpsConfig = {
    pat: "unit-test-token",
    org: "unit-test-org",
    excludeProjects: [],
    requestTimeout: 1000,
    maxRetries: 2,
    rateLimitPerMinute: 200,
  };

  test("returns the result when the first attempt succeeds", async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      return "ok";
    }, config);
    expect(result).toBe("ok");
    expect(calls).toBe(1);
  });

  test.each([
    ["a rate limit response", "Request failed with status 429"],
    ["a server error", "Request failed with status 503"],
    ["a dropped connection", "read ECONNRESET"],
  ])("retries after %s", async (_label, message) => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new Error(message);
        return "recovered";
      },
      config,
      "test operation",
      1,
    );
    expect(result).toBe("recovered");
    expect(calls).toBe(2);
  });

  test.each([
    ["an authentication failure", "Request failed with status 401"],
    ["a missing resource", "Request failed with status 404"],
    ["an unrecognized error", "something else went wrong"],
  ])("does not retry after %s", async (_label, message) => {
    let calls = 0;
    const attempt = withRetry(
      async () => {
        calls++;
        throw new Error(message);
      },
      config,
      "test operation",
      1,
    );
    await expect(attempt).rejects.toThrow(message);
    expect(calls).toBe(1);
  });

  test("gives up after the configured number of retries", async () => {
    let calls = 0;
    const attempt = withRetry(
      async () => {
        calls++;
        throw new Error("Request failed with status 500");
      },
      config,
      "test operation",
      1,
    );
    await expect(attempt).rejects.toThrow("500");
    expect(calls).toBe(config.maxRetries + 1);
  });
});

describe("withTimeout", () => {
  test("returns the result of an operation that finishes in time", async () => {
    expect(await withTimeout(async () => 42, 1000)).toBe(42);
  });

  test("rejects when the operation takes too long", async () => {
    const slow = () => new Promise((resolve) => setTimeout(resolve, 200));
    await expect(withTimeout(slow, 10, "slow call")).rejects.toThrow(
      "slow call timed out after 10ms",
    );
  });

  test("passes through the operation's own failure", async () => {
    const failing = async () => {
      throw new Error("boom");
    };
    await expect(withTimeout(failing, 1000)).rejects.toThrow("boom");
  });
});
