"use client";

import * as React from "react";
import { ChartCard } from "@/components/charts/chart-card";
import { ColumnChart } from "@/components/charts/column-chart";
import { TrendChart } from "@/components/charts/trend-chart";
import { MetricCard } from "@/components/dashboard/metric-card";
import { ProjectSelector } from "@/components/dashboard/project-selector";
import {
  useWeekSelection,
  WeekSelector,
} from "@/components/dashboard/week-selector";
import { Button } from "@/components/ui/button";
import {
  type DurationChart,
  durationChart,
  percentileDetail,
  sizeChart,
  smallShare,
  weekCategories,
} from "@/lib/dashboard/chart-data";
import {
  compare,
  countOf,
  formatHours,
  formatPercentage,
} from "@/lib/dashboard/format";
import { statusOf } from "@/lib/dashboard/status";
import {
  TREND_WEEKS,
  useWeeklyMetrics,
} from "@/lib/dashboard/use-weekly-metrics";
import type { WeeklyMetrics } from "@/lib/metrics/weekly-series";
import { formatWeekRange } from "@/lib/utils/week";

const SERIES_1 = "var(--chart-1)";
const SERIES_2 = "var(--chart-2)";

const percent = (value: number) => `${value.toFixed(1)}%`;
const whole = (value: number) => String(value);

/**
 * Dashboard page.
 *
 * Shows the selected week's delivery and pull request metrics as cards, each
 * with a status against its target and the change from the week before, and
 * charts of the twelve weeks ending with the selected one. Everything on the
 * page comes from one request: the opening view from
 * /api/metrics/weekly/latest, which the server can answer from its cache, and
 * any other selection from /api/metrics/weekly.
 */
export default function DashboardPage() {
  const { selectedWeek, setSelectedWeek } = useWeekSelection();
  const [project, setProject] = React.useState<string | null>(null);
  const { data, isLoading, error, retry } = useWeeklyMetrics(
    selectedWeek,
    project,
  );

  // The opening view is loaded without a week. Its response names the last
  // complete week, which becomes the selection.
  React.useEffect(() => {
    if (data) setSelectedWeek((week) => week ?? data.end);
  }, [data, setSelectedWeek]);

  const weeks = data?.weeks ?? [];
  const current = weeks.at(-1);
  const previous = weeks.at(-2);

  return (
    <main className="container mx-auto space-y-10 px-4 py-8">
      <div className="space-y-2">
        <h1 className="text-4xl font-bold tracking-tight">
          Engineering Metrics
        </h1>
        <p className="text-muted-foreground">
          Deployment frequency, lead time, and pull request cycle and review
          times, by week, with {TREND_WEEKS}-week trends
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        {selectedWeek ? (
          <>
            <WeekSelector
              value={selectedWeek}
              onValueChange={setSelectedWeek}
              ariaLabel="Week"
            />
            <ProjectSelector
              projects={data?.projects ?? []}
              value={project}
              onValueChange={setProject}
            />
          </>
        ) : (
          // Holds the row's height until the week is known, after mounting
          <div className="h-9" />
        )}
      </div>

      {error ? (
        <div
          role="alert"
          className="flex flex-col items-start gap-3 rounded-lg border border-destructive/50 p-6"
        >
          <p className="font-medium">The metrics could not be loaded.</p>
          <p className="text-sm text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : (
        // While a new selection loads, the previous one stays in place, dimmed
        <div
          aria-busy={isLoading}
          className={
            isLoading && current
              ? "space-y-10 opacity-60 transition-opacity"
              : "space-y-10"
          }
        >
          <Cards current={current} previous={previous} />
          {current ? (
            <Trends weeks={weeks} />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              Loading trends
            </p>
          )}
          {data && (
            <p className="text-center text-sm text-muted-foreground">
              Showing metrics for {data.end} ({formatWeekRange(data.end)}, UTC)
              {data.project ? ` in ${data.project}` : " across all projects"}.
              Trends cover the {weeks.length} weeks ending with it.
            </p>
          )}
        </div>
      )}
    </main>
  );
}

interface CardsProps {
  /** The selected week. Undefined until the first response arrives. */
  current: WeeklyMetrics | undefined;
  /** The week before it */
  previous: WeeklyMetrics | undefined;
}

