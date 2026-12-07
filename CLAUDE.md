# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

DevSignals is an engineering metrics dashboard for DORA and pull request flow. It ingests pull request and pipeline data from Azure DevOps into Postgres, calculates weekly metrics as medians and 90th percentiles, and serves them through a JSON API and a dashboard. Metrics are reported per project or organization, never per person.

`README.md` has a status table of which metrics work end to end. `METRICS_DEFINITIONS.md` has the exact rule for each metric. Keep both true when behavior changes.

## Development Commands

This project uses **Bun** (version pinned in `.bun-version`), not npm or yarn.

```bash
bun run demo           # Start in demo mode: in-memory database, synthetic data
bun dev                # Start development server (http://localhost:3000)
bun run build          # Build for production
bun start              # Start production server
bun run lint           # Biome lint and format check
bun run format         # Auto-format with Biome
bun run typecheck      # TypeScript, strict mode
bun run test           # Unit, integration and component tests with coverage
bun run test:unit
bun run test:integration
bun run test:components
bun run test:e2e       # Playwright against a demo-mode production build
```

```bash
bun run drizzle-kit generate   # Create a migration from schema changes
bun run drizzle-kit migrate    # Apply migrations to the database in DATABASE_URL
bun run drizzle-kit studio     # Open Drizzle Studio
```

Migrations are applied by GitHub Actions at deploy time, not at runtime. See "Database Migrations" below.

## Debugging & Troubleshooting with Next.js MCP

**CRITICAL**: This project uses Next.js 16, which includes built-in MCP (Model Context Protocol) support for real-time diagnostics. The `next-devtools-mcp` server is THE PRIMARY TOOL for troubleshooting running Next.js applications and should ALWAYS be used before manual file inspection or curl-based testing.

### Why MCP is Essential

- **Real-time error detection**: Access build errors, runtime errors, and TypeScript errors directly from the running dev server
- **Live application state**: Query routes, components, server actions, and configuration without reading files
- **Browser-level testing**: Execute JavaScript in actual browser context (not just HTTP requests)
- **Context-aware debugging**: Understand your app's runtime state, not just its source code

### Quick Start

1. **Always start with `init`**: Call the `mcp__next-devtools__init` tool at the beginning of ANY Next.js debugging session
   ```
   This establishes documentation requirements and sets up proper context
   ```

2. **Start your dev server**: Run `bun dev` to start Next.js with MCP enabled at `http://localhost:3000/_next/mcp`

3. **Query runtime state**: Use `mcp__next-devtools__nextjs_runtime` to access live diagnostics
   - `action='discover_servers'`: Find all running Next.js dev servers (auto-discovery on ports 3000, 3001, etc.)
   - `action='list_tools'`: See all available runtime diagnostic tools
   - `action='call_tool'`: Execute specific tools (e.g., `get_errors`, `get_logs`, `get_project_metadata`)

### Available MCP Tools

| Tool | When to Use |
|------|-------------|
| `nextjs_runtime` | **PRIMARY TOOL** - Always use FIRST for any Next.js debugging, error investigation, or state queries |
| `nextjs_docs` | Search official Next.js documentation (always prefer over assumptions or outdated knowledge) |
| `browser_eval` | Test pages with Playwright for visual verification and client-side JavaScript testing |
| `upgrade_nextjs_16` | Execute automated codemods for version upgrades |
| `enable_cache_components` | Migrate to Cache Components with automated error detection and fixes |

### Runtime Diagnostics Workflow

**IMPORTANT**: Always use `nextjs_runtime` instead of manual file searches or curl commands when investigating running applications.

1. **Check for errors**: `call_tool` with `get_errors` to retrieve all current build/runtime/type errors
2. **Review logs**: `call_tool` with `get_logs` to access development log file (includes browser console + server output)
3. **Inspect routes**: `call_tool` with `get_page_metadata` to understand page structure and rendering
4. **Query config**: `call_tool` with `get_project_metadata` to see project structure and dev server URL

### Best Practices

- **Always `init` first**: Call `mcp__next-devtools__init` at the start of every Next.js session
- **Prefer runtime over static**: Use `nextjs_runtime` before reading files or running grep/find commands
- **Use browser automation**: For page verification, use `browser_eval` (executes real JavaScript) instead of `curl` (only fetches HTML)
- **Query docs, don't assume**: Always use `nextjs_docs` for Next.js questions instead of relying on prior knowledge
- **Auto-discovery works**: No need to manually specify ports. MCP auto-discovers running servers on common ports

### Troubleshooting MCP Connection

If MCP endpoint is not available:

1. **Check Next.js version**: Must be v16+ (`bun list next`)
2. **Verify dev server is running**: `bun dev` should show server started successfully
3. **Check MCP endpoint**: Visit `http://localhost:3000/_next/mcp` in browser (should show MCP metadata)
4. **Restart dev server**: Stop and restart `bun dev` to reinitialize MCP endpoint

