# DevSignals

Engineering metrics dashboard for DORA and pull request flow, built on Azure DevOps data with Next.js and Postgres.

DevSignals reads pull request and pipeline history from an Azure DevOps organization, stores it in Postgres, and calculates weekly delivery metrics as medians and 90th percentiles. The metrics are served through a JSON API and a dashboard. Everything is measured at the team and project level, never per person.

![The dashboard in demo mode: metric cards for the selected week above six twelve-week trend charts](./docs/dashboard.png)

The screenshot is the demo, which runs on synthetic data. A hosted copy of the demo is at [dev-signals-liard.vercel.app/dashboard](https://dev-signals-liard.vercel.app/dashboard). Opening it does not wait for a server: the dashboard's first request goes to `/api/metrics/weekly/latest/12`, which is generated once after each deploy and then served from Vercel's cache, with a background refresh at most once an hour and a scheduled request each night. Those figures are as old as the last refresh, which is normally no more than a day. Choosing another week or project calls `/api/metrics/weekly` on a server instance. If that instance is new, the first answer takes six to nine seconds while it starts its in-memory Postgres; the answer is then cached at the CDN, per region, for an hour and served stale for up to a week.

## Status

What the code does today, including what it does not.

| Metric | API | On the dashboard | Where the data comes from |
| --- | --- | --- | --- |
| Deployment frequency | Yes | Card and trend chart | Runs of your deploy pipelines in Azure Pipelines. Which pipelines and branches count as production is configurable. |
| Lead time for changes (p50, p90) | Yes | Card and trend chart | Each successful deployment is linked to the pull requests merged into its repository since the previous one. |
| Change failure rate | Yes | Card and trend chart | Deploy pipeline runs that failed or only partially succeeded. Rollbacks are not identified separately. |
| Time to recovery (p50, p90) | Yes | Card | From a failed deployment to the next successful deployment of the same repository. |
| PR cycle time (p50, p90) | Yes | Card and trend chart | Azure DevOps pull requests. |
| PR review wait (p50, p90) | Yes | Card and trend chart | Azure DevOps pull request threads. |
| PR size distribution | Yes | Card and distribution chart | Files changed in each pull request's latest iteration. Azure DevOps does not report line counts. |
| Flaky pipeline rate | Yes | Card | Azure Pipelines builds. |
| CI success rate | Yes | No | Azure Pipelines builds. |

Ingestion is tested against a fake of the Azure DevOps client, and has not been run against a live organization since it was reworked.

## Run the demo

Demo mode needs no accounts, tokens or database. It starts the app on an in-memory Postgres seeded with synthetic data for three invented projects.

```bash
git clone https://github.com/ncolesummers/dev-signals.git
cd dev-signals
bun install
bun run demo   # then open http://localhost:3000/dashboard
```

You need [Bun](https://bun.sh), ideally the version in `.bun-version`.

How the demo stays honest:

- The generator in `src/lib/demo` produces objects shaped like Azure DevOps API responses, and the seeder runs them through the same transformers and flaky run detection as real ingestion. Deployments are not seeded: they are derived from the generated deploy pipeline runs by the same job that runs after real ingestion. The demo cannot show a value that real ingestion could not produce.
- Demo mode takes precedence over `DATABASE_URL`. A demo process never opens a connection to a real database.
- The ingestion and deployment endpoints keep their authentication in demo mode. No secrets get default values.
- The data always reaches the present. Each day of history is generated from its own seed, so two runs on the same day show the same data. From one day to the next the same pull requests are opened on the same days, but durations and failure rates shift a little, because each team's pace is modelled relative to today. Set `DEMO_NOW` to an ISO 8601 timestamp to pin it. The hosted copy adds CDN caching on top of this, as described above.

## Run it against Azure DevOps

You need a Postgres database and an Azure DevOps personal access token that can read projects, code and builds.

```bash
git clone https://github.com/ncolesummers/dev-signals.git
cd dev-signals
bun install
cp .env.example .env.local   # then fill in the values
bun run drizzle-kit migrate  # create the tables
bun dev                      # http://localhost:3000
```

To load data, call the two ingestion endpoints with the cron secret from your environment:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/ingest/pull-requests
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/ingest/ci-runs
```

By default, a production deployment is a completed run of a pipeline whose name contains "deploy" or "release", on `main` or `master`. Set `AZURE_DEVOPS_DEPLOY_PIPELINES` and `AZURE_DEVOPS_DEPLOY_BRANCHES` to match how your pipelines are named. If your deployments do not run in Azure Pipelines, record them with `POST /api/deployments` instead; that path counts deployments and failures but does not link pull requests, so it gives no lead time.

## How it works

**Ingestion.** `src/lib/ingestion` discovers every project in the organization, then pages through pull requests and pipeline builds from the last 90 days using `azure-devops-node-api`. Pure transformer functions map the API responses to table rows. Each pull request that can still change gets a second pass that reads its review threads, to find the first review by someone other than the author and the approval time, and its latest iteration, to count the files it changes. Pull requests already stored after they closed are skipped, so runs after the first make few calls. After builds are stored, one SQL statement marks runs as flaky when the same pipeline both passed and failed on the same commit within 24 hours. Every API call is rate limited, timed out and retried on transient failures, and a project, repository or record that fails is reported without stopping the rest. Writes are upserts, so ingestion can be re-run safely.

After either ingestion, `src/lib/ingestion/deployments.ts` derives production deployments from the stored runs of the configured deploy pipelines. It links each successful deployment to the pull requests merged into its repository since the previous successful one, and stamps each failed deployment with the completion time of the next success. That is four SQL statements, and the result is a pure function of the stored runs and the rule, so it is safe to repeat and it corrects itself when the rule changes.

On Vercel, `vercel.json` schedules both ingestions daily, followed by a request that refreshes the cached opening view. Both endpoints require a bearer secret. Each endpoint does its whole run inside one request, three projects at a time. Pipeline run ingestion gives up on a project after five minutes and moves on. The first run over a large organization reads 90 days of history and may not fit in a serverless function's time limit. That has not been measured, and neither route sets `maxDuration`.

**Storage.** Three Postgres tables defined with Drizzle ORM in `src/lib/db/schema.ts`: `pull_requests`, `ci_runs` and `deployments`. Migrations are generated by `drizzle-kit` and committed under `drizzle/migrations`. `src/lib/db/client.ts` exports one `db` handle that is backed by the database in `DATABASE_URL`, or by in-process PGlite for tests and demo mode. In demo mode, importing it also loads the synthetic data, so no query can see a half-loaded database, and a process that only renders a page never creates one.

**Metric calculation.** `src/lib/metrics` computes each metric in SQL for a date range, optionally filtered or grouped by project. Durations use `percentile_cont` for p50 and p90 so a few slow outliers do not distort the picture. Definitions are in [METRICS_DEFINITIONS.md](./METRICS_DEFINITIONS.md).

**API.** Route handlers under `src/app/api/metrics` expose each metric by ISO week, for example `GET /api/metrics/pr-cycle-time?week=2025-W02&project=name`, plus `GET /api/metrics/dora` for the four deployment metrics in one response. Pass `allProjects=true` for a per-project breakdown. `GET /api/metrics/weekly?end=2026-W10&weeks=12&project=name` returns every metric for up to 26 consecutive weeks, computed with one grouped query per table. `GET /api/metrics/weekly/latest/12` returns the same shape for the last complete week and the eleven before it, across all projects. It reads nothing from the request but its path, so it is cached and regenerated in the background at most hourly; it is what the dashboard opens with. Weeks with no data come back with null percentiles and rates, not zeros, and each percentile carries its sample size. `POST /api/deployments` records a deployment and requires an API key.

**UI.** `/dashboard` is a client-rendered page that draws everything from one request. It opens with the cached latest-weeks endpoint and selects the week that response names; any other week or project is one request to the weekly endpoint. A week selector and a project filter sit above eight metric cards and six charts of the twelve weeks ending with the selected one. Each card shows the value, the 90th percentile and sample size where they apply, a status against the metric's target, and the change from the week before, coloured by whether that change is an improvement. The page opens on the last complete week, because the current week is partial. The server decides which week that is, in UTC. Components are built on shadcn/ui and Tailwind CSS.

The charts are SVG rendered by React components in `src/components/charts`, with no charting library. The geometry (axis ticks, scales, line paths with gaps for empty weeks, hit testing) is pure functions in `src/lib/charts/scale.ts`. The two percentiles of a metric share one axis that starts at zero. Each chart can be read three ways: by pointer, with a crosshair and readout; by keyboard, as a slider that the arrow keys step through and that announces each week's values; and as a table of the same numbers.

## Testing

```bash
bun run test        # unit, integration and component tests with coverage
bun run lint        # Biome
bun run typecheck   # TypeScript, strict mode
bun run test:e2e    # Playwright, against a production build started in demo mode
```

- **Unit tests** cover the transformers, review timestamp rules, the Azure DevOps client helpers (configuration, retry, rate limiting, timeouts), week arithmetic, chart geometry, and the status and trend rules.
- **Ingestion tests** run the real ingestion code against an in-memory fake of the Azure DevOps client and assert on the rows written, covering paging, re-runs, updates, retries, partial failures and flaky run detection. The fake follows the SDK's runtime behavior. Ingestion has not been re-run against a live Azure DevOps organization since these changes.
- **Integration tests** run the metric SQL, the API route handlers and the demo seeder against [PGlite](https://pglite.dev), which is Postgres compiled to WebAssembly and running in process. The schema comes from the committed migration files, so tests run against the same DDL as production. No Docker or external database is involved. Four of them start the database module in a separate process, to check that the first query in demo mode already sees the whole dataset, that it is seeded once, and that nothing in memory is created when a real database is configured or when only the server starts.
- **Component tests** render the cards, the charts and the whole dashboard page with Testing Library and happy-dom, with the API replaced by canned responses. They cover gaps in a line, keyboard and pointer exploration, the table views, loading and error states, and responses that arrive out of order.
- **End-to-end tests** in `e2e/` drive a production build with Playwright. The suite starts its own server in demo mode with the clock pinned, compares what the cards, chart readouts and tables show with what the API returns, runs axe against the page in light and dark mode, checks the layout at phone and desktop widths, and checks that the write endpoints still reject unauthenticated calls.

CI runs lint, type checking, all Bun test suites with a 60% per-file coverage threshold, a production build, and the Playwright suite.

## Deployment

The app is built for Vercel with a Neon Postgres database. Merging to `main` deploys to Vercel. The database steps are opt-in: when the repository variable `USE_NEON_DATABASE` is `true`, pull requests that change the schema get an isolated Neon branch with the migrations applied, and merging to `main` applies migrations to the production database before deploying. The variable is not set in this repository, so those steps are currently skipped. [.github/MIGRATIONS.md](./.github/MIGRATIONS.md) describes that workflow.

The hosted demo is that Vercel deployment with `DEMO_MODE=true` set for production, so it serves synthetic data and never connects to a database. The scheduled ingestion calls are rejected there, because no cron secret is configured. After each deploy the workflow waits until the public URL is serving the new deployment, then requests the health endpoint, the dashboard and the dashboard's opening request from it, and fails if any of them does.

## License

[MIT](./LICENSE)
