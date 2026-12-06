/**
 * Flaky run detection.
 *
 * A batch job that runs after pipeline runs are stored. It lives apart from
 * the Azure Pipelines orchestration because it only reads and writes the
 * database, which is also why demo mode can reuse it unchanged.
 */

import { and, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { ciRuns } from "@/lib/db/schema";

/**
 * Detect flaky CI runs using pattern:
 * - Group by commitSha
 * - Within 24-hour window from first run
 * - If any runs failed AND any runs passed -> mark all as flaky
 *
 * This implements pipeline-level flaky detection as agreed in plan
 *
 * @param now - End of the 90-day analysis window. Defaults to the current time.
 */
export async function detectFlakyRuns(now: Date = new Date()): Promise<number> {
  console.log("[Flaky Detection] Starting batch analysis...");

  const startTime = Date.now();
  const MAX_DURATION_MS = 120000; // 120 seconds timeout protection
  const BATCH_SIZE = 500; // Process runs in batches to avoid memory exhaustion
  const NINETY_DAYS_AGO = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

  try {
    let offset = 0;
    let totalFlakyCount = 0;
    let totalProcessed = 0;
    let batchNumber = 1;

    while (true) {
      // Check timeout
      if (Date.now() - startTime > MAX_DURATION_MS) {
        console.warn(
          `[Flaky Detection] Timeout reached after processing ${totalProcessed} runs. Stopping early.`,
        );
        break;
      }

      // Fetch batch of CI runs with time window filter (last 90 days)
      const batchRuns = await db
        .select()
        .from(ciRuns)
        .where(
          and(
            eq(ciRuns.isFlaky, false), // Only check runs not already marked as flaky
            gte(ciRuns.startedAt, NINETY_DAYS_AGO), // Only last 90 days
          ),
        )
        .limit(BATCH_SIZE)
        .offset(offset);

      if (batchRuns.length === 0) {
        console.log(
          `[Flaky Detection] Batch ${batchNumber}: No more runs to analyze`,
        );
        break;
      }

      totalProcessed += batchRuns.length;
      console.log(
        `[Flaky Detection] Batch ${batchNumber}: Processing ${batchRuns.length} runs (offset: ${offset})`,
      );

      // Group by commitSha
      const runsByCommit = new Map<string, typeof batchRuns>();

      for (const run of batchRuns) {
        if (!run.commitSha) continue;

        if (!runsByCommit.has(run.commitSha)) {
          runsByCommit.set(run.commitSha, []);
        }

        runsByCommit.get(run.commitSha)?.push(run);
      }

      console.log(
        `[Flaky Detection] Batch ${batchNumber}: Analyzing ${runsByCommit.size} unique commits`,
      );

      // Collect all IDs to update in this batch
      const idsToMarkFlaky: number[] = [];

      // Analyze each commit's runs
      for (const [commitSha, runs] of runsByCommit.entries()) {
        // Need at least 2 runs to detect flaky behavior
        if (runs.length < 2) continue;

        // Sort by startedAt to find time window
        const sortedRuns = runs.sort(
          (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
        );

        const firstRunTime = sortedRuns[0].startedAt.getTime();

        // Filter runs within 24-hour window from first run
        const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;
        const runsInWindow = sortedRuns.filter(
          (run) => run.startedAt.getTime() - firstRunTime <= TWENTY_FOUR_HOURS,
        );

        if (runsInWindow.length < 2) continue;

        // Check for mixed success/failure
        const hasSuccess = runsInWindow.some(
          (run) => run.conclusion === "success",
        );
        const hasFailure = runsInWindow.some(
          (run) =>
            run.conclusion === "failure" ||
            run.conclusion === "partially_succeeded",
        );

        if (hasSuccess && hasFailure) {
          // Flaky pattern detected! Collect IDs to mark
          console.log(
            `[Flaky Detection] Flaky pattern detected for commit ${commitSha.substring(0, 8)} (${runsInWindow.length} runs in window)`,
          );

          for (const run of runsInWindow) {
            idsToMarkFlaky.push(run.id);
          }
        }
      }

      // Batch update all flaky runs in this batch (single query instead of N queries)
      if (idsToMarkFlaky.length > 0) {
        await db
          .update(ciRuns)
          .set({
            isFlaky: true,
            flakyTestCount: 1, // Pipeline-level, so count is 1
          })
          .where(inArray(ciRuns.id, idsToMarkFlaky));

        totalFlakyCount += idsToMarkFlaky.length;
        console.log(
          `[Flaky Detection] Batch ${batchNumber}: Marked ${idsToMarkFlaky.length} runs as flaky`,
        );
      }

      offset += BATCH_SIZE;
      batchNumber++;
    }

    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(
      `[Flaky Detection] Complete: Processed ${totalProcessed} runs, marked ${totalFlakyCount} as flaky (${duration}s)`,
    );
    return totalFlakyCount;
  } catch (error) {
    console.error("[Flaky Detection] Error during analysis:", error);
    throw error;
  }
}
