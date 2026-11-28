<img src="assets/icon.svg" width="64" height="64" alt="">

# Kindred Coach V2

An AI wellness-coaching web app. This repository is the second version, rebuilt from scratch.

So far it contains the foundation (the web app shell, sign-in, the database, and the
pipeline that tests and ships it), the privacy basics (a recorded agreement and age
confirmation before anything else, a download of everything held about a person, and
account deletion), the coach (a conversation with an AI model, behind a safety check
that shows crisis helplines when someone may be in danger), and the daily check-ins: a
morning check-in, an evening reflection, gratitude and habits, brought together on the
Today page with streaks and recent patterns. Reminders and billing come next.

## How it is put together

| Piece     | What                                                                       | Where                          |
| --------- | -------------------------------------------------------------------------- | ------------------------------ |
| Web app   | React single-page app                                                      | `apps/app/src/client`          |
| Server    | One Cloudflare Worker (Hono) serving `/api/*` and `/auth/*`                | `apps/app/src/worker`          |
| Database  | PlanetScale Postgres 18 in Montreal, reached through Cloudflare Hyperdrive | `packages/db`                  |
| Sign-in   | Auth0, with the session kept in an HttpOnly cookie                         | `apps/app/src/worker/auth`     |
| Coach     | Anthropic's API: one model writes replies, a smaller one screens messages  | `apps/app/src/worker/chat`     |
| Check-ins | Morning, evening, gratitude, habits; streaks and the last week or month    | `apps/app/src/worker/checkins` |

The web app and the server ship together as one deployment, on one address. The
browser never holds a token: after sign-in it has a single encrypted cookie that
page scripts cannot read, and the matching session lives in the database, so it can be
ended from the server at any time.

## The coach

A message goes through these steps, in this order (`src/worker/routes/chat.ts`):

1. **Word patterns** (`src/shared/screen.ts`). If the person says outright that they
   want to die or hurt themselves, the app's fixed crisis message is the reply. No model
   is called, so this works even when Anthropic is unreachable. This list is kept short
   and certain, because nothing second-guesses it.
2. **AI screen** (`classifyRisk` in `chat/model.ts`). A small model reads every other
   message with the last few turns and answers "crisis" or "none". On "crisis" the
   fixed crisis message is the reply. Otherwise:
   - if the screen answers without a verdict (it refuses the message, say), the crisis
     message is the reply: asking again would get the same non-answer;
   - if the screen cannot be reached, a message with worrying words gets the crisis
     message anyway;
   - any other message is saved, marked as **waiting on the check**, and not passed to
     the coach. The person is told no reply is coming, with 911 and 9-8-8, and can ask
     for the reply later.
3. **Limits.** Only now are the daily reply limit and the conversation length checked.
4. **The coach model** writes the reply, which is streamed to the screen as it is
   written and stored when complete (if the browser goes away, for up to about 30
   seconds more). Its instructions (`chat/prompt.ts`) repeat the
   crisis steps, for anything the first two checks miss.

**A message waiting on the check blocks the coach for its whole conversation.** Each
message from the person carries the time the check finished with it
(`messages.screened_at`): it was cleared, or the crisis message was shown in reply.
While any is empty, the coach is not asked. Every later message, and every "ask for a
reply", first puts each waiting message through steps 1 and 2 on its own, as if it had
just been sent. Requests to the coach are built in one place, `coachTurn` in
`chat/store.ts`, which refuses a conversation with a waiting message in it.

**A verdict of danger is never answered with an error, and never dropped.** If the
conversation moved on while the message was being checked, the crisis message is added
at the end. If the conversation was deleted meanwhile, it goes into a new one. If
nothing can be stored at all, it is shown without being saved.

**Every message that says no reply is coming carries 911 and 9-8-8**: the coach failed
or declined, a limit was reached, the message could not be checked.

