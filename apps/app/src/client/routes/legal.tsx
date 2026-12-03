import { Link } from "react-router";
import { CONSENT_VERSION, PRIVACY_CONTACT_EMAIL } from "../../shared/legal.ts";

/*
 * Both pages describe what this app does today.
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
          Alberta, Canada. Our Privacy Officer, the owner of Kindred Asterling AI, is responsible
          for your information and answers questions about how we collect, use, share and store it,
          including through the companies outside Canada listed below. For any question or request,
          including a request for written information about how we use those companies, write to{" "}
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
            each reminder: which kind it was, which day it was for, whether it went by email or by
            text message, whether it was sent, skipped, failed or missed, and a short code for the
            reason.
          </li>
          <li>
            If you ask for reminders by text message: the mobile number you give, and when you
            confirmed it. To check that the number is yours we text a 6-digit code to it. We do not
            keep the code itself, only a scrambled form of it made with a secret key of ours, with
            the time it stops working and how many wrong tries it has had. For about a day after
            each code is sent we keep a record of that: the time, your account, and a scrambled form
            of the number it went to, made with a secret key of ours, never the number itself.
            Whether text message reminders are on, when you switched them on and which wording you
            agreed to then, and whether they were stopped by a reply of STOP or because the number
            could not be texted.
          </li>
          <li>A record of which version of these terms you agreed to, and when.</li>
          <li>When each of your devices signed in and was last active.</li>
          <li>
            Cookies: one that keeps you signed in, and one that is used only while you are signing
            in. Both are needed for the app to work. We use no advertising or analytics cookies.
          </li>
          <li>
            Your IP address and the type of browser and device you use. Our own logs do not keep
            these, but Auth0 receives them when you sign in and Cloudflare receives them with every
            request, to run the service and protect it from misuse.
          </li>
          <li>
            Technical logs: the time, the page address, error codes, an internal account number, and
            for each coach reply its size and how long it took, and for reminders how many were sent
            and a code for any that failed, never the address or the mobile number they went to.
            When a reply to one of our texts reaches us, the log says what kind of event it was and
            how many accounts' reminder settings it changed, never the number or the words of the
            reply. The 6-digit code texted to you is never logged. Never anything you or the coach
            write. No log entry records that crisis helplines were shown.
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
          check-in and one for the evening reflection, each at a time you choose. They can be sent
          by email, by text message, or both. Each of the two is switched on separately, and only
          after you have read and agreed to how it works. Email reminders go to the email address on
          your account. Apart from sign-in and your account, sending these reminders is the only
          thing your email address is used for. We use the times you chose and their time zone to
          work out when each reminder is due. A reminder is sent only on a day when that check-in is
          not yet done. To know that, we look at whether the day's check-in exists, not at what it
          says.
        </p>
        <p>
          Text message reminders are a second, optional way to be reminded. They go to a Canadian or
          US mobile number that you give us for this. Before any reminder is sent to it, we text a
          6-digit code to the number and you type the code in, which shows that the phone is yours.
          The code works for 10 minutes, and for no more than five wrong tries. So that nobody can
          use this to pester someone else's phone, we limit how many codes can be sent in an hour
          and in a day, both for one account and to any one number whichever account asks. The
          record of codes sent, described above, is what those limits are counted from. Your number
          is used to send that code and the reminders you asked for, and to match a reply of STOP to
          your account. It is used for nothing else.
        </p>
        <p>
          A reminder email says that a check-in is ready and gives a link to the app. It says who
          sent it, with a mailing address, and has a link to stop the emails. It never contains
          anything you wrote, your name, or anything about your health. It does show that you use
          Kindred Coach to anyone who can see your inbox or the notification on your screen.
        </p>
        <p>
          A reminder text says that a check-in is ready, gives a link to the app, and says that you
          can reply STOP to stop. Every text comes from the same phone number, which you are shown
          before you switch text message reminders on. Like a reminder email, a text never contains
          anything you wrote, your name, or anything about your health. A text usually shows on your
          phone's lock screen, so it shows that you use Kindred Coach to anyone who can see your
          phone.
        </p>
        <p>
          If email cannot be delivered to your address, email reminders are switched off
          automatically, and the Reminders page says so. They stay off until you switch them back
          on, even when the cause was a passing one such as a full mailbox. The same happens to text
          message reminders if a text is refused because your number cannot be texted.
        </p>
        <p>
          If you reply STOP to one of our texts, the phone companies that carry them block our texts
          to your phone. When we are told of your reply, we switch text message reminders off for
          every account that has that number. The Reminders page of each of those accounts then says
          so, if reminder settings have ever been saved there. An account that has the number and
          has never saved any reminder settings has nothing switched on, and nothing is noted for
          it; if text message reminders are switched on there later while the block is still in
          place, the first text is refused, they are switched off again, and the page says so then.
          To start again, first text START from that phone to the number our texts come from, which
          lifts the block. Then switch text message reminders back on on the Reminders page, where
          you are asked to agree again. Nobody reads a reply to one of our texts. Our server looks
          only at whether a reply is a word such as STOP, and does not keep it.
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
          <li>
            <strong>Telnyx</strong> (Telnyx LLC, United States) is the company that carries the text
            messages. It is used for nothing else, and is told nothing about you unless you give a
            mobile number for text message reminders. As soon as you give a number, Telnyx receives
            it with the words of the text that carries your code. After that it receives your number
            and the words of each reminder text, which never include anything you wrote, and
            anything you send in reply to our texts, such as STOP. Telnyx does not promise to handle
            texts inside Canada, and we have not confirmed in which country it keeps its records of
            them. Treat your number and these texts as handled and kept in the United States, and
            possibly other countries. Telnyx says it keeps the words of a text for up to 10 days. We
            do not know how long it keeps the rest of its record of a text, which includes your
            number. If you reply STOP, Telnyx keeps a record of that, and blocks our texts to your
            number until you text START. From Telnyx, each text goes to your own mobile carrier,
            which delivers it to your phone. Your carrier handles your number and the words of the
            text under its own rules, and any record it keeps is its own.
          </li>
        </ul>
        <p>
          Because these companies are based in the United States or may handle your information
          there, and because some handling happens outside Canada, your information may be accessed
          by courts, law enforcement and national security authorities of those countries under
          their laws, as well as by Canadian authorities under Canadian law.
        </p>
        <p>
          Each of these companies handles your information under its agreement with us, only for the
          purposes described here. We do not share your information with anyone else unless the law
          requires it, for example a court order. For written information about how we use companies
          outside Canada, or for questions about it, write to our Privacy Officer at the address
          above.
        </p>
      </Section>

      <Section title="Keeping it safe">
        <p>
          Your information is encrypted while it travels between your device and our service, and
          while it is stored in our database. Only the people who run Kindred Coach can reach the
          database, and only to keep the service working or when you ask us to. If something goes
          wrong and there is a real risk of significant harm to you, we will tell you and the Office
          of the Information and Privacy Commissioner of Alberta, as the law requires.
        </p>
      </Section>

      <Section title="How long we keep it">
        <p>
          While your account is open. Conversations with the coach stay until you delete them: one
          at a time from the Coach page, or all together with your account. Check-ins stay until you
          delete them: each entry from its own page, a habit and its days from the Habits page, or
          all together with your account. Sign-in sessions end after 30 days, or after 7 days
          without use, and are then deleted. When you delete your account, everything in it is
          removed from our database straight away and your login is removed from Auth0. There is one
          exception, set out below: the record of codes texted to a mobile number, which stays for
          up to about a day with nothing in it that names your account. Copies of recent messages
          held by Anthropic are deleted on its own schedule, described above. We keep a record that
          a deletion happened, with no personal details in it. Our database is backed up every 12
          hours, and each backup is kept for 2 days and then deleted, so copies of your information
          in backups are gone within 2 days of being removed from the database.
        </p>
        <p>
          Your reminder times and settings, and the record of when you agreed to email reminders and
          to text message reminders, stay while your account is open, also after you switch
          reminders off or remove your mobile number. The record of each reminder, by email or by
          text message, is kept for 90 days and then deleted automatically. All of this is in the
          download of your information, and is deleted with your account. Cloudflare's log of sent
          emails and its list of addresses it will not write to are kept by Cloudflare, as described
          above. Deleting your account does not remove your address from them.
        </p>
        <p>
          Your mobile number stays with your account, whether or not you confirmed it, until you
          remove it on the Reminders page, give a different number, or delete your account. The
          scrambled form of a code is replaced when you ask for a new code, and removed when the
          code is used, after five wrong tries, or with the number. The record of each code sent is
          deleted about a day after the code was sent, by a job that runs every hour. Because that
          record outlasts the number, the scrambled form of a number you have removed can stay for
          up to about a day after the last code was sent to it. Your number, when you confirmed it,
          when a code waiting to be entered stops working and how many wrong tries it has had, and
          when each code was sent are in the download of your information; the scrambled forms are
          left out, because they are of use only to us. Deleting your account removes your number
          and the scrambled form of any code from our database straight away. The record of each
          code sent is the one thing that is not removed at once. For up to about a day after the
          code was sent, we go on keeping the time it was sent and the scrambled form of the number
          it went to, with nothing that ties them to your account. We can still match the scrambled
          form to a number someone gives us, which is how the limit works. We keep them so that
          deleting an account and opening a new one cannot be used to pester a phone with codes: the
          limit on how many codes one number can be sent has to outlast the account that asked for
          them. Removing your number, or deleting your account, does not remove anything from
          Telnyx's records or your mobile carrier's. Those are theirs to keep or delete under their
          own rules, as described above, and we do not at present ask them to delete anything.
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
            to confirm. Either way they stop straight away. The link stops email reminders only. To
            stop text message reminders, switch them off on the Reminders page, remove your number
            there, or reply STOP to any of our texts.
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
      <Section title="Who we are">
        <p>
          Kindred Coach is run by Kindred Asterling AI, a sole proprietorship based in Edmonton,
          Alberta, Canada ("we", "us"). These terms are an agreement between you and us. To reach
          us, write to{" "}
          <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="underline">
            {PRIVACY_CONTACT_EMAIL}
          </a>
          .
        </p>
      </Section>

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
          You can ask for a reminder of your morning check-in and of your evening reflection, each
          at a time you choose, by email, by text message, or both. Reminders are off unless you
          switch them on, and one is sent only on a day when that check-in is not yet done. You can
          stop them at any time: on the Reminders page, with the link in any reminder email, or by
          replying STOP to any reminder text.
        </p>
        <p>
          Text message reminders go to a Canadian or US mobile number that you give and then confirm
          with a code we text to it. Give only a number that is your own, and remove it on the
          Reminders page if it stops being yours. No more than two reminder texts are sent in a day.
          We do not charge for them, but your mobile carrier may: message and data rates may apply.
          After a reply of STOP, our texts to that phone are blocked. To get them again, text START
          to the number they came from, then switch them back on on the Reminders page. Nobody reads
          replies to our texts. For help, write to{" "}
          <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} className="underline">
            {PRIVACY_CONTACT_EMAIL}
          </a>
          .
        </p>
        <p>
          Reminders are a convenience. One is normally sent within about five minutes after the time
          you chose, but it can be late, and it is dropped if it cannot be sent within an hour. It
          may also not arrive at all, by email or by text message. Do not rely on a reminder for
          anything important, such as taking medication.
        </p>
      </Section>

      <Section title="In an emergency">
        <p>
          Kindred Coach is not for emergencies and nobody monitors it. If you or someone else is in
          danger, call 911 or go to the nearest emergency department. If you are thinking about
          suicide, call or text 9-8-8, the Suicide Crisis Helpline, at any time.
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
          service or with other people's accounts. Do not try to get the coach to produce harmful
          content, or copy or resell the service. We may suspend or close an account that does. We
          will tell you why, unless the law or someone's safety prevents it.
        </p>
      </Section>

      <Section title="What you write">
        <p>
          What you write in Kindred Coach stays yours. You let us store it, process it and show it
          back to you only as needed to run the service, as set out in the Privacy Policy. We do not
          use it for advertising, and we do not sell it. The app itself, its design and its name
          belong to us.
        </p>
      </Section>

      <Section title="Changes to the service">
        <p>
          We may change, pause or improve parts of Kindred Coach. If we decide to close it, we will
          tell you at least 30 days before, so that you have time to download your information.
        </p>
      </Section>

      <Section title="No guarantees">
        <p>
          We work to keep Kindred Coach running and accurate, but we provide it as it is and as
          available. We do not promise that it will always work, be free of errors, or suit your
          particular needs, and we are not responsible for what you decide to do based on the
          coach's replies.
        </p>
        <p>
          As far as the law allows, we are not liable for indirect or consequential loss, and our
          total liability to you for anything to do with Kindred Coach is limited to the greater of
          what you paid us in the 12 months before the claim and $100. Nothing in these terms takes
          away rights you have under consumer protection law where you live, or limits liability
          that the law does not allow to be limited.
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
        <p>
          These terms are governed by the laws of Alberta and of Canada. Please write to us first if
          something goes wrong; most problems can be sorted out that way. Otherwise, a dispute can
          be brought in the courts of Alberta, or in the courts where you live if your local
          consumer protection law gives you that right.
        </p>
      </Section>

      <Section title="Changes to these terms">
        <p>
          If we change these terms in a way that matters to you, we will update this page and ask
          you to agree again before the change applies to you. If you do not agree, you can stop
          using Kindred Coach and delete your account.
        </p>
      </Section>

      <Section title="The rest of the agreement">
        <p>
          These terms and the Privacy Policy are the whole agreement between you and us about
          Kindred Coach. If a court finds part of them cannot be enforced, the rest still applies.
        </p>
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
