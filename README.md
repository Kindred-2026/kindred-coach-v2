<img src="assets/icon.svg" width="64" height="64" alt="">

# Kindred Coach V2

An AI wellness-coaching web app. This repository is the second version, rebuilt from scratch.

So far it contains the foundation (the web app shell, sign-in, the database, and the
pipeline that tests and ships it), the privacy basics (a recorded agreement and age
confirmation before anything else, a download of everything held about a person, and
account deletion), the coach (a conversation with an AI model, behind a safety check
that shows crisis helplines when someone may be in danger), the daily check-ins (a
morning check-in, an evening reflection, gratitude and habits, brought together on the
Today page with streaks and recent patterns), and reminders: an email at a time the
person chose, on days that check-in is not yet done. Billing comes next.

## How it is put together

| Piece     | What                                                                       | Where                           |
| --------- | -------------------------------------------------------------------------- | ------------------------------- |
| Web app   | React single-page app                                                      | `apps/app/src/client`           |
| Server    | One Cloudflare Worker (Hono) serving `/api/*` and `/auth/*`                | `apps/app/src/worker`           |
| Database  | PlanetScale Postgres 18 in Montreal, reached through Cloudflare Hyperdrive | `packages/db`                   |
| Sign-in   | Auth0, with the session kept in an HttpOnly cookie                         | `apps/app/src/worker/auth`      |
| Coach     | Anthropic's API: one model writes replies, a smaller one screens messages  | `apps/app/src/worker/chat`      |
| Check-ins | Morning, evening, gratitude, habits; streaks and the last week or month    | `apps/app/src/worker/checkins`  |
| Reminders | Emails at times a person chose, sent through Cloudflare Email Sending      | `apps/app/src/worker/reminders` |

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

## Reminders

An email at a time the person chose, on days that check-in is not yet done: one for the
morning check-in, one for the evening reflection (`src/worker/routes/reminders.ts`,
`src/worker/reminders`, shared rules and the words of the email in
`src/shared/reminders.ts`). Everything is off until a person switches it on. Email is
the only route today. Reminders by text message are planned and not built.

- **Three tables.** `reminder_settings` has one row per person: the time zone the times
  are in, whether email is on, when they agreed to it and to which wording, why it was
  switched off if they did not do that on the Reminders page, and the value inside their
  unsubscribe link. `reminders` has one row per person and kind (morning, evening): the
  clock time, whether it is on, and the exact moment it is next due, which is the only
  column the job reads to find its work. `reminder_deliveries` has one row for every
  reminder the app decided to send, and what became of it: sent, skipped, failed or
  missed, with a short reason code. Its rows are deleted after 90 days by the hourly
  housekeeping (`DELIVERY_RECORD_DAYS`).
- **Switching email on is the moment consent is given.** It needs three things: the app
  able to send, a confirmed address on the account, and the person having been shown the
  current wording (`emailAgreement`). The time and the version of the wording are stored
  as the record of their consent. Leaving it on, or switching it off, needs none of them.
- **A job runs every five minutes** (`sendDueReminders` in `src/worker/reminders/run.ts`,
  on the `*/5 * * * *` schedule in `wrangler.jsonc`). It works in three steps. Each is
  safe to repeat and safe to run twice at once, because Cloudflare may run a job late,
  twice, or not at all:
  1. **Plan.** Each reminder whose time has come gets a delivery row, if the person has
     email on, and its next time is moved to the next one still to come, in one
     transaction. After a long stoppage the days in between are not replayed. If this
     step fails, the reminders already waiting are still delivered in that run, and the
     run is then reported as failed.
  2. **Give up on late ones.** A delivery still waiting an hour after its time is marked
     missed (`REMINDER_GRACE_MINUTES`). A reminder for 08:00 is no use at noon.
  3. **Deliver.** Each row is marked as being sent, and only then handed to the sender.
- **A reminder can be missed, but never sent twice.** The delivery row is written before
  anything is sent, and the table allows one row per person, kind, day and route, so a
  second reminder for the same day cannot exist. Only one run can mark a row as being
  sent. If the app stops at that moment, the row is written off as failed 15 minutes
  later and is not tried again. The same goes for a send that ends without a clear
  answer: it may or may not have gone, so it is not tried again.
- **One send at a time.** A run has a single database connection, which takes one query
  at a time. A run sends at most 500 messages and takes no new work after four minutes,
  so that it has ended before the next one begins. The next run carries on.
- **Nothing is sent that is no longer wanted.** Just before each send the job reads the
  person's rows again. Nothing is sent if that day's check-in is already done, if they
  switched that reminder off, if they switched email off, if they have no confirmed
  address, or if they have withdrawn their agreement to the terms. The row is marked
  skipped, with the reason. Saving a new time for a reminder, switching it off, or moving
  the reminders to another time zone also removes any delivery of it that is still
  waiting to be sent, so nothing goes out for the old time.
- **Saving the settings does not lose a reminder that has just come due.** A save works
  out a reminder's next due moment again only when that reminder's time, its on/off
  switch or the time zone changed. Otherwise the moment already stored is kept, so one
  that is waiting for the job's next run is still sent.
