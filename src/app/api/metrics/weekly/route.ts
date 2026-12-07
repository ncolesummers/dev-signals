import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isDemoMode } from "@/lib/db/environment";
import {
  calculateWeeklySeries,
  listProjects,
} from "@/lib/metrics/weekly-series";
import { getCurrentWeek, isValidWeekIdentifier } from "@/lib/utils/week";

export const MAX_WEEKS = 26;
export const DEFAULT_WEEKS = 12;

const querySchema = z.object({
  end: z
    .string()
    .refine(isValidWeekIdentifier, {
      message:
        'end must be an ISO week that exists, such as "2026-W10". Use YYYY-Wnn.',
    })
    .optional(),
  weeks: z.coerce
    .number({ message: "weeks must be a whole number" })
    .int("weeks must be a whole number")
    .min(1, "weeks must be at least 1")
    .max(MAX_WEEKS, `weeks must be at most ${MAX_WEEKS}`)
    .default(DEFAULT_WEEKS),
  project: z.string().min(1).max(255).optional(),
});

/**
 * Lets a CDN keep demo responses: fresh for an hour, then served stale for
 * up to a week while a new copy is fetched in the background.
 *
 * Demo data is synthetic, public and changes only a little from day to day,
 * and a visitor should not wait for a new server instance to build its
 * database. Responses from a real database are never cached this way.
 */
export const DEMO_CACHE_CONTROL =
  "public, max-age=0, s-maxage=3600, stale-while-revalidate=604800";

function cacheHeaders(): HeadersInit {
  return isDemoMode() ? { "Cache-Control": DEMO_CACHE_CONTROL } : {};
}

/**
 * GET /api/metrics/weekly
 *
 * Every metric for a run of consecutive ISO weeks, oldest first. This is
 * what the dashboard's charts read.
 *
 * Query parameters:
 * - `end`: last week of the series, as YYYY-Wnn. Defaults to the current week.
 * - `weeks`: how many weeks, 1 to 26. Defaults to 12.
 * - `project`: limit to one project. Defaults to all projects.
 *
 * The response also lists every project that has data, for building a
 * project filter.
 *
 * Weeks with no data are included. Their counts are 0, and their
 * percentiles and rates are null, not 0.
 */
export async function GET(request: NextRequest) {
  const parsed = querySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid query parameters",
        details: parsed.error.issues.map((issue) => ({
          parameter: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  const { weeks: weekCount, project } = parsed.data;
  const end = parsed.data.end ?? getCurrentWeek();

  try {
    const [weeks, projects] = await Promise.all([
      calculateWeeklySeries(end, weekCount, project),
      listProjects(),
    ]);

    return NextResponse.json(
      { end, project: project ?? null, projects, weeks },
      { headers: cacheHeaders() },
    );
  } catch (error) {
    console.error("[API] Error calculating weekly metrics:", error);
    return NextResponse.json(
      { error: "Failed to calculate weekly metrics" },
      { status: 500 },
    );
  }
}
