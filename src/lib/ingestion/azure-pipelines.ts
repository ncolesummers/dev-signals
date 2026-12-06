/**
 * Pipeline run ingestion from Azure Pipelines.
 *
 * For every project in the organization: page through the builds queued in
 * the last 90 days and upsert them. Once all projects are stored, a batch job
 * marks flaky runs.
 *
 * A failure in one build or project is recorded and the run continues.
 */

import {
  type Build,
  BuildQueryOrder,
} from "azure-devops-node-api/interfaces/BuildInterfaces";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ciRuns } from "@/lib/db/schema";
import {
  callApi,
  createIngestionContext,
  describeError,
  discoverProjects,
  inBatches,
  withTimeout,
} from "./azure-devops-client";
import { deriveDeployments } from "./deployments";
import { detectFlakyRuns } from "./flaky-detection";
import {
  type TransformedCIRun,
  transformCIRun,
} from "./transformers/transform-ci-run";
import {
  type CIIngestionResult,
  INGESTION_WINDOW_DAYS,
  type IngestionContext,
  type ProjectCIIngestionResult,
} from "./types";

export type { CIIngestionResult };

const PAGE_SIZE = 100;
const PROJECT_CONCURRENCY = 3;
const PROJECT_TIMEOUT_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ============================================================================
// Fetching
// ============================================================================

async function fetchBuildsForProject(
  context: IngestionContext,
  projectName: string,
): Promise<Build[]> {
  const buildApi = await context.connection.getBuildApi();
  const builds: Build[] = [];
  const seen = new Set<number>();

  // Pages by queue time rather than by continuation token. The REST API
  // returns its token in a response header, and azure-devops-node-api does
  // not pass that header on, so the token is never available here.
  //
  // Each request asks for the oldest builds queued at or after a moving
  // start time. The next start is 1ms before the last build of the page, so
  // builds queued in the same millisecond are not lost whether the API
  // treats the bound as inclusive or exclusive. Repeats are dropped by id.
  let queuedFrom = new Date(
    context.now.getTime() - INGESTION_WINDOW_DAYS * DAY_MS,
  );

  for (;;) {
    const minTime = queuedFrom;
    const page = await callApi(context, `list builds in ${projectName}`, () =>
      buildApi.getBuilds(
        projectName,
        undefined, // definitions
        undefined, // queues
        undefined, // buildNumber
        minTime,
        undefined, // maxTime
        undefined, // requestedFor
        undefined, // reasonFilter
        undefined, // statusFilter
        undefined, // resultFilter
        undefined, // tagFilters
        undefined, // properties
        PAGE_SIZE,
        undefined, // continuationToken
        undefined, // maxBuildsPerDefinition
        undefined, // deletedFilter
        BuildQueryOrder.QueueTimeAscending,
      ),
    );

    const fresh = page.filter(
      (build) => build.id !== undefined && !seen.has(build.id),
    );
    for (const build of fresh) seen.add(build.id as number);
    builds.push(...fresh);

    const lastQueuedAt = page.at(-1)?.queueTime;
    // A page with nothing new means the window cannot move forward, which
    // would take a full page of builds queued in the same millisecond.
    if (page.length < PAGE_SIZE || fresh.length === 0 || !lastQueuedAt) break;

    queuedFrom = new Date(new Date(lastQueuedAt).getTime() - 1);
  }

  return builds;
}

// ============================================================================
// Upsert
// ============================================================================

/**
 * Inserts a run, or updates it when its status has moved on or a pull
 * request link has become known. The flaky flag belongs to the detection
 * job and is never overwritten here.
 */
async function upsertCIRun(
  runData: TransformedCIRun,
): Promise<"inserted" | "updated" | "skipped"> {
  const [existing] = await db
    .select()
    .from(ciRuns)
    .where(eq(ciRuns.runId, runData.runId))
    .limit(1);

  if (!existing) {
    await db.insert(ciRuns).values(runData);
    return "inserted";
  }

  const changed =
    runData.status !== existing.status ||
    runData.conclusion !== existing.conclusion ||
    (runData.prNumber !== null && existing.prNumber === null);

  if (changed) {
    const { isFlaky: _isFlaky, flakyTestCount: _count, ...fields } = runData;
    await db.update(ciRuns).set(fields).where(eq(ciRuns.runId, runData.runId));
    return "updated";
  }

  return "skipped";
}

// ============================================================================
// Project-Level Ingestion
// ============================================================================

async function ingestProjectCIRuns(
  context: IngestionContext,
  projectName: string,
): Promise<ProjectCIIngestionResult> {
  const result: ProjectCIIngestionResult = {
    projectName,
    runsIngested: 0,
    runsUpdated: 0,
    errors: [],
  };

  let builds: Build[];
  try {
    builds = await fetchBuildsForProject(context, projectName);
  } catch (error) {
    result.errors.push({
      message: `Failed to fetch pipeline runs for project ${projectName}`,
      error: describeError(error),
    });
    return result;
  }

  for (const build of builds) {
    try {
      const action = await upsertCIRun(
        transformCIRun(build, projectName, context.config.org),
      );
      if (action === "inserted") result.runsIngested++;
      if (action === "updated") result.runsUpdated++;
    } catch (error) {
      result.errors.push({
        message: `Failed to process build ${build.id}`,
        error: describeError(error),
      });
    }
  }

  console.log(
    `[CI Ingestion] ${projectName}: ${result.runsIngested} inserted, ${result.runsUpdated} updated, ${result.errors.length} errors`,
  );

  return result;
}

// ============================================================================
// Entry Point
// ============================================================================

/**
 * Ingests pipeline runs for every project, then marks flaky runs.
 *
 * @param overrides - Replace the connection, config or clock. Used by tests.
 */
export async function ingestCIRuns(
  overrides: Partial<IngestionContext> = {},
): Promise<CIIngestionResult> {
  const result: CIIngestionResult = {
    success: true,
    projectsProcessed: 0,
    runsIngested: 0,
    runsUpdated: 0,
    flakyRunsDetected: 0,
    errors: [],
  };

  try {
    const context = await createIngestionContext(overrides);
    const projects = await callApi(context, "list projects", () =>
      discoverProjects(context.connection, context.config.excludeProjects),
    );

    await inBatches(projects, PROJECT_CONCURRENCY, async (project) => {
      const projectName = project.name ?? "Unknown";
      try {
        // One very large or stuck project must not consume the whole run
        const projectResult = await withTimeout(
          () => ingestProjectCIRuns(context, projectName),
          PROJECT_TIMEOUT_MS,
          `Pipeline run ingestion for ${projectName}`,
        );

        result.projectsProcessed++;
        result.runsIngested += projectResult.runsIngested;
        result.runsUpdated += projectResult.runsUpdated;
        for (const error of projectResult.errors) {
          result.errors.push({ project: projectName, ...error });
        }
      } catch (error) {
        result.errors.push({
          project: projectName,
          message: "Failed to ingest pipeline runs for project",
          error: describeError(error),
        });
      }
    });

    result.flakyRunsDetected = await detectFlakyRuns(context.now);
    result.deployments = await deriveDeployments(context.config.deployment);
  } catch (error) {
    result.errors.push({
      message: "Pipeline run ingestion could not start",
      error: describeError(error),
    });
    console.error("[CI Ingestion] Fatal error:", describeError(error));
  }

  result.success = result.errors.length === 0;
  return result;
}