**What the server never sees, the chat screen checks.** A message can be turned away
before step 1: the session has ended, the terms have changed and not yet been agreed
to, the database or the network is down. The browser then runs the same word patterns
itself and shows the crisis message if they match. It does the same for a draft that is
too long to send. A message turned away is not read or stored. The
server does not run the check for someone who is not signed in or has not agreed to the
terms: that would be handling what they wrote without their agreement.

Crisis wording and helplines live in one file, `src/shared/crisis.ts`, read by the
screen, the stored message and the model's instructions. The chat screen also shows 911
and 9-8-8 under the message box at all times.

**The crisis wording, the word patterns and both sets of model instructions are drafts.
None has been reviewed by a clinician. That review must happen before the coach is
opened to the public.**

The model names, and the setting that keeps Anthropic's handling in the United States
(which the privacy policy states), are constants at the top of `chat/model.ts`.

## Check-ins

The morning check-in, the evening reflection, gratitude and habits
(`src/worker/routes/checkins.ts`, `src/worker/checkins/store.ts`, shared rules in
`src/shared/checkins.ts`).

- **A check-in belongs to a calendar day, and the day is the date on the person's own
  device** (`src/shared/day.ts`). The browser puts it in the address of every request.
  The server never works the day out from its own clock or from a stored time zone; it
  only checks that the date is real and could be that day somewhere on Earth. There is
  one definition of "today" in the app, and it is this one.
- **One entry per person per day is the table's primary key.** Saving again changes the
  entry. Two tabs, two devices or a retry cannot make a second one. A habit tick is a
  row keyed by habit and day, so it cannot be counted twice, and unticking deletes it.
  The database also refuses a tick filed under anyone but the habit's owner.
- **A day can be filled in or changed for seven days, and deleted at any time.** Nobody
  has to delete their account to remove something they wrote, and a single old habit
  tick can be taken away without deleting the habit.
- **A form always opens on what the server has now**, never on a copy another screen
  loaded earlier (`useDayForWriting`). Saving replaces the whole entry, so a form opened
  on an old copy could wipe what was written meanwhile on another device.
- **A habit set aside and brought back starts again from the day it came back.** The
  days it was set aside are never counted as days it was due and not done.
- **Nothing is answered for the person.** No question is required and none has a
  default, so every stored answer is one somebody gave. Choices from a list are checked
  by the server and again by the database.
- **One function works out every streak** (`streakOfRuns` in `src/shared/streaks.ts`),
  over everything ever recorded. A streak runs up to yesterday while today is still
  open, so it does not read zero every morning. The database hands over each unbroken
  run of days as one row, so a long history is not read day by day on every visit.
- **Check-ins are not sent to any AI model, and the coach cannot see them.** Because of
  that, only the word patterns can read what is written in them. The screens run the
  patterns in the browser when Save is pressed and show the helplines beside the entry
  if they match, whether or not the save then works
  (`src/shared/checkin-support.ts`, `useSupport` in `src/client/components/entry.tsx`).
  They also run on writing that cannot be sent at all (an answer over its limit), and
  when a form opens on the person's own earlier words. Nothing about the result is
  stored or logged.
  Every check-in screen also shows 911 and 9-8-8 at the bottom, with the fact that
  nobody reads check-ins as they are written. **Whether check-ins should also go to the
  AI screen is a decision for the owner and the clinical reviewer**: it would catch what
  the patterns miss, and it would mean sending what people write in their journal to
  Anthropic.
- **The Today page suggests one next step, by the clock** (`src/shared/today.ts`): the
  reflection in the evening whatever else is undone, no nagging about a skipped morning
  after midday, and after midnight yesterday's reflection, not "begin your day".
- **Charts never invent data** (`src/client/components/patterns.tsx`). An answer chosen
  from a list is drawn on a rung with its name, never as a number; a day with no answer
  is left empty and nothing is drawn across it; a day with no habits to do is not shown
  as a day with none done. Everything drawn is also in a table.

