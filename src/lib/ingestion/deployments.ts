/**
 * Derives production deployments from ingested pipeline runs.
 *
 * Azure DevOps has no single "deployment" record that covers every way a
 * team ships, so a deployment is defined here by a rule: a completed run of
 * a pipeline whose name matches one of the configured patterns, on one of
 * the configured branches. Pull request validation runs never count.
 *
 * The job then links each successful deployment to the pull requests it
 * shipped, and records when each failed deployment was recovered. Lead time
 * for changes, change failure rate and time to recovery are all calculated
 * from the rows this writes.
 *
 * It only reads and writes the database, so it runs after either ingestion
 * endpoint and in demo mode. Derived rows are a function of the stored runs
 * and the rule: running it again changes nothing, and changing the rule
 * removes rows that no longer match. Deployments recorded through
 * `POST /api/deployments` are never touched.
 */

import { like, type SQL, sql } from "drizzle-orm";
// The raw connection: this code runs while the demo database is being seeded.
import { db } from "@/lib/db/connection";
import { rowsOf } from "@/lib/db/rows";
import { ciRuns, deployments, pullRequests } from "@/lib/db/schema";

export interface DeploymentRule {
  /**
   * Pipeline names that deploy to production. `*` matches any run of
   * characters, and matching ignores case. An empty list turns derivation
   * off.
   */
  pipelines: string[];
  /**
   * Branches a production deployment runs from. `*` is a wildcard. An empty
   * list means any branch.
   */
  branches: string[];
}

export const DEFAULT_DEPLOYMENT_RULE: DeploymentRule = {
  pipelines: ["*deploy*", "*release*"],
  branches: ["main", "master"],
};

export interface DeploymentDerivationResult {
  /** Derived deployments in the table after this run */
  deployments: number;
  /** Of those, how many this run added */
  deploymentsAdded: number;
  /** Pull request links across all derived deployments */
  pullRequestsLinked: number;
  /** Failed derived deployments that have a recovery time */
  failuresRecovered: number;
}

/** Prefix of `deployment_id` for rows this job owns */
export const DERIVED_DEPLOYMENT_PREFIX = "azure-pipelines:";

/** Turns a `*` wildcard pattern into a LIKE pattern, escaping LIKE syntax */
export function toLikePattern(pattern: string): string {
  return pattern.replace(/[\\%_]/g, "\\$&").replaceAll("*", "%");
}

function matchesAny(column: SQL, patterns: string[]): SQL {
  return sql`(${sql.join(
    patterns.map((pattern) => sql`${column} ilike ${toLikePattern(pattern)}`),
    sql` or `,
  )})`;
}

