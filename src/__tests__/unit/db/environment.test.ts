import { describe, expect, test } from "bun:test";
import { isTestEnvironment } from "@/lib/db/environment";

describe("isTestEnvironment", () => {
  test.each([
    ["NODE_ENV=test", { NODE_ENV: "test" }],
    ["VITEST=true", { VITEST: "true" }],
    ["a Jest worker id", { JEST_WORKER_ID: "1" }],
    ["BUN_TEST=true", { BUN_TEST: "true" }],
  ])("is true for %s", (_label, env) => {
    expect(isTestEnvironment(env, "/app/server.js")).toBe(true);
  });

  test("is true when the entry file is a test file", () => {
    expect(isTestEnvironment({}, "/repo/src/thing.test.ts")).toBe(true);
  });

  test.each([
    ["production", { NODE_ENV: "production" }],
    ["development", { NODE_ENV: "development" }],
    ["an empty environment", {}],
    ["VITEST set to something other than true", { VITEST: "false" }],
  ])("is false for %s", (_label, env) => {
    expect(isTestEnvironment(env, "/app/server.js")).toBe(false);
  });

  test("is false for an empty entry path and no test variables", () => {
    expect(isTestEnvironment({}, "")).toBe(false);
  });

  test("reads the real process by default, which is a test run here", () => {
    expect(isTestEnvironment()).toBe(true);
  });
});
