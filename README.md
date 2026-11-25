<img src="assets/icon.svg" width="64" height="64" alt="">

# Kindred Coach V2

An AI wellness-coaching web app. This repository is the second version, rebuilt from scratch.

So far it contains the foundation (the web app shell, sign-in, the database, and the
pipeline that tests and ships it) and the privacy basics: a recorded agreement and age
confirmation before anything else, a download of everything held about a person, and
account deletion. The coach, check-ins, reminders and billing come next.

## How it is put together

| Piece    | What                                                                       | Where                      |
| -------- | -------------------------------------------------------------------------- | -------------------------- |
| Web app  | React single-page app                                                      | `apps/app/src/client`      |
| Server   | One Cloudflare Worker (Hono) serving `/api/*` and `/auth/*`                | `apps/app/src/worker`      |
| Database | PlanetScale Postgres 18 in Montreal, reached through Cloudflare Hyperdrive | `packages/db`              |
| Sign-in  | Auth0, with the session kept in an HttpOnly cookie                         | `apps/app/src/worker/auth` |

The web app and the server ship together as one deployment, on one address. The
browser never holds a token: after sign-in it has a single encrypted cookie that
page scripts cannot read, and the matching session lives in the database, so it can be
ended from the server at any time.

## Run it on your machine

You need Node 24, pnpm 10 and Docker.

```sh
pnpm install
pnpm db:up                    # starts Postgres 18 in Docker
cp .env.example .env          # tells the database commands where Postgres is
pnpm db:migrate               # creates the tables
cp apps/app/.dev.vars.example apps/app/.dev.vars   # then fill in the Auth0 dev values
pnpm dev                      # http://localhost:5173
```

## Commands

| Command                   | What it does                                                           |
| ------------------------- | ---------------------------------------------------------------------- |
| `pnpm dev`                | Runs the app locally in the real Workers runtime                       |
| `pnpm test`               | Runs the tests against Postgres (needs `pnpm db:up`)                   |
| `pnpm check` / `pnpm fix` | Lint and format check / apply fixes                                    |
| `pnpm typecheck`          | TypeScript, for the server and the web app separately                  |
| `pnpm build`              | Production build                                                       |
| `pnpm db:generate`        | Writes a new migration file after you edit `packages/db/src/schema.ts` |
| `pnpm db:migrate`         | Applies pending migrations to `DATABASE_URL`                           |

## Rules this codebase keeps

These exist because the first version broke each of them.

- **Tests use real Postgres**, the same major version as production, built from the
  same migration files. The test database is recreated on every run and its name must
  end in `_test`.
- **Every schema change is a migration file.** Each file runs exactly once; the
  database records which have been applied. CI fails if the files and the schema disagree.
- **Migrations run before the new code goes live**, so a migration must still work
  with the code already running. Add things in one release; remove them in a later one.
- **No test-only code in the deployed app.** Tests sign in through a fake Auth0 that
  speaks the real protocol (`apps/app/test/fake-auth0.ts`); nothing is switched off.
- **Logs carry ids and codes only.** Never message text, emails or health data.
  Cloudflare stores logs outside Canada. `console` is banned by the linter; use
  `src/worker/log.ts`.
- **Every query is scoped to the signed-in user's id** taken from the session, never
  from the request.
- **Anything that changes data must come from our own pages.** The server rejects
  write requests whose `Origin` is not the app.
- **Nothing is collected before agreement.** A new account sees only the agreement
  screen. Every route beyond the bare account uses `requireOnboarded`
  (`src/worker/middleware/require-onboarded.ts`); only reading the profile, agreeing,
  exporting and deleting work without it.
- **New personal data means three edits in the same pull request:** the privacy page
  (`src/client/routes/legal.tsx`), `CONSENT_VERSION` in `src/shared/legal.ts` so everyone
  is asked to agree again, and for a new table, `USER_DATA_TABLES` in
  `src/worker/account/user-data.ts`. A test fails if a table that references `users` is
  missing from the export or would survive account deletion.
- **Deletion is never quietly skipped.** A person's rows go at once. Work owed at another
  company (today: removing the Auth0 login) is written to `account_deletions` and retried
  every hour until it succeeds. When a new company starts holding personal data, deleting
  it there becomes another step in `src/worker/account/deletion.ts`.