The wording shown when worrying words are found in a check-in (`CHECK_IN_SUPPORT_MESSAGE`
in `src/shared/crisis.ts`) is a draft, like the rest of that file, and belongs in the
same clinical review.

## Run it on your machine

You need Node 24, pnpm 10 and Docker.

```sh
pnpm install
pnpm db:up                    # starts Postgres 18 in Docker
cp .env.example .env          # tells the database commands where Postgres is
pnpm db:migrate               # creates the tables
cp apps/app/.dev.vars.example apps/app/.dev.vars   # then fill in the Auth0 dev values and an Anthropic API key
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
  speaks the real protocol (`apps/app/test/fake-auth0.ts`) and talk to a fake Anthropic
  API that does the same (`apps/app/test/fake-anthropic.ts`); nothing is switched off.
- **Logs carry ids and codes only.** Never message text, emails or health data. Saving,
  changing and deleting check-ins writes no log line. A check-in request that fails
  writes the same `request.failed` line as any other, with the day and any id left out
  of the path.
  Cloudflare stores logs outside Canada. `console` is banned by the linter; use
  `src/worker/log.ts`. Error messages from the database and from Anthropic can quote
  what a person typed, so they are never logged: use `describeError` or
  `describeModelError`. No log line is written because the crisis message is shown, and
  none says that it was: Cloudflare keeps each log line with the request it came from,
  which would tie it to a person. Count crisis messages from the `messages` table
  instead. A request that ends in the crisis message can still write a line about
  something else that happened in it (the AI screen could not be reached, a database
  write failed); that line reads the same as the one a request without a crisis message
  writes. One case can still be told apart by someone who also has the response status:
  when storing the crisis message fails, the failure is logged and the request goes on
  to answer normally. That is deliberate. A failure to store a crisis message must not
  go unseen. Conversation ids are left out of the logged path.
- **Crisis safety comes before every limit.** Nothing that can turn a message away
  (a daily limit today, a paywall later) may run before the safety check. The coach
  model is never asked to reply while any message in the conversation is still waiting
  on the check. Sign-in and the recorded agreement do come first, because nothing may
  be collected without them; the chat screen covers that gap with the word patterns.
- **Add a test phrase with every change to the crisis patterns**
  (`apps/app/test/screen.test.ts`). The patterns run in the browser as well as on the
  server, so `src/shared/screen.ts` must stay free of anything only one of them has.
- **Anywhere a person can write, the helplines can appear.** A new screen that takes
  free text runs the word patterns on it (`supportFor`) and shows 911 and 9-8-8 at the
  bottom. Before any feature gives the coach, or any AI model, something a person wrote
  outside the chat, that text must go through the same safety check as a chat message.
- **Anthropic is told nothing about who is writing:** no email, no account id. Only the
  conversation and the name the person asked to be called.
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
3. Set the three secrets (the Anthropic key comes from step 4):

   ```sh
   pnpm --filter @kindred/app exec wrangler secret put AUTH0_CLIENT_SECRET
   openssl rand -base64 48 | pnpm --filter @kindred/app exec wrangler secret put SESSION_SECRET
   pnpm --filter @kindred/app exec wrangler secret put ANTHROPIC_API_KEY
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

### 4. Anthropic

1. In the Claude Console, create a workspace for this app alone, so its spending and
   its key are separate from anything else, and create an API key in it.
2. Set a monthly spend limit on the workspace. Each person is limited to
   `DAILY_REPLY_LIMIT` replies a day (`src/shared/chat.ts`), but the workspace limit is
   the backstop.
3. The app asks for United States-only handling on every request. That costs 10% more
   than letting Anthropic use any country, and it is what the privacy policy promises.
4. The first time a real key is in place, send one ordinary message and one that should
   trigger the crisis message, and check the Worker logs for `chat.screen_unavailable`
   or `chat.reply_failed`. The tests cover the app's side of the conversation with
   Anthropic, not Anthropic's.

