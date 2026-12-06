/**
 * Test database: an empty in-memory PGlite instance with the real schema.
 *
 * Integration tests import `testDb` to arrange and assert, and the code under
 * test reaches the same instance through `@/lib/db/client`.
 */

import { isTestEnvironment } from "./environment";
import { getPglite } from "./pglite";

if (!isTestEnvironment()) {
  throw new Error(
    "test-client.ts can only be imported in a test environment. Use @/lib/db/client instead.",
  );
}

const instance = getPglite("test");

export const testDb = instance.db;

/**
 * Waits until the migrations have been applied. Call once in `beforeAll`.
 */
export async function initializeTestSchema(): Promise<void> {
  await instance.ready;
}