- **This is the one place the server uses a stored time zone.** A check-in takes its day
  from the person's device (see above), but no device is present when a reminder is
  sent. The zone is the device's the first time reminders are saved. After that it
  changes only when the person chooses, on the Reminders page, to move their reminders
  to the zone their device is now in; until then someone who travels is reminded by the
  old zone's clock. A reminder belongs to the calendar day in that zone that it was
  asked for, even when a clock change pushes its moment past midnight, and that is the
  day whose check-in is looked for. Clock changes are handled in
  `src/shared/zone-time.ts`: a time inside the hour that does not exist when the clocks
  go forward moves the same number of minutes past the jump, and a time inside the hour
  that happens twice when they go back is used the first time only. A zone's rules come
  from the runtime's own time zone data, never from arithmetic of ours.
- **The unsubscribe link takes one request and no sign-in.** Every email carries the
  headers that let a mail program show its own "unsubscribe" button, which sends one
  `POST` to `/api/reminders/stop`. A `GET` on that address changes nothing, because link
  checkers visit every link in a message: it hands over to the page `/stop-reminders`,
  which asks, and acts only when its button is pressed. The link in the words of the
  email goes to that page too. The value in the link can do one thing, switch email
  reminders off for the person it was sent to, and it stays the same for as long as
  their settings exist, so a link in an old email still works. It is 64 hexadecimal
  characters, and it is left out of the data export. The page `/stop-reminders` sends
  its request without a `Referer` header, so its own address, which contains the value,
  is not passed along. Because mail programs call it from outside, `/api/reminders/stop`
  is let past the check that writes come from our own pages; no other reminder address
  is.
- **The sender's errors are sorted by their code** (`src/worker/reminders/email.ts`).
  Cloudflare answers a refused send with a code, and each code means one of four things:
  - **Not now** (a rate limit): the delivery goes back to waiting and a later run tries
    again, up to three tries in all (`MAX_REMINDER_ATTEMPTS`) and never past the hour in
    step 2.
  - **No**: the delivery is marked failed and is not tried again. A code the app does
    not know is treated this way. So is a fault on Cloudflare's side, because Cloudflare
    does not say whether the message went before the fault.
  - **This address cannot be delivered to** (it is on Cloudflare's list of addresses it
    will not write to): email reminders are switched off for that person, and the
    Reminders page says why. Writing to it every day would only harm the standing of
    the address we send from. Cloudflare keeps an address on that list for a day after
    a temporary failure such as a full mailbox, for a week after most refusals, and with
    no end date when the mailbox does not exist or after a complaint. A one-day entry
    has the same effect as the others: email reminders stay off until the person
    switches them back on.
  - **Stop the run** (the daily limit is reached, or sending is not ready or not set up
    properly): the rest of the run would fail the same way, so it ends there and logs
    `reminders.email_refused`. The reminders still waiting are kept for the next run,
    and each is given up on as missed once it is more than an hour late. After the
    daily limit, or when sending is not ready, the reminder in hand goes back to
    waiting too, without using up one of its three tries.

  Only the code is read. The message beside it can name the address, so it is never
  read or logged.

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

To try reminders, also set `EMAIL_FROM` and `POSTAL_ADDRESS` in `apps/app/.dev.vars`.
`pnpm dev` then pretends to send, and nothing leaves your machine. For each message the
terminal shows who it is from and to, its subject, and the paths of two files that hold
its text and its HTML; the links, including the one that stops the emails, are in those
files. The reminder job does not run by itself locally. Set a reminder for
a minute or two from now, wait for that time to pass, then open
`http://localhost:5173/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*` to run it. The same
address with any other `cron` value runs the hourly housekeeping.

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
  go unseen. Conversation ids are left out of the logged path. Reminders keep the same
  rule: a log line of ours may hold a delivery id, a reason code or the sender's error
  code, never an email address, the value in an unsubscribe link or the text of the
  sender's error, which can name the address. Cloudflare's own request log is not ours
  to write: it records the address of every request, and the address of an unsubscribe
  link contains that link's value. The value is 64 hexadecimal characters, a shape
  Cloudflare's documentation says it hides in the addresses it records. Cloudflare calls
  that rule a best guess, and it has not been checked on the live app, so do not count
  on the value being absent. Someone who read it there could switch that person's email
  reminders off and do nothing else.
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
- **A reminder says only that a check-in is ready.** It never carries anything a person
  wrote, their name or any detail of their health: an email can be read over a shoulder,
  on a lock screen, or by whoever shares the inbox. The words are in one place,
  `reminderEmail` in `src/shared/reminders.ts`.
- **A reminder is never sent twice.** Missing one is the accepted cost. Anything that
  sends a reminder writes its row in `reminder_deliveries` first, and never tries again
  after a send whose outcome it does not know.
- **The wording a person agrees to has a version.** `EMAIL_AGREEMENT_VERSION` in
  `src/shared/reminders.ts` must change whenever the wording of `emailAgreement` does.
  The version and the time are the record of that person's consent to be emailed.
