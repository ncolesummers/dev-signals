/**
 * Flaky run detection.
 *
 * A batch job that runs after pipeline runs are stored. It only reads and
 * writes the database, so demo mode reuses it unchanged.
 *
 * Rule: take all runs of one pipeline on one commit that started within 24
 * hours of the first of them. If that group contains both a success and a
 * failure, nothing about the code changed between the two outcomes, so every
 * run in the group is marked flaky.
 *
 * This is pipeline-level detection. It does not know which test was flaky.
 */

import { sql } from "drizzle-orm";
// The raw connection: this code runs while the demo database is being seeded.
import { db } from "@/lib/db/connection";
import { rowsOf } from "@/lib/db/rows";
import { ciRuns } from "@/lib/db/schema";
import { INGESTION_WINDOW_DAYS } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Marks flaky runs among those started in the 90 days before `now`.
 *
 * Runs as one statement, so it sees every run of a commit together no matter
 * how many there are, and it is safe to run repeatedly.
 *
 * @returns The number of runs newly marked flaky
 */
export async function detectFlakyRuns(now: Date = new Date()): Promise<number> {
  const since = new Date(
    now.getTime() - INGESTION_WINDOW_DAYS * DAY_MS,
  ).toISOString();

  const result = await db.execute(sql`
    with first_runs as (
      select project_name, workflow_name, commit_sha,
             min(started_at) as first_started_at
      from ${ciRuns}
      where commit_sha is not null
        and started_at >= ${since}::timestamp
      group by project_name, workflow_name, commit_sha
    ),
    windowed as (
      select r.id, r.project_name, r.workflow_name, r.commit_sha, r.conclusion
      from ${ciRuns} r
      join first_runs f
        on f.project_name = r.project_name
       and f.workflow_name = r.workflow_name
       and f.commit_sha = r.commit_sha
      where r.started_at >= ${since}::timestamp
        and r.started_at <= f.first_started_at + interval '24 hours'
    ),
    flaky_groups as (
      select project_name, workflow_name, commit_sha
      from windowed
      group by project_name, workflow_name, commit_sha
      having bool_or(conclusion = 'success')
         and bool_or(conclusion in ('failure', 'partially_succeeded'))
    )
    update ${ciRuns}
    set is_flaky = true, flaky_test_count = 1
    where is_flaky is not true
      and id in (
        select w.id
        from windowed w
        join flaky_groups g
          on g.project_name = w.project_name
         and g.workflow_name = w.workflow_name
         and g.commit_sha = w.commit_sha
      )
    returning id
  `);

  const marked = rowsOf(result).length;
  console.log(`[Flaky Detection] Marked ${marked} runs as flaky`);
  return marked;
}