### Example: Debugging a Runtime Error

```
❌ DON'T: Manually read files and guess at the issue
✅ DO:
1. Call mcp__next-devtools__init
2. Call nextjs_runtime with action='list_tools'
3. Call nextjs_runtime with action='call_tool', toolName='get_errors'
4. Review actual runtime errors from the dev server
5. Call nextjs_runtime with action='call_tool', toolName='get_logs' for detailed logs
6. Use browser_eval to test the page in a real browser context
```

## Tech Stack

- **Next.js 16** (App Router) with the React Compiler enabled
- **React 19**
- **Bun** as runtime, package manager and test runner
- **Postgres** (Neon in production) with **Drizzle ORM**
- **PGlite** for integration tests
- **Tailwind CSS v4** and **shadcn/ui** (New York variant)
- **Biome** for linting and formatting

## Architecture

### Data flow

1. **Ingestion** (`src/lib/ingestion/`): reads pull requests and pipeline builds from the Azure DevOps REST API and upserts them.
2. **Calculation** (`src/lib/metrics/`): computes each metric in SQL for a date range, on demand. There is no batch aggregation.
3. **API** (`src/app/api/`): one route per metric, keyed by ISO week, plus ingestion triggers and a deployment recording endpoint.
4. **Dashboard** (`src/app/dashboard/`): client-rendered page that draws metric cards and SVG charts. It opens with `GET /api/metrics/weekly/latest/12`, a statically cached route that is regenerated at most hourly and where the server picks the last complete week, then uses `GET /api/metrics/weekly` for any other week or project. Chart geometry is pure functions in `src/lib/charts/`, and card statuses and formatting are in `src/lib/dashboard/`.

### Ingestion

- `azure-devops-client.ts`: environment validation with Zod, connection setup, project discovery, and `callApi`, which every Azure DevOps call goes through for rate limiting, a timeout and retries. `createIngestionContext` builds the config, connection and clock for a run; tests pass their own.
- `transformers/`: pure functions that map API responses to table rows. `transform-pr.ts` also derives first review and approval times from comment threads and votes, and counts changed files.
- `azure-devops.ts`: pull request ingestion (fetch, transform, enrich, upsert). Closed pull requests already stored with a size are skipped without API calls.
- `azure-pipelines.ts`: build ingestion. Pages by queue time, because the SDK does not expose the REST API's continuation token.
- `flaky-detection.ts`: one SQL statement that marks flaky runs after builds are stored.
- `types.ts`: shared result and config types.

- `deployments.ts`: runs after either ingestion and in demo mode. Derives production deployments from stored pipeline runs that match the configured deploy pipelines and branches, links merged pull requests to them, and records recoveries. It owns rows whose `deployment_id` starts with `azure-pipelines:` and never touches rows recorded through `POST /api/deployments`.

Configuration:

```bash
AZURE_DEVOPS_PAT="your_pat_here"                    # Required
AZURE_DEVOPS_ORG="your_org_name"                    # Required
AZURE_DEVOPS_EXCLUDE_PROJECTS="project1,project2"   # Optional
AZURE_DEVOPS_DEPLOY_PIPELINES="*deploy*,*release*"  # Optional, which pipelines deploy to production
AZURE_DEVOPS_DEPLOY_BRANCHES="main,master"          # Optional
AZURE_DEVOPS_REQUEST_TIMEOUT="30000"                # Optional (ms)
AZURE_DEVOPS_MAX_RETRIES="3"                        # Optional
AZURE_DEVOPS_RATE_LIMIT_PER_MIN="200"               # Optional
```

### Authentication

- `GET /api/ingest/*` requires `Authorization: Bearer $CRON_SECRET`.
- `POST /api/deployments` requires `Authorization: Bearer $DEPLOYMENT_API_KEY`.
- Never weaken or bypass either check, and never add default values for these secrets outside test setup.

### Database

Three tables in `src/lib/db/schema.ts`: `pull_requests`, `ci_runs` and `deployments`. Types are inferred from the schema (`$inferSelect`, `$inferInsert`).

`src/lib/db/client.ts` exports a single `db`. `resolveDatabaseMode` in `environment.ts` picks what backs it:

- `test`: under a test runner, an empty in-memory PGlite database (`test-client.ts`).
- `demo`: with `DEMO_MODE=true`, an in-memory PGlite database. It is seeded the first time `src/lib/db/client.ts` is imported (`src/lib/db/prepare.ts`), not at server start, because on Vercel the page and the API run as separate processes and each would otherwise build its own database. Demo mode wins over `DATABASE_URL`.

