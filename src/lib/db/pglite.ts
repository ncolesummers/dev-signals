/**
 * In-process Postgres for tests and demo mode.
 *
 * PGlite is Postgres compiled to WebAssembly. It runs inside the Node or Bun
 * process with no server, so the integration tests and the demo get real
 * Postgres behavior (percentile_cont, JSONB, lateral joins) with no setup.
 *
 * The schema is created by running the committed Drizzle migration files, the
 * same SQL that production runs, so the two cannot drift apart.
 */

import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "./schema";

export type PgliteDb = PgliteDatabase<typeof schema>;

export interface PgliteInstance {
  client: PGlite;
  db: PgliteDb;
  /** Resolves once every migration has been applied. */
  ready: Promise<void>;
}

const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle", "migrations");

const registryKey = Symbol.for("devsignals.pglite");

type Registry = Map<string, PgliteInstance>;

function registry(): Registry {
  const holder = globalThis as { [registryKey]?: Registry };
  holder[registryKey] ??= new Map();
  return holder[registryKey];
}

/**
 * Returns the in-memory database registered under `name`, creating and
 * migrating it on first use.
 *
 * Instances live on globalThis. Next.js can evaluate a module more than once
 * in a single process (separate bundles for instrumentation and routes, and
 * hot reload in development), and each copy must see the same database.
 */
export function getPglite(name: string): PgliteInstance {
  const existing = registry().get(name);
  if (existing) return existing;

  const client = new PGlite();
  const db = drizzle(client, { schema });
  const ready = migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

  const instance: PgliteInstance = { client, db, ready };
  registry().set(name, instance);
  return instance;
}
