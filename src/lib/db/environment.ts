/**
 * Decides whether the process is running under a test runner.
 *
 * The database client uses this to route to in-memory PGlite instead of the
 * real Postgres connection, and the PGlite test client uses it to refuse to
 * load anywhere else. Keeping the rule in one pure function means both sides
 * always agree and the rule itself can be unit tested.
 */
export function isTestEnvironment(
  env: Record<string, string | undefined> = process.env,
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
