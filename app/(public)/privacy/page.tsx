import type { Metadata } from "next";
import { Plus } from "lucide-react";
import { withOg } from "@/lib/seo";
import { PageHero } from "@/components/marketing/page-hero";

/** The policy's sections, in order, for the Contents list (their headings as written below). */
const SECTIONS = [
  { id: "overview", text: "Overview" },
  { id: "information-we-collect", text: "1. Information We Collect" },
  { id: "how-we-use", text: "2. How We Use Your Information" },
  { id: "ai-replies", text: "3. AI-Generated Replies" },
  { id: "cookies", text: "4. Cookies and Analytics" },
  { id: "sharing", text: "5. Who We Share Your Information With" },
  { id: "retention", text: "6. Data Retention" },
  { id: "delete", text: "7. How to Request Data Deletion" },
  { id: "your-rights", text: "8. Your Privacy Rights" },
  { id: "security", text: "9. Security" },
  { id: "children", text: "10. Children\u2019s Privacy" },
  { id: "processing-location", text: "11. Data Processing Location" },
  { id: "changes", text: "12. Changes to This Privacy Policy" },
  { id: "contact", text: "13. Contact Us" },
  { id: "text-messages", text: "14. Text Messages" },
];

function SectionLinks() {
  return (
    <>
      <p className="label-caps mb-3 hidden text-[16px] text-cobalt lg:block">Contents</p>
      <ol className="flex flex-col text-[14px]">
        {SECTIONS.map((h) => (
          <li key={h.id}>
            <a
              href={`#${h.id}`}
              className="flex min-h-10 items-center rounded-[8px] py-1.5 leading-snug text-ink-soft transition-colors duration-150 hover:text-cobalt focus-visible:text-ink lg:-mx-2 lg:px-2 lg:hover:bg-cobalt-wash"
            >
              <span>{h.text}</span>
            </a>
          </li>
        ))}
      </ol>
    </>
  );
}

export const metadata: Metadata = withOg("/privacy", {
  title: "Privacy Policy | The Card Doc",
  description:
    "Privacy Policy for The Card Doc LLC covering our Instagram and Messenger messaging assistant and card restoration services.",
  robots: { index: true, follow: true },
  alternates: {
    canonical: "https://thecarddoc1.com/privacy",
  },
});

