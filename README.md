<img src="assets/icon.svg" width="64" height="64" alt="">

# Kindred Coach V2

An AI wellness-coaching web app. This repository is the second version, rebuilt from scratch.

So far it contains the foundation (the web app shell, sign-in, the database, and the
pipeline that tests and ships it), the privacy basics (a recorded agreement and age
confirmation before anything else, a download of everything held about a person, and
account deletion), the coach (a conversation with an AI model, behind a safety check
that shows crisis helplines when someone may be in danger), the daily check-ins (a
morning check-in, an evening reflection, gratitude and habits, brought together on the
Today page with streaks and recent patterns), and reminders: an email, a text message
or both at a time the person chose, on days that check-in is not yet done. Billing
comes next.

## How it is put together

| Piece     | What                                                                       | Where                           |
| --------- | -------------------------------------------------------------------------- | ------------------------------- |
| Web app   | React single-page app                                                      | `apps/app/src/client`           |
| Server    | One Cloudflare Worker (Hono) serving `/api/*` and `/auth/*`                | `apps/app/src/worker`           |
| Database  | PlanetScale Postgres 18 in Montreal, reached through Cloudflare Hyperdrive | `packages/db`                   |
| Sign-in   | Auth0, with the session kept in an HttpOnly cookie                         | `apps/app/src/worker/auth`      |
| Coach     | Anthropic's API: one model writes replies, a smaller one screens messages  | `apps/app/src/worker/chat`      |
| Check-ins | Morning, evening, gratitude, habits; streaks and the last week or month    | `apps/app/src/worker/checkins`  |
| Reminders | Emails (Cloudflare Email Sending) and texts (Telnyx) at times a person set | `apps/app/src/worker/reminders` |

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

A nudge at a time the person chose, on days that check-in is not yet done: one for the
morning check-in, one for the evening reflection (`src/worker/routes/reminders.ts`,
`src/worker/reminders`, shared rules and the words of every message in
`src/shared/reminders.ts`). A reminder can travel by two routes: email, through
Cloudflare Email Sending, and text message, through Telnyx. A person can have either,
both or neither, and everything is off until they switch it on. What is particular to
text messages has its own part below.

- **Five tables.** `reminder_settings` has one row per person: the time zone the times
  are in and, for each route, whether it is on, when they agreed to it and to which
  wording, and why it was switched off if they did not do that on the Reminders page
  (`email_*` and `sms_*` columns). It also holds the value inside their unsubscribe
  link. `reminders` has one row per person and kind (morning, evening): the clock time,
  whether it is on, and the exact moment it is next due, which is the only column the
  job reads to find its work. `reminder_deliveries` has one row for every reminder the
  app decided to send, by which route (`channel`: `email` or `sms`), and what became of
  it: sent, skipped, failed or missed, with a short reason code. Its rows are deleted
  after 90 days by the hourly housekeeping (`DELIVERY_RECORD_DAYS`). `phones` has one
  row per person who gave a mobile number: the number, when it was confirmed, and the
  code waiting to be entered, kept only as a keyed hash. `phone_codes_sent` has one row
  for every code texted, kept for a day to count the limits from. Both are described
  under "Text messages" below.
- **Switching a route on is the moment consent is given.** For email it needs three
  things: the app able to send, a confirmed address on the account, and the person
  having been shown the current wording (`emailAgreement`). The time and the version of
  the wording are stored as the record of their consent. Leaving it on, or switching it
  off, needs none of them. Text messages are the same, with their own wording and their
  own record.
- **A job runs every five minutes** (`sendDueReminders` in `src/worker/reminders/run.ts`,
  on the `*/5 * * * *` schedule in `wrangler.jsonc`). It works in three steps. Each is
  safe to repeat and safe to run twice at once, because Cloudflare may run a job late,
  twice, or not at all:
  1. **Plan.** Each reminder whose time has come gets one delivery row for each route
     the person has on, and its next time is moved to the next one still to come, in one
     transaction. After a long stoppage the days in between are not replayed. If this
     step fails, the reminders already waiting are still delivered in that run, and the
     run is then reported as failed.
  2. **Give up on late ones.** A delivery still waiting an hour after its time is marked
     missed (`REMINDER_GRACE_MINUTES`). A reminder for 08:00 is no use at noon.
  3. **Deliver.** Each row is marked as being sent, and only then handed to the sender.
- **A reminder can be missed, but never sent twice.** The delivery row is written before
  anything is sent, and the table allows one row per person, kind, day and route, so a
  second reminder for the same day by the same route cannot exist. Only one run can mark
  a row as being sent. If the app stops at that moment, the row is written off as failed
  15 minutes later and is not tried again. An email send that ends without a clear
  answer may or may not have gone, so it is not tried again either. A text is different
  in one way only, described below: Telnyx can be asked again without sending twice.
- **One send at a time, and each route has its own share of a run.** A run has a
  single database connection, which takes one query at a time. A run takes no new work
  after four minutes, so that it has ended before the next one begins, and it sends at
  most 500 messages in all. The next run carries on. The waiting deliveries are read
  route by route, the oldest 500 of each, and then worked through oldest first. The
  four minutes and the 500 sends are divided equally among the routes that have
  something waiting: with both, each may spend two minutes and send 250; a route with
  nothing waiting takes no share, and the other has the whole run. Once a route has
  used its share, its reminders are passed over until the next run, and the other
  route's are still reached. Without this, one sender in trouble
  would take the other route down with it. A sender that has stopped answering costs 20
  seconds for every message. A text that got no answer goes back to waiting, so it is
  again the oldest thing waiting on the next run, and the one after. A few dozen such
  texts would fill run after run, and emails due meanwhile would wait behind them until
  they were an hour late and were given up on. An email service that stopped answering
  would do the same to texts. No answer is still not treated as a refusal of
  everything: a single slow answer must not stop a route for the run. When a sender
  does refuse everything ("stop the run" below), only that route stops for the run.
  The other carries on.
