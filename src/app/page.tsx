import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function Home() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-zinc-50 to-zinc-100 dark:from-zinc-950 dark:to-black">
      <main className="flex w-full max-w-4xl flex-col items-center gap-12 px-6 py-16 text-center">
        {/* Hero Section */}
        <div className="space-y-6">
          <h1 className="text-5xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 sm:text-6xl md:text-7xl">
            DevSignals
          </h1>
          <p className="mx-auto max-w-2xl text-xl text-zinc-600 dark:text-zinc-400">
            Weekly delivery metrics for teams on Azure DevOps
          </p>
        </div>

        {/* Value Proposition */}
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border bg-white p-6 shadow-sm dark:bg-zinc-900">
            <h3 className="mb-2 font-semibold text-zinc-950 dark:text-zinc-50">
              DORA Metrics
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Deployment frequency, lead time for changes, change failure rate
              and time to recovery
            </p>
          </div>
          <div className="rounded-lg border bg-white p-6 shadow-sm dark:bg-zinc-900">
            <h3 className="mb-2 font-semibold text-zinc-950 dark:text-zinc-50">
              Flow Diagnostics
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Pull request cycle time, review wait and size, reported as medians
              and 90th percentiles
            </p>
          </div>
          <div className="rounded-lg border bg-white p-6 shadow-sm dark:bg-zinc-900">
            <h3 className="mb-2 font-semibold text-zinc-950 dark:text-zinc-50">
              Week by Week
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Calculated on demand for any ISO week, with the change from the
              week before
            </p>
          </div>
          <div className="rounded-lg border bg-white p-6 shadow-sm dark:bg-zinc-900">
            <h3 className="mb-2 font-semibold text-zinc-950 dark:text-zinc-50">
              Team-Focused
            </h3>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Measured per project and organization, never per person
            </p>
          </div>
        </div>

        {/* CTA Button */}
        <div className="flex flex-col gap-4 sm:flex-row">
          <Link href="/dashboard">
            <Button size="lg" className="min-w-[200px]">
              View Dashboard
            </Button>
          </Link>
          <Link href="/api/health">
            <Button size="lg" variant="outline" className="min-w-[200px]">
              API Health
            </Button>
          </Link>
        </div>
      </main>
    </div>
  );
}
