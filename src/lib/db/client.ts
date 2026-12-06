import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { resolveDatabaseMode } from "./environment";
import type { PgliteDb } from "./pglite";
import * as schema from "./schema";

/**
 * The application's database handle.
 *
 * Everything imports `db` from here and does not need to know which database
 * is behind it. See `resolveDatabaseMode` for how the choice is made.
 */
let db: PostgresJsDatabase<typeof schema> | PgliteDb;

const mode = resolveDatabaseMode();

if (mode === "postgres") {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      "DATABASE_URL is not set. Set it, or start the app with `bun run demo` to use synthetic data.",
    );
  }
  // prepare: false is required for Neon's pooled connections
  const client = postgres(process.env.DATABASE_URL, { prepare: false });
  db = drizzle(client, { schema });
} else {
  // Loaded on demand so the PGlite WebAssembly build is never pulled into a
  // process that talks to a real database.
  const { getPglite } = await import("./pglite");
  const instance = getPglite(mode);
  await instance.ready;
  db = instance.db;
}

export { db, schema };