- **Anthropic is told nothing about who is writing:** no email, no account id. Only the
  conversation and the name the person asked to be called.
- **Every query is scoped to the signed-in user's id** taken from the session, never
  from the request.
- **Anything that changes data must come from our own pages.** The server rejects
  write requests whose `Origin` is not the app.
- **Nothing is collected before agreement.** A new account sees only the agreement
  screen. Every route beyond the bare account uses `requireOnboarded`
  (`src/worker/middleware/require-onboarded.ts`); only reading the profile, agreeing,
  exporting and deleting work without it, and the unsubscribe link in a reminder email,
  which needs no sign-in.
- **New personal data means three edits in the same pull request:** the privacy page
  (`src/client/routes/legal.tsx`), `CONSENT_VERSION` in `src/shared/legal.ts` so everyone
  is asked to agree again, and for a new table, `USER_DATA_TABLES` in
  `src/worker/account/user-data.ts`. A test fails if a table that references `users` is
  missing from the export or would survive account deletion.
- **Deletion is never quietly skipped.** A person's rows go at once. Work owed at another
  company (today: removing the Auth0 login) is written to `account_deletions` and retried
  every hour until it succeeds. When a new company starts holding personal data, deleting
  it there becomes another step in `src/worker/account/deletion.ts`. One thing is not
  cleared today, and the privacy page says so: Cloudflare's log of the emails it sent
  and its list of addresses it will not write to keep a person's address after their
  account is deleted.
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

### 5. Cloudflare Email Sending

Sends the reminder emails. Cloudflare still calls it a beta.

1. Sending to anyone needs the **Workers Paid** plan.
2. In the Cloudflare dashboard, go to **Compute > Email Service > Email Sending** and
   choose **Onboard Domain**. Prefer a subdomain used only for this. The DNS records are
   added for you; the domain must use Cloudflare DNS.
3. In that domain's **Settings**, turn off **Enable email preview**. Left on, Cloudflare
   stores a full copy of every email sent for about 7 days, which the privacy policy
   does not tell people about. On the same page, leave **Drop suppressed recipients**
   switched off, as it comes. The app relies on Cloudflare refusing a send to an address
   on its list: that refusal is what switches the person's email reminders off and tells
   them why. With the setting on, such a send is quietly dropped, and the person is
   never told why nothing arrives.
4. Set the two values in `apps/app/wrangler.jsonc`: `EMAIL_FROM` (an address on that
   domain) and `POSTAL_ADDRESS` (the business's mailing address on one line, which the
   law requires in every email). Until both are set, email reminders cannot be switched
   on.
5. Check that the published contact address (`PRIVACY_CONTACT_EMAIL` in
   `src/shared/legal.ts`) is one that is read. Every reminder email shows it.

A new account starts with a low daily sending limit. Cloudflare raises it over time and
does not publish the numbers. When it is reached, the job stops its run, logs
`reminders.email_refused` and tries again on later runs. A reminder that cannot be sent
within the hour is missed.

### 6. Buildkite and GitHub

Buildkite runs the pipeline. It has no pipeline file of its own: it reads the two
workflow files in `.github/workflows` (Buildkite's "Run GitHub Actions workflows on
Buildkite", which is a public preview). Those files must stay where they are. Deleting
or moving them leaves Buildkite with nothing to run: no tests, no deploy, no mirror.

Switch GitHub's own runner off so that nothing runs twice: in the repository's
**Settings > Actions > General**, choose **Disable actions**.

**Secrets** go in Buildkite, which does not copy them from GitHub:
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_MIGRATE_URL` (the
schema-owner role).

**Variables** stay in GitHub as repository variables, where Buildkite reads them:
`APP_BASE_URL`, then `DEPLOY_ENABLED` = `true` once everything above is in place. Until
then pushes to `main` are tested but not deployed.

The deploy job names a GitHub environment, `production`. Add yourself to it as a
required reviewer if you want to approve each deploy; Buildkite turns that into a step
that waits to be unblocked. Do not give the environment a wait timer, a deployment
branch rule or a custom protection rule: Buildkite refuses to run the job with any of
those.

### 7. GitLab mirror

GitHub is the source of truth; GitLab gets a copy of every branch and tag on each push.

1. Create an empty GitLab project.
2. Generate a key pair: `ssh-keygen -t ed25519 -f gitlab_mirror -N ""`.
3. In GitLab, add `gitlab_mirror.pub` as a **deploy key with write access**, and allow
   it to push to the protected `main` branch.
4. In Buildkite, add the private key as the secret `GITLAB_MIRROR_SSH_KEY`. In GitHub,
   set the repository variables `GITLAB_MIRROR_URL` (for example
   `git@gitlab.com:GROUP/kindred-coach-v2.git`) and `GITLAB_KNOWN_HOSTS` (the output of `ssh-keyscan gitlab.com`, after checking it
   against the fingerprints GitLab publishes).
5. Delete the local key files.

Never commit to GitLab directly: the next mirror run overwrites it.

### 8. Linear

Connect the GitHub integration to this repository. Put the issue key in the branch
name or pull-request title (for example `KIN2-12`) and Linear links and moves the issue
for you.