### 5. Buildkite and GitHub

Buildkite runs `.buildkite/pipeline.yml` for every push, pull request and tag. It has
three steps:

- **Lint, types, tests, build.** The same commands as on your machine, in a Node
  container beside Postgres 18 (`.buildkite/compose.yaml`). Skipped for tags.
- **Mirror to GitLab.** Only for builds of `main`. Copies every branch and tag ("GitLab
  mirror" below). Does nothing until `GITLAB_MIRROR_URL` is set.
- **Deploy to production.** Only for a push to `main`, only after the first step
  passes, and only once `DEPLOY_ENABLED` is `true`. Applies the migrations, deploys the
  Worker, then asks the live site whether it and its database answer. Never two at once.
  A build started by hand in Buildkite does not deploy. To run a failed deploy again,
  use **Retry** on the step.

The commands themselves are the shell files in `.buildkite/steps`.

GitHub shows one result for the whole build. On `main`, a failed mirror therefore marks
the build failed even when the checks passed; it does not hold up the deploy.

Each step runs the files of the commit being built, so a pull request can change what
its own build does. That is why the mirror and the deploy run only for `main`, and why
every secret below should be readable only by builds of `main`: the access policy is
what stops a changed pipeline file on another branch from asking for one.

**Moving over from the earlier arrangement.** Until now Buildkite had no file of its own
and ran the two workflow files in `.github/workflows`. That keeps working, untouched,
until you do the steps below. Buildkite documents no way to turn a pipeline of that kind
into an ordinary one, so make a second pipeline and retire the first:

1. Merge the change that adds `.buildkite/pipeline.yml` into `main` first. The new
   pipeline reads that file from the commit it is building, so a build of any commit
   without it fails at once. Branches made earlier fail in the new pipeline until `main`
   is merged into them; the old pipeline still checks them in the meantime.
2. In Buildkite choose **New pipeline** and this repository. On the setup page choose
   **Configure Buildkite pipeline**, not "Run GitHub Actions workflows on Buildkite".
   Give it a name the old pipeline does not have, check the code out using HTTPS, and
   add the webhook to the repository as the page asks.
3. Put this in the pipeline's **Steps**. The four values are plain settings, not
   secrets; leave one empty until you have it.

   ```yaml
   env:
     DEPLOY_ENABLED: "false"
     APP_BASE_URL: ""
     GITLAB_MIRROR_URL: ""
     GITLAB_KNOWN_HOSTS: ""

   steps:
     - label: ":pipeline: Upload the pipeline"
       command: buildkite-agent pipeline upload
   ```

4. In the pipeline's **Settings > GitHub**: build branches, build pull requests (leave
   "skip when the pull request has an existing build" on), build tags, and leave builds
   from forks off. In **Settings > Builds**: cancel intermediate builds, with the branch
   filter `!main`, so a newer push replaces an older run everywhere except `main`.
5. **Secrets** are Buildkite secrets (**Agents**, the cluster, **Secrets**). Buildkite
   does not copy them from GitHub:
   `DATABASE_MIGRATE_URL` (the schema-owner role), `CLOUDFLARE_API_TOKEN`,
   `CLOUDFLARE_ACCOUNT_ID`, and `GITLAB_MIRROR_SSH_KEY` for the mirror. If some already
   exist from the old pipeline, check that each has exactly that name (the old pipeline
   may have stored the first three with `PRODUCTION_` in front) and that its access
   policy lets the new pipeline read it. Limit all four to this pipeline and the `main`
   branch:

   ```yaml
   - pipeline_slug: "THE-NEW-PIPELINE"
     build_branch: "main"
   ```

6. Push a branch made from `main` after step 1. The checks should run and pass; the
   mirror first runs on the next push to `main`. Each container step prints "No
   pre-built image found" near its start; that is expected.