export async function deriveDeployments(
  rule: DeploymentRule = DEFAULT_DEPLOYMENT_RULE,
): Promise<DeploymentDerivationResult> {
  const derived = like(
    deployments.deploymentId,
    `${toLikePattern(DERIVED_DEPLOYMENT_PREFIX)}%`,
  );
  const derivedId = sql`${DERIVED_DEPLOYMENT_PREFIX} || r.run_id`;

  const onDeployBranch =
    rule.branches.length === 0
      ? sql`true`
      : matchesAny(sql`r.branch`, rule.branches);
  const isDeployment =
    rule.pipelines.length === 0
      ? sql`false`
      : sql`r.status = 'completed'
        and r.conclusion in ('success', 'failure', 'partially_succeeded')
        and r.pr_number is null
        and r.commit_sha is not null
        and ${matchesAny(sql`r.workflow_name`, rule.pipelines)}
        and ${onDeployBranch}`;

  // 1. Drop derived rows the rule no longer selects
  await db.execute(sql`
    delete from ${deployments}
    where ${derived}
      and ${deployments.deploymentId} not in (
        select ${derivedId} from ${ciRuns} r where ${isDeployment}
      )
  `);

  // 2. One deployment per matching run. A run that did not fully succeed is
  //    a failed deployment.
  const upserted = rowsOf<{ inserted: boolean }>(
    await db.execute(sql`
      insert into ${deployments} (
        deployment_id, environment, repo_name, org_name, project_name,
        commit_sha, status, started_at, completed_at, is_failed
      )
      select
        ${derivedId}, 'production', r.repo_name, r.org_name, r.project_name,
        left(r.commit_sha, 40),
        case when r.conclusion = 'success' then 'success' else 'failure' end,
        r.started_at, r.completed_at, r.conclusion <> 'success'
      from ${ciRuns} r
      where ${isDeployment}
      on conflict (deployment_id) do update set
        status = excluded.status,
        completed_at = excluded.completed_at,
        is_failed = excluded.is_failed
      returning (xmax = 0) as inserted
    `),
  );

  // 3. A successful deployment ships the pull requests merged into its
  //    repository since the previous successful deployment started. Changes
  //    behind a failed deployment therefore count toward the next success.
  //    The first deployment of a repository has no earlier one to bound it,
  //    so it is linked to nothing rather than to the whole backlog.
  const mergedToDeployBranch =
    rule.branches.length === 0
      ? sql`true`
      : matchesAny(sql`pr.base_branch`, rule.branches);

  await db.execute(sql`
    with ordered as (
      select d.id, d.org_name, d.project_name, d.repo_name, d.started_at,
             lag(d.started_at) over (
               partition by d.org_name, d.project_name, d.repo_name
               order by d.started_at, d.id
             ) as previous_started_at
      from ${deployments} d
      where d.deployment_id like ${`${toLikePattern(DERIVED_DEPLOYMENT_PREFIX)}%`}
        and d.status = 'success'
    ),
    linked as (
      select o.id,
             coalesce(
               jsonb_agg(pr.pr_number order by pr.pr_number)
                 filter (where pr.pr_number is not null),
               '[]'::jsonb
             ) as prs
      from ordered o
      left join ${pullRequests} pr
        on pr.org_name = o.org_name
       and pr.project_name = o.project_name
       and pr.repo_name = o.repo_name
       and pr.merged_at > o.previous_started_at
       and pr.merged_at <= o.started_at
       and ${mergedToDeployBranch}
      group by o.id
    )
    update ${deployments} d
    set related_prs = linked.prs
    from linked
    where d.id = linked.id
      and d.related_prs::jsonb is distinct from linked.prs
  `);

  // 4. A failed deployment is recovered when the next successful deployment
  //    of the same repository completes.
  await db.execute(sql`
    update ${deployments} f
    set recovered_at = (
      select min(s.completed_at)
      from ${deployments} s
      where s.deployment_id like ${`${toLikePattern(DERIVED_DEPLOYMENT_PREFIX)}%`}
        and s.status = 'success'
        and s.org_name = f.org_name
        and s.project_name = f.project_name
        and s.repo_name = f.repo_name
        and s.started_at > f.started_at
    )
    where f.deployment_id like ${`${toLikePattern(DERIVED_DEPLOYMENT_PREFIX)}%`}
      and f.is_failed = true
  `);

  const [totals] = await db
    .select({
      deployments: sql<number>`cast(count(*) as integer)`,
      pullRequestsLinked: sql<number>`cast(coalesce(sum(jsonb_array_length(${deployments.relatedPRs}::jsonb)), 0) as integer)`,
      failuresRecovered: sql<number>`cast(count(*) filter (where ${deployments.isFailed} = true and ${deployments.recoveredAt} is not null) as integer)`,
    })
    .from(deployments)
    .where(derived);

  const result = {
    ...totals,
    deploymentsAdded: upserted.filter((row) => row.inserted).length,
  };
  console.log(
    `[Deployments] ${result.deployments} derived (${result.deploymentsAdded} new), ${result.pullRequestsLinked} pull requests linked, ${result.failuresRecovered} failures recovered`,
  );
  return result;
}
