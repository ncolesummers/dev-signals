import { NextResponse } from "next/server";
import { z } from "zod";
import { isDemoMode } from "@/lib/db/environment";
import { resolveDemoNow } from "@/lib/demo/seed";
import {
  calculateWeeklySeries,
  listProjects,
} from "@/lib/metrics/weekly-series";
import { getLastCompleteWeek } from "@/lib/utils/week";
import { MAX_WEEKS } from "../../route";

/**
 * GET /api/metrics/weekly/latest/[weeks]
 *
 * The dashboard's opening view: every metric for the last complete week and
 * the weeks before it, across all projects. `weeks` is how many, 1 to 26.
 * The response has the same shape as GET /api/metrics/weekly.
 *
 * Unlike that endpoint, this one takes nothing from the request but its
 * path, so the response can be stored and reused. It is generated on the
 * first request for a given `weeks`, then served from the cache and
 * regenerated in the background at most once an hour. A visitor is not kept
 * waiting while a new server instance connects to (or, in demo mode, builds)
 * its database.
 *
 * The cost is freshness: the response can be up to an hour old, plus one
 * request. Just after a week ends it still names the week before as the
 * last complete one until it is regenerated.
 */
export const dynamic = "force-static";
export const revalidate = 3600;

/**
 * Nothing is generated at build time. The build has no database to read.
 */
export function generateStaticParams(): { weeks: string }[] {
  return [];
}

const weeksSchema = z.coerce
  .number({ message: "weeks must be a whole number" })
  .int("weeks must be a whole number")
  .min(1, "weeks must be at least 1")
  .max(MAX_WEEKS, `weeks must be at most ${MAX_WEEKS}`);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ weeks: string }> },
) {
  const parsed = weeksSchema.safeParse((await params).weeks);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid path",
        details: parsed.error.issues.map((issue) => ({
          parameter: "weeks",
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  // The demo generates its data relative to its own clock, which the
  // end-to-end tests pin. Everywhere else "now" is the real time.
  const end = getLastCompleteWeek(isDemoMode() ? resolveDemoNow() : new Date());

  // A failure is thrown, not answered with a 500 response. A response would
  // be stored like any other and served to every visitor for the next hour.
  // An error is not stored: the previous good copy stays in use, or, when
  // there is none, the next request tries again.
  const [weeks, projects] = await Promise.all([
    calculateWeeklySeries(end, parsed.data),
    listProjects(),
  ]);

  return NextResponse.json({ end, project: null, projects, weeks });
}
