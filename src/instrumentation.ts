/**
 * Next.js instrumentation hook.
 *
 * Runs once when the server starts, before it accepts requests. It registers
 * OpenTelemetry.
 *
 * Nothing touches the database here. Migrations for real databases are
 * applied by the GitHub Actions workflows at deploy time, and the demo
 * database is seeded when the database client is first imported (see
 * src/lib/db/prepare.ts).
 */

import { registerOTel } from "@vercel/otel";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  registerOTel("dev-signals");
}
