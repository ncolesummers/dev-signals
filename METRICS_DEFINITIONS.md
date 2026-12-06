# DevSignals metric definitions

This document defines each metric the code calculates, with the exact rule used. It describes what is implemented. Metrics that were planned and never built are listed at the end so nobody mistakes them for features.

## Principles

- **Teams and systems, not individuals.** Every metric aggregates by project or across the organization. Nothing is reported per author or per reviewer.
- **Medians and 90th percentiles, not averages.** Durations are reported as p50 and p90 using Postgres `percentile_cont`, so one pull request that sat open for a month does not move the headline number.
- **ISO weeks in UTC.** A week runs from Monday 00:00:00 to Sunday 23:59:59.999 UTC and is identified as `YYYY-Wnn`. All timestamps are stored in UTC.
- **Missing data is excluded, not guessed.** A pull request with no recorded review is left out of review wait. A metric with no qualifying rows returns `null` percentiles and a count of zero.

## Deployment metrics

These read the `deployments` table. Only rows with `environment = 'production'` are considered, and a row belongs to the week its `started_at` falls in.

### What a deployment is

Azure DevOps has no single record for "a production deployment" that covers every way a team ships, so DevSignals uses a rule. A production deployment is a completed run of a pipeline that:

- has a name matching `AZURE_DEVOPS_DEPLOY_PIPELINES` (default `*deploy*,*release*`, case-insensitive, `*` is a wildcard),
- ran on a branch matching `AZURE_DEVOPS_DEPLOY_BRANCHES` (default `main,master`), and
- was not a pull request validation run.

A run that succeeded is a successful deployment. A run that failed or partially succeeded is a failed deployment. Cancelled and in-progress runs are not deployments.

After each ingestion, a job rebuilds these rows from the stored pipeline runs. They are identified by a `deployment_id` starting with `azure-pipelines:`.

Deployments can also be recorded through `POST /api/deployments`, for teams that do not deploy with Azure Pipelines. Those rows count toward deployment frequency and change failure rate. They are never linked to pull requests or given a recovery time, so they contribute nothing to lead time or time to recovery. Using both sources for the same repository counts its deployments twice.

**Limitations of the rule:**

- The environment is inferred from the pipeline name and branch. A pipeline that deploys to several environments in one run counts as one production deployment.
- A multi-stage pipeline that builds and deploys in one run counts once, and a failure in its build stage counts as a failed deployment.
- Classic release pipelines (the Releases hub) are not read. Only pipeline runs are.

### Deployment frequency

- **Definition:** number of production deployments with `status = 'success'` in the week.
- **Target:** 5 or more per week.

### Lead time for changes

- **Definition:** p50 and p90 of `deployment.completed_at - pull_request.created_at`, taken over every pull request linked to a successful production deployment in the week.
- **Target:** median under 1 day, p90 under 3 days.
- **How pull requests are linked:** a successful deployment is linked to the pull requests merged into its repository, on a deploy branch, after the previous successful deployment of that repository started and no later than this one started. Changes that went out in a failed deployment therefore count toward the next successful one.
- **Limitations:** linking is by time and repository, not by commit ancestry, so a pull request merged seconds before a deployment that did not include it is still attributed to that deployment. The first deployment of a repository in the stored history has no earlier deployment to bound it and is linked to nothing. Measuring from pull request creation, not first commit, understates lead time for work that sat on a branch before a pull request was opened.

### Change failure rate

- **Definition:** production deployments where `is_failed` or `is_rollback` is true, divided by all production deployments in the week.
- **Target:** under 15%.
- **Limitations:** a failed deployment means the deploy pipeline run failed. An incident caused by a deployment whose pipeline succeeded is not detected. `is_rollback` is never set by any code path.

### Time to recovery

- **Definition:** p50 and p90 of `recovered_at - completed_at` over failed production deployments in the week that have been recovered.
- **Target:** median under 1 hour.
- **How recovery is found:** a failed deployment is recovered when the next successful deployment of the same repository completes. Consecutive failures all recover at that same deployment.
- **Limitation:** this measures how fast a failed deployment was followed by a good one, which is not the same as time to restore service after an incident.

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

- **Definition:** merged pull requests bucketed by the number of files they change.

| Bucket | Files changed |
| --- | --- |
| XS | 1 to 2 |
| S | 3 to 5 |
| M | 6 to 10 |
| L | 11 to 20 |
| XL | more than 20 |

- **Target:** 80% of pull requests are M or smaller.
- **Why files and not lines:** Azure DevOps does not report lines added or deleted for a pull request. The file count comes from the changes in the pull request's latest iteration, which is the full difference from the target branch.
- **Limitations:** a file count treats a one-line change and a rewrite of the same file alike, and generated files or lockfiles count like any other. Counting stops at 1000 files. A pull request whose size could not be fetched is left out of the distribution, not counted as small.

## Pipeline metrics

These read the `ci_runs` table. Both are returned by `GET /api/metrics/weekly`, and the flaky pipeline rate has a card on the dashboard. A run belongs to the week its `started_at` falls in.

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

## Status on the dashboard

Each card shows one of three statuses, from the bands in `src/lib/dashboard/status.ts`. "On Target" means the target above is met. A metric with no data in the week has no status.

| Metric | On Target | Needs Attention | Off Target |
| --- | --- | --- | --- |
| Deployment frequency | 5 or more | 2 to 4 | under 2 |
| Lead time for changes, median | under 1 day | under 3 days | 3 days or more |
| Change failure rate | under 15% | under 25% | 25% or more |
| Time to recovery, median | under 1 hour | under 4 hours | 4 hours or more |
| PR cycle time, median | under 4 hours | under 1 day | 1 day or more |
| PR review wait, median | under 2 hours | under 8 hours | 8 hours or more |
| Pull requests of size M or smaller | 80% or more | 60% or more | under 60% |
| Flaky pipeline rate | under 5% | under 10% | 10% or more |

The status uses the median only. The 90th percentile is shown on the card, in the chart and in the table, but it is not compared with its target.
