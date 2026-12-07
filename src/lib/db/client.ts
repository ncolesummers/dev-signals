/**
 * The application's database handle.
 *
 * Everything imports `db` from here and does not need to know which database
 * is behind it. Importing this module waits until the database is ready:
 * connected, migrated and, in demo mode, seeded. No query can run against a
 * half-loaded demo database.
 */
import { db } from "./connection";
import { resolveDatabaseMode } from "./environment";
import { prepareDatabase } from "./prepare";
import * as schema from "./schema";

await prepareDatabase(resolveDatabaseMode());

export { db, schema };