export default function PrivacyPage() {
  const EFFECTIVE_DATE = "October 29, 2026";
  const CONTACT_EMAIL = "thecarddoc1@gmail.com";

  return (
    <div className="surface-chalk min-h-screen">
      <div className="wrap pt-14 pb-10 md:pt-24 md:pb-14">
        <PageHero eyebrow="Legal" title="Privacy Policy" lead={`Effective Date: ${EFFECTIVE_DATE}`} />
        <p className="hero-in mt-4 max-w-2xl text-[16px] leading-relaxed text-ink-soft" style={{ ["--d" as string]: 280 }}>
          Published by <strong className="text-ink">The Card Doc LLC</strong>, a New Jersey limited liability company
          doing business as &ldquo;The Card Doc&rdquo;
        </p>
      </div>

      <div className="wrap pb-24 md:pb-32">
        <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-10 xl:grid-cols-[19rem_minmax(0,1fr)]">
          <nav
            aria-label="Sections"
            className="lg:sticky lg:top-[calc(var(--header-h)+24px)] lg:max-h-[calc(100vh-var(--header-h)-48px)] lg:self-start lg:overflow-y-auto lg:rounded-[22px] lg:bg-white lg:p-6 lg:shadow-[0_0_0_1px_var(--line)] lg:[scrollbar-width:thin]"
          >
            {/* On a phone the contents fold away so the policy starts right below */}
            <details className="group rounded-[18px] bg-white shadow-[0_0_0_1px_var(--line)] lg:hidden">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-5 py-3 text-[15px] font-bold text-ink [&::-webkit-details-marker]:hidden">
                <span>Contents ({SECTIONS.length} sections)</span>
                <span
                  aria-hidden
                  className="grid size-9 shrink-0 place-items-center rounded-full bg-chalk transition-[transform,background-color] duration-300 ease-[var(--ease-out)] group-open:rotate-45 group-open:bg-sun motion-reduce:transition-none"
                >
                  <Plus className="size-4" strokeWidth={2.5} />
                </span>
              </summary>
              <div className="border-t border-line px-5 py-4">
                <SectionLinks />
              </div>
            </details>
            <div className="hidden lg:block">
              <SectionLinks />
            </div>
          </nav>

        <article className="min-w-0 rounded-[22px] bg-white px-5 py-8 font-sans text-[16px] leading-[1.7] text-ink-soft shadow-[0_0_0_1px_var(--line),var(--panel-shadow)] sm:px-8 md:px-12 md:py-14 md:text-[17px] lg:px-16 space-y-6 [&_p+p]:mt-4 [&_p+ul]:mt-4 [&_ul+p]:mt-4 [&_section]:scroll-mt-[calc(var(--header-h)+24px)] [&_section>h2]:mt-12 [&_section>h2]:border-t [&_section>h2]:border-line [&_section>h2]:pt-9 [&_section:first-child>h2]:mt-0 [&_section:first-child>h2]:border-0 [&_section:first-child>h2]:pt-0 [&_h2]:text-ink [&_h3]:text-ink [&_ul]:max-w-[66ch] [&_ol]:max-w-[66ch] [&_li]:marker:text-cobalt [&_strong]:text-ink [&_p]:max-w-[68ch]">

          {/* ─── Overview ──────────────────────────────────────────────────────── */}
          <section id="overview">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">Overview</h2>
            <p>
              This Privacy Policy describes how <strong>The Card Doc LLC</strong>{" "}
              (&ldquo;The Card Doc,&rdquo; &ldquo;we,&rdquo; &ldquo;our,&rdquo; or &ldquo;us&rdquo;)
              collects, uses, shares, and protects personal information when you interact with us
              through our website at{" "}
              <a href="https://thecarddoc1.com" className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink">
                thecarddoc1.com
              </a>
              , our Instagram account{" "}
              <a
                href="https://www.instagram.com/the_card_doc"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                @the_card_doc
              </a>
              , or through our automated Instagram and Messenger Direct Message (DM) assistant
              (our &ldquo;Messenger App&rdquo;).
            </p>
            <p>
              This is <em>our own</em>{" "}policy. It is not Meta&rsquo;s policy, ManyChat&rsquo;s
              policy, or any other party&rsquo;s policy. The Card Doc LLC is the publisher of and
              data controller responsible for this policy. Where we reference Meta&rsquo;s own
              privacy policies it is as a supplementary reference only&mdash;those third-party
              policies govern Meta&rsquo;s separate data practices, not ours.
            </p>
            <p>
              By sending us a message, placing an order, or visiting our website, you agree to the
              practices described in this Privacy Policy.
            </p>
          </section>

          {/* ─── 1. Information We Collect ─────────────────────────────────────── */}
          <section id="information-we-collect">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              1. Information We Collect
            </h2>

            <h3 className="caps mt-8 mb-3 font-display text-[21px] font-extrabold leading-[1.05] text-ink md:text-[24px]">A. Information You Provide Directly</h3>
            <p>
              When you send us a message on Instagram or Messenger, or place an order on our
              website, we collect:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Message content:</strong> the full text of every message you send us,
                including questions, order inquiries, complaints, and any other content you choose
                to include
              </li>
              <li>
                <strong>Photos, videos, and attachments:</strong> any media files you send us
                (for example, photos of your cards for damage assessment)
              </li>
              <li>
                <strong>Contact and order details:</strong> your name, email address, phone number,
                shipping address, order number, and any other information you provide in the course
                of placing or tracking a restoration order
              </li>
              <li>
                <strong>Card details:</strong> for each card you send, its name, set, year,
                number and variation, grading company, grade and certification number, known
                defects, the value you declare, the services you choose, and the photos you upload
              </li>
              <li>
                <strong>Order history:</strong> your past and current orders, purchases, gift
                cards, subscriptions, problem reports and our messages about them
              </li>
              <li>
                <strong>Signing records:</strong> when you sign our Terms of Service or a
                card-specific agreement (such as a Slab Removal Authorization), we record your typed full name, the exact document and version you
                signed, the date and time from our server, your email address and whether it was
                verified, and the <strong>IP address</strong> and{" "}
                <strong>browser and device information</strong> (user agent) of the device you
                signed from. We also record the choices you make at checkout: your consent to
                electronic records, any optional photo or tagging permission, and whether you
                bought or declined shipping insurance
              </li>
              <li>
                <strong>Payment references:</strong> payments are processed by Stripe. We receive
                references to your payment (such as Stripe payment and session IDs, amounts and
                refunds), never your full card number
              </li>
            </ul>

            <h3 className="caps mt-8 mb-3 font-display text-[21px] font-extrabold leading-[1.05] text-ink md:text-[24px]">
              B. Information Received from Meta via the Instagram and Messenger APIs
            </h3>
            <p>
              When you message us through Instagram Direct or Facebook Messenger, Meta provides us
              with certain information about you through the Instagram Graph API and Messenger
              Platform API, including:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>User identifier:</strong> your Instagram-scoped user ID or Page-scoped
                user ID (a unique, non-human-readable number assigned by Meta to identify your
                account within our app)
              </li>
              <li>
                <strong>Username and display name:</strong> your Instagram username and/or
                Facebook display name as shown on your profile
              </li>
              <li>
                <strong>Profile picture:</strong> the publicly available profile photo associated
                with your account
              </li>
              <li>
                <strong>Message metadata:</strong> timestamps of messages, message delivery status
                (sent, delivered), and read receipts where the API makes these available
              </li>
            </ul>
            <p>
              We receive only the data Meta&rsquo;s API provides through the permissions our
              Messenger App has been granted. We do not request or store permissions beyond what is
              necessary to operate the DM assistant. For details on how Meta collects and uses your
              data, see{" "}
              <a
                href="https://www.facebook.com/privacy/policy/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                Meta&rsquo;s Privacy Policy
              </a>
              .
            </p>

            <h3 className="caps mt-8 mb-3 font-display text-[21px] font-extrabold leading-[1.05] text-ink md:text-[24px]">C. Information Collected Automatically</h3>
            <p>
              When you use our website or our messaging integrations, we may automatically collect:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Server logs:</strong> IP addresses, request times, pages visited, HTTP
                status codes, and error reports
              </li>
              <li>
                <strong>Messaging usage information:</strong> which automated replies were sent,
                which message flows were triggered, and response times
              </li>
              <li>
                <strong>Device and browser information:</strong> browser type, operating system,
                device type, and language settings when you visit our website
              </li>
            </ul>
          </section>

          {/* ─── 2. How We Use Your Information ───────────────────────────────── */}
          <section id="how-we-use">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              2. How We Use Your Information
            </h2>
            <p>
              We use the information we collect only for the following purposes. Each purpose is
              listed with the type of data used and the reason it is necessary:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Replying to your messages:</strong> message text, user ID, username, and
                message metadata are used to generate and send automated or human replies to your
                questions and requests. This is the core function of our Messenger App.
              </li>
              <li>
                <strong>Routing to a human team member:</strong> message content including photos
                and attachments is routed to a human when the automated system cannot handle the
                request, or when the message relates to a damage assessment, refund, complaint, or
                other matter requiring personal attention.
              </li>
              <li>
                <strong>Providing restoration and order services:</strong> name, email, phone,
                shipping address, and order details are used to process your card restoration
                order, communicate its status, ship completed cards, and issue receipts and
                refunds.
              </li>
              <li>
                <strong>Keeping signed records:</strong> your signing records and checkout choices
                are used to show what you agreed to and when, to make sure no work starts on a card
                before the required signatures are in place, to send you signed copies, and to
                handle questions, disputes, chargebacks and legal claims.
              </li>
              <li>
                <strong>Improving reply accuracy:</strong> aggregated and anonymized data about
                which automated replies were triggered and whether they were helpful is used to
                improve the quality and relevance of future responses.
              </li>
              <li>
                <strong>Security and abuse prevention:</strong> server logs, user IDs, and usage
                data are used to detect spam, fraud, and policy violations, and to maintain the
                integrity of our services.
              </li>
              <li>
                <strong>Legal compliance:</strong> we retain certain records as required by
                applicable law (for example, transaction records for tax purposes) and may use
                your information to respond to lawful requests from courts or government agencies.
              </li>
            </ul>
            <p className="font-semibold mt-4">
              We do <em>not</em> sell your personal information. We do not use your messages, or
              personal information you give us such as your name, email or address, for
              advertising, or send you promotional messages that you have not consented to receive.
            </p>
          </section>

          {/* ─── 3. AI-Generated Replies ───────────────────────────────────────── */}
          <section id="ai-replies">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              3. AI-Generated Replies
            </h2>
            <p>
              Some replies you receive from our Instagram or Messenger DM assistant may be
              generated, in whole or in part, by an artificial intelligence (AI) language model.
              When this occurs:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                The content of your message (text, and in some cases photos) is sent to
                Anthropic&rsquo;s API (the provider of the Claude AI model) solely for the purpose
                of generating a reply. See Section 5 (Service Providers) for more details.
              </li>
              <li>
                Your messages are <strong>not used to train AI models.</strong>{" "}Anthropic&rsquo;s
                API terms prohibit using customer API inputs and outputs to train their models
                without explicit opt-in consent, and we have not provided such consent.
              </li>
              <li>
                If you would prefer to speak with a human at any time, simply reply &ldquo;human&rdquo; or
                &ldquo;agent,&rdquo; or contact us directly at{" "}
                <a href={`mailto:${CONTACT_EMAIL}`} className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink">
                  {CONTACT_EMAIL}
                </a>
                .
              </li>
            </ul>
          </section>

          {/* ─── 4. Cookies and Tracking ──────────────────────────────────────── */}
          <section id="cookies">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              4. Cookies and Analytics
            </h2>
            <p>
              Our website uses Google Analytics (via Google Tag Manager) to collect aggregate
              information about site usage such as page views, traffic sources, and session
              duration. This data is collected using cookies and similar tracking technologies.
              Google Analytics data is anonymized and used only to understand how visitors use our
              site.
            </p>
            <p>
              We use session cookies necessary for authentication (for example, to keep you logged
              in to your account).
            </p>
            <p>
              We also use the Meta Pixel, a tool from Meta Platforms, Inc., to measure our Facebook
              and Instagram ads and to show our ads to people who have visited our site. When you
              visit our site, the pixel tells Meta which pages you viewed and actions such as
              starting a checkout or completing a purchase (with the order amount), along with your
              IP address, browser details and Meta cookies that Meta uses to recognize you. We do
              not send Meta your name, email address, mailing address or payment details. Meta uses
              this information under{" "}
              <a
                href="https://www.facebook.com/privacy/policy/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                Meta&rsquo;s Privacy Policy
              </a>
              . To opt out, turn on{" "}
              <a
                href="https://globalprivacycontrol.org/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                Global Privacy Control
              </a>{" "}
              in your browser (when it is on, our site does not load the pixel), adjust your ad
              preferences in your Facebook or Instagram settings, or block third-party cookies in
              your browser.
            </p>
          </section>

          {/* ─── 5. Service Providers ─────────────────────────────────────────── */}
          <section id="sharing">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              5. Who We Share Your Information With
            </h2>
            <p>
              We share personal information only with service providers who help us operate our
              business, under contractual obligations to protect it, and only to the extent
              necessary. We do not sell data. Our current service providers are:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Meta Platforms, Inc.</strong> — we use the Instagram Graph API and
                Messenger Platform API to send and receive messages. Meta processes message
                metadata in accordance with{" "}
                <a
                  href="https://www.facebook.com/privacy/policy/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  Meta&rsquo;s Privacy Policy
                </a>
                . We also use the Meta Pixel on our website, as described in section 4.
              </li>
              <li>
                <strong>ManyChat</strong> — we use ManyChat as our messaging automation platform.
                ManyChat stores conversation data, contact information, and message flows on our
                behalf.{" "}
                <a
                  href="https://manychat.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  ManyChat Privacy Policy
                </a>
                .
              </li>
              <li>
                <strong>Anthropic PBC</strong>{" "}— message content is sent to Anthropic&rsquo;s
                Claude API to generate automated replies. Anthropic processes this data subject to
                their API usage policies and does not use it to train models.{" "}
                <a
                  href="https://www.anthropic.com/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  Anthropic Privacy Policy
                </a>
                .
              </li>
              <li>
                <strong>Railway</strong>{" "}— we host our backend automation services on Railway&rsquo;s
                cloud infrastructure. Railway may process data in connection with hosting and
                running our server.
              </li>
              <li>
                <strong>Supabase</strong>{" "}— we use Supabase as our database and backend-as-a-service
                provider. Order records, customer information, and message-related data are stored
                in Supabase&rsquo;s managed PostgreSQL database.
              </li>
              <li>
                <strong>Stripe</strong> processes card payments, refunds and subscriptions.
              </li>
              <li>
                <strong>Resend</strong> delivers our emails (order confirmations, signed copies,
                notices and password links).
              </li>
              <li>
                <strong>Telnyx</strong> delivers our text messages (order updates and
                restoration-spot alerts) and passes on the texts people send back. It receives the
                phone number and the words of each text, as described in section 14.
              </li>
              <li>
                <strong>Netlify</strong> hosts our website and the server code that runs it,
                including the logs of requests to it.
              </li>
              <li>
                <strong>Shippo and the shipping carriers</strong> (such as USPS, UPS and FedEx)
                receive the names and addresses needed to create labels and tracking, and the
                insurer behind any shipping insurance you buy receives what it needs to cover and
                settle a claim.
              </li>
              <li>
                <strong>Google</strong> suggests addresses as you type at checkout (Google Maps
                Platform), in addition to Google Analytics described above.
              </li>
              <li>
                <strong>Pushover</strong> — we use Pushover to send internal push notifications
                to our team when certain events occur (for example, a new order or a message
                requiring human review). Limited message content may be included in these
                notifications.
              </li>
              <li>
                <strong>Legal disclosures:</strong> we may disclose personal information if
                required by law, court order, or government request, or to protect the rights,
                property, or safety of The Card Doc LLC, our customers, or others.
              </li>
              <li>
                <strong>Business transfers:</strong> if The Card Doc LLC is acquired, merged, or
                its assets are transferred to another entity, personal information may be
                transferred as part of that transaction. We will notify users by posting a notice
                on our website before data is transferred and becomes subject to a different
                privacy policy.
              </li>
            </ul>
          </section>

          {/* ─── 6. Data Retention ────────────────────────────────────────────── */}
          <section id="retention">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">6. Data Retention</h2>
            <p>We retain personal information for the following periods:</p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Conversation data</strong> (message text, contact identifiers, message
                metadata): 12 months after your last message to us.
              </li>
              <li>
                <strong>Server and error logs:</strong> 90 days.
              </li>
              <li>
                <strong>Order records:</strong> retained for at least 7 years as required for tax
                and accounting compliance, regardless of the conversation retention period.
              </li>
              <li>
                <strong>Signed agreements and signing records:</strong>{" "}kept with the order record,
                for at least 7 years and for as long as any question, claim or dispute about the
                order is open. They cannot be changed, and we can&rsquo;t delete them on request
                during that time, because they are the record of what was agreed.
              </li>
              <li>
                <strong>Exceptions:</strong> we retain data longer when required by applicable law,
                when there is an open order, unresolved dispute, active legal proceeding, or
                regulatory requirement that prevents deletion.
              </li>
            </ul>
            <p>
              When retention periods expire, we delete or anonymize the data. Note that deleting
              our records does not remove messages from your own Instagram or Messenger inbox —
              those remain in your Meta account and are governed by Meta&rsquo;s policies.
            </p>
          </section>

          {/* ─── 7. Data Deletion ─────────────────────────────────────────────── */}
          <section id="delete">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              7. How to Request Data Deletion
            </h2>
            <p>
              You have the right to request that we delete your personal information. To submit a
              deletion request:
            </p>
            <ol className="list-decimal space-y-3 pl-6 marker:font-bold">
              <li>
                <strong>Email us at:</strong>{" "}
                <a
                  href={`mailto:${CONTACT_EMAIL}?subject=Data%20Deletion%20Request`}
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  {CONTACT_EMAIL}
                </a>
              </li>
              <li>
                <strong>Subject line:</strong> use exactly <em>Data Deletion Request</em>
              </li>
              <li>
                <strong>Include in your message:</strong> your Instagram username or Facebook
                display name so we can locate your records. If you have an order number, include
                that too.
              </li>
            </ol>
            <p className="mt-4">
              We will process your request within <strong>30 days</strong> of receipt and send a
              confirmation email when deletion is complete. In some cases (for example, where we
              are required by law to retain records, or where there is an open order or active
              dispute), we may be unable to delete certain data immediately; we will explain any
              such limitations in our response.
            </p>
            <p>
              <strong>Important:</strong> deleting your records from our systems does not remove
              the conversation thread from your own Instagram or Messenger inbox. Those messages
              remain in your Meta account and must be deleted there separately.
            </p>
          </section>

          {/* ─── 8. Your Rights ───────────────────────────────────────────────── */}
          <section id="your-rights">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">8. Your Privacy Rights</h2>
            <p>
              Depending on where you live, you may have the following rights regarding your
              personal information. We will not discriminate against you for exercising any of
              these rights.
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Access:</strong> request a copy of the personal information we hold about
                you, including copies of anything you signed with us.
              </li>
              <li>
                <strong>Correction:</strong> request that we correct inaccurate or incomplete
                information.
              </li>
              <li>
                <strong>Deletion:</strong> request that we delete your personal information
                (see Section 7 above for how to submit a deletion request).
              </li>
              <li>
                <strong>Stop messaging / block:</strong>{" "}you can stop receiving messages from our
                DM assistant at any time by replying &ldquo;STOP,&rdquo; blocking our account, or
                using Instagram&rsquo;s or Facebook&rsquo;s built-in controls to restrict or
                block our account.
              </li>
              <li>
                <strong>Request a human:</strong>{" "}at any time you may request to speak with a
                human team member rather than the automated assistant. Reply &ldquo;human&rdquo;
                or &ldquo;agent&rdquo; in the chat, or email us directly.
              </li>
            </ul>

            <h3 className="caps mt-8 mb-3 font-display text-[21px] font-extrabold leading-[1.05] text-ink md:text-[24px]">New Jersey Residents</h3>
            <p>
              If you are a resident of New Jersey, the{" "}
              <strong>New Jersey Data Privacy Act (NJDPA)</strong> grants you additional rights,
              including the right to opt out of targeted advertising, the right to opt out of the
              sale of personal data (we do not sell personal data), the right to appeal a decision
              we make regarding your request, and the right to data portability. To exercise these
              rights or to file an appeal, contact us at{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>

            <h3 className="caps mt-8 mb-3 font-display text-[21px] font-extrabold leading-[1.05] text-ink md:text-[24px]">Other State Laws</h3>
            <p>
              Residents of California, Virginia, Colorado, Connecticut, and other states with
              comprehensive privacy laws may have similar rights. We honor access, correction, and
              deletion requests from all users regardless of location. Contact us using the
              information in Section 11 to exercise your rights.
            </p>
          </section>

          {/* ─── 9. Security ──────────────────────────────────────────────────── */}
          <section id="security">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">9. Security</h2>
            <p>
              We implement commercially reasonable administrative, technical, and physical
              safeguards to protect your personal information from unauthorized access, disclosure,
              alteration, and destruction. These include:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>Encrypted connections (HTTPS/TLS) for all data transmission</li>
              <li>Access controls limiting who on our team can view customer data</li>
              <li>Secure database hosting with row-level security policies</li>
              <li>API keys and credentials stored as environment variables, never in source code</li>
            </ul>
            <p>
              No method of electronic transmission or storage is 100% secure. If you believe your
              information has been compromised, please contact us immediately at{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </section>

          {/* ─── 10. Children ─────────────────────────────────────────────────── */}
          <section id="children">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">10. Children&rsquo;s Privacy</h2>
            <p>
              Our services are not directed to children under the age of 13. We do not knowingly
              collect personal information from children under 13. If we learn that we have
              inadvertently collected personal information from a child under 13, we will delete it
              promptly in accordance with the Children&rsquo;s Online Privacy Protection Act
              (COPPA). If you believe we may have collected information from a child under 13,
              please contact us at{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                {CONTACT_EMAIL}
              </a>
              .
            </p>
          </section>

          {/* ─── 11. International Transfers ──────────────────────────────────── */}
          <section id="processing-location">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              11. Data Processing Location
            </h2>
            <p>
              The Card Doc LLC is based in New Jersey, USA. All personal information we collect is
              processed and stored in the United States. Our service providers (Supabase, Railway,
              Anthropic, ManyChat) also process data in the US or in jurisdictions with data
              protection agreements. By using our services from outside the United States, you
              consent to the transfer and processing of your information in the US.
            </p>
          </section>

          {/* ─── 12. Changes ──────────────────────────────────────────────────── */}
          <section id="changes">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">
              12. Changes to This Privacy Policy
            </h2>
            <p>
              We may update this Privacy Policy from time to time to reflect changes in our
              practices, services, or applicable law. When we make material changes, we will:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>Update the &ldquo;Effective Date&rdquo; at the top of this page</li>
              <li>Post a notice on our website or send a message through our DM channels</li>
            </ul>
            <p>
              We encourage you to review this page periodically. Continued use of our services
              after a policy update constitutes acceptance of the revised policy.
            </p>
          </section>

          {/* ─── 13. Contact ──────────────────────────────────────────────────── */}
          <section id="contact">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">13. Contact Us</h2>
            <p>
              If you have questions about this Privacy Policy, want to exercise your rights, or
              need to report a concern, contact us by any of the following means:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Email:</strong>{" "}
                <a
                  href={`mailto:${CONTACT_EMAIL}`}
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  {CONTACT_EMAIL}
                </a>{" "}
                (monitored; we reply within 1 business day)
              </li>
              <li>
                <strong>Instagram DM:</strong>{" "}
                <a
                  href="https://www.instagram.com/the_card_doc"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
                >
                  @the_card_doc
                </a>
              </li>
              <li>
                <strong>Legal name:</strong> The Card Doc LLC
              </li>
              <li>
                <strong>State of formation:</strong> New Jersey, USA
              </li>
            </ul>
          </section>

          {/* ─── 14. Text Messages ────────────────────────────────────────────── */}
          <section id="text-messages">
            <h2 className="caps mb-5 font-display text-[28px] font-black leading-[1] text-ink md:text-[36px] [text-wrap:balance]">14. Text Messages</h2>
            <p>
              This section covers <strong>The Card Doc text updates</strong>, our texts by SMS. It
              applies from November 28, 2026. Our{" "}
              <a href="/sms-terms" className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink">
                SMS Terms
              </a>{" "}
              explain the program in full. We send two kinds of texts:
            </p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Order updates</strong> to the phone number you give with an order (reply
                STOP to stop them)
              </li>
              <li>
                <strong>Restoration-spot alerts</strong> to people who opt in on the restoration
                waitlist by ticking its text box
              </li>
            </ul>
            <p>For these texts, we collect:</p>
            <ul className="list-disc space-y-2.5 pl-6">
              <li>
                <strong>Your mobile number</strong>, linked to your order or waitlist sign-up
              </li>
              <li>
                <strong>A record of how texts started:</strong> the exact words shown to you (the
                notice under the Phone field at checkout, or the waitlist box you ticked) or your
                yes in person, their version, and the date and time
              </li>
              <li>
                <strong>Our texts to you:</strong> what each text said and whether it was delivered
              </li>
              <li>
                <strong>Your texts to us:</strong> your replies, including STOP, START and HELP
              </li>
            </ul>
            <p>
              We use this only to send the texts described here, to read and answer your replies
              (we forward them to our team by email), to honor STOP requests, and to show what you
              agreed to and when. Telnyx delivers our texts and receives your phone number and the
              words of each text.
            </p>
            <p className="font-semibold">
              No mobile information will be shared with third parties or affiliates for marketing
              or promotional purposes. Text messaging originator opt-in data and consent are not
              shared with any third parties, except the service providers that deliver our texts
              (Telnyx).
            </p>
            <p>
              You can stop texts at any time by replying STOP, and get help by replying HELP. Msg
              &amp; data rates may apply. Signing up for restoration-spot alerts is never a
              condition of purchase.
            </p>
            <p>
              We keep the record of your consent and of any STOP or START reply. These records
              can&rsquo;t be changed, and we keep them even after a deletion request, because they
              show what you agreed to and make sure we never text a number that has opted out.
            </p>
          </section>

          <div className="mt-12 rounded-[18px] bg-sun p-6 text-ink md:p-8 [&_a]:!text-ink [&_a:hover]:!decoration-cobalt">
            <p className="label-caps mb-3 text-[18px] text-ink">
              QUICK REFERENCE — DATA DELETION
            </p>
            <p className="text-[16px] leading-relaxed text-ink">
              To request deletion of your data, email{" "}
              <a
                href={`mailto:${CONTACT_EMAIL}?subject=Data%20Deletion%20Request`}
                className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink"
              >
                {CONTACT_EMAIL}
              </a>{" "}
              with subject line <em>Data Deletion Request</em> and your Instagram username or
              Facebook name. We will complete deletion within 30 days and confirm by email.
              See <a href="#delete" className="font-bold text-cobalt underline decoration-2 underline-offset-4 hover:text-ink">Section 7</a> for full
              instructions.
            </p>
          </div>

          <p className="mt-12 !max-w-none text-center text-[13px] text-ink-soft">
            &copy; {new Date().getFullYear()} The Card Doc LLC. All rights reserved.
          </p>
        </article>
        </div>
      </div>
    </div>
  );
}
