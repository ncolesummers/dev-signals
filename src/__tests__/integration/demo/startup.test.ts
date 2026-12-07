import { describe, expect, test } from "bun:test";
import path from "node:path";
import { DEMO_PROJECTS, generateDemoDataset } from "@/lib/demo/dataset";

// Each case runs a small script as its own process, because what is under
// test is what happens when the database client is first imported in a
// process that is not a test runner.

const FIXTURES = path.join(import.meta.dir, "..", "..", "fixtures", "startup");
const DEMO_NOW = "2026-03-12T15:00:00Z";

async function run(script: string, env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, path.join(FIXTURES, script)], {
    cwd: process.cwd(),
    // Not inherited: the test runner's own environment would put the child
    // in test mode, and a developer's DATABASE_URL must not reach it.
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "production", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const line = stdout.split("\n").find((l) => l.startsWith("RESULT "));
  if (exitCode !== 0 || !line) {
    throw new Error(
      `${script} failed (exit ${exitCode}):\n${stdout}\n${stderr}`,
    );
  }
  return { result: JSON.parse(line.slice("RESULT ".length)), stdout };
}

describe("database readiness at startup", () => {
  test("in demo mode the first query already sees the whole dataset", async () => {
    const { result, stdout } = await run("demo-first-query.ts", {
      DEMO_MODE: "true",
      DEMO_NOW,
    });
    const expected = generateDemoDataset({ now: new Date(DEMO_NOW) });

    expect(result.pullRequests).toBe(expected.pullRequests.length);
    expect(result.projects).toEqual(
      DEMO_PROJECTS.map((project) => project.name).sort(),
    );
    // Seeded once, although two modules imported the client
    expect(stdout.match(/\[Demo\] Seeded/g)).toHaveLength(1);
  }, 30_000);

  test("demo mode wins over DATABASE_URL", async () => {
    const { result } = await run("demo-first-query.ts", {
      DEMO_MODE: "true",
      DEMO_NOW,
      DATABASE_URL: "postgresql://user:pass@127.0.0.1:1/unreachable",
    });

    expect(result.pullRequests).toBeGreaterThan(0);
  }, 30_000);

  test("with a real database configured, nothing in memory is created or seeded", async () => {
    const { result, stdout } = await run("postgres-import.ts", {
      DATABASE_URL: "postgresql://user:pass@127.0.0.1:1/unreachable",
    });

    expect(result).toEqual({ pglite: false, seeded: false });
    expect(stdout).not.toContain("[Demo]");
  }, 30_000);

  test("starting the server in demo mode does not create the database", async () => {
    const { result, stdout } = await run("demo-server-start.ts", {
      DEMO_MODE: "true",
      NEXT_RUNTIME: "nodejs",
    });

    expect(result).toEqual({ pglite: false, seeded: false });
    expect(stdout).not.toContain("[Demo]");
  }, 30_000);
});
