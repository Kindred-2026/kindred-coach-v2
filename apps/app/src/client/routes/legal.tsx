import { Link } from "react-router";
import { CONSENT_VERSION, PRIVACY_CONTACT_EMAIL } from "../../shared/legal.ts";

/*
 * DRAFT TEXT. Both pages describe what this app does today and must be reviewed by a
 * lawyer before launch.
 *
 * Keep them true. A change that collects a new kind of information, sends it to a new
 * company, or uses it for a new purpose must update these pages in the same pull
 * request and change CONSENT_VERSION, so that everyone is asked to agree again.
 */

export function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <Section title="Who is responsible">
        <p>
          Kindred Coach is run by Kindred Asterling AI, a sole proprietorship based in Edmonton,
          Alberta, Canada. For any question or request about your information, write to{" "}
          <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="underline">
            {PRIVACY_CONTACT_EMAIL}
          </a>
          . We answer within 30 days.
        </p>
      </Section>

      <Section title="What we collect">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            From sign-in: an account identifier, your email address, and whether it has been
            verified.
          </li>
          <li>
            From you: the province or territory you live in, your confirmation that you are 18 or
            older, a display name if you set one, and your time zone.
          </li>
          <li>
            What you write to the coach and the replies you are shown, kept as conversations, and
            how many replies you ask for each day.
          </li>
          <li>
            Your check-ins, each kept under the day you wrote it for: the morning check-in (how
            clear your mind is, the small things you mean to do, a note), the evening reflection
            (how the day was, what went well, what was hard, your intention for tomorrow), what you
            were grateful for, and your habits (each one's name, a note about why it matters if you
            add one, the day it started, the day you set it aside) with the days you ticked them.
            With each of these we keep the time it was written and last changed. These are
            information about your wellbeing, and may be about your health.
          </li>
          <li>
            If you set reminders: the time you chose for each, whether each is on, and the time zone
            those times are in, which is taken from your device when you first save them, or when
            you choose to move them to where your device is. Whether email reminders are on, when
            you switched them on and which wording you agreed to then, and whether they were stopped
            by the link in an email or because your address could not be delivered to. A record of
            each reminder: which kind it was, which day it was for, whether it was sent, skipped,
            failed or missed, and a short code for the reason.
          </li>
          <li>A record of which version of these terms you agreed to, and when.</li>
          <li>When each of your devices signed in and was last active.</li>
          <li>
            Technical logs: the time, the page address, error codes, an internal account number, and
            for each coach reply its size and how long it took, and for reminders how many were sent
            and a code for any that failed, never the address they went to. Never anything you or
            the coach write. No log entry records that crisis helplines were shown.
          </li>
        </ul>
        <p>
          As features are added, this page will say what each one collects, and you will be asked to
          agree again before it applies to you.
        </p>
      </Section>

      <Section title="Why we collect it">
        <p>
          To run your account, to give you the coach's replies, to show your check-ins back to you
          with your streaks and recent patterns, to send the reminders you asked for, to show times
          correctly, to keep the service secure and limit misuse, and to confirm we are allowed to
          offer it to you. It is never sold and never used for advertising.
        </p>
        <p>
          Reminders are off unless you switch them on. You can switch on one for the morning
          check-in and one for the evening reflection, each at a time you choose. They are sent by
          email, to the email address on your account, and only after you have read and agreed to
          how email reminders work. Apart from sign-in and your account, sending these reminders is
          the only thing your email address is used for. We use the times you chose and their time
          zone to work out when each reminder is due. A reminder is sent only on a day when that
          check-in is not yet done. To know that, we look at whether the day's check-in exists, not
          at what it says.
        </p>
        <p>
          A reminder email says that a check-in is ready and gives a link to the app. It says who
          sent it, with a mailing address, and has a link to stop the emails. It never contains
          anything you wrote, your name, or anything about your health. It does show that you use
          Kindred Coach to anyone who can see your inbox or the notification on your screen.
        </p>
        <p>
          If email cannot be delivered to your address, email reminders are switched off
          automatically, and the Reminders page says so. They stay off until you switch them back
          on, even when the cause was a passing one such as a full mailbox.
        </p>
        <p>
          Your check-ins are not sent to any AI model, and the coach cannot see them. They are
          stored in the database and shown only to you. When you save one, the same word patterns
          the coach uses are run on what you wrote, on your own device, and crisis helplines are
          shown beside it if they match. The result is not sent anywhere or kept. Nobody reads your
          check-ins as you write them, and nobody at Kindred Coach looks at them unless you ask us
          to, for example to correct something.
        </p>
        <p>
          If you are signed out, or asked to agree to new terms, while you are part-way through
          writing something, what you had written is kept in that browser tab so that it is still
          there when you come back. It stays on your device, and is removed once it has been shown
          to you again or when you sign out.
        </p>
        <p>
          Every message you send to the coach is first checked automatically, by word patterns and
          by an AI model, for signs that you or someone else may be in danger. If it finds any, you
          are shown crisis helplines in place of a reply. No person reviews the result. We keep,
          with each message, the time that check finished. If a message is turned away or cannot be
          sent, the word patterns are run on your own device; a message that was turned away is not
          read or kept.
        </p>
      </Section>

      <Section title="Who else handles it, and where">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>Auth0</strong> (Okta, Inc., United States) runs sign-in. Your login is stored in
            its Canadian region.
          </li>
          <li>
            <strong>PlanetScale</strong> (PlanetScale, Inc., United States) hosts the database, in
            Montreal, Canada.
          </li>
          <li>
            <strong>Anthropic</strong> (Anthropic, PBC, United States) provides the AI models that
            write the coach's replies and check messages for signs of danger. Each time you send a
            message, it and the recent part of that conversation are sent to Anthropic in the United
            States, along with the name you have asked to be called if you set one, and nothing else
            about you. Anthropic deletes them within 30 days; messages it flags as breaking its
            usage rules can be kept for up to two years. It does not use them to train its models.
          </li>
          <li>
            <strong>Cloudflare</strong> (Cloudflare, Inc., United States) delivers the app and runs
            its server code. Requests pass through its network, and its technical logs are kept
            outside Canada. It also sends the reminder emails, through its service Cloudflare Email
            Sending, which is still a beta: a service that is not yet finished. Each reminder email
            (your address, the subject and the text) passes through Cloudflare and then goes to your
            own email provider. Cloudflare does not say in which country it handles these emails;
            treat it as the United States, and possibly other countries. Cloudflare keeps a log of
            the emails it has sent for up to about 30 days. It also keeps a list of addresses that
            email could not be delivered to, or that complained about an email, so that it does not
            write to them again. An address stays on that list for a day after a temporary failure
            such as a full mailbox, for a week after most refusals, and with no end date when the
            mailbox does not exist or after a complaint.
          </li>
        </ul>
        <p>
          Because these companies are based in the United States, and because some handling happens
          outside Canada, your information may be accessed by courts, law enforcement and national
          security authorities of those countries under their laws, as well as by Canadian
          authorities under Canadian law.
        </p>
      </Section>

      <Section title="How long we keep it">
        <p>
          While your account is open. Conversations with the coach stay until you delete them: one
          at a time from the Coach page, or all together with your account. Check-ins stay until you
          delete them: each entry from its own page, a habit and its days from the Habits page, or
          all together with your account. Sign-in sessions end after 30 days, or after 7 days
          without use, and are then deleted. When you delete your account, everything in it is
          removed from our database straight away and your login is removed from Auth0. Copies of
          recent messages held by Anthropic are deleted on its own schedule, described above. We
          keep a record that a deletion happened, with no personal details in it. Copies in database
          backups disappear as those backups expire.
        </p>
        <p>
          Your reminder times and settings, and the record of when you agreed to email reminders,
          stay while your account is open, also after you switch reminders off. The record of each
          reminder is kept for 90 days and then deleted automatically. All of this is in the
          download of your information, and is deleted with your account. Cloudflare's log of sent
          emails and its list of addresses it will not write to are kept by Cloudflare, as described
          above. Deleting your account does not remove your address from them.
        </p>
      </Section>

      <Section title="Your choices">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <strong>See it:</strong> download everything we hold from your Account page.
          </li>
          <li>
            <strong>Correct it:</strong> change a recent check-in or a habit yourself, or write to
            us and we will fix anything that is wrong.
          </li>
          <li>
            <strong>Delete it:</strong> delete any conversation from the Coach page, any check-in or
            habit from its own page, or your whole account from your Account page, at any time. A
            check-in can be changed for seven days after its day; after that it can be read and
            deleted, and a habit's tick for that day can be taken away.
          </li>
          <li>
            <strong>Stop reminders:</strong> switch them off on the Reminders page, or use the link
            in any reminder email. The link works without signing in, and opens a page that asks you
            to confirm. Either way they stop straight away.
          </li>
          <li>
            <strong>Withdraw your agreement:</strong> from your Account page. The app is then closed
            to you until you agree again, and no reminders are sent; what you saved stays until you
            delete it.
          </li>
        </ul>
      </Section>

      <Section title="Who can use Kindred Coach">
        <p>
          Adults aged 18 or older who live in Canada, outside Quebec. We do not knowingly collect
          information from anyone under 18.
        </p>
      </Section>

      <Section title="Complaints">
        <p>
          Please write to us first. You may also complain to the Office of the Information and
          Privacy Commissioner of Alberta or the Office of the Privacy Commissioner of Canada.
        </p>
      </Section>

      <Section title="Changes">
        <p>
          If we change what we collect, why, or who handles it, we will update this page and ask you
          to agree again before the change applies to you.
        </p>
      </Section>
    </LegalPage>
  );
}