- **An error is shown as an error.** A failed request never renders as an empty page.
- **One error shape:** `{ "error": { "code": "...", "message": "..." } }`.

## Where the service is offered

Canada, except Quebec. The list is in `apps/app/src/shared/regions.ts`; the agreement
screen and the server both read it. Someone who picks a place that is not served is told
so, nothing about them is saved, and they can delete their account on the spot.

The Terms of Use and Privacy Policy pages are drafts that describe what the app does
today. They must be reviewed by a lawyer before launch.

## First-time setup of the hosted services

Nothing here is created automatically. Do these once, in this order.

### 1. PlanetScale

1. Create a Postgres 18 database in **AWS ca-central-1 (Montreal)**.
2. Create two roles: one that owns the schema (used only by migrations) and one that
   can only read and write rows (used by the app).

### 2. Cloudflare

1. Create a Hyperdrive config with the **app role's** connection string and caching off
   (cached reads would show people stale data):

   ```sh
   pnpm --filter @kindred/app exec wrangler hyperdrive create kindred-coach-prod \
     --connection-string="postgres://APP_ROLE:PASSWORD@HOST:5432/DATABASE" --caching-disabled
   ```

2. Put the id it prints into `apps/app/wrangler.jsonc` (`hyperdrive[0].id`), and set
   `APP_BASE_URL`, `AUTH0_DOMAIN` and `AUTH0_CLIENT_ID` under `vars`.
3. Set the two secrets:

   ```sh
   pnpm --filter @kindred/app exec wrangler secret put AUTH0_CLIENT_SECRET
   openssl rand -base64 48 | pnpm --filter @kindred/app exec wrangler secret put SESSION_SECRET
   ```

4. Add the app's address as a custom domain on the Worker.

### 3. Auth0

Use a tenant in the **Canada** region, and a separate tenant for development.
Create a **Regular Web Application** and set:

| Setting                 | Production                                    | Development                           |
| ----------------------- | --------------------------------------------- | ------------------------------------- |
| Allowed Callback URLs   | `https://APP_ADDRESS/auth/callback`           | `http://localhost:5173/auth/callback` |
| Allowed Logout URLs     | `https://APP_ADDRESS`                         | `http://localhost:5173`               |
| Back-Channel Logout URI | `https://APP_ADDRESS/auth/backchannel-logout` | leave empty                           |

Account deletion also removes the person's Auth0 login, so the same application needs
permission to do that: enable the **Client Credentials** grant on it, then authorise it
for the **Auth0 Management API** with the single permission `delete:users`. Without this,
deletions still remove everything from our database but stay listed in
`account_deletions` with the error `auth0_token_403`, and the logs report
`account.deletion_unfinished` every hour until it is fixed.

`AUTH0_DOMAIN` must be the tenant's own domain (`something.ca.auth0.com`), not a custom
login domain.

### 4. GitHub

Repository **secrets**: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
`DATABASE_MIGRATE_URL` (the schema-owner role).

Repository **variables**: `APP_BASE_URL`, then `DEPLOY_ENABLED` = `true` once everything
above is in place. Until then pushes to `main` are tested but not deployed.

Create an environment named `production` and add yourself as a required reviewer if
you want to approve each deploy.

### 5. GitLab mirror

GitHub is the source of truth; GitLab gets a copy of every branch and tag on each push.

1. Create an empty GitLab project.
2. Generate a key pair: `ssh-keygen -t ed25519 -f gitlab_mirror -N ""`.
3. In GitLab, add `gitlab_mirror.pub` as a **deploy key with write access**, and allow
   it to push to the protected `main` branch.
4. In GitHub, add the private key as the secret `GITLAB_MIRROR_SSH_KEY`, and set the
   variables `GITLAB_MIRROR_URL` (for example `git@gitlab.com:GROUP/kindred-coach-v2.git`)
   and `GITLAB_KNOWN_HOSTS` (the output of `ssh-keyscan gitlab.com`, after checking it
   against the fingerprints GitLab publishes).
5. Delete the local key files.

Never commit to GitLab directly: the next mirror run overwrites it.

### 6. Linear

Connect the GitHub integration to this repository. Put the issue key in the branch
name or pull-request title (for example `KIN-12`) and Linear links and moves the issue
for you.
