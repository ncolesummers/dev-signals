# DevSignals metric definitions

This document defines each metric the code calculates, with the exact rule used. It describes what is implemented. Metrics that were planned and never built are listed at the end so nobody mistakes them for features.

## Principles

- **Teams and systems, not individuals.** Every metric aggregates by project or across the organization. Nothing is reported per author or per reviewer.
- **Medians and 90th percentiles, not averages.** Durations are reported as p50 and p90 using Postgres `percentile_cont`, so one pull request that sat open for a month does not move the headline number.
- **ISO weeks in UTC.** A week runs from Monday 00:00:00 to Sunday 23:59:59.999 UTC and is identified as `YYYY-Wnn`. All timestamps are stored in UTC.
- **Missing data is excluded, not guessed.** A pull request with no recorded review is left out of review wait. A metric with no qualifying rows returns `null` percentiles and a count of zero.

## Deployment metrics

These read the `deployments` table. Only rows with `environment = 'production'` are considered, and a row belongs to the week its `started_at` falls in.

### Deployment frequency

- **Definition:** number of production deployments with `status = 'success'` in the week.
- **Target:** 5 or more per week.

### Lead time for changes

- **Definition:** p50 and p90 of `deployment.completed_at - pull_request.created_at`, taken over every pull request listed in a successful production deployment's `related_prs`.
- **Target:** median under 1 day, p90 under 3 days.
- **Limitation:** nothing populates `related_prs` yet, so this returns no value for real data.

### Change failure rate

- **Definition:** production deployments where `is_failed` or `is_rollback` is true, divided by all production deployments in the week.
- **Target:** under 15%.
- **Limitation:** `is_rollback` is never set by any code path. Only deployments recorded with `status: "failure"` count as failures.

### Time to recovery

- **Definition:** p50 and p90 of `recovered_at - completed_at` over failed production deployments that have both timestamps.
- **Target:** median under 1 hour.
- **Limitation:** nothing writes `recovered_at` yet, so this returns no value.

## Pull request metrics

These read the `pull_requests` table. Draft pull requests are excluded, and a pull request belongs to the week it was created in.

### PR cycle time

- **Definition:** p50 and p90 of `merged_at - created_at` over merged pull requests.
- **Target:** median under 4 hours, p90 under 1 day.
- **Note:** Azure DevOps reports one close time for a completed pull request, and that is used as the merge time.

### PR review wait

- **Definition:** p50 and p90 of `first_review_at - created_at` over pull requests that have a first review time.
- **Target:** median under 2 hours, p90 under 8 hours.
- **How first review is found:** the earliest of a comment by someone other than the pull request's author, or a reviewer's vote. System messages (a reviewer being added, a policy update, a new push), the author's own comments, deleted comments and vote resets do not count.
- **How approval is found:** the time of the earliest approving vote, provided a reviewer still holds an approving vote. If the threads contain no vote records, it falls back to the earliest comment thread an approving reviewer took part in, which is an approximation.

### PR size distribution

- **Definition:** merged pull requests bucketed by `additions + deletions`.

| Bucket | Lines changed |
| --- | --- |
| XS | 0 to 50 |
| S | 51 to 200 |
| M | 201 to 500 |
| L | 501 to 1000 |
| XL | more than 1000 |

- **Target:** 80% of pull requests are S or smaller.
- **Limitation:** ingestion does not fetch line counts yet. `additions` and `deletions` are stored as zero, so every pull request is counted as XS.

## Pipeline metrics

These read the `ci_runs` table and are available as library functions in `src/lib/metrics/flaky-tests.ts`. They have no API route and are not on the dashboard. A run belongs to the week its `started_at` falls in.

### Flaky pipeline rate

- **Definition:** runs marked flaky divided by all runs.
- **Target:** under 5%.
- **How a run is marked flaky:** after ingestion, runs are grouped by project, pipeline and commit. If the runs in one group that started within 24 hours of the first include both a success and a failure, all of them are marked flaky: the code did not change between the two outcomes. This detects flakiness at the pipeline level, not per test. A failed build that is re-run in place keeps its build id in Azure DevOps and is not detected.

### CI success rate

- **Definition:** runs with `conclusion = 'success'` divided by all runs.

## Planned and not implemented

These appeared in earlier versions of this document. None of them exists in the code.

- Percentage of pull requests merged by Wednesday
- Reviewer response within 24 hours
- Blocked pull request panel
- Counter-metric guardrails
- Weekly batch aggregation and data retention rules. Metrics are calculated on demand from the raw tables, and nothing deletes old rows.