- **Nothing is sent that is no longer wanted.** Just before each send the job reads the
  person's rows again. Nothing is sent if that day's check-in is already done, if they
  switched that reminder off, if they switched that route off, if they have no confirmed
  address (for an email) or no confirmed number (for a text), or if they have not agreed
  to the terms as they stand now (withdrawn, or not yet agreed again after a change to
  `CONSENT_VERSION`). The row is marked skipped, with the reason. So a change to the
  terms pauses everyone's reminders until each person opens the app and agrees again.
  Saving a new time for a reminder, switching it off, or moving the reminders to another
  time zone also removes any delivery of it that is still waiting to be sent, by either
  route, so nothing goes out for the old time. One kind of row is kept instead of
  removed: a text that has already been tried (see "A text that may already have gone
  keeps its day" below).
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

### Text messages

The second route (`src/worker/reminders/phone.ts` for the number and its code,
`src/worker/reminders/sms.ts` for sending and for checking a webhook,
`src/worker/routes/telnyx.ts` for the webhook, `src/shared/phone.ts` for the form of a
number). Texts go through Telnyx by plain HTTPS, from one toll-free number.

- **A number counts for nothing until its code comes back.** A number typed wrongly, or
  on purpose, is somebody else's phone. `PUT /api/reminders/phone` takes a number as
  people type it and keeps it in one form, `+1` and ten digits. Only Canadian and US
  numbers are taken; the other countries that share `+1` (the Caribbean, Bermuda) are
  refused. The number is stored unconfirmed and a 6-digit code is texted to it.
  `POST /api/reminders/phone/confirm` takes the code, and only then is the number
  confirmed. `DELETE /api/reminders/phone` removes the number. Giving a number, even the
  same one again, un-confirms it, switches text messages off and removes any text still
  waiting to go; so does removing it. One number per person. Two accounts may have the
  same number.
- **The answer to giving a number says nothing about that phone.** Whoever gives a
  number has not yet shown that the phone is theirs. So when Telnyx refuses the code
  text because of the phone itself (it has replied STOP to our texts, or it cannot be
  texted), `PUT /api/reminders/phone` answers exactly as it does when the text went:
  200, the same body, the number stored unconfirmed. Were the answer different, anyone
  could learn from their own account whether somebody else's phone had replied STOP to
  Kindred Coach. The send is counted against the limits either way, and the log line
  `reminders.phone_code_failed` carries the reason code for the owner. Every other
  failure the app understands is ours or Telnyx's (the sending number not verified, the
  account out of money, a rate limit, no answer), and is answered 502 `sms_failed` in
  words that say the fault is not with the number and to try again later: each try
  counts, and someone sent off to "check the number" three times would be shut out for
  the day by a fault that was never theirs. A refusal with a code the app does not know
  may be about the number or about us, so its words vouch for neither ("Check the
  number, or try again later"); being a 502, it can still be told apart from a text
  that went. The number is stored, waiting for a code, in every one of these cases. Because a text that silently did not go looks like one
  that did, the code step on the Reminders page always says what to do if no text
  arrives: check that the number is a mobile and is right, or use a different one, and
  if that phone has ever replied STOP to our texts, text START to the number our texts
  come from and then ask for a new code. For the same reason an account that holds a number
  unconfirmed is told nothing when that phone replies STOP (see "What STOP does"). One
  thing about another person's phone can still be learned, and is accepted: the limit
  of three codes a day to one number counts every account's requests together, so if
  someone else has had codes sent to a number today, a request for it from a fresh
  account is refused with 429 sooner than it otherwise would be. It shows only that
  someone asked for a code to that phone within the last day.
- **The code is never stored.** It is drawn so that each of the million is as likely as
  any other. What is stored in `phones` is a keyed hash of it (HMAC, with a key made
  from `SESSION_SECRET`), tied to the account and the number, with the time it stops
  working and a count of wrong tries. Without the key, someone who read the database
  could find a 6-digit code by trying all million. A code works for 10 minutes
  (`PHONE_CODE_MINUTES`). The fifth wrong try destroys it (`PHONE_CODE_TRIES`). Asking
  again sends a new code and the old one stops working. The hash of a code that simply
  ran out of time stays in the row, useless, until the next code, the number's removal
  or the account's deletion.
- **Somebody else's phone must not be pestered.** At most 3 codes an hour and 6 a day
  for one person, and at most 3 a day to any one number whichever accounts ask
  (`PHONE_CODES_PER_HOUR`, `PHONE_CODES_PER_DAY`, `PHONE_CODES_PER_NUMBER_PER_DAY`).
  Each send is written to `phone_codes_sent` before the text is handed over, so one that
  then fails still counts. Each row holds the account, the time, and a keyed hash of the
  number, never the number. The table is kept apart from `phones` so that removing a
  number, or giving another, does not start the counts again. The hourly housekeeping
  deletes each row once it is a day old (`scheduled.phone_code_records_forgotten`), so
  the keyed hash of a number can outlast the number's removal by up to about a day.
  The record outlasts the account as well. Deleting an account does not delete these
  rows: it empties their `user_id` (`ON DELETE SET NULL`), and each still goes when it
  is a day old. What stays meanwhile is a time and the keyed hash of a number, tied to
  no account. Were the rows deleted with the account, someone could have three codes
  sent to a phone, delete the account, make a new one and begin again, without end.
  This is the one table pointing at `users` whose rows are not deleted with the user,
  and the test that checks every such table allows it by name. The limits for one
  person are counted by account, so a new account starts with its own; the limit for
  one number is not, and carries over.
- **Switching texts on is the moment consent is given.** It needs three things: text
  messages set up (see below), a confirmed number, and the person having been shown the
  current wording (`smsAgreement`, `SMS_AGREEMENT_VERSION`). The time and the version
  are stored in `reminder_settings` (`sms_agreed_at`, `sms_agreed_to`). Leaving texts
  on, or switching them off, needs none of them. A save that says nothing about text
  messages, from a page loaded before they existed, leaves them as they are.
- **The agreement names its number.** The wording a person agrees to says which number
  will be texted. A page can sit open while the number is replaced and confirmed
  somewhere else, and a tick given then would be for wording about the old number. So a
  save that switches texts on sends, with the version, the number the wording showed
  (`sms.number`, exactly as the server gave it), and the server checks at that moment
  that it is the confirmed number. The number is not stored with the record of consent
  (see "Not yet checked" under "6. Telnyx"). On the page, a tick stands only for the
  number it was given for, so the box is no longer ticked once the page learns the
  number has changed.
- **What `PUT /api/reminders` answers when it will not switch a route on.** Always 409,
  with nothing saved, and a code that says which route and why, so the page never has
  to read the words: `email_unavailable` and `agreement_needed` for email;
  `sms_unavailable` (not set up, no number, or the number not confirmed),
  `sms_agreement_needed` (the current text-message wording was not agreed to) and
  `sms_number_changed` (the agreement names no number, or not the one confirmed now)
  for text messages.
- **A text says only that a check-in is ready** (`reminderText`): who it is from, that
  the check-in is ready, a link to it, and "Reply STOP to stop." It must fit one text
  message: 160 characters from the small set every phone has (GSM-7), so no curly
  quotes and no dash other than "-". Every text is sent with `encoding: "gsm7"`, which
  makes Telnyx refuse a text with any other character instead of quietly sending it as
  several costlier ones. That setting does not catch a text that is merely too long:
  the words leave 83 characters for `APP_BASE_URL`, and a test checks the length with an
  address of 40. The text that carries a code (`phoneCodeText`) says who it is from, the
  code, and how long it works.
- **"Set up" means four values, all present and well formed** (`smsSetUp` in
  `src/worker/reminders/store.ts`): the secret `TELNYX_API_KEY`; `SMS_FROM`, which must
  be `+1` and ten digits with nothing else in it; `TELNYX_PUBLIC_KEY`, which must be 32
  bytes written in base64; and `POSTAL_ADDRESS`, which is shown where consent is asked.
  `replace-me` counts as missing. Until then the Reminders page is told `not_set_up`,
  giving a number or switching texts on answers `sms_unavailable`, the webhook answers
  404, and the job sends no texts. The public key is part of it because without it a
  reply of STOP could not be acted on.
- **A text is never sent twice either, and here a second try is safe.** Every request
  to Telnyx carries an `Idempotency-Key` header, and for a reminder the key is the
  delivery row's id: the same on every try, and never another's. Telnyx sends one text
  per key, and answers a repeat with the answer the first request got. So a request
  that ended without a clear answer (a fault at Telnyx, a broken connection, no answer
  within 20 seconds) goes back to waiting and is tried again with the same key, up to
  three tries in all and never past the hour. Without the key that would break the rule,
  which is why email does not do it. The text that carries a code has a random key, a
  10-second limit and one try: the person is waiting, and can ask again.
- **A text that may already have gone keeps its day.** The key is only as good as the
  row it comes from. A waiting row is removed when the person changes that reminder's
  time, switches it off, moves to another time zone, gives or removes a number, or
  replies STOP. If a text whose answer was lost were removed like that, the day would be
  free again: with a time moved to later the same day, a new row with a new key would be
  planned, and the person would get a second text. So among the waiting rows about to
  be removed, a text that has had a try (`attempts` above 0) is kept and marked
  `skipped`, with the reason `changed`. It is not sent again and it goes on holding its
  day. The count of tries is used, not the reason: a later try overwrites the reason.
  The cost is that a text plainly turned away once ("not now") is not planned again that
  day. A try that met a refusal of everything is given back (see "Stop the run"), and
  that is right here too: such a refusal is a plain "no", so nothing has gone. Email
  needs none of this, because an email only waits after a plain "no".
- **Telnyx's errors are sorted by their code** (`src/worker/reminders/sms.ts`), into the
  same four kinds as email's. Telnyx's documentation no longer gives the HTTP status
  for most codes, so the code decides, and the status only when the code is missing or
  not one the app knows.
  - **Not now**: the delivery goes back to waiting, up to three tries. A rate limit or
    a full queue (`10011`, `40318`, status 429), an earlier request with the same key
    still in hand (`10036`), and no clear answer (a status of 500 or above with no code
    the app knows, or 503 with `10016`).
  - **No**: failed, not tried again. Any other code or status. It logs
    `reminders.sms_refused`, so that a code the app should learn is seen.
  - **This number cannot be texted**: text messages are switched off for that person,
    and the Reminders page says why. This happens only when Telnyx gives the code in
    its answer to the send itself. Either the phone replied STOP (`40300`, recorded as
    `reply`), or the number is badly formed, not in service or a landline (`40310`,
    `10016`, `10002`, `40001`, `40012`, recorded as `undeliverable`). Two of those,
    `40001` and `40012`, are documented as usually arriving later, in the
    `message.finalized` event, after Telnyx has answered the send with a 200. The app
    does not read that event, so a number that has merely stopped working is, as things
    stand, not switched off (see the open items under "6. Telnyx"). The two codes are
    kept in the list for the case where Telnyx does answer a send with them.
  - **Stop the run**, for this route only: the number we send from is not verified or
    not ready, or our key is refused (`40329`, `40330`, `10009`, `10010`, status 401),
    and the reminder in hand is marked failed; or the Telnyx account is out of money or
    paused (`20100`, `20012`, `40333`), and the reminder in hand goes back to waiting.
    Both log `reminders.sms_refused`. If the values above stop being set while texts
    are waiting, the reminder in hand is marked failed (`not_set_up`) and the route
    stops for the run.

  Only the code is read. The `detail` beside it names the phone number, so it is never
  read or logged.
- **STOP arrives through a signed webhook.** When a phone replies to one of our texts,
  Telnyx calls `POST /api/telnyx/webhook`. The call needs no sign-in and is let past the
  check that writes come from our own pages, so it proves itself by its signature
  instead. Telnyx signs the time of the call and the body, exactly as sent, with a key
  only it holds (Ed25519; headers `telnyx-signature-ed25519` and `telnyx-timestamp`).
  The app checks the signature against `TELNYX_PUBLIC_KEY` before it parses anything,
  and turns away a call with a missing or malformed header, a wrong signature, or a
  time more than five minutes from its own (401 `bad_signature`). A body over 64 KB is
  refused. The app keeps no list of the events it has seen, so a call captured and sent
  again within those five minutes is accepted a second time. All such a call can do is
  switch text messages off again for the same accounts, for someone who had switched
  them back on in between.
- **What STOP does.** For a `message.received` event that Telnyx marked as STOP, or
  whose text is one of Telnyx's stop words (`STOP_WORDS`, checked in case the mark is
  ever missing), text messages are switched off for every account that has confirmed the
  number the reply came from, with the reason `reply`, and any text still waiting to go
  to that number is removed (or kept and marked skipped, if it has been tried). Every
  such account, because the block described next applies to the phone, whichever
  account a text is for. An account that gave the number and never confirmed it is told
  nothing: its texts are off already, and whoever typed a number has not shown that the
  phone is theirs, so they must not be able to watch for what it does. The reason lives
  in `reminder_settings`, so it is recorded only for an account that has saved reminder
  settings at some time. Someone who has
  given a number and never saved anything has no such row, and nothing is written for
  them: nothing of theirs was on. If they switch texts on later without texting START,
  the first text is refused with `40300` and the reason is recorded then. The number in
  the log line (`stopped`) is how many accounts' settings the call changed, so it is 0
  for that person, and 0 for an event Telnyx sends a second time. Every other event is
  acknowledged and ignored, and a correctly signed call is always answered 200, even
  one that matches nobody: Telnyx sends again anything not acknowledged. The words of a
  reply are compared with the stop words and then dropped. Nobody reads replies, and
  the word patterns are not run on them.
