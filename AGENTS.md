# AGENTS.md

Instructions for AI coding and operations agents working in `Kindred-2026/kindred-coach-v2`.

Read [`README.md`](README.md) before changing code—especially **Rules this codebase keeps**—as it
documents the architecture, safety invariants, and privacy commitments that every change must
preserve.

## Environment and Non-Blocking Process Rules

Automated agents can easily hang or enter retry loops if foreground services are invoked as
ordinary synchronous commands. Follow these rules strictly:

1. **Cloud VMs initialize automatically (`.agents/environment.json`).**
   - Node.js 24 (`/opt/nvm/current/bin`), `pnpm@10.28.1`, workspace dependencies, Worker types,
     `.env`, and a local Docker **Postgres 18** container (`127.0.0.1:5432`) with migrations
     applied are already set up when a cloud environment boots.
   - Setup only migrates automatically when `DATABASE_URL` (inherited or from `.env`) selects the
     local Compose database; any other database is skipped with a warning and must be migrated
     manually and deliberately.
   - Check `docker compose ps` before starting services.

2. **Never run `docker compose up postgres` in the foreground (without `-d`).**
   - Foreground `docker compose up postgres` attaches to container logs and **never exits**—even
     when `postgres` is already running—causing command steps to hang as unfinished background
     tasks. Killing that foreground process sends `SIGTERM` and **stops the `postgres` container**,
     breaking subsequent migrations and tests (`ECONNREFUSED 127.0.0.1:5432`).
   - Always use **`pnpm db:up`** (`docker compose up -d --wait postgres`), which runs detached,
     waits for the `pg_isready` healthcheck in [`compose.yaml`](compose.yaml), and exits `0`.

3. **Run `pnpm dev` only as an explicit background daemon.**
   - `pnpm dev` starts Vite + the Cloudflare Workers runtime on `http://localhost:5173` and runs
     indefinitely. Never wait synchronously for it to exit, and do not poll background task status
     in a loop.

4. **Never loop on interactive CLI logins (`pscale`, `gh`, `wrangler`).**
   - In headless environments, check auth status once (`pscale auth check --format json`,
     `gh auth status`). If authentication is missing or expired, stop and ask the operator rather
     than polling `auth login` commands.

## Commands and Pre-PR Verification Gate

Every change must pass the same checks run by [`.buildkite/steps/check.sh`](.buildkite/steps/check.sh)
before opening or updating a pull request:

| Command            | Purpose                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| `pnpm db:up`       | Ensure local Postgres 18 is running and healthy (`docker compose up -d --wait`) |
| `pnpm db:migrate`  | Apply pending migrations in `packages/db/migrations` to `DATABASE_URL`          |
| `pnpm db:generate` | Generate a new Drizzle migration after editing `packages/db/src/schema.ts`      |
| `pnpm check`       | Biome lint and format check (`pnpm fix` to apply formatting/import fixes)       |
| `pnpm typecheck`   | Regenerate Worker types (`wrangler types`) and typecheck worker, client, and db |
| `pnpm test`        | Run Vitest suite against real Postgres 18 (recreates the `*_test` database)     |
| `pnpm build`       | Build the client and Cloudflare Worker bundle                                   |

Run the full gate before committing:

```sh
pnpm check && pnpm typecheck && pnpm test && pnpm build
```

If `packages/db/src/schema.ts` was touched, run `pnpm db:generate` and commit the generated
migration; CI verifies that re-running `pnpm db:generate` produces zero diff.

## Codebase Invariants

- **Code style (`biome.json`):** 2-space indentation, 100-character line width, `import type`
  enforced (`useImportType`), non-null assertions (`!`) forbidden (`noNonNullAssertion`), and
  `console` forbidden (`noConsole`).
- **Real Postgres tests, no test-only app code:** Tests run against Postgres 18 and protocol
  stand-ins (`apps/app/test/fake-auth0.ts`, `fake-anthropic.ts`, `fake-telnyx.ts`,
  `fake-email.ts`). Never add test flags or test-only branches to `src/`.
- **Backwards-compatible migrations:** Migrations run before the new Worker is deployed. Every
  migration must remain compatible with the code currently live (add columns/tables in one
  release; remove old ones in a later release).
- **Logs carry IDs and codes only:** Use `apps/app/src/worker/log.ts`, `describeError`, and
  `describeModelError`. Never log message text, check-in content, email addresses, phone numbers,
  verification codes, unsubscribe tokens, raw database/model/sender error messages, or whether the
  crisis message was shown.
- **Crisis safety first:** Safety screening runs before daily limits or paywalls, and a message
  waiting on screening blocks the coach for that conversation. Any screen taking free text must
  run `supportFor` and display 911 and 9-8-8. Changes to `apps/app/src/shared/crisis.ts`,
  `apps/app/src/shared/screen.ts`, or `apps/app/src/worker/chat/prompt.ts` must add a test phrase
  in `apps/app/test/screen.test.ts` and be flagged for clinical review.
- **Consent, export, and deletion:** Scope every query to the session user ID, enforce same-origin
  on writes, and gate routes with `requireOnboarded`. Adding personal data or a new processor
  requires updating `apps/app/src/client/routes/legal.tsx`, incrementing `CONSENT_VERSION` in
  `apps/app/src/shared/legal.ts`, registering tables in `USER_DATA_TABLES`
  (`apps/app/src/worker/account/user-data.ts`), and handling external cleanup in
  `apps/app/src/worker/account/deletion.ts`.
- **Production safety:** Production runs on PlanetScale Postgres 18 (`ca-central-1`) behind
  Cloudflare Hyperdrive (`--caching-disabled`). Never mutate production databases, branches,
  roles, secrets, or hosted service settings without explicit operator approval.