Application code imports `db` from `@/lib/db/client`. Only code that runs during seeding (`src/lib/demo/seed.ts`, `src/lib/ingestion/flaky-detection.ts`, `src/lib/ingestion/deployments.ts`) imports the raw handle from `@/lib/db/connection`; importing the client there would deadlock.
- `postgres`: otherwise, the database in `DATABASE_URL`.

Both PGlite modes build their schema by applying the files in `drizzle/migrations` (`pglite.ts`).

### Demo mode

`src/lib/demo/dataset.ts` generates synthetic Azure DevOps API objects (pull requests, threads, reviewers, builds, including deploy pipeline runs). `seed.ts` loads them through the real transformers, then runs the real flaky detection and deployment derivation jobs. Rules:

- Never seed a column that real ingestion cannot populate. The demo must not show features the product lacks.
- All names are invented. No real organization, project, repository or person names.
- No auth bypass and no default secrets in demo mode.
- Keep generation deterministic. Each project day is generated from its own seed, and every random draw happens whatever `now` is; `now` only decides which records are kept. Do not put a random draw behind a condition that depends on `now`.

### Database Migrations

Migrations run in GitHub Actions, not when the app starts, so serverless instances cannot race each other.

- `preview.yml` runs on pull requests that change the schema, migrations or migration runner. It creates a Neon branch named `preview/pr-{number}`, applies migrations to it and deploys a Vercel preview. Neon branches cost money while they exist, which is why the workflow is path filtered.
- `production.yml` runs on merge to `main`. It applies migrations to the production database, then deploys to Vercel.
- `cleanup.yml` deletes the Neon branch when the pull request closes.

To change the schema: edit `src/lib/db/schema.ts`, run `bun run drizzle-kit generate`, and commit the generated SQL with the schema change. `.github/MIGRATIONS.md` covers breaking changes and rollback.

The Neon steps are opt-in. `preview.yml`, `cleanup.yml` and the migration step of `production.yml` run only when the repository variable `USE_NEON_DATABASE` is `true`. It is not set, because the hosted deployment runs in demo mode with no database, so merging to `main` only deploys.

Required GitHub secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`. With `USE_NEON_DATABASE` enabled, also `NEON_API_KEY`, `NEON_PROJECT_ID` and `PRODUCTION_DATABASE_URL`.

### Code organization

```
src/
├── app/
│   ├── api/
│   │   ├── deployments/     # POST: record a deployment (API key)
│   │   ├── health/
│   │   ├── ingest/          # GET: trigger ingestion (cron secret)
│   │   └── metrics/         # GET: one route per metric
│   ├── dashboard/           # Dashboard page
│   ├── layout.tsx
│   └── page.tsx             # Landing page
├── components/
│   ├── charts/              # TrendChart, ColumnChart, ChartCard and their tests
│   ├── dashboard/           # MetricCard, WeekSelector, ProjectSelector and their tests
│   └── ui/                  # shadcn/ui primitives
├── lib/
│   ├── db/                  # Schema, client, PGlite for tests and demo
│   ├── demo/                # Synthetic data generator and seeder
│   ├── deployments/         # Deployment event validation and row mapping
│   ├── ingestion/           # Azure DevOps ingestion
│   ├── metrics/             # Metric calculations
│   └── utils/               # Week arithmetic
└── __tests__/
    ├── unit/
    └── integration/
e2e/                         # Playwright specs
```

Use the `@/*` import alias for `src/*`.

## Testing

- Unit tests must import and exercise product code. Do not re-implement logic inside a test.
- Ingestion tests pass `fakeConnection` from `src/__tests__/helpers/fake-azure-devops.ts` to `ingestPullRequests` or `ingestCIRuns` and assert on the rows in PGlite. The fake must behave like the SDK does at runtime, not like its type declarations: check `node_modules/azure-devops-node-api/*.js` before relying on a parameter or a returned field.
- Integration tests import `testDb` and `initializeTestSchema` from `@/lib/db/test-client` and run real SQL against PGlite.
- Component tests use Testing Library with happy-dom, registered in `src/test-setup.ts`.
- `bunfig.toml` enforces a 60% coverage threshold. Do not lower it.

## Code Quality Standards

- All code passes `bun run lint` and `bun run typecheck`.
- TypeScript strict mode, no `any`.
- New behavior comes with tests.
- Documentation states only what the code does. If something is partial, say so.

## Key Technical Decisions

- **Bun**: one tool for install, run and test, and a fast test runner.
- **Biome**: one fast tool instead of ESLint plus Prettier.
- **Drizzle**: SQL-shaped queries with inferred types and no code generation step. The metric queries rely on raw SQL fragments such as `percentile_cont`.
- **Neon**: serverless Postgres with database branching, used for per-PR preview databases.
- **PGlite for tests**: real Postgres semantics, including percentile functions and JSONB, with no Docker or network.
- **Medians and p90 over averages**: resilient to outliers.
- **shadcn/ui**: components are copied into the repo, so they can be changed freely.