function Cards({ current, previous }: CardsProps) {
  const isLoading = !current;

  const flakyRate = current?.pipelines.flakyRate ?? null;
  const failureRate = current?.deployments.failureRate ?? null;
  const small = current ? smallShare(current.prSize) : null;

  // Change from the week before, with whether it is an improvement
  const change = (
    pick: (week: WeeklyMetrics) => number | null,
    higherIsBetter: boolean,
  ) => {
    const result =
      current && previous
        ? compare(pick(current), pick(previous), higherIsBetter)
        : undefined;
    return { trend: result?.direction, trendSentiment: result?.sentiment };
  };

  return (
    <>
      <section aria-labelledby="delivery-heading" className="space-y-4">
        <h2 id="delivery-heading" className="text-xl font-semibold">
          Delivery
        </h2>
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            name="Deployment Frequency"
            value={current?.deployments.successful ?? null}
            unit="deployments"
            description="Successful production deployments in the week"
            detail="Target: 5 or more a week"
            status={statusOf(
              "deploymentFrequency",
              current?.deployments.successful ?? null,
            )}
            {...change((week) => week.deployments.successful, true)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Lead Time for Changes"
            value={current ? formatHours(current.leadTime.p50Hours) : null}
            unit="median"
            description="From opening a pull request to its production deployment"
            detail={
              current &&
              percentileDetail(
                current.leadTime,
                "change",
                "No changes were deployed this week",
              )
            }
            status={statusOf("leadTime", current?.leadTime.p50Hours ?? null)}
            {...change((week) => week.leadTime.p50Hours, false)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Change Failure Rate"
            value={current ? formatPercentage(failureRate) : null}
            unit={failureRate === null ? undefined : "%"}
            description="Share of production deployments that failed"
            detail={
              current &&
              (current.deployments.total === 0
                ? "No deployments this week"
                : `${current.deployments.failed} of ${countOf(current.deployments.total, "deployment")}`)
            }
            status={statusOf("changeFailureRate", failureRate)}
            {...change((week) => week.deployments.failureRate, false)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Time to Recovery"
            value={
              current ? formatHours(current.timeToRecovery.p50Hours) : null
            }
            unit="median"
            description="From a failed deployment to the next successful one"
            detail={
              current &&
              percentileDetail(
                current.timeToRecovery,
                "recovered failure",
                "No failed deployments were recovered this week",
              )
            }
            status={statusOf(
              "timeToRecovery",
              current?.timeToRecovery.p50Hours ?? null,
            )}
            {...change((week) => week.timeToRecovery.p50Hours, false)}
            isLoading={isLoading}
          />
        </div>
      </section>

      <section aria-labelledby="flow-heading" className="space-y-4">
        <h2 id="flow-heading" className="text-xl font-semibold">
          Pull requests and pipelines
        </h2>
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            name="PR Cycle Time"
            value={current ? formatHours(current.cycleTime.p50Hours) : null}
            unit="median"
            description="From opening a pull request to merging it"
            detail={
              current &&
              percentileDetail(
                current.cycleTime,
                "merged pull request",
                "No pull requests opened this week have merged",
              )
            }
            status={statusOf("cycleTime", current?.cycleTime.p50Hours ?? null)}
            {...change((week) => week.cycleTime.p50Hours, false)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Review Wait"
            value={current ? formatHours(current.reviewWait.p50Hours) : null}
            unit="median"
            description="From opening a pull request to its first review"
            detail={
              current &&
              percentileDetail(
                current.reviewWait,
                "reviewed pull request",
                "No pull requests opened this week have been reviewed",
              )
            }
            status={statusOf(
              "reviewWait",
              current?.reviewWait.p50Hours ?? null,
            )}
            {...change((week) => week.reviewWait.p50Hours, false)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Small Pull Requests"
            value={current ? formatPercentage(small) : null}
            unit={small === null ? undefined : "%"}
            description="Merged pull requests that change 10 files or fewer"
            detail={
              current &&
              (current.prSize.total === 0
                ? "No merged pull requests with a known size"
                : `${current.prSize.xs + current.prSize.s + current.prSize.m} of ${countOf(current.prSize.total, "merged pull request")}`)
            }
            status={statusOf("smallPullRequests", small)}
            {...change((week) => smallShare(week.prSize), true)}
            isLoading={isLoading}
          />
          <MetricCard
            name="Flaky Pipeline Runs"
            value={current ? formatPercentage(flakyRate) : null}
            unit={flakyRate === null ? undefined : "%"}
            description="Runs of a pipeline that both passed and failed on one commit"
            detail={
              current &&
              (current.pipelines.runs === 0
                ? "No pipeline runs this week"
                : `${current.pipelines.flaky} of ${countOf(current.pipelines.runs, "run")}`)
            }
            status={statusOf("flakyRate", flakyRate)}
            {...change((week) => week.pipelines.flakyRate, false)}
            isLoading={isLoading}
          />
        </div>
      </section>
    </>
  );
}

function Trends({ weeks }: { weeks: WeeklyMetrics[] }) {
  const categories = weekCategories(weeks);
  const weekNames = categories.map((category) => category.description);
  const sizes = sizeChart(weeks);

  return (
    <section aria-labelledby="trends-heading" className="space-y-4">
      <h2 id="trends-heading" className="text-xl font-semibold">
        {weeks.length}-week trends
      </h2>
      <div className="grid gap-6 lg:grid-cols-2">
        <ChartCard
          title="Deployments per week"
          description="Successful production deployments"
          isEmpty={weeks.every((week) => week.deployments.total === 0)}
          table={{
            columns: ["Week", "Successful", "Failed"],
            rows: weeks.map((week, i) => [
              weekNames[i],
              String(week.deployments.successful),
              String(week.deployments.failed),
            ]),
          }}
        >
          <ColumnChart
            label="Deployments per week"
            valueLabel="successful deployments"
            categories={categories}
            values={weeks.map((week) => week.deployments.successful)}
            color={SERIES_1}
            formatValue={whole}
            formatTick={whole}
            note={(i) => `${weeks[i].deployments.failed} failed`}
          />
        </ChartCard>

        <ChartCard
          title="Change failure rate"
          description="Share of production deployments that failed"
          isEmpty={weeks.every((week) => week.deployments.total === 0)}
          table={{
            columns: ["Week", "Failure rate", "Failed", "Deployments"],
            rows: weeks.map((week, i) => [
              weekNames[i],
              week.deployments.failureRate === null
                ? "No data"
                : percent(week.deployments.failureRate),
              String(week.deployments.failed),
              String(week.deployments.total),
            ]),
          }}
        >
          <TrendChart
            label="Change failure rate by week"
            categories={categories}
            series={[
              {
                key: "rate",
                label: "Failure rate",
                color: SERIES_1,
                values: weeks.map((week) => week.deployments.failureRate),
              },
            ]}
            formatValue={percent}
            formatTick={(value) => `${value}%`}
            note={(i) =>
              `${weeks[i].deployments.failed} of ${countOf(weeks[i].deployments.total, "deployment")}`
            }
          />
        </ChartCard>

        <PercentileChart
          title="Lead time for changes"
          description="From opening a pull request to its production deployment"
          noun="change"
          weekNames={weekNames}
          categories={categories}
          chart={durationChart(weeks, (week) => week.leadTime)}
        />
        <PercentileChart
          title="PR cycle time"
          description="From opening a pull request to merging it, by the week it was opened"
          noun="merged pull request"
          weekNames={weekNames}
          categories={categories}
          chart={durationChart(weeks, (week) => week.cycleTime)}
        />
        <PercentileChart
          title="Review wait"
          description="From opening a pull request to its first review, by the week it was opened"
          noun="reviewed pull request"
          weekNames={weekNames}
          categories={categories}
          chart={durationChart(weeks, (week) => week.reviewWait)}
        />

        <ChartCard
          title="PR size distribution"
          description={`Files changed in the ${countOf(sizes.total, "pull request")} opened in these weeks and since merged`}
          isEmpty={sizes.total === 0}
          table={{
            columns: ["Size", "Pull requests", "Share"],
            rows: sizes.categories.map((category, i) => [
              category.description,
              String(sizes.values[i]),
              percent(sizes.shares[i]),
            ]),
          }}
        >
          <ColumnChart
            label="Pull requests by size"
            valueLabel="pull requests"
            categories={sizes.categories}
            values={sizes.values}
            color={SERIES_1}
            formatValue={whole}
            formatTick={whole}
            showValues
            note={(i) => `${percent(sizes.shares[i])} of the total`}
          />
        </ChartCard>
      </div>
    </section>
  );
}

interface PercentileChartProps {
  title: string;
  description: string;
  /** What is being timed, singular, for the sample size */
  noun: string;
  weekNames: string[];
  categories: ReturnType<typeof weekCategories>;
  chart: DurationChart;
}

/** Median and 90th percentile of a duration, by week, on one axis */
function PercentileChart({
  title,
  description,
  noun,
  weekNames,
  categories,
  chart,
}: PercentileChartProps) {
  const cell = (value: number | null) =>
    value === null ? "No data" : chart.formatValue(value);

  return (
    <ChartCard
      title={title}
      description={description}
      isEmpty={chart.counts.every((count) => count === 0)}
      table={{
        columns: ["Week", "Median", "90th percentile", "Sample size"],
        rows: weekNames.map((name, i) => [
          name,
          cell(chart.p50[i]),
          cell(chart.p90[i]),
          String(chart.counts[i]),
        ]),
      }}
    >
      <TrendChart
        label={`${title} by week`}
        categories={categories}
        series={[
          {
            key: "p50",
            label: "Median",
            shortLabel: "p50",
            color: SERIES_1,
            values: chart.p50,
          },
          {
            key: "p90",
            label: "90th percentile",
            shortLabel: "p90",
            color: SERIES_2,
            values: chart.p90,
          },
        ]}
        formatValue={chart.formatValue}
        formatTick={(value) => `${value}${chart.unit}`}
        note={(i) => countOf(chart.counts[i], noun)}
      />
    </ChartCard>
  );
}
