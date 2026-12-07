// Run as its own process by startup.test.ts, in demo mode. Queries the
// database the moment the client module resolves.
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { pullRequests } from "@/lib/db/schema";

const [first] = await db
  .select({ count: sql<number>`cast(count(*) as integer)` })
  .from(pullRequests);

// A second consumer of the client in the same process must not seed again
const { listProjects } = await import("@/lib/metrics/weekly-series");

console.log(
  `RESULT ${JSON.stringify({ pullRequests: first.count, projects: await listProjects() })}`,
);
process.exit(0);