7. Retire the old pipeline once the pull requests that were open before step 1 are
   merged or have `main` merged into them. If GitHub requires status checks on `main`,
   swap the old names for `buildkite/THE-NEW-PIPELINE` first. Then delete the old
   pipeline in Buildkite, delete `.github/workflows/ci.yml` and `mirror.yml`, and take
   the `github-actions` entry out of `.github/dependabot.yml`. The repository variables
   and the `production` environment in GitHub are no longer read and can go too.
8. Only then set `APP_BASE_URL` and `DEPLOY_ENABLED: "true"` in the Steps from step 3,
   once the other hosted services in this guide are set up. Until then pushes to
   `main` are tested but not deployed. Do not switch it on while the old pipeline still
   exists, or both would deploy.

Keep GitHub's own runner off (the repository's **Settings > Actions > General >
Disable actions**), so nothing runs twice.

The steps name two of the queues Buildkite creates with every organisation:
`linux-medium` for the checks and the deploy (the size the old pipeline used), and the
default queue for the rest. Buildkite's free plan has only the small size: there,
change both `queue: linux-medium` lines to `linux-small`.

To approve each deploy by hand, add a `block` step to `.buildkite/pipeline.yml` with the
same `if` as the deploy step and `depends_on: check`, and add its `key` to the deploy
step's `depends_on`, beside `check`.

**Not yet checked.** This pipeline was written from Buildkite's documentation and the
plugin's source; the step scripts were run here against stand-ins. It has not run on
Buildkite. The first runs will show whether:

- the container sees the checked-out code. If not, the first step fails at once, unable
  to find `.buildkite/steps/check.sh`.
- the mirror step can read every branch from GitHub with the access Buildkite's
  checkout leaves behind, and has `ssh`.
- the deploy step appears on a push to `main` once `DEPLOY_ENABLED` is `"true"`. It
  relies on the step's `if` seeing a value set in the pipeline's Steps. If the step
  never appears, that is the place to look.
- the checks finish inside their 15 minutes. Nothing is kept between runs, so each one
  downloads the images and every package.
- **Rebuild** on an old build of `main` would deploy that old commit. Buildkite does not
  say what it records for a rebuild, so until this is known, do not use it on `main`.

If a deploy passes its last check ("Check the live site and its database answer") and
the step then fails while cleaning up its containers, the deploy itself went through.

### 6. GitLab mirror

GitHub is the source of truth; GitLab gets a copy of every branch and tag each time
`main` is built.

1. Create an empty GitLab project.
2. Generate a key pair: `ssh-keygen -t ed25519 -f gitlab_mirror -N ""`.
3. In GitLab, add `gitlab_mirror.pub` as a **deploy key with write access**, and allow
   it to push to the protected `main` branch.
4. In Buildkite, add the private key as the secret `GITLAB_MIRROR_SSH_KEY`. In the
   pipeline's Steps ("Buildkite and GitHub" above), set `GITLAB_MIRROR_URL` (for example
   `git@gitlab.com:GROUP/kindred-coach-v2.git`) and `GITLAB_KNOWN_HOSTS` (the output of
   `ssh-keyscan gitlab.com`, after checking it against the fingerprints GitLab
   publishes). It has several lines, so write it as a block:

   ```yaml
   GITLAB_KNOWN_HOSTS: |
     gitlab.com ssh-ed25519 AAAA...
     gitlab.com ssh-rsa AAAA...
   ```

5. Delete the local key files.

Never commit to GitLab directly: the next mirror run overwrites it.

The mirror runs when `main` is built, and each run copies everything. So a new branch or
tag reaches GitLab, and a deleted one disappears from it, the next time `main` moves,
not straight away. To copy sooner, start a build of `main` by hand in Buildkite (**New
build**); that runs the checks and the mirror, and does not deploy.

### 7. Linear

Connect the GitHub integration to this repository. Put the issue key in the branch
name or pull-request title (for example `KIN2-12`) and Linear links and moves the issue
for you.