export function Terms() {
  return (
    <LegalPage title="Terms of Use">
      <Section title="What Kindred Coach is">
        <p>
          Kindred Coach is a wellbeing tool. It is not medical care. It does not diagnose, assess or
          treat any condition, and it does not replace a doctor, pharmacist or other professional.
          Do not use it to make decisions about medication.
        </p>
      </Section>

      <Section title="The coach is an AI">
        <p>
          The coach's replies are written by an AI model, not by a person, and nobody reads your
          conversations as they happen. The coach can be wrong, can misunderstand you, and can sound
          more certain than it should. Treat what it says as something to think about, not as advice
          to act on, and check anything important with a qualified person.
        </p>
        <p>
          To keep the service fair and affordable there is a limit on how many replies you can ask
          for each day. Crisis helplines are always shown, whatever the limit.
        </p>
      </Section>

      <Section title="Reminders">
        <p>
          You can ask for an email reminder of your morning check-in and of your evening reflection,
          each at a time you choose. Reminders are off unless you switch them on, and one is sent
          only on a day when that check-in is not yet done. You can stop them at any time, on the
          Reminders page or with the link in any reminder email.
        </p>
        <p>
          Reminders are a convenience. One is normally sent within about five minutes after the time
          you chose, but it can be late, and it is dropped if it cannot be sent within an hour. It
          may also not arrive at all. Do not rely on a reminder for anything important, such as
          taking medication.
        </p>
      </Section>

      <Section title="In an emergency">
        <p>
          Kindred Coach is not for emergencies and nobody monitors it. If you or someone else is in
          danger, call 911. If you are thinking about suicide, call or text 9-8-8, the Suicide
          Crisis Helpline, at any time.
        </p>
      </Section>

      <Section title="Who can use it">
        <p>You must be 18 or older and live in Canada, outside Quebec.</p>
      </Section>

      <Section title="Your account">
        <p>
          Your account is for you alone. Keep your sign-in details to yourself. You can delete your
          account at any time from your Account page.
        </p>
      </Section>

      <Section title="Using it fairly">
        <p>
          Do not use Kindred Coach to break the law, to harm anyone, or to interfere with the
          service or with other people's accounts. We may suspend an account that does.
        </p>
      </Section>

      <Section title="Your information">
        <p>
          How we handle your information is set out in the{" "}
          <Link to="/privacy" className="underline">
            Privacy Policy
          </Link>
          .
        </p>
      </Section>

      <Section title="Prices">
        <p>
          Nothing is charged at present. Prices, trial and cancellation terms will be added here,
          and you will be asked to agree to them, before any paid plan is offered.
        </p>
      </Section>

      <Section title="The law that applies">
        <p>These terms are governed by the laws of Alberta and of Canada.</p>
      </Section>
    </LegalPage>
  );
}

function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <Link to="/" className="flex items-center gap-2 font-semibold">
        <img src="/icon.svg" alt="" className="size-7" />
        Kindred Coach
      </Link>
      <h1 className="mt-8 text-3xl font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-stone-500">Version {CONSENT_VERSION}</p>
      <p
        role="note"
        className="mt-4 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"
      >
        Draft. This text is under legal review and will change before Kindred Coach opens to the
        public.
      </p>
      <div className="mt-8 space-y-8">{children}</div>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 space-y-3 text-stone-700 dark:text-stone-300">{children}</div>
    </section>
  );
}
