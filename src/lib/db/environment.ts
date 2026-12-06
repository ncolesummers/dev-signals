/**
 * Decides which database the process should use.
 *
 * Kept as pure functions so the rules can be unit tested and so the client
 * and the PGlite helpers always agree.
 */

type Env = Record<string, string | undefined>;

export type DatabaseMode = "test" | "demo" | "postgres";

/**
 * True when the process is running under a test runner.
 */
export function isTestEnvironment(
  env: Env = process.env,
  mainPath: string | undefined = (globalThis as { Bun?: { main?: string } }).Bun
    ?.main,
): boolean {
  return (
    env.NODE_ENV === "test" ||
    env.VITEST === "true" ||
    env.JEST_WORKER_ID !== undefined ||
    env.BUN_TEST === "true" ||
    // Bun's test runner: the entry file is the test file itself
    (mainPath?.includes(".test.") ?? false)
  );
}

/**
 * True when the app was started in demo mode (DEMO_MODE=true).
 */
export function isDemoMode(env: Env = process.env): boolean {
  return env.DEMO_MODE === "true";
}

/**
 * Picks the database for this process.
 *
 * - "test": in-memory PGlite with an empty schema, for the test suites.
 * - "demo": in-memory PGlite seeded with synthetic data. Demo mode wins over
 *   DATABASE_URL, so a demo process never opens a connection to a real
 *   database even when one is configured in the environment.
 * - "postgres": the database in DATABASE_URL.
 */
export function resolveDatabaseMode(
  env: Env = process.env,
  mainPath?: string,
): DatabaseMode {
  if (isTestEnvironment(env, mainPath)) return "test";
  if (isDemoMode(env)) return "demo";
  return "postgres";
}