- **STOP is honoured even if the webhook never arrives.** Telnyx blocks our texts to a
  phone that replied STOP by itself, and on a toll-free number the phone's carrier does
  the same. The next text the app tries is then refused with `40300`, which switches
  text messages off for that account. The webhook is how the app learns at once, and
  for every account with that number.
- **START changes nothing in the app.** A phone that replied STOP must text START to
  the number our texts come from before any text can reach it again: the block lasts
  until then. The person then switches text messages back on themselves, on the
  Reminders page, which is where they agree again. So that the page
  can go on saying this, the `reply` notice stays through any number of saves until
  texts are switched back on. It is cleared when the number is removed or another is
  given. Someone who switches back on without texting START gets no text: the first
  one is refused with `40300` and texts are switched off again.
- **Nothing about a number or a code is logged.** The lines text messages add are
  `reminders.sms_refused` (Telnyx's error code and the HTTP status),
  `reminders.phone_code_failed` (the reason code), `telnyx.webhook` (the kind of event
  and how many accounts' settings it changed) and the counts from the job and the
  housekeeping. Never a phone number, a code, the words of a text or a reply, the body
  of a webhook, or the `detail` of an error from Telnyx. No address of ours contains a
  number or a code: both travel in the body of a request.
- **In the download, and gone with the account, all but one thing.** Both new tables
  are in `USER_DATA_TABLES`. The download shows the number, when it was confirmed, when
  a code waiting to be entered stops working and how many wrong tries it has had, when
  each code was sent, and the `sms_*` settings. It leaves out both keyed hashes, which
  are of use only to the app. Deleting the account deletes the row in `phones` at once.
  The rows in `phone_codes_sent` lose the account and stay until they are a day old, as
  described under "Somebody else's phone must not be pestered"; a row that has lost its
  account is in nobody's download. Nothing is deleted at Telnyx (see "Deletion is never
  quietly skipped" below).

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

**Text messages cannot be switched on under `pnpm dev`.** The Reminders page says they
are not available yet, whatever is in `apps/app/.dev.vars`, because `TELNYX_API_KEY` is
not read from that file. Wrangler takes from it only the names listed under `vars` or
`secrets.required` in `wrangler.jsonc`, and the key is in neither (step 6 says why it is
kept out of `secrets.required`). This is deliberate. Unlike email, text messages are
not pretended locally, and a local copy would share the production sending number: it
could text real phones, and a reply of STOP would go to the production address and
switch text messages off there. Text messages are tried out in production, with a phone
of your own (see "6. Telnyx"). The tests cover them against a stand-in for Telnyx.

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
  Text messages go to a stand-in for Telnyx on the same terms
  (`apps/app/test/fake-telnyx.ts`), which also signs webhooks with a real key pair.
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
  code, never an email address, a phone number, a code texted to a phone, the words of
  a reply to a text, the value in an unsubscribe link or the text of the sender's
  error, which can name the address or the number. Cloudflare's own request log is not
  ours to write: it records the address of every request, and the address of an
  unsubscribe link contains that link's value. The value is 64 hexadecimal characters,
  a shape Cloudflare's documentation says it hides in the addresses it records.
  Cloudflare calls that rule a best guess, and it has not been checked on the live app,
  so do not count on the value being absent. Someone who read it there could switch
  that person's email reminders off and do nothing else.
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
  One place is not covered, and the privacy page and the terms say so: a reply to a
  reminder text. It is compared with the stop words and dropped. Nobody reads it and
  no helpline is sent back.
- **A reminder says only that a check-in is ready.** It never carries anything a person
  wrote, their name or any detail of their health: an email or a text can be read over
  a shoulder, on a lock screen, or by whoever shares the inbox or the phone. The words
  are in one place, `reminderEmail` and `reminderText` in `src/shared/reminders.ts`.
- **A reminder is never sent twice.** Missing one is the accepted cost. Anything that
  sends a reminder writes its row in `reminder_deliveries` first, and never tries again
  after a send whose outcome it does not know. The one exception is a sender that can
  be asked again without sending again: a text to Telnyx is retried only with the same
  `Idempotency-Key`, the delivery row's id. For the same reason nothing may delete the
  row of a text that has been tried: the row is what holds the day and the key.
- **The wording a person agrees to has a version.** `EMAIL_AGREEMENT_VERSION` in
  `src/shared/reminders.ts` must change whenever the wording of `emailAgreement` does,
  and `SMS_AGREEMENT_VERSION` whenever the wording of `smsAgreement` does. The version
  and the time are the record of that person's consent to be emailed or texted.
- **A phone number is used only after its code comes back,** and only for the code,
  the reminders the person asked for, and matching a reply of STOP. The code is stored
  only as a keyed hash, and how many codes can be sent is limited per person and per
  number, so the app cannot be used to pester somebody else's phone. Removing a number,
  or deleting an account and making another, does not start the count for a number
  again. And the answer to giving a number is the same whether the code text went or
  that phone cannot be texted, so that it tells nobody whether somebody else's phone
  has replied STOP.
- **Anthropic is told nothing about who is writing:** no email, no account id. Only the
  conversation and the name the person asked to be called.
- **Every query is scoped to the signed-in user's id** taken from the session, never
  from the request.
- **Anything that changes data must come from our own pages.** The server rejects
  write requests whose `Origin` is not the app. Three addresses are called from outside
  and are let past by their exact path: Auth0's sign-out notice, the unsubscribe link
  (`/api/reminders/stop`) and Telnyx's webhook (`/api/telnyx/webhook`). Each proves
  itself another way, and the last two can only switch reminders off.
- **Nothing is collected before agreement.** A new account sees only the agreement
  screen. Every route beyond the bare account uses `requireOnboarded`
  (`src/worker/middleware/require-onboarded.ts`); only reading the profile, agreeing,
  exporting and deleting work without it, and the two addresses that need no sign-in:
  the unsubscribe link in a reminder email and Telnyx's webhook.
- **New personal data means three edits in the same pull request:** the privacy page
  (`src/client/routes/legal.tsx`), `CONSENT_VERSION` in `src/shared/legal.ts` so everyone
  is asked to agree again, and for a new table, `USER_DATA_TABLES` in
  `src/worker/account/user-data.ts`. A test fails if a table that references `users` is
  missing from the export or would survive account deletion. It allows one exception,
  by name: `phone_codes_sent`, whose rows lose the account and are kept for the rest of
  their day (see "Somebody else's phone must not be pestered").
- **Deletion is never quietly skipped.** A person's rows go at once, all but the record
  of codes texted to a phone, which loses the account at once and goes within a day; the
  privacy page says so. Work owed at another company (today: removing the Auth0 login)
  is written to `account_deletions` and retried every hour until it succeeds. When a new
  company starts holding personal data, deleting it there becomes another step in
  `src/worker/account/deletion.ts`. Two things are not
  cleared today, and the privacy page says so. Cloudflare's log of the emails it sent
  and its list of addresses it will not write to keep a person's address after their
  account is deleted. Telnyx's records of the texts it carried, and of a reply of STOP,
  keep a person's number after they remove it or delete their account; so do any
  records their mobile carrier keeps. Whether Telnyx offers a way to delete them has
  not been looked into.
- **An error is shown as an error.** A failed request never renders as an empty page.
- **One error shape:** `{ "error": { "code": "...", "message": "..." } }`.

## Where the service is offered

Canada, except Quebec. The list is in `apps/app/src/shared/regions.ts`; the agreement
screen and the server both read it. Someone who picks a place that is not served is told
so, nothing about them is saved, and they can delete their account on the spot.

The Terms of Use and Privacy Policy pages describe what the app does today. Keep them
true: a change to what is collected, who handles it or why must update them and
`CONSENT_VERSION` in the same pull request.

## First-time setup of the hosted services

Nothing here is created automatically. Do these once, in this order.

### 1. PlanetScale

1. Create a Postgres 18 database in **AWS ca-central-1 (Montreal)**.
2. Create two roles: one that owns the schema (used only by migrations) and one that
   can only read and write rows (used by the app).
3. Keep the default backup schedule (every 12 hours, kept 2 days) and add no custom
   schedules. The Privacy Policy promises that backups are gone within 2 days; a longer
   schedule must change that page in the same pull request.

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

#### How people sign in, and the Account page's "How you sign in"

The Account page lets a person choose a username, change their password, remove a
passkey, and add or remove ways of passing the second step. All of it is held by Auth0;
the app only lists what exists and starts each change, and the password, passkey or code
is entered on Auth0's own pages. The code is in `src/worker/auth/management.ts` and
`src/worker/routes/account.ts`.

In the tenant:

- **Authentication Profile**: Identifier First. Passkeys need it.
- **Database connection**: attributes switched on, with email and username both usable
  to sign in (username optional, 3 to 30 characters, not in the form of an email address
  or phone number: the app's own rule in `src/shared/sign-in.ts` matches this), and
  passkeys enabled with passwords left on.
- **Multi-factor authentication**: One-time Password, Email and WebAuthn with FIDO
  Security Keys enabled. The Account page knows these three and ignores any other.
- **Management API permissions** for the app's application, besides `delete:users`:
  `read:users`, `update:users`, `read:authentication_methods`,
  `delete:authentication_methods`, `create:guardian_enrollment_tickets` and
  `create:user_tickets`. Without them the page says sign-in settings are unavailable and
  the logs carry `account.sign_in_unavailable` with a code such as
  `auth0_read_methods_403`. `update:users` and `read:users` reach every user in the
  tenant, so the application's secret is worth more to a thief than it was with
  `delete:users` alone.

Two rules the app keeps, both tested in `test/sign-in-settings.test.ts`:

- **A change needs a sign-in from the last ten minutes.** Sessions last up to 30 days, and
  holding one must not be enough to swap the password or take the second step away. The
  page sends the person to `/auth/login?fresh=1`, which has Auth0 check them again
  (`max_age=0`) and say when it did; that time is kept on the session
  (`sessions.authenticated_at`).
- **Nobody is left with fewer than two ways of passing the second step.** A code by email
  counts as one for anyone whose address is confirmed.

When Auth0 asks for the second step is decided in the tenant, not here.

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
   on its list: the reminder is recorded as failed (`suppressed`) and an error is logged,
   so the cause can be looked up in the Email Sending activity log. Cloudflare uses the
   same refusal when the sender's own address is suppressed, so the app does not switch
   the person's email reminders off for it, and two such refusals in a row stop email
   for the rest of that run. With the setting on, such a send is quietly dropped, and
   nobody is told why nothing arrives.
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

### 6. Telnyx

Sends the reminder texts, and the text that carries a code to a new number. This step
can wait: the app deploys and runs without it, and text messages then cannot be
switched on. Do the items in this order.

1. **Open a Telnyx account** for the business, add a way to pay, and complete its
   identity checks. Verifying a toll-free number (item 4) needs the account at the
   level Telnyx calls "Verified".
2. **Choose where Telnyx keeps its records before anything else, and before the first
   message.** In the Telnyx portal: Account settings > Profile > Data Storage Location >
   Canada. It can be chosen once and cannot be changed afterwards, and the research for
   this feature says to choose it before anything is sent. What happens to records made
   before the choice is not known. Telnyx's documentation says the setting covers
   records it keeps, including its record of each message, which holds the words. It
   does not cover where a message is handled on its way. The privacy page promises
   none of this: it tells people to treat their number and the texts as handled and
   kept in the United States, and possibly other countries. Change the page, and
   `CONSENT_VERSION` with it, only once Telnyx has confirmed in writing where message
   records and their words are kept for this account.
3. **Buy one toll-free number** with text messaging (SMS) switched on.
4. **Have the number verified.** Submit toll-free verification in the portal. Telnyx
   asks for the business's name, address and website, a contact person, how many texts
   to expect, what they are for, samples of them, and how people agree to get them,
   with a picture or the address of that screen. Since February 2026 it also asks for
   the kind of business and its registration number, and waives the number for a sole
   proprietor. For the samples, give the words of `reminderText` and `phoneCodeText`
   exactly. For how people agree: they give a number, type in the code texted to it,
   read the wording of `smsAgreement` and switch text messages on, on the Reminders
   page. Allow one to two weeks. Telnyx's own pages say both "5 business days or less"
   and "1-2 weeks". Until the number is verified, count on Telnyx refusing every text
   to Canada and the United States. The app then stops its run for text messages, logs
   `reminders.sms_refused` with the code `40329`, and marks that reminder failed.
5. **Create a messaging profile** and put the number in it. Set the profile's inbound
   webhook address to `https://APP_ADDRESS/api/telnyx/webhook`. That is how a reply of
   STOP reaches the app. Leave the profile's stop words as they come. The app goes by
   the mark Telnyx puts on a reply it took as STOP, and keeps Telnyx's own list of
   words as a second check.
6. **Set what a reply of HELP gets, and see it arrive. Do not go on to item 8 until it
   has.** The wording people agree to says "Reply HELP for help." The app does nothing
   with HELP itself: Telnyx passes the reply on and the app ignores it. So the reply
   has to come from Telnyx, and it is not known whether Telnyx sends one unless told
   to. Set one on the messaging profile, in the portal or with Telnyx's API, once for
   Canada and once for the United States (`"country_code":"US"`):

   ```sh
   curl -X POST "https://api.telnyx.com/v2/messaging_profiles/PROFILE_ID/autoresp_configs" \
     -H "Authorization: Bearer $TELNYX_API_KEY" -H "Content-Type: application/json" \
     -d '{"op":"info","keywords":["HELP"],"country_code":"CA","resp_text":"Kindred Coach: check-in reminders you asked for. Nobody reads replies to this number. For help write to kindredaicoach@gmail.com. Reply STOP to stop."}'
   ```

   The reply must name Kindred Coach, give the contact address
   (`PRIVACY_CONTACT_EMAIL` in `src/shared/legal.ts`, which must be one that is read)
   and say that replies are not read. Keep it to 160 plain characters, so that it is one
   text; the one above is 149. The request above is written from Telnyx's
   documentation and has not been tried. Then text HELP to the toll-free number from a
   phone of your own and read what comes back. Until that reply has arrived, in those
   words, leave the values in item 8 unset: with them set, people can agree to wording
   that promises it. The number has to be verified (item 4) before any reply can be
   sent. While the values are unset the app answers Telnyx's webhook calls with 404, so
   Telnyx's portal will show failed webhook deliveries for your HELP text. That is
   expected at this point, and stops once the values are set.
7. **Leave message redaction off, or set it to level 1.** Redaction can be used only
   once Telnyx's support has allowed it for the account, and is then switched on in
   the messaging profile. Its default level, 2, hides the last four digits of the
   sender's number in webhooks, and a reply of STOP could then not be matched to an
   account. Telnyx would still block the phone, but the
   app would learn of it only when its next text was refused. Redaction changes what is
   shown when Telnyx's records are read. It does not delete anything sooner.
8. **Set the three values**, once the reply to HELP has been seen (item 6).
   - `TELNYX_API_KEY`, an API key from the Telnyx portal, is a secret. Set it the way
     the three in step 2 were set:

     ```sh
     pnpm --filter @kindred/app exec wrangler secret put TELNYX_API_KEY
     ```

     It is kept by Cloudflare, like those three. It is left out of `secrets.required`
     in `apps/app/wrangler.jsonc` on purpose, because the app must deploy without it.
     Do not add it there. The pipeline never reads it. Being left out also means
     `pnpm dev` never reads it from `apps/app/.dev.vars`, so text messages cannot be
     switched on locally (see "Run it on your machine").
   - `SMS_FROM` goes under `vars` in `apps/app/wrangler.jsonc`, in place of
     `replace-me`: the toll-free number as `+1` and ten digits with no spaces or
     dashes, such as `+18335550100`.
   - `TELNYX_PUBLIC_KEY` goes in the same place: the public key the Telnyx portal
     shows for checking webhooks. It is 32 bytes written in base64, which is 44
     characters.

   Text messages stay unavailable in the app until all three are set and
   `POSTAL_ADDRESS` (step 5) is too. A value in the wrong form counts as not set and
   raises no error: the Reminders page goes on saying that text messages are not
   available yet.
9. **Things to know afterwards.**
   - Changing `SESSION_SECRET` makes every code that is waiting to be entered stop
     working, and starts the count of codes sent to each number again. People who
     were part-way through ask for a new code.
   - Text messages cannot be tried under `pnpm dev` (see "Run it on your machine").
     They are tried here, in production, with a phone of your own: the paragraph below
     says how.
   - A text marked `sent` in `reminder_deliveries` was taken by Telnyx. The app does
     not read Telnyx's later report on whether it reached the phone.

**Not yet checked.** Nothing has been sent through Telnyx yet. The tests talk to a
stand-in written from Telnyx's documentation, and they run in Node, not in the Workers
runtime. The first time real values are in place, give a phone of your own as the
number, enter the code, switch text messages on and wait for a reminder. Reply STOP,
and check that the Reminders page says so and that the Worker logs show
`telnyx.webhook` with `stopped` at 1. Then text START, switch text messages back on
and wait for the next reminder. Watch the logs for `reminders.sms_refused` and
`reminders.phone_code_failed`. Still open:

- Whether a real webhook from Telnyx passes the signature check in the deployed app.
  The check has only been run against keys made for testing, never against a call
  from Telnyx.
- The HTTP status Telnyx sends with each error code. Its documentation gives few, so
  the app goes by the code.
- What Telnyx sends in reply to HELP when no reply has been set. Item 6 sets one and
  checks it, so this matters only if that setting is ever lost. Whether the request in
  item 6 is right as written has not been tried either.
- Whether Telnyx or the carrier sends its own reply to STOP, and what it says.
- In which country Telnyx keeps and handles this account's messages, how long it
  keeps its record of a message beyond the words (which it says it wipes after 10
  days), and Telnyx's legal name and country, which the privacy page gives for every
  other company and not yet for this one.
- Whether Telnyx will delete its records of a number on request. Account deletion
  does not ask it to.
- A number that Telnyx takes a text for and then cannot deliver to, such as a phone
  no longer in service, is not switched off: that news comes in a later webhook event
  (`message.finalized`, with a code such as `40001` or `40012`), which the app ignores.
  Texts go on being sent to it, up to two a day, and each is marked `sent`. If the
  number is given to someone else, they get them until they reply STOP. Acting on
  that event is work still to do. The number is masked in that event, so the text would
  have to be matched by Telnyx's own id for the message, which the app does not keep
  today.
- What the record of consent to texts holds, for the lawyer to judge. It is a time and
  a wording version (`sms_agreed_at`, `sms_agreed_to`), and nothing else. It does not
  hold the number that was agreed for, the number the texts come from, or the mailing
  address that was shown. It is overwritten when texts are switched on again, so after
  a change of number the earlier agreement, and the fact that the earlier number was
  ever texted, cannot be shown from the database. The server does check, at the moment
  of agreeing, that the number the wording named is the one confirmed (see "The
  agreement names its number"); it does not keep it. Keeping any form of a removed
  number would mean changing the privacy page and `CONSENT_VERSION` first.
- The French stop words (ARRET) are not in Telnyx's default list or in the app's.
- Texts go at whatever time the person chose, at night too. The research suggested
  keeping to daytime hours. Nothing enforces that.
- How anti-spam law applies to these texts, including whether a text must itself carry
  the sender's contact details. The research asks for a lawyer to confirm it, as part
  of the review of the terms and the privacy page.

### 7. Buildkite and GitHub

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

If a deploy passes its last check ("Check the new version answers, and its database with
it") and the step then fails while cleaning up its containers, the deploy itself went
through.

That last check asks `/api/health/db` every 10 seconds for up to three minutes, until the
version just deployed is the one that answers: for about a minute after a release
Cloudflare can still answer with the version that was live before, and that one answering
proves nothing about the new one. The Worker learns its own version id from the
`version_metadata` binding in `wrangler.jsonc`, and the pipeline learns the deployed one
from the file `wrangler deploy` writes (`WRANGLER_OUTPUT_FILE_PATH`). The check only
proves the new Worker runs and the database answers `select 1`.

### CircleCI (production deployer)

CircleCI runs the check gate and the test suite on every branch, and deploys to
production on pushes to `main`. The deploy job reuses `.buildkite/steps/deploy.sh`, so
the deploy logic is the same as Buildkite's. `.circleci/deploy.yml` (promote a version)
and `.circleci/rollback.yml` (roll back to a version) are the pipelines the Deploys
page runs. A rollback redeploys the older commit's code and never touches the database.

Nothing deploys until `DEPLOY_ENABLED` is `"true"` in the `kindred-deploy` context.
While it is `"false"`, the `release-kindred-coach` job on `main` fails because no
release was planned. That is expected and goes away at cutover.

Cutover, in order:

1. In **Organization Settings > Contexts**, add to `kindred-deploy`:
   `DATABASE_MIGRATE_URL`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (and check
   `APP_BASE_URL`). Add to `kindred-mirror`: `GITLAB_MIRROR_SSH_KEY`,
   `GITLAB_MIRROR_URL`, `GITLAB_KNOWN_HOSTS`. Restrict both contexts to the people
   allowed to deploy.
2. In **Project Settings > Project Setup**, add two pipeline definitions pointing at
   `.circleci/deploy.yml` and `.circleci/rollback.yml` on `main`, with no triggers.
3. In **Project Settings > Deploys**, choose the first as the deploy pipeline and the
   second as the rollback pipeline. Automatic rollback on failed validation needs this.
4. Set Buildkite's `DEPLOY_ENABLED` to `"false"`, then CircleCI's to `"true"`, in the
   same sitting. Never leave both on, or both will deploy.
5. Push a small change to `main` and watch check, test, deploy and
   `release-kindred-coach` go green, and the release appear on the Deploys page.
6. From the Deploys page, roll back to the previous version, then promote the current
   one again, to prove both pipelines work.
7. Decide on Buildkite: remove its webhook, or keep it for checks only. (Done on
   2026-12-19: the Buildkite webhook was removed from GitHub, and CircleCI is the
   only deployer.)

The deploy filter is `pipeline.event.name == "push"`, which excludes manual and API
runs. Do not filter on `pipeline.trigger.type == "webhook"`: for this GitHub App project
a push reports `github_app`, and `webhook` means a custom webhook only.

The Buildkite account connection is in "Buildkite and GitHub" above: create the
pipeline, upload `.buildkite/pipeline.yml`, set the four settings and the secrets,
and add the GitHub webhook. The pipeline file is already in `main`; if your checkout
predates it, merge that change first.

### Nx Cloud CI

The repository is an Nx workspace (`nx.json`, `project.json`), which gives every check a
cache key: a task whose inputs have not changed is restored from the Nx Cloud cache
instead of running again. The checks are unchanged — each target runs the command its
`package.json` script runs — and `.buildkite/steps/check.sh` still defines the gate.

| Nx target                     | Runs                                              |
| ----------------------------- | ------------------------------------------------- |
| `kindred-coach:lint`          | `biome check .`                                   |
| `kindred-coach:typecheck`     | `tsc --noEmit` over `test` and `vitest.config.ts` |
| `@kindred/app:typecheck`      | `wrangler types` and both app type checks         |
| `@kindred/db:typecheck`       | `tsc --noEmit` over the database package          |
| `@kindred/app:build`          | `vite build`                                      |
| `@kindred/db:migration-check` | the migration drift check (`check-migrations.sh`) |
| `kindred-coach:test`          | `vitest run` against Postgres 18                  |

Run the whole gate the way CI does, from the repository root with Postgres up:

```sh
pnpm exec nx affected -t lint typecheck build migration-check test
```

`.nx/pipelines/ci.yaml` is the Nx Cloud CI pipeline for pull requests and pushes to
`main`. It runs that same set of targets and shares them out to workers, extra machines
set up like the job's own: one for a small change, two for a medium one, three for a
large one. The suite is a single Vitest run against one database with `fileParallelism`
off, so workers do not split it; they run the other six targets on other machines while
it runs, and the cache still decides what runs at all. Nx Cloud CI has no service
containers yet, so every machine installs and starts Postgres 18 itself, in the job's
`init-steps`, which workers run too — the migrations use `uuidv7()`, which older majors
do not have.

**Not switched on yet.** Nx Cloud CI only starts a run once the repository is connected
to an Nx Cloud workspace through the Nx Cloud GitHub App. Until then, CircleCI remains
the gate and the deployer, and nothing here changes what merges or deploys. To finish:

1. Confirm the connection. `nxCloudId` is set in `nx.json`, and the workspace ID alone
   does not let a clone read the cache: sign in with `npx nx-cloud login` to get that,
   and check the repository is bound to the workspace through the Nx Cloud GitHub App.
   Without the app binding, no run starts.
2. Watch the first run on a pull request. It is the first time the Postgres step, the
   image's tooling and the workers run, so treat it as the moment those get proved.
3. Only then decide whether Nx Cloud CI replaces CircleCI's `check` and `test` jobs.
   Both must not stay required for the same commit, and the deploy jobs that wait on
   them have to be pointed at the new status.

### 8. GitLab mirror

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

### 9. Linear

Connect the GitHub integration to this repository. Put the issue key in the branch
name or pull-request title (for example `KIN2-12`) and Linear links and moves the issue
for you.
