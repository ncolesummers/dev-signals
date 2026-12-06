import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type * as azdev from "azure-devops-node-api";
import {
  callApi,
  createAzureDevOpsConnection,
  createIngestionContext,
  describeError,
  discoverProjects,
  getAzureDevOpsConfig,
  RateLimiter,
  withRetry,
  withTimeout,
} from "@/lib/ingestion/azure-devops-client";
import { DEFAULT_DEPLOYMENT_RULE } from "@/lib/ingestion/deployments";
import type { AzureDevOpsConfig } from "@/lib/ingestion/types";

const ENV_KEYS = [
  "AZURE_DEVOPS_PAT",
  "AZURE_DEVOPS_ORG",
  "AZURE_DEVOPS_EXCLUDE_PROJECTS",
  "AZURE_DEVOPS_REQUEST_TIMEOUT",
  "AZURE_DEVOPS_MAX_RETRIES",
  "AZURE_DEVOPS_RATE_LIMIT_PER_MIN",
  "AZURE_DEVOPS_DEPLOY_PIPELINES",
  "AZURE_DEVOPS_DEPLOY_BRANCHES",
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
      deployment: DEFAULT_DEPLOYMENT_RULE,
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

  test("reads the deploy pipeline and branch patterns", () => {
    process.env.AZURE_DEVOPS_DEPLOY_PIPELINES = "ship-*, prod-release ,";
    process.env.AZURE_DEVOPS_DEPLOY_BRANCHES = "trunk";

    expect(getAzureDevOpsConfig().deployment).toEqual({
      pipelines: ["ship-*", "prod-release"],
      branches: ["trunk"],
    });
  });

  test("treats an empty pattern setting as an empty list, not as the default", () => {
    process.env.AZURE_DEVOPS_DEPLOY_PIPELINES = "";
    process.env.AZURE_DEVOPS_DEPLOY_BRANCHES = "";

    expect(getAzureDevOpsConfig().deployment).toEqual({
      pipelines: [],
      branches: [],
    });
  });

  test("parses numeric overrides", () => {
    process.env.AZURE_DEVOPS_REQUEST_TIMEOUT = "5000";
    process.env.AZURE_DEVOPS_MAX_RETRIES = "0";
    process.env.AZURE_DEVOPS_RATE_LIMIT_PER_MIN = "60";
    expect(getAzureDevOpsConfig()).toMatchObject({
      requestTimeout: 5000,
      maxRetries: 0,
      rateLimitPerMinute: 60,
      deployment: DEFAULT_DEPLOYMENT_RULE,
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
        getProjects: async (_stateFilter?: unknown, top = 100, skip = 0) =>
          names.slice(skip, skip + top).map((name) => ({ name })),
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

  test("pages through an organization with more than 100 projects", async () => {
    const names = Array.from({ length: 230 }, (_, i) => `project-${i + 1}`);

    const projects = await discoverProjects(connectionWith(names), []);

    expect(projects.map((p) => p.name)).toEqual(names);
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
    deployment: DEFAULT_DEPLOYMENT_RULE,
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

describe("RateLimiter", () => {
  // A clock the test controls: sleeping advances it, and nothing really waits
  function fakeClock() {
    const clock = {
      time: 0,
      sleeps: [] as number[],
      now: () => clock.time,
      sleep: async (ms: number) => {
        clock.sleeps.push(ms);
        clock.time += ms;
      },
    };
    return clock;
  }

  test("lets a full minute's budget through without waiting", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(60, clock);

    for (let i = 0; i < 60; i++) await limiter.acquire();

    expect(clock.sleeps).toEqual([]);
  });

  test("makes the next caller wait for one token once the budget is spent", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(60, clock);
    for (let i = 0; i < 60; i++) await limiter.acquire();

    await limiter.acquire();

    // 60 per minute is one token per second
    expect(clock.sleeps).toEqual([1000]);
  });

  test("refills as time passes, up to a minute's budget", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(60, clock);
    for (let i = 0; i < 60; i++) await limiter.acquire();

    clock.time += 10 * 60 * 1000; // idle for ten minutes
    for (let i = 0; i < 60; i++) await limiter.acquire();
    expect(clock.sleeps).toEqual([]);

    await limiter.acquire();
    expect(clock.sleeps).toEqual([1000]);
  });

  test("waits only for the part of a token that is still missing", async () => {
    const clock = fakeClock();
    const limiter = new RateLimiter(60, clock);
    for (let i = 0; i < 60; i++) await limiter.acquire();

    clock.time += 400; // 0.4 of a token has refilled
    await limiter.acquire();

    expect(clock.sleeps).toEqual([600]);
  });
});

describe("createAzureDevOpsConnection", () => {
  test("targets the organization's dev.azure.com URL", async () => {
    const connection = await createAzureDevOpsConnection(
      "unit-test-org",
      "unit-test-token",
    );

    expect(connection.serverUrl).toBe("https://dev.azure.com/unit-test-org");
  });
});

describe("createIngestionContext", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test("builds config, connection and clock from the environment by default", async () => {
    process.env.AZURE_DEVOPS_PAT = "unit-test-token";
    process.env.AZURE_DEVOPS_ORG = "unit-test-org";
    const before = Date.now();

    const context = await createIngestionContext();

    expect(context.config.org).toBe("unit-test-org");
    expect(context.connection.serverUrl).toBe(
      "https://dev.azure.com/unit-test-org",
    );
    expect(context.now.getTime()).toBeGreaterThanOrEqual(before);
    expect(context.retryDelayMs).toBe(1000);
  });

  test("uses what the caller supplies and does not read the environment", async () => {
    const connection = {} as azdev.WebApi;
    const now = new Date("2026-03-12T15:00:00Z");
    const config: AzureDevOpsConfig = {
      pat: "unit-test-token",
      org: "supplied-org",
      excludeProjects: [],
      requestTimeout: 1000,
      maxRetries: 0,
      rateLimitPerMinute: 200,
      deployment: DEFAULT_DEPLOYMENT_RULE,
    };

    const context = await createIngestionContext({
      connection,
      now,
      config,
      retryDelayMs: 5,
    });

    expect(context).toEqual({ connection, now, config, retryDelayMs: 5 });
  });

  test("fails when the environment is not configured", async () => {
    await expect(createIngestionContext()).rejects.toThrow();
  });
});

describe("callApi", () => {
  const context = {
    connection: {} as azdev.WebApi,
    now: new Date("2026-03-12T15:00:00Z"),
    retryDelayMs: 1,
    config: {
      pat: "unit-test-token",
      org: "unit-test-org",
      excludeProjects: [],
      requestTimeout: 20,
      maxRetries: 1,
      rateLimitPerMinute: 200,
      deployment: DEFAULT_DEPLOYMENT_RULE,
    },
  };

  test("retries a call that timed out", async () => {
    let calls = 0;
    const result = await callApi(context, "slow then fast", async () => {
      calls++;
      if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 80));
      return "ok";
    });

    expect(result).toBe("ok");
    expect(calls).toBe(2);
  });

  test("names the operation when every attempt times out", async () => {
    const never = () => new Promise<string>(() => {});

    await expect(callApi(context, "list widgets", never)).rejects.toThrow(
      "list widgets timed out after 20ms",
    );
  });
});

describe("describeError", () => {
  test("returns an Error's message", () => {
    expect(describeError(new Error("403 Forbidden"))).toBe("403 Forbidden");
  });

  test("stringifies anything else", () => {
    expect(describeError("plain")).toBe("plain");
    expect(describeError(42)).toBe("42");
  });
});
